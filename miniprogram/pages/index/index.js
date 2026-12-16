// pages/index/index.js 工作台首页
const dbApi = require('../../utils/db.js');
const util = require('../../utils/util.js');

const { salesChart, group } = require('../../utils/salesChart');

Page({
  data: {
    titleTop: 40,
    titleHeight: 32,
    titleSize: 21,
    chart: null,
    loadFailed: false,
    todayAmount: '0.00',
    todayOrders: 0,
    monthAmount: '0.00',
    monthOrders: 0,
    recentSales: [],
    pendingOrders: 0,   // 顾客线上待发货订单数
    loading: true
  },

  onLoad() {
    const menu = wx.getMenuButtonBoundingClientRect() || {};
    const { windowWidth, statusBarHeight } = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const space = menu.left > windowWidth / 2 + 40 ? (menu.left - windowWidth / 2 - 6) * 2 : windowWidth / 2;
    this.setData({
      titleTop: menu.top || (statusBarHeight || 20) + 6,
      titleHeight: menu.height || 32,
      titleSize: Math.min(26, windowWidth * 42 / 750, space / 5)
    });
  },

  onShow() {
    this.loadDashboard();
  },

  onPullDownRefresh() {
    this.loadDashboard().finally(() => wx.stopPullDownRefresh());
  },

  async loadDashboard() {
    this.setData({ loading: true, loadFailed: false });
    try {
      const tStart = util.todayStart();
      const mStart = util.monthStart();
      const now = Date.now();

      const days = util.recentDays(7);
      const [todayStat, monthStat, recent, pending, week] = await Promise.all([
        dbApi.statByRange(tStart, now),
        dbApi.statByRange(mStart, now),
        dbApi.listSales({ page: 1, pageSize: 5 }),
        dbApi.listAllOrders({ status: 'paid', page: 1, pageSize: 100 }).catch(() => []),
        dbApi.statByRange(days[0].ts, now).catch(() => null)
      ]);

      const recentSales = recent.map(s => ({
        ...s,
        amountText: util.formatMoney(s.totalAmount),
        timeText: util.formatTime(s.saleDate, 'MM-DD HH:mm')
      }));

      this.setData({
        chart: week ? salesChart(days, week.byDay) : null,
        loadFailed: !week,
        todayAmount: group(util.formatMoney(todayStat.totalAmount)),
        todayOrders: todayStat.totalOrders,
        monthAmount: group(util.formatMoney(monthStat.totalAmount)),
        monthOrders: monthStat.totalOrders,
        recentSales,
        pendingOrders: pending.length,
        loading: false
      });
    } catch (e) {
      console.error('加载工作台失败', e);
      this.setData({ loading: false, loadFailed: true });
      wx.showToast({ title: '加载失败，请检查云环境', icon: 'none' });
    }
  },

  goNewSale() {
    wx.navigateTo({ url: '/pages/sale/sale' });
  },

  goCustomer() {
    wx.reLaunch({ url: '/pages/customer/customer' });
  },

  goProduct() {
    wx.navigateTo({ url: '/pages/product/product' });
  },

  goStats() {
    wx.reLaunch({ url: '/pages/stats/stats' });
  },

  goShopOrder() {
    wx.navigateTo({ url: '/pages/shopOrder/shopOrder' });
  },

  callCustomer(e) {
    const phone = e.currentTarget.dataset.phone;
    if (phone) wx.makePhoneCall({ phoneNumber: phone });
  }
});
