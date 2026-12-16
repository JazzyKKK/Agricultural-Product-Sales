// 在项目根目录执行 node --test tests/*.test.js，无需访问云端。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../miniprogram');
const app = { globalData: { cart: [] }, saveCart() {} };
global.getApp = () => app;
global.wx = { showToast() {}, showModal({ success }) { success({ confirm: true }); } };
const api = require('../miniprogram/utils/db');
const { rangeChart } = require('../miniprogram/utils/salesChart');
const { cartMethods } = require('../miniprogram/utils/cart');

function page(name) {
  let obj;
  global.Page = p => { obj = p; };
  require(path.join(root, name));
  obj.setData = patch => Object.assign(obj.data, patch);
  return obj;
}
test('所有注册页面文件和跳转目标均存在，旧页面无入口', () => {
  const { pages } = require('../miniprogram/app.json');
  for (const name of pages) {
    for (const ext of ['js','wxml','wxss','json']) assert.ok(fs.existsSync(path.join(root, name + '.' + ext)), name);
    const src = fs.readFileSync(path.join(root, name + '.js'), 'utf8');
    for (const [, url] of src.matchAll(/url:\s*['"` ]+\/(pages\/[a-zA-Z/]+)/g)) assert.ok(pages.includes(url), url);
    assert.doesNotMatch(src, /pages\/(saleList|shop\/cart)\//);
  }
  assert.ok(!pages.some(p => /saleList|shop\/cart/.test(p)));
});
test('导航栏显示时选中当前页', () => {
  ['home','orders','profile'].forEach((name, idx) => {
    const p = page('pages/shop/' + name + '/' + name);
    let selected;
    p.getTabBar = () => ({ setData(data) { selected = data.selected; } });
    p.loadProducts = p.loadOrders = p.refreshUser = () => {};
    p.onShow();
    assert.equal(selected, idx);
  });
});
test('商家我的按图示排列，关于包含顾客和商家功能', () => {
  const src = fs.readFileSync(path.join(root, 'pages/mine/mine.wxml'), 'utf8');
  const labels = [...src.matchAll(/class="(?:card-title|entry-name)">([^<]+)/g)].map(m => m[1]);
  assert.deepEqual(labels, ['云环境', '老板身份', '关于', '切换到顾客商城']);
  assert.match(src, /class="about-text">\s*本小程序.*农产品.*顾客.*商家.*线下销售/);
});
test('购物车加减、库存上限、结算入口、清空', () => {
  const p = { ...cartMethods, data: { products: [{ _id: 'a', price: 699, stock: 2 }] }, setData(x) { Object.assign(this.data,x); } };
  const e = { currentTarget: { dataset: { id: 'a' } } };
  p.addOne(e); p.addOne(e); p.addOne(e); p.toggleCart();
  assert.equal(p.data.cartTotal, '13.98');
  assert.equal(p.data.cartOpen, true);
  p.minusOne(e);
  assert.equal(p.data.cartCount, 1);
  let url;
  wx.navigateTo = v => { url = v.url; };
  p.checkoutCart();
  assert.equal(url, '/pages/shop/checkout/checkout?from=cart');
  p.clearCart();
  assert.equal(p.data.cartCount, 0);
  assert.equal(p.data.cartOpen, false);
});
test('线上线下混排翻页无重复，线下标签不会展示发货操作', async () => {
  const p = page('pages/shopOrder/shopOrder');
  const rows = Array.from({ length: 32 }, (_, i) => ({ _id: String(i), items: [], status: 'paid',
    createTime: new Date(100000 - 2000*i), saleDate: new Date(99000 - 2000*i) }));
  api.listAllOrders = async ({ offset }) => rows.slice(offset, offset+20);
  api.listSales = async ({ offset }) => rows.slice(offset, offset+20);
  await p.refresh();
  while (p.data.hasMore) await p.loadPage(false);
  assert.equal(p.data.list.length, 64);
  assert.equal(new Set(p.data.list.map(o => o.rowKey)).size,64);
  assert.ok(p.data.list.every((o,i) => o.timestamp === 100000 - 1000*i));
  p.data.channel = 'offline';
  await p.refresh();
  assert.ok(p.data.list.every(o => o.status === 'offline'));
  p.data.channel = 'online';
  await p.refresh();
  assert.ok(p.data.list.every(o => o.status === 'paid'));
});
test('统计合并两个集合，翻页超过20条，排除未付和关闭订单', async () => {
  const date = new Date(2026, 11, 15);
  const rows = { sales: Array.from({ length: 23 }, () => ({ saleDate: date, totalAmount: 100 })),
    orders: ['paid','done','shipped','pending','closed'].map(status => ({ status, createTime: date, totalAmount: 200 })) };
  wx.cloud = { database: () => ({
    command: { gte: () => ({ and() {} }), lte() {}, in: x => x },
    collection: c => ({
      where(cond) { this.rows = rows[c].filter(o => !cond.status || cond.status.includes(o.status)); return this; },
      orderBy() { return this; }, field() { return this; }, limit(n) { this.n = n; return this; },
      skip(i) { this.i = i; return this; }, get() { return { data: this.rows.slice(this.i,this.i+this.n) }; }
    })
  }) };
  const result = await api.statByRange(0, date.getTime());
  assert.equal(result.totalOrders,26);
  assert.equal(result.totalAmount,2900);
  assert.equal(result.byDay['2026-12-15'],2900);
});
test('本周、本月、近30天、全部按所选区间绘图，跨年不合并', async () => {
  const p = page('pages/stats/stats');
  const now = new Date();
  api.statByRange = async () => ({ byDay:{}, totalOrders:0 });
  for (const [key, count] of [['week',(now.getDay()+6)%7+1],['month',now.getDate()],['30d',6],['all',1]]) {
    p.data.rangeKey = key;
    await p.loadStats();
    assert.equal(p.data.chart.bars.length,count);
    assert.equal(p.data.chart.title, p.data.rangeTabs.find(t => t.key === key).label+'销售额');
    if (key === '30d') {
      assert.equal(p.data.chart.scroll, false);
      assert.ok(p.data.chart.bars.every(bar => bar.displayText === '0' && bar.height === 0));
    }
  }
  const chart = rangeChart(0,new Date(2026,11,15).getTime(),{'2025-12-15':500,'2026-12-15':600},'全部销售额');
  assert.equal(chart.bars.length,13);
  assert.equal(chart.bars[0].value,'5');
  assert.equal(chart.bars[12].value,'6');
  assert.equal(chart.bars[1].value,'0');
});
test('近30天每5天合计，跨年不拆组，6根柱一屏展示金额', () => {
  const start = new Date(2026, 11, 19).getTime();
  const end = new Date(2027, 0, 17, 15).getTime();
  const byDay = {
    '2026-12-18': 9999, '2026-12-19': 1, '2026-12-23': 99, '2026-12-24': 250,
    '2026-12-31': 5980, '2027-01-01': 5981, '2027-01-17': 1999, '2027-01-18': 9999
  };
  const chart = rangeChart(start, end, byDay, '近30天销售额', '30d');
  assert.equal(chart.scroll, false);
  assert.equal(chart.width, '100%');
  assert.deepEqual(chart.bars.map(bar => bar.date), [
    '12/19\n~12/23', '12/24\n~12/28', '12/29\n~01/02',
    '01/03\n~01/07', '01/08\n~01/12', '01/13\n~01/17'
  ]);
  assert.deepEqual(chart.bars.map(bar => bar.displayText), ['1', '2.5', '119.61', '0', '0', '19.99']);
  assert.equal(chart.bars[3].height, 0);
  assert.equal(chart.bars.reduce((sum, bar) => sum + Math.round(Number(bar.value) * 100), 0), 14310);
  assert.equal(rangeChart(start, end, byDay, '本月销售额', 'month').scroll, true);
});
