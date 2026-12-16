const TTL = 10 * 60 * 1000;
function deadline(order) {
  return order.expiresAt ? new Date(order.expiresAt).getTime() : new Date(order.createTime).getTime() + TTL;
}

function pendingInfo(order) {
  if (order.status !== 'pending') return { expired: false, pendingLabel: '', pendingHint: '' };
  const overdue = deadline(order) <= Date.now();
  if (!overdue && !order.closing) return { expired: false, pendingLabel: '待付款', pendingHint: '' };
  const review = order.paymentAttempted !== false;
  return {
    expired: true,
    pendingLabel: review ? '待核实' : '待关闭',
    pendingHint: review
      ? (overdue ? '已过付款期限，支付状态待核实' : '取消申请处理中，支付状态待核实')
      : '已过付款期限，等待系统关闭订单'
  };
}

async function orderAction(orderId, action) {
  const { result } = await wx.cloud.callFunction({ name: 'createOrder', data: { orderId, action } });
  // 旧版只识别新建订单，补传 items 会重复下单并扣库存。
  if (result && result.code === 'FAIL' && result.msg === '商品不能为空') {
    console.warn('createOrder 未识别原订单操作，请核对云环境和部署版本', action);
    if (action === 'sync') return { status: 'pending', needsReview: true };
    throw new Error('订单服务暂不可用，请稍后重试');
  }
  if (!result || result.code !== 'OK') throw new Error((result && result.msg) || '订单处理失败');
  return result;
}

async function payOrder(orderId, initial) {
  const result = initial || await orderAction(orderId, 'retry');
  if (result.status === 'closed') throw new Error('订单已关闭');
  if (['paid', 'shipped', 'done'].includes(result.status)) return true;
  const p = result.payment;
  if (!p || !p.package || !p.paySign || !p.nonceStr || !p.timeStamp) {
    throw new Error(result.payError || '支付暂不可用');
  }
  try {
    await new Promise((resolve, reject) => wx.requestPayment({ ...p, success: resolve, fail: reject }));
  } catch (err) {
    if (/cancel/.test(err.errMsg || '')) throw new Error('已退出支付，可在期限内继续付款');
    throw new Error('支付未完成，请刷新订单确认');
  }
  // 支付窗口返回成功后，仍需微信服务端确认。
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise(resolve => setTimeout(resolve, 1200));
    try {
      const sync = await orderAction(orderId, 'sync');
      if (['paid', 'shipped', 'done'].includes(sync.status)) return true;
    } catch (err) { console.warn('查单待重试', err.message); }
  }
  throw new Error('支付结果确认中，请稍后刷新订单');
}

async function retry(page, id, refresh) {
  if (page.data.busy || !id) return;
  stop(page);
  page.setData({ busy: id });
  try {
    await payOrder(id);
    wx.navigateTo({ url: '/pages/shop/paySuccess/paySuccess' });
  } catch (err) {
    wx.showToast({ title: err.message || '支付暂不可用', icon: 'none', duration: 2400 });
    refresh();
  } finally {
    page.setData({ busy: '' });
  }
}

// 页面停留到截止时间时主动查单。离开小程序后由云端定时任务接管。
function watch(page, orders, refresh) {
  stop(page);
  const waiting = orders.filter(o => o.status === 'pending' && Number.isFinite(deadline(o)));
  if (!waiting.length || page._hidden) return;
  const due = [];
  let next = Infinity;
  for (const order of waiting) {
    if (pendingInfo(order).expired) due.push(order);
    else next = Math.min(next, deadline(order));
  }
  // 到期时先刷新按钮和状态，随后按服务器时间处理，避免网络失败后还显示可付款。
  if (!due.length) {
    page._expiryTimer = setTimeout(refresh, Math.max(100, next - Date.now() + 100));
    return;
  }
  // 旧单待核实时也要处理后面的到期单，每批最多并发五笔。
  const token = page._watchToken = {};
  const active = () => !page._hidden && page._watchToken === token;
  const sync = async order => {
    try {
      return await orderAction(order._id, 'sync');
    } catch (err) {
      console.warn('到期查单失败', err.message);
      return { status: 'pending' };
    }
  };
  page._expiryTimer = setTimeout(async () => {
    let changed = false;
    let retryNeeded = false;
    for (let i = 0; i < due.length && active(); i += 5) {
      const batch = await Promise.all(due.slice(i, i + 5).map(sync));
      if (batch.some(r => r.status !== 'pending')) changed = true;
      if (batch.some(r => !r.needsReview)) retryNeeded = true;
    }
    if (!active()) return;
    if (changed) return refresh();
    // 缺少验签配置时重复请求也无法核实，下次进页面或有新订单到期再检查。
    const delay = Math.min(retryNeeded ? 30000 : Infinity, next - Date.now() + 100);
    if (Number.isFinite(delay)) page._expiryTimer = setTimeout(refresh, Math.max(100, delay));
  }, 100);
}

function stop(page) {
  page._watchToken = null;
  clearTimeout(page._expiryTimer);
}
module.exports = { deadline, pendingInfo, orderAction, payOrder, retry, watch, stop };
