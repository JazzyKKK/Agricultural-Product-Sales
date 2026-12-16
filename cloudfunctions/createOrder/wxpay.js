// 微信支付 API v3。私钥和商户配置仅保存在云函数目录。
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

function loadConfig() {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'wxpay_config.json'), 'utf8'));
    if (!config.notifyUrl || !config.notifyUrl.startsWith('https://')) return null;
    config.privateKey = fs.readFileSync(path.join(__dirname, 'private_key.pem'), 'utf8');
    if (!config.wechatpayPublicKey) {
      config.wechatpayPublicKey = fs.readFileSync(path.join(__dirname, 'wechatpay_public.pem'), 'utf8');
    }
    if ([config.appId, config.mchid, config.merchantSerialNumber, config.wechatpaySerial,
      config.wechatpayPublicKey, config.privateKey].every(v => v && !String(v).startsWith('REPLACE_'))) return config;
  } catch (err) {
    console.warn('支付配置未就绪', err.code);
  }
  return null;
}

function signature(config, parts) {
  return crypto.sign('RSA-SHA256', Buffer.from(parts.join('\n') + '\n'), config.privateKey).toString('base64');
}

function verify(config, headers, body) {
  const ts = headers['wechatpay-timestamp'];
  const nonce = headers['wechatpay-nonce'];
  const sign = headers['wechatpay-signature'];
  if (!ts || !nonce || !sign || headers['wechatpay-serial'] !== config.wechatpaySerial ||
      !(Math.abs(Date.now() / 1000 - Number(ts)) < 300) ||
      !crypto.verify('RSA-SHA256', Buffer.from([ts, nonce, body, ''].join('\n')),
        config.wechatpayPublicKey, Buffer.from(sign, 'base64'))) {
    throw new Error('微信支付应答验签失败');
  }
}

const now = () => String(Math.floor(Date.now() / 1000));
const random = () => crypto.randomBytes(16).toString('hex');

function request(config, method, url, payload) {
  const timestamp = now();
  const nonce = random();
  const body = payload ? JSON.stringify(payload) : '';
  const sign = signature(config, [method, url, timestamp, nonce, body]);
  const auth = `WECHATPAY2-SHA256-RSA2048 mchid="${config.mchid}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${config.merchantSerialNumber}",signature="${sign}"`;
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.mch.weixin.qq.com', path: url, method,
      headers: { Authorization: auth, 'Wechatpay-Serial': config.wechatpaySerial,
        'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'FarmShop/1.0' }
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try {
          verify(config, res.headers, raw);
          const data = raw ? JSON.parse(raw) : {};
          if (res.statusCode === 404 && method === 'GET' && data.code === 'ORDER_NOT_EXIST') return resolve(null);
          if (res.statusCode !== (url.endsWith('/close') ? 204 : 200)) throw new Error(data.code || '微信支付请求异常');
          resolve(data);
        } catch (err) { reject(err); }
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error('微信支付请求超时')));
    req.on('error', reject);
    req.end(body);
  });
}

const orderUrl = o => '/v3/pay/transactions/out-trade-no/' + encodeURIComponent(o.orderNo);

async function prepare(config, order) {
  const data = await request(config, 'POST', '/v3/pay/transactions/jsapi', {
    appid: config.appId, mchid: config.mchid, description: '太白香印葡萄订单 ' + order.orderNo,
    out_trade_no: order.orderNo, notify_url: config.notifyUrl,
    ...(order.expiresAt ? { time_expire: new Date(order.expiresAt).toISOString().slice(0, 19) + '+00:00' } : {}),
    amount: { total: order.totalAmount, currency: 'CNY' }, payer: { openid: order.openid }
  });
  if (!data.prepay_id) throw new Error('微信未返回预支付单');
  const timeStamp = now();
  const nonceStr = random();
  const pkg = 'prepay_id=' + data.prepay_id;
  return { timeStamp, nonceStr, package: pkg, signType: 'RSA',
    paySign: signature(config, [config.appId, timeStamp, nonceStr, pkg]) };
}

async function query(config, order) {
  const result = await request(config, 'GET', orderUrl(order) + '?mchid=' + config.mchid);
  if (result && (result.mchid !== config.mchid || result.appid !== config.appId ||
      result.out_trade_no !== order.orderNo || (result.trade_state === 'SUCCESS' &&
      (!result.transaction_id || result.amount.total !== order.totalAmount ||
       result.amount.currency !== 'CNY' || result.payer.openid !== order.openid)))) {
    throw new Error('微信支付信息与订单不符');
  }
  return result;
}

async function close(config, order) {
  await request(config, 'POST', orderUrl(order) + '/close', { mchid: config.mchid });
}

function notification(config, headers, body) {
  const normalized = {};
  for (const name of Object.keys(headers)) normalized[name.toLowerCase()] = headers[name];
  verify(config, normalized, body);
  const { resource } = JSON.parse(body);
  const encrypted = Buffer.from(resource.ciphertext, 'base64');
  const cipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(config.apiV3Key), resource.nonce);
  cipher.setAuthTag(encrypted.slice(-16));
  cipher.setAAD(Buffer.from(resource.associated_data || ''));
  const data = Buffer.concat([cipher.update(encrypted.slice(0, -16)), cipher.final()]);
  return JSON.parse(data.toString()).out_trade_no;
}

module.exports = { loadConfig, prepare, query, close, notification };
