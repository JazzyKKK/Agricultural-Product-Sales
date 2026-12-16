const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { orderAction, payOrder, retry } = require('../miniprogram/utils/payment');

function setup() {
  const store = { products: { fruit: { name: '葡萄', price: 699, stock: 10 } }, orders: {} };
  const ctx = { OPENID: 'user' };
  const db = {
    command: { inc: inc => ({ inc }), remove: () => undefined, lte: lte => ({ lte }) },
    async runTransaction(fn) { return fn(db); },
    collection(name) {
      return {
        doc(id) {
          return {
            get: () => ({ data: structuredClone(store[name][id]) }),
            set({ data }) { store[name][id] = { ...data, _id: id }; },
            update({ data }) {
              const row = store[name][id];
              for (const [k, v] of Object.entries(data)) {
                row[k] = v && v.inc ? row[k] + v.inc : v;
              }
            }
          };
        },
        where(filters) {
          this.rows = Object.values(store[name]).filter(row => Object.entries(filters)
            .every(([k, v]) => v.lte ? row[k] <= v.lte : row[k] === v));
          return this;
        },
        orderBy() { return this; }, limit(n) { this.rows = this.rows.slice(0,n); return this; },
        get() { return { data: structuredClone(this.rows) }; }
      };
    }
  };
  const cloud = { init() {}, database: () => db, getWXContext: () => ctx };
  const pay = {
    calls: [], closed: 0, loadConfig: () => ({}), query: async () => ({ trade_state: 'NOTPAY' }),
    prepare: async (config, o) => {
      pay.calls.push(o.orderNo);
      return { timeStamp: '1', package: 'prepay_id=abc', nonceStr: 'n', paySign: 's' };
    },
    close: async () => { pay.closed++; }
  };
  const exports = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../cloudfunctions/createOrder/index.js'), 'utf8'), {
    exports, Date, console: { error() {}, warn() {} },
    require: name => name === 'wx-server-sdk' ? cloud : name === './wxpay' ? pay : require(name)
  });
  const main = exports.main;
  const create = async () => {
    const result = await main({ items: [{ productId: 'fruit', qty: 2 }] });
    assert.equal(result.code,'OK');
    return store.orders[result.orderId];
  };
  const tick = async () => {
    ctx.OPENID = '';
    try { return await main({ Type: 'Timer', TriggerName: 'expireOrders' }); }
    finally { ctx.OPENID = 'user'; }
  };
  return { main, ctx, create, store, pay, tick, db };
}

function expire(o) {
  o.createTime = new Date(Date.now() - 600000);
  o.expiresAt = new Date(o.createTime.getTime() + 600000);
}

test('定时来源可携带 OPENID，顾客伪造定时参数不能批量关单', async () => {
  const { main, create, store, pay, ctx } = setup();
  pay.loadConfig = () => null;
  const order = await create();
  expire(order);
  const event = { Type: 'Timer', TriggerName: 'expireOrders', SOURCE: 'wx_trigger' };
  for (const source of ['wx_client', 'wx_devtools', 'wx_client,scf', '']) {
    ctx.SOURCE = source;
    assert.equal((await main(event)).code, 'FAIL');
    assert.equal(order.status, 'pending');
  }
  ctx.SOURCE = 'wx_trigger';
  assert.equal((await main({ TriggerName: 'other' })).code, 'FAIL');
  assert.equal((await main(event)).processed, 1);
  assert.equal(order.closeReason, 'timeout');
  assert.equal((await main(event)).processed, 0);
  assert.equal(store.products.fruit.stock, 10);
});

test('实例复用后按本次 SCF 上下文区分定时任务和客户端', async () => {
  const { main, create, pay, ctx } = setup();
  pay.loadConfig = () => null;
  const order = await create();
  expire(order);
  ctx.SOURCE = 'wx_devtools';
  const event = { Type: 'Timer', TriggerName: 'expireOrders', Time: new Date().toISOString(), Message: '' };
  const runtime = { request_id: 'run', environment: '{}' };
  for (const environment of ['{"TCB_SOURCE":"wx_client"}', '{"WX_OPENID":"user"}', 'bad']) {
    assert.equal((await main(event, { ...runtime, environment })).code, 'FAIL');
  }
  assert.equal((await main({ ...event, userInfo: { openId: 'user' } }, runtime)).code, 'FAIL');
  assert.equal((await main(event, { request_id: 'run', environ: 'TCB_SOURCE=wx_client;WX_OPENID=user' })).code, 'FAIL');
  assert.equal(order.status, 'pending');
  assert.equal((await main(event, runtime)).processed, 1);
  assert.equal(order.closeReason, 'timeout');
});

