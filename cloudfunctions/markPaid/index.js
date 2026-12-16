// 兼容旧客户端。仅请求微信查单，不采用客户端上报的支付结果。
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
exports.main = async ({ orderId }) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID || !orderId || typeof orderId !== 'string') return { code: 'FAIL' };
  const { data } = await cloud.database().collection('orders').doc(orderId).get();
  if (!data || data.openid !== OPENID) return { code: 'FAIL' };
  const { result } = await cloud.callFunction({
    name: 'createOrder', data: { action: 'notify', orderNo: data.orderNo }
  });
  return result;
};
