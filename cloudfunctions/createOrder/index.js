const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const pay = require('./wxpay');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;
const TTL = 10 * 60 * 1000;
const orders = () => db.collection('orders');
const pending = o => o.status === 'pending' && o.payStatus === 'unpaid';
const missingConfig = '支付配置未完成，暂时无法核实订单';
const deadline = o => o.expiresAt ? new Date(o.expiresAt).getTime() : new Date(o.createTime).getTime() + TTL;
const fail = msg => ({ code: 'FAIL', msg });
const state = status => ({ code: 'OK', status });

async function create(input, openid, config) {
  const qtyById = new Map();
  if (!Array.isArray(input.items) || !input.items.length) return fail('商品不能为空');
  for (const it of input.items) {
    const qty = Number(it.qty);
    if (!it.productId || typeof it.productId !== 'string' || !Number.isSafeInteger(qty) || qty <= 0) return fail('商品数量无效');
    qtyById.set(it.productId, (qtyById.get(it.productId) || 0) + qty);
  }
  const orderId = crypto.randomBytes(16).toString('hex');
  const orderNo = 'SO' + Date.now() + crypto.randomBytes(6).toString('hex');
  // 核价、预扣库存和写入订单一起提交；事务重试时不向微信重复下单。
  const amount = await db.runTransaction(async tx => {
    const items = [];
    let totalAmount = 0;
    for (const [productId, qty] of qtyById) {
      const { data: p } = await tx.collection('products').doc(productId).get();
      if (!p || p.onSale === false) throw new Error('商品已下架');
      if (!Number.isFinite(p.stock) || p.stock < qty) throw new Error(p.name + ' 库存不足');
      const amount = Math.round(p.price * qty);
      totalAmount += amount;
      items.push({ productId, qty, amount, name: p.name, category: p.category || '',
        spec: p.spec || '', image: p.image || '', price: p.price });
    }
    if (!Number.isSafeInteger(totalAmount) || totalAmount <= 0) throw new Error('订单金额异常');
    for (const it of items) {
      await tx.collection('products').doc(it.productId).update({ data: { stock: _.inc(-it.qty) } });
    }
    const createTime = new Date();
    const clean = key => String(input[key] || '').trim();
    await tx.collection('orders').doc(orderId).set({ data: {
      orderNo, openid, items, totalAmount, createTime, expiresAt: new Date(createTime.getTime() + TTL),
      customerName: clean('customerName'), phone: clean('phone'), address: clean('address'), remark: clean('remark'),
      payStatus: 'unpaid', status: 'pending', payMethod: 'wxpay', paymentAttempted: false
    } });
    return totalAmount;
  });
  const result = { code: 'OK', orderId, orderNo, totalAmount: amount, status: 'pending' };
  // 未接入支付时，建单后直接进入订单详情，保留取消和超时关闭能力。
  if (!config) return { ...result, paymentAvailable: false };
  try {
    const { data: order } = await orders().doc(orderId).get();
    result.payment = await issue(order, config);
  } catch (err) {
    console.error('预支付失败', err.message);
    result.payError = '暂时无法发起微信支付，请在订单中重试';
  }
  return result;
}

async function issue(order, config) {
  if (!config) throw new Error('支付配置未完成');
  // 领用短期锁，避免关单与首次向微信提交支付单并发。
  await db.runTransaction(async tx => {
    const ref = tx.collection('orders').doc(order._id);
    const { data: current } = await ref.get();
    if (!pending(current) || current.closing || new Date(current.issuingUntil).getTime() > Date.now())
      throw new Error('订单处理中，请稍后重试');
    await ref.update({ data: { paymentAttempted: true, issuingUntil: new Date(Date.now() + 20000) } });
  });
  try {
    if (!(Date.now() < deadline(order))) throw new Error('订单已超时');
    return await pay.prepare(config, order);
  } finally {
    await orders().doc(order._id).update({ data: { issuingUntil: _.remove() } });
  }
}