test('无支付接口时正常建单、本人取消和超时关闭，库存只回补一次', async () => {
  const { main, store, ctx, pay, tick } = setup();
  pay.loadConfig = () => null;
  let calls = 0;
  pay.prepare = pay.query = pay.close = async () => { calls++; };
  const input = { items: [{ productId: 'fruit', qty: 2 }] };
  const result = await main(input);
  const order = store.orders[result.orderId];
  assert.equal(result.totalAmount, 1398);
  assert.equal(result.paymentAvailable, false);
  assert.equal(order.paymentAttempted, false);
  assert.equal(order.expiresAt - order.createTime, 600000);
  const cancel = { action: 'cancel', orderId: order._id };
  ctx.OPENID = 'other';
  assert.equal((await main(cancel)).code, 'FAIL');
  ctx.OPENID = 'user';
  assert.equal((await main({ ...cancel, action: 'retry' })).code, 'FAIL');
  assert.equal(store.products.fruit.stock, 8);
  assert.equal((await main(cancel)).status, 'closed');
  assert.equal(order.closeReason, 'cancel');
  assert.equal((await main(cancel)).status, 'closed');
  assert.equal(store.products.fruit.stock, 10);
  const next = store.orders[(await main(input)).orderId];
  assert.equal((await tick()).processed, 0);
  expire(next);
  assert.equal((await tick()).processed, 1);
  assert.equal(next.closeReason, 'timeout');
  assert.equal((await main({ action: 'sync', orderId: next._id })).status, 'closed');
  assert.equal((await tick()).processed, 0);
  assert.equal(store.products.fruit.stock, 10);
  assert.equal(calls, 0);
});

test('取消时再次核实支付标记，保护并发发起支付和已付款订单', async () => {
  const { main, store, pay, db, create } = setup();
  pay.loadConfig = () => null;
  const order = await create();
  const cancel = { action: 'cancel', orderId: order._id };
  const run = db.runTransaction;
  db.runTransaction = async fn => {
    order.paymentAttempted = true;
    return run(fn);
  };
  assert.equal((await main(cancel)).code, 'FAIL');
  assert.equal(order.status, 'pending');
  Object.assign(order, { status: 'paid', payStatus: 'paid' });
  assert.equal((await main(cancel)).status, 'paid');
  assert.equal(store.products.fruit.stock, 8);
});

