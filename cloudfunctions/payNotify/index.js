// 支持已有的云支付通知和 HTTP 网关转发的 API v3 通知。
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
exports.main = async event => {
  const http = !!event.headers;
  let ok = false;
  try {
    const data = http ? {
      action: 'notifyV3', headers: event.headers,
      body: event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body
    } : { action: 'notify', orderNo: event.outTradeNo };
    const { result } = await cloud.callFunction({ name: 'createOrder', data });
    ok = result.code === 'OK';
  } catch (err) { console.error('支付通知待重试', err.message); }
  if (http) return { statusCode: ok ? 204 : 500, body: ok ? '' : '{"code":"FAIL","message":"retry"}' };
  return { errcode: ok ? 0 : -1, errmsg: ok ? 'SUCCESS' : 'FAIL' };
};