// 商品可能已被老板删除：回补库存时跳过缺失的商品，避免整笔关单事务回退。
async function restoreStock(tx, items) {
  for (const it of items || []) {
    let product = null;
    try {
      const res = await tx.collection('products').doc(it.productId).get();
      product = res && res.data;
    } catch (err) {
      product = null;
    }
    if (!product) continue;
    await tx.collection('products').doc(it.productId).update({ data: { stock: _.inc(it.qty) } });
  }
}

// 所有状态变更都再次读取当前订单，重复通知和定时任务不会重复入账或回补库存。
async function finish(order, transaction, reason, extra) {
  let status;
  await db.runTransaction(async tx => {
    const ref = tx.collection('orders').doc(order._id);
    const { data: current } = await ref.get();
    status = current.status;
    if (!pending(current)) return;
    if (transaction) {
      status = 'paid';
      await ref.update({ data: { status, payStatus: 'paid', transactionId: transaction.transaction_id,
        payTime: transaction.success_time ? new Date(transaction.success_time) : new Date(), closing: false } });
      return;
    }
    // 未向微信下单时直接在本事务关单。若期间另一个请求已发起支付，必须先查单。
    if (order.paymentAttempted === false) {
      if (current.paymentAttempted !== false || new Date(current.issuingUntil).getTime() > Date.now())
        throw new Error('订单处理中，请稍后重试');
    } else if (!current.closing && !(extra && extra.paymentReview)) throw new Error('订单尚未锁定');
    await restoreStock(tx, current.items);
    status = 'closed';
    await ref.update({ data: { status, closeReason: reason, closeTime: new Date(), closing: false, ...(extra || {}) } });
  });
  return state(status);
}

async function settle(order, action, config) {
  if (!pending(order)) return state(order.status);
  const expired = Date.now() >= deadline(order);
  const closing = expired || action === 'cancel' || order.closing;
  if (closing && order.paymentAttempted === false) {
    return finish(order, null, expired ? 'timeout' : 'cancel');
  }
  // 旧版订单没有 paymentAttempted，不能据此认定从未发起过微信支付。
  if (order.paymentAttempted !== false && !config) {
    // 配置不可用时无法核实微信侧结果：先记录取消申请，由定时任务在核实后关单并回补库存，
    // 避免订单与库存被永久占用，同时不冒险直接关掉可能已付款的订单。
    if (action === 'cancel') {
      if (order.cancelRequested) return finish(order, null, 'cancel', { paymentReview: 'unverified' });
      await orders().doc(order._id).update({ data: { cancelRequested: true } });
      return fail('已记录取消申请，系统将核实支付结果后关闭订单（支付配置未完成）');
    }
    return action === 'sync' ? { ...state('pending'), needsReview: true } : fail(missingConfig);
  }
  if (closing && !order.closing) {
    await db.runTransaction(async tx => {
      const ref = tx.collection('orders').doc(order._id);
      const { data: current } = await ref.get();
      if (!pending(current) || new Date(current.issuingUntil).getTime() > Date.now()) throw new Error('订单处理中，请稍后重试');
      await ref.update({ data: { closing: true } });
      order = current;
    });
  }
  const payment = order.paymentAttempted === false ? null : await pay.query(config, order);
  if (payment && payment.trade_state === 'SUCCESS') return finish(order, payment);
  if (payment && !['NOTPAY', 'CLOSED'].includes(payment.trade_state)) return fail('支付状态确认中，请稍后刷新');
  if (closing) {
    if (payment && payment.trade_state === 'NOTPAY') await pay.close(config, order);
    return finish(order, null, expired ? 'timeout' : 'cancel');
  }
  if (payment && payment.trade_state === 'CLOSED') return await settle(order, 'cancel', config);
  if (action !== 'retry') return state('pending');
  if (!config) return fail('微信支付暂未开通，可取消订单');
  return { ...state('pending'), orderId: order._id, payment: await issue(order, config) };
}