test('顾客订单页在无支付配置时区分已关闭、待核实和未到期订单', { timeout: 3000 }, async t => {
  const { main, create, store, pay } = setup();
  pay.loadConfig = () => null;
  const legacy = await create();
  expire(legacy);
  delete legacy.paymentAttempted;
  delete legacy.expiresAt;
  const timed = await create();
  expire(timed);
  const live = await create();
  const previous = global.wx;
  global.wx = { cloud: { callFunction: async ({ data }) => ({ result: await main(data) }) } };
  t.after(() => { global.wx = previous; });
  const api = {
    getOrder: async id => structuredClone(store.orders[id]),
    listMyOrders: async (openid, status) => Object.values(store.orders)
      .filter(o => o.openid === openid && (!status || o.status === status)).map(o => structuredClone(o))
  };
  const payment = require('../miniprogram/utils/payment');
  function page(name) {
    let p;
    const source = require.resolve('../miniprogram/pages/shop/' + name + '/' + name + '.js');
    vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
      Page(obj) { p = obj; }, Date, wx: global.wx, console,
      getApp: () => ({ globalData: { openid: 'user' } }),
      require: id => id.endsWith('db.js') ? api : id.endsWith('payment') ? payment : require('../miniprogram/utils/util')
    });
    p.setData = patch => Object.assign(p.data, patch);
    t.after(() => payment.stop(p));
    return p;
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const detail = page('orderDetail');
  detail.onLoad({ id: legacy._id });
  detail.onShow();
  await flush();
  assert.equal(detail.data.statusLabel, '待核实');
  detail.onHide();
  const list = page('orders');
  list.data.activeKey = 'pending';
  list.onShow();
  await flush();
  assert.deepEqual(list.data.orders.map(o => o._id), [live._id]);
  const timer = list._expiryTimer;
  const finished = new Promise(resolve => {
    const original = list.loadOrders.bind(list);
    list.loadOrders = () => { original(); resolve(); };
  });
  assert.ok(timer);
  await finished;
  await flush();
  assert.equal(timed.status, 'closed');
  assert.equal(timed.closeReason, 'timeout');
  assert.equal(legacy.status, 'pending');
  assert.equal(store.products.fruit.stock, 6);
  list.data.activeKey = '';
  list.loadOrders();
  await flush();
  assert.equal(list.data.orders.length, 3);
  const closed = list.data.orders.find(o => o._id === timed._id);
  assert.equal(list.data.statusMap[closed.status].label, '已关闭');
  assert.equal(list.data.orders.find(o => o._id === legacy._id).pendingLabel, '待核实');
  list.onHide();
  // 从结算页进入新单，模拟顾客在详情确认取消。
  const result = await main({ items: [{ productId: 'fruit', qty: 1 }] });
  const checkout = page('checkout');
  checkout.data.from = 'detail';
  let destination = '';
  const messages = [];
  Object.assign(global.wx, {
    redirectTo({ url }) { destination = url; },
    showModal({ success }) { success({ confirm: true }); },
    showToast({ title }) { messages.push(title); },
    showLoading() {}, hideLoading() {}
  });
  await checkout.handlePayResult(result);
  assert.equal(destination, '/pages/shop/orderDetail/orderDetail?id=' + result.orderId);
  assert.deepEqual(messages, []);
  detail.onLoad({ id: result.orderId });
  detail.onShow();
  await flush();
  assert.equal(detail.data.order.expired, false);
  detail.onCancel();
  await flush();
  assert.deepEqual(messages, ['已取消']);
  assert.equal(detail.data.statusLabel, '已关闭');
  assert.equal(store.products.fruit.stock, 6);
});

test('旧订单缺少支付配置时取消不锁单，恢复后用原单续付、退出再取消', async t => {
  const { main, pay, store } = setup();
  // 旧版订单没有 expiresAt 和 paymentAttempted，库存已在下单时预扣。
  const order = store.orders.legacy = {
    _id: 'legacy', orderNo: 'SO202612151139054491', openid: 'user',
    status: 'pending', payStatus: 'unpaid', createTime: new Date(),
    items: [{ productId: 'fruit', qty: 1 }], totalAmount: 699
  };
  store.products.fruit.stock = 9;
  const previous = global.wx;
  t.after(() => { global.wx = previous; });
  global.wx = {
    cloud: { callFunction: async ({ name, data }) => {
      assert.equal(name, 'createOrder');
      assert.deepEqual(Object.keys(data).sort(), ['action', 'orderId']);
      return { result: await main(data) };
    } },
    requestPayment(p) { p.fail({ errMsg: 'requestPayment:fail cancel' }); }
  };
  pay.loadConfig = () => null;
  await assert.rejects(orderAction(order._id, 'cancel'), /支付配置未完成/);
  assert.ok(!order.closing);
  assert.equal(order.status, 'pending');
  assert.equal(store.products.fruit.stock, 9);
  pay.loadConfig = () => ({});
  await assert.rejects(payOrder(order._id), /已退出支付/);
  assert.deepEqual(pay.calls, [order.orderNo]);
  assert.equal(Object.keys(store.orders).length, 1);
  assert.equal(store.products.fruit.stock, 9);
  assert.equal((await orderAction(order._id, 'cancel')).status, 'closed');
  assert.equal((await orderAction(order._id, 'cancel')).status, 'closed');
  assert.equal(pay.closed, 1);
  assert.equal(store.products.fruit.stock, 10);
});

