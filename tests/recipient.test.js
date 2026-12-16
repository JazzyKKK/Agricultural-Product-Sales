const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../miniprogram/pages/shop');
const app = { saveCart() {} };
global.getApp = () => app;
const definitions = {};
for (const name of ['recipient', 'checkout']) {
  global.Page = definition => { definitions[name] = definition; };
  require(path.join(root, name, name));
}
const customer = { customerName: '陈女士', phone: '13800000000', address: '测试路 1 号' };
const product = { _id: 'fruit', productId: 'fruit', price: 600, qty: 1 };
const flush = () => new Promise(resolve => setImmediate(resolve));
let cache, result, destination, submitted;
test.beforeEach(() => {
  cache = new Map();
  destination = '';
  submitted = null;
  result = { code: 'OK', orderId: 'order1', paymentAvailable: false };
  app.globalData = { openid: 'A', cart: [product] };
  app.loginReady = Promise.resolve();
  global.wx = {
    getStorageSync: key => cache.get(key),
    setStorageSync: (key, value) => cache.set(key, value),
    removeStorageSync: key => cache.delete(key),
    showToast() {}, showLoading() {}, hideLoading() {},
    showModal: opts => opts.success({ confirm: true }),
    redirectTo: opts => { destination = opts.url; },
    cloud: {
      database: () => ({ collection: () => ({ doc: () => ({ get: async () => ({ data: product }) }) }) }),
      callFunction: async opts => { submitted = opts.data; return { result }; }
    }
  };
});

function page(name, from = 'cart') {
  const def = definitions[name];
  const p = { ...def, data: { ...def.data }, setData(patch) { Object.assign(this.data, patch); } };
  p.onLoad({ from, productId: 'fruit', qty: '1' });
  return p;
}
function fill(p, fields) {
  for (const [field, value] of Object.entries(fields)) {
    p.onRecipientInput({ currentTarget: { dataset: { field } }, detail: { value } });
  }
}
function seed() {
  const editor = page('recipient');
  fill(editor, customer);
  editor.onSave();
}

test('我的首个菜单跳转到信息管理', () => {
  const menu = fs.readFileSync(path.join(root, 'profile/profile.wxml'), 'utf8');
  assert.match(menu, /class="card menu-card">\s*<navigator[^>]*url="\/pages\/shop\/recipient\/recipient">[\s\S]*?信息管理/);
});

test('购物车建单保存三项，立即购买自动填入并更新，备注只随订单提交', async () => {
  const cart = page('checkout');
  fill(cart, { ...customer, customerName: ' 陈女士 ' });
  cart.onRemarkInput({ detail: { value: '晚点送' } });
  cart.onSubmit();
  await flush();
  assert.equal(submitted.remark, '晚点送');
  assert.deepEqual([...cache.values()], [customer]);
  assert.deepEqual(app.globalData.cart, []);
  const buy = page('checkout', 'buynow');
  await flush();
  assert.deepEqual(buy.validatedRecipient(), customer);
  assert.equal(buy.data.remark, '');
  fill(buy, { address: '新地址' });
  buy.onSubmit();
  await flush();
  assert.deepEqual([...cache.values()], [{ ...customer, address: '新地址' }]);
  assert.equal(page('recipient').data.address, '新地址');
});

test('手动修改、取消清空、确认清空和不同账号隔离', () => {
  seed();
  app.globalData.openid = 'B';
  assert.equal(page('checkout').data.address, '');
  const editor = page('recipient');
  assert.equal(editor.data.hasSaved, false);
  fill(editor, { ...customer, phone: '13900000000' });
  editor.onSave();
  assert.equal(page('checkout').data.phone, '13900000000');
  const confirm = wx.showModal;
  wx.showModal = opts => opts.success({ confirm: false });
  editor.onClear();
  assert.equal(cache.size, 2);
  wx.showModal = confirm;
  editor.onClear();
  assert.equal(editor.data.hasSaved, false);
  assert.equal(page('checkout').data.phone, '');
  app.globalData.openid = 'A';
  assert.deepEqual(page('checkout').validatedRecipient(), customer);
});

test('校验失败、下单失败和缺少订单号均保留原资料', async () => {
  seed();
  const p = page('checkout');
  fill(p, { phone: '  ' });
  p.onSubmit();
  assert.equal(p.data.invalidField, 'phone');
  assert.equal(submitted, null);
  fill(p, { phone: '13900000000' });
  for (result of [{ code: 'FAIL' }, { code: 'OK' }]) {
    p.onSubmit();
    await flush();
    assert.equal(submitted.phone, '13900000000');
    assert.deepEqual([...cache.values()], [customer]);
    assert.equal(p.data.submitting, false);
  }
});

test('登录较慢时不覆盖已输入的内容，未取得身份时不读写公共缓存', async () => {
  seed();
  app.globalData.openid = '';
  let ready;
  app.loginReady = new Promise(resolve => { ready = resolve; });
  const p = page('checkout');
  fill(p, { customerName: '新收货人' });
  app.globalData.openid = 'A';
  ready();
  await flush();
  assert.equal(p.data.customerName, '新收货人');
  assert.equal(p.data.phone, '');
  app.globalData.openid = '';
  const editor = page('recipient');
  await flush();
  assert.equal(editor.data.recipientReady, true);
  assert.equal(editor.data.canSave, false);
  assert.equal(editor.data.address, '');
  fill(editor, customer);
  editor.onSave();
  assert.equal(cache.size, 1);
});

test('缓存写入失败不阻止已创建订单跳转', async () => {
  wx.setStorageSync = () => { throw new Error('storage full'); };
  const p = page('checkout');
  fill(p, customer);
  p.onSubmit();
  await flush();
  assert.match(destination, /orderDetail\?id=order1$/);
});
