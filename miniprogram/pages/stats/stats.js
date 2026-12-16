// pages/stats/stats.js 数据统计
const dbApi = require('../../utils/db.js');
const util = require('../../utils/util.js');

const { rangeChart } = require('../../utils/salesChart');

Page({
  data: {
    rangeTabs: [
      { key: 'week', label: '本周' },
      { key: 'month', label: '本月' },
      { key: '30d', label: '近30天' },
      { key: 'all', label: '全部' }
    ],
    rangeKey: 'month',
    totalAmountText: '0.00',
    totalOrders: 0,
    avgAmountText: '0.00',
    chart: null,
    rankList: []
  },

  onShow() {
    this.loadStats();
  },

  // 计算区间时间范围
  getRange(key) {
    const now = Date.now();
    if (key === 'week') {
      // 当前周一 00:00 到现在
      const d = new Date();
      const daysSinceMon = (d.getDay() + 6) % 7; // 0 表示今天是周一
      d.setDate(d.getDate() - daysSinceMon);
      d.setHours(0, 0, 0, 0);
      return { startTs: d.getTime(), endTs: now };
    }
    if (key === 'month') {
      return { startTs: util.monthStart(), endTs: now };
    }
    if (key === '30d') {
      const d = new Date();
      d.setDate(d.getDate() - 29);
      d.setHours(0, 0, 0, 0);
      return { startTs: d.getTime(), endTs: now };
    }
    return { startTs: 0, endTs: now }; // 全部
  },

  switchRange(e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.rangeKey) return;
    this.setData({ rangeKey: key });
    this.loadStats();
  },

  async loadStats() {
    const key = this.data.rangeKey;
    const request = this.request = {};
    this.setData({ loading: true, loadFailed: false });
    try {
      const { startTs, endTs } = this.getRange(key);
      const stat = await dbApi.statByRange(startTs, endTs);

      if (request !== this.request) return;
      // 概览
      const totalAmount = stat.totalAmount || 0;
      const totalOrders = stat.totalOrders || 0;
      const avg = totalOrders ? Math.round(totalAmount / totalOrders) : 0;

      const title = this.data.rangeTabs.find(tab => tab.key === key).label + '销售额';
      const chart = rangeChart(startTs, endTs, stat.byDay, title, key);

      // 商品销量排行
      const byProduct = stat.byProduct || {};
      let rankArr = Object.keys(byProduct).map(name => {
        const p = byProduct[name];
        const qty = Number(p.qty) || 0;
        return {
          name,
          category: p.category || '葡萄',
          qty,
          qtyText: (qty).toFixed(2).replace(/\.?0+$/, ''),
          amount: Number(p.amount) || 0,
          amountText: util.formatMoney(p.amount || 0),
          unit: '斤'
        };
      });
      rankArr.sort((a, b) => b.amount - a.amount);
      const topRank = rankArr.slice(0, 10);
      const rankMax = topRank.length ? topRank[0].amount : 0;
      topRank.forEach(r => {
        r.percent = rankMax > 0 ? Math.round(r.amount / rankMax * 100) : 0;
      });

      this.setData({
        totalAmountText: util.formatMoney(totalAmount),
        totalOrders,
        avgAmountText: util.formatMoney(avg),
        chart,
        rankList: topRank
      });
    } catch (e) {
      if (request !== this.request) return;
      this.setData({ loadFailed: true });
      console.error('加载统计失败', e);
      wx.showToast({ title: '加载失败', icon: 'none' });
    } finally {
      if (request === this.request) this.setData({ loading: false });
    }
  }
});
