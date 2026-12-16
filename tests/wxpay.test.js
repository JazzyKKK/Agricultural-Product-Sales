const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const pay = require('../cloudfunctions/createOrder/wxpay');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const config = { privateKey, wechatpayPublicKey: publicKey, appId:'demo', mchid:'m1', wechatpaySerial:'key1',
  notifyUrl:'https://example.com/callback', apiV3Key: 'a'.repeat(32) };
function headers(raw) {
  const ts = String(Math.floor(Date.now()/1000));
  const sig = crypto.sign('RSA-SHA256', Buffer.from([ts,'nonce',raw,''].join('\n')),privateKey);
  return { 'wechatpay-serial':'key1','wechatpay-nonce':'nonce','wechatpay-timestamp':ts,
    'wechatpay-signature': sig.toString('base64') };
}
test('微信通知验签解密，仅接受原始报文', () => {
  const nonce = '123456789012';
  const cipher = crypto.createCipheriv('aes-256-gcm',Buffer.from(config.apiV3Key),nonce);
  const ciphertext = Buffer.concat([cipher.update('{"out_trade_no":"SO01"}'),cipher.final(),cipher.getAuthTag()]).toString('base64');
  const raw = JSON.stringify({ resource: { ciphertext, nonce } });
  assert.equal(pay.notification(config,headers(raw),raw),'SO01');
  assert.throws(() => pay.notification(config,headers(raw),raw+' '),/验签失败/);
});
test('模拟微信接口，原单重入保持截止时间，查单拒绝金额不符，关单处理空响应', async t => {
  const order = { orderNo:'SO01', openid:'me', totalAmount:100, expiresAt:new Date('2026-12-15T10:10:00Z') };
  const calls = [];
  const transaction = { appid:'demo', mchid:'m1', trade_state:'SUCCESS',transaction_id:'t',
    out_trade_no:'SO01',payer:{openid:'me'}, amount:{total:100,currency:'CNY'} };
  t.mock.method(require('https'),'request',(options,receive) => {
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.end = body => {
      calls.push({ path:options.path, body });
      const close = options.path.endsWith('/close');
      const raw = close ? '' : JSON.stringify(options.method === 'GET' ? transaction : { prepay_id:'abc' });
      const res = Object.assign(new EventEmitter(),{ headers:headers(raw),statusCode:close ? 204:200,setEncoding(){} });
      receive(res); res.emit('data',raw); res.emit('end');
    };
    return req;
  });
  const p = await pay.prepare(config,order);
  await pay.prepare(config,order);
  assert.equal(p.package,'prepay_id=abc');
  assert.equal(calls[0].body,calls[1].body);
  assert.equal(Date.parse(JSON.parse(calls[1].body).time_expire),+order.expiresAt);
  assert.equal((await pay.query(config,order)).transaction_id,'t');
  await assert.rejects(pay.query(config,{ ...order,totalAmount:101 }),/不符/);
  await pay.close(config,order);
  assert.ok(calls.at(-1).path.endsWith('/SO01/close'));
});