async function sweep(config) {
  const cutoff = new Date(Date.now() - TTL);
  const { data } = await orders().where({ status: 'pending', payStatus: 'unpaid',
    createTime: _.lte(cutoff) }).orderBy('createTime', 'asc').limit(50).get();
  // 缺少支付配置时不能核实微信侧结果：只处理从未发起支付的订单，以及顾客已申请取消的订单。
  const targets = data.filter(o => config ? true : (o.paymentAttempted === false || o.cancelRequested === true));
  let processed = 0;
  for (let i = 0; i < targets.length; i += 5) {
    await Promise.all(targets.slice(i, i + 5).map(async order => {
      try {
        const action = !config && order.paymentAttempted !== false ? 'cancel' : 'sync';
        const result = await settle(order, action, config);
        if (result.code === 'OK') processed++;
        else console.warn('待重试', order._id, result.msg);
      } catch (err) { console.error('关单待重试', order._id, err.message); }
    }));
  }
  return { processed };
}

// wx-server-sdk 2.6.3 从进程环境读取身份，复用实例时可能残留之前的客户端信息。
// 定时任务优先核对本次 SCF 调用的上下文，不能用 event 里的同名字段替代。
function isExpiryTimer(event, context, source, openid) {
  if (event.Type !== 'Timer' || event.TriggerName !== 'expireOrders' ||
      event.userInfo || event.action || event.items) return false;
  if (source === 'wx_trigger' || source === 'timer') return true;
  if (!source && !openid) return true;
  if (!context || !context.request_id || !Number.isFinite(Date.parse(event.Time))) return false;
  let env;
  try {
    if (context.environment) {
      env = typeof context.environment === 'string' ? JSON.parse(context.environment) : context.environment;
    } else if (typeof context.environ === 'string') {
      env = Object.fromEntries(context.environ.split(';').filter(pair => pair.includes('='))
        .map(pair => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
    }
  } catch (_) { return false; }
  if (!env || typeof env !== 'object' || env.WX_OPENID || env.TCB_UUID || env.TCB_SESSIONTOKEN) return false;
  return !env.TCB_SOURCE || ['wx_trigger', 'timer'].includes(env.TCB_SOURCE);
}

exports.main = async (event = {}, context) => {
  const { OPENID: openid, SOURCE: source } = cloud.getWXContext();
  const config = pay.loadConfig();
  try {
    if (isExpiryTimer(event, context, source, openid)) return await sweep(config);
    if (event.Type === 'Timer' || event.TriggerName) {
      console.warn('未识别的定时请求', {
        runtime: !!(context && context.request_id), env: !!(context && context.environment),
        legacy: !!(context && context.environ), time: !!event.Time, client: !!event.userInfo
      });
      return fail('请求无效');
    }
    const { action, orderId } = event;
    if (!action && openid) return await create(event, openid, config);
    // 旧版回调只触发查单，支付结果始终来自微信服务端。
    if (action === 'notifyV3' || action === 'notify') {
      if (openid && action === 'notifyV3') return fail('通知来源无效');
      const orderNo = action === 'notifyV3' ? pay.notification(config, event.headers, event.body) : event.orderNo;
      if (!orderNo || typeof orderNo !== 'string') return fail('缺少订单号');
      const { data } = await orders().where({ orderNo }).limit(1).get();
      if (!data.length || (openid && data[0].openid !== openid)) return fail('订单不存在');
      const result = await settle(data[0], 'sync', config);
      return result.code === 'OK' && ['paid', 'shipped', 'done'].includes(result.status) ? { code: 'OK' } : fail('支付未确认');
    }
    if (!openid || typeof orderId !== 'string' || !orderId || !['cancel','retry','sync'].includes(action)) return fail('请求无效');
    const { data: order } = await orders().doc(orderId).get();
    if (!order || order.openid !== openid) return fail('无权操作此订单');
    return await settle(order, action, config);
  } catch (err) {
    console.error('订单处理失败', err.message);
    return fail(/库存不足|已下架|订单处理中/.test(err.message) ? err.message : '订单处理失败，请稍后重试');
  }
};