test('旧云函数不支持原单操作时不误报商品为空，也不重发下单请求', async t => {
  const previous = global.wx;
  t.after(() => { global.wx = previous; });
  const calls = [];
  global.wx = { cloud: { callFunction: async ({ data }) => {
    calls.push(data);
    return { result: { code: 'FAIL', msg: '商品不能为空' } };
  } } };
  for (const action of ['retry', 'cancel']) {
    await assert.rejects(orderAction('legacy', action), /订单服务暂不可用/);
  }
  assert.deepEqual(await orderAction('legacy', 'sync'), { status: 'pending', needsReview: true });
  assert.deepEqual(calls, ['retry', 'cancel', 'sync'].map(action => ({ orderId: 'legacy', action })));
});
test('原单续付不新增订单、不再扣库存、禁止他人付款', async () => {
  const { main, create, pay, store, ctx, tick } = setup();
  const o = await create();
  assert.equal(o.expiresAt - o.createTime, 600000);
  assert.equal((await tick()).processed,0);
  const retry = { action:'retry', orderId:o._id };
  assert.ok((await main(retry)).payment);
  assert.deepEqual(pay.calls,[o.orderNo, o.orderNo]);
  assert.equal(Object.keys(store.orders).length,1);
  assert.equal(store.products.fruit.stock,8);
  ctx.OPENID = 'other';
  assert.equal((await main(retry)).code,'FAIL');
});
test('到期关单并回补一次，重复执行或续付都不改变库存', async () => {
  const { main, create, pay, store, tick } = setup();
  const o = await create();
  expire(o);
  assert.equal((await tick()).processed,1);
  assert.equal(o.closeReason,'timeout');
  assert.equal((await main({action:'retry',orderId:o._id})).status,'closed');
  assert.equal((await tick()).processed,0);
  assert.equal(pay.closed,1);
  assert.equal(store.products.fruit.stock,10);
});
test('已支付但通知延迟，超时查单纠正状态，不关单、不退库存', async () => {
  const { create, pay, store, tick, main } = setup();
  const o = await create();
  expire(o);
  delete o.expiresAt;
  pay.query = async () => ({ trade_state:'SUCCESS',transaction_id:'t1' });
  await tick();
  assert.equal(o.status,'paid');
  assert.equal((await main({action:'cancel',orderId:o._id})).status,'paid');
  assert.equal(pay.closed,0);
  assert.equal(store.products.fruit.stock,8);
});
test('查单失败和关单失败均不释放库存，恢复后可重试', async () => {
  const { create, pay, store, tick } = setup();
  const o = await create();
  expire(o);
  const original = pay.query;
  pay.query = async () => { throw Error('network'); };
  await tick();
  assert.equal(o.status,'pending');
  pay.query = original;
  pay.close = async () => { throw Error('network'); };
  await tick();
  assert.equal(store.products.fruit.stock,8);
  pay.query = async () => ({ trade_state: 'CLOSED' });
  await tick();
  assert.equal(store.products.fruit.stock,10);
});
test('顾客手动取消禁止续付，无支付配置的本地订单也能超时关闭', async () => {
  const { main, create, pay, store, tick } = setup();
  const o = await create();
  assert.equal((await main({action:'cancel',orderId:o._id})).status,'closed');
  assert.equal(o.closeReason,'cancel');
  assert.equal((await main({action:'retry',orderId:o._id})).status,'closed');
  pay.loadConfig = () => null;
  const other = await create();
  expire(other);
  await tick();
  assert.equal(other.status,'closed');
  assert.equal(store.products.fruit.stock,10);
});
test('重复点击只调起一次，主动退出后可再次付款，服务端查单成功再跳转', async () => {
  const { main, create, pay } = setup();
  const o = await create();
  let calls = 0;
  let success = false;
  global.wx = {
    cloud: { callFunction: async ({ data }) => ({ result: await main(data) }) },
    requestPayment(p) {
      calls++;
      if (calls === 1) p.fail({ errMsg:'requestPayment:fail cancel' });
      else {
        pay.query = async () => ({ trade_state:'SUCCESS', transaction_id:'t1' });
        p.success();
      }
    },
    navigateTo: () => { success = true; }, showToast() {}
  };
  const page = { data: {}, setData(patch) { Object.assign(this.data,patch); } };
  await Promise.all([retry(page, o._id, () => {}),retry(page, o._id, () => {})]);
  assert.equal(calls,1);
  assert.equal(success,false);
  assert.equal(o.status,'pending');
  assert.equal(await payOrder(o._id),true);
  assert.equal(calls,2);
  assert.equal(o.status,'paid');
});
