// pages/shopOrder/shopOrder.js 顾客订单管理（老板端）
const dbApi = require('../../utils/db.js');
const util = require('../../utils/util.js');

// 状态展示映射
const STATUS_MAP = {
  pending:  { label: '待付款', cls: 'st-pending' },
  paid:     { label: '待发货', cls: 'st-paid' },
  shipped:  { label: '已发货', cls: 'st-shipped' },
  done:     { label: '已完成', cls: 'st-done' },
  closed:   { label: '已关闭', cls: 'st-closed' }
};

// 微信支付 V3 发货信息管理 API 支持的快递公司编码
// 完整列表见：https://pay.weixin.qq.com/wiki/doc/apiv3/apis/chapter9_2_1.shtml
const COURIER_LIST = [
  { code: 'SF',    name: '顺丰速运' },
  { code: 'YTO',   name: '圆通速递' },
  { code: 'ZTO',   name: '中通快递' },
  { code: 'STO',   name: '申通快递' },
  { code: 'YD',    name: '韵达快递' },
  { code: 'EMS',   name: '邮政EMS' },
  { code: 'JD',    name: '京东物流' },
  { code: 'DBKD',  name: '德邦快递' },
  { code: 'HTKY',  name: '百世快递' },
  { code: 'ZJS',   name: '宅急送' },
  { code: 'YZPY',  name: '邮政快递包裹' },
  { code: 'OTHER', name: '其他快递' }
];

const PAGE_SIZE = 20;

Page({
  data: {
    invalidField: '',
    channel: 'all',
    channels: [{ key: 'all', label: '全部' }, { key: 'online', label: '线上' }, { key: 'offline', label: '线下' }],
    // 顶部状态筛选 tab：all=全部
    tabs: [
      { key: 'all',     label: '全部' },
      { key: 'pending', label: '待付款' },
      { key: 'paid',    label: '待发货' },
      { key: 'shipped', label: '已发货' },
      { key: 'done',    label: '已完成' }
    ],
    status: 'all',
    list: [],
    hasMore: true,
    loading: false,
    loadingMore: false,
    // 发货弹窗
    shipDialogVisible: false,
    shipOrderId: '',
    courierIndex: 0,
    courierList: COURIER_LIST,
    trackingNumber: ''
  },

  onShow() {
    this.refresh();
  },

  onPullDownRefresh() {
    this.refresh().finally(() => wx.stopPullDownRefresh());
  },

  switchChannel(e) {
    const channel = e.currentTarget.dataset.key;
    if (channel === this.data.channel) return;
    this.setData({ channel, status: 'all' });
    this.refresh();
  },

  goSaleDetail(e) {
    wx.navigateTo({ url: '/pages/saleDetail/saleDetail?id=' + e.currentTarget.dataset.id });
  },

  // 切换状态 tab
  switchStatus(e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.status) return;
    this.setData({ status: key });
    this.refresh();
  },

  refresh() {
    this.offsets = { online: 0, offline: 0 };
    this.setData({ hasMore: true, list: [], loadingMore: false });
    return this.loadPage(true);
  },

  // 两个集合各取一页，只推进已经展示的记录数，避免跨页遗漏。
  async loadPage(first) {
    const offsets = this.offsets;
    const { channel, status } = this.data;
    this.setData({ loading: first, loadingMore: !first, loadFailed: false });
    try {
      const [orders, sales] = await Promise.all([
        channel === 'offline' ? [] : dbApi.listAllOrders({ status, offset: offsets.online, pageSize: PAGE_SIZE }),
        channel === 'online' ? [] : dbApi.listSales({ offset: offsets.offline, pageSize: PAGE_SIZE })
      ]);
      if (offsets !== this.offsets) return;
      const merged = orders.map(o => this.formatOrder(o)).concat(sales.map(s => this.formatOrder(s, true)));
      merged.sort((a, b) => b.timestamp - a.timestamp);
      const rows = merged.slice(0, PAGE_SIZE);
      rows.forEach(row => offsets[row.channel]++);
      this.setData({ list: this.data.list.concat(rows), hasMore: rows.length === PAGE_SIZE });
    } catch (e) {
      if (offsets !== this.offsets) return;
      console.error('加载订单失败', e);
      this.setData({ loadFailed: true });
    } finally {
      if (offsets === this.offsets) this.setData({ loading: false, loadingMore: false });
    }
  },

  // 格式化订单数据用于展示
  formatOrder(o, offline = false) {
    const channel = offline ? 'offline' : 'online';
    const date = offline ? o.saleDate : o.createTime;
    const methods = { cash: '现金', wechat: '微信', alipay: '支付宝', card: '银行卡' };
    if (offline) o = { ...o, status: 'offline', phone: o.customerPhone, customerName: o.customerName || '散客' };
    const st = STATUS_MAP[o.status] || { label: o.status || '未知', cls: 'st-pending' };
    // 快递公司编码 → 中文名
    const courier = COURIER_LIST.find(c => c.code === o.shippingCompany);
    return {
      ...o,
      channel,
      rowKey: channel + ':' + o._id,
      timestamp: new Date(date).getTime(),
      timeText: util.formatTime(date, 'YYYY-MM-DD HH:mm'),
      amountText: util.formatMoney(o.totalAmount),
      statusLabel: offline ? (methods[o.payMethod] || o.payMethod || "现金") : st.label,
      statusCls: offline ? 'st-done' : st.cls,
      shippingCompanyName: courier ? courier.name : (o.shippingCompany || ''),
      // 商品明细展示行
      itemRows: (o.items || []).map(it => ({
        name: it.name || '',
        qty: it.qty,
        spec: it.spec || ''
      })),
      hasItems: !!(o.items && o.items.length)
    };
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loading || this.data.loadingMore) return;
    this.loadPage(false);
  },

  // 拨打顾客电话
  callCustomer(e) {
    const phone = e.currentTarget.dataset.phone;
    if (!phone) {
      wx.showToast({ title: '该订单未填写手机号', icon: 'none' });
      return;
    }
    wx.makePhoneCall({ phoneNumber: phone });
  },

  // 点击「发货」→ 弹出快递信息填写表单
  onShip(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({
      invalidField: '',
      shipDialogVisible: true,
      shipOrderId: id,
      courierIndex: 0,
      trackingNumber: ''
    });
  },

  // 选择快递公司
  onCourierChange(e) {
    this.setData({ courierIndex: Number(e.detail.value) });
  },

  // 输入快递单号
  onTrackingInput(e) {
    this.setData({ invalidField: '', trackingNumber: e.detail.value.trim() });
  },

  // 空函数：用于拦截弹窗内部的事件冒泡，防止点击弹窗内容时关闭弹窗
  noop() {},

  // 关闭发货弹窗
  onCloseShipDialog() {
    this.setData({ shipDialogVisible: false, shipOrderId: '', trackingNumber: '' });
  },

  // 确认发货（提交快递信息并上报微信）
  async onConfirmShip() {
    const { shipOrderId, courierIndex, courierList, trackingNumber } = this.data;
    const courier = courierList[courierIndex];

    if (!trackingNumber) {
      this.setData({ invalidField: 'trackingNumber' });
      wx.showToast({ title: '请填写快递单号', icon: 'none' });
      return;
    }

    wx.showLoading({ title: '发货中...', mask: true });
    try {
      const r = await wx.cloud.callFunction({
        name: 'bossUpdateOrder',
        data: {
          orderId: shipOrderId,
          status: 'shipped',
          password: getApp().globalData.bossPassword,
          shippingCompany: courier.code,
          trackingNumber
        }
      });
      if (r.result && r.result.code !== 'OK') throw new Error(r.result.msg);

      const result = r.result;
      wx.hideLoading();
      this.setData({ shipDialogVisible: false, shipOrderId: '', trackingNumber: '' });

      // 根据是否成功上报微信给出不同提示
      if (result.wxReportOk) {
        wx.showToast({ title: '已发货并上报微信', icon: 'success' });
      } else if (result.wxReportMsg) {
        wx.showToast({ title: '已发货（' + result.wxReportMsg + '）', icon: 'none', duration: 3000 });
      } else {
        wx.showToast({ title: '已发货', icon: 'success' });
      }

      this.refresh();
    } catch (err) {
      console.error('发货失败', err);
      wx.hideLoading();
      wx.showToast({ title: err.message || '操作失败', icon: 'none' });
    }
  },

  // 确认完成（已发货→已完成）
  async onDone(e) {
    const id = e.currentTarget.dataset.id;
    const res = await wx.showModal({
      title: '确认完成',
      content: '确认该订单已完成？',
      confirmText: '确认完成',
      confirmColor: '#4C9A00'
    });
    if (!res.confirm) return;
    wx.showLoading({ title: '处理中...', mask: true });
    try {
      const r = await wx.cloud.callFunction({
        name: 'bossUpdateOrder',
        data: { orderId: id, status: 'done', password: getApp().globalData.bossPassword }
      });
      if (r.result && r.result.code !== 'OK') throw new Error(r.result.msg);
      wx.hideLoading();
      wx.showToast({ title: '已完成', icon: 'success' });
      this.refresh();
    } catch (err) {
      console.error('完成失败', err);
      wx.hideLoading();
      wx.showToast({ title: err.message || '操作失败', icon: 'none' });
    }
  },

  // 提醒付款（仅提示，不实际操作）
  remindPay() {
    wx.showToast({ title: '请稍后通过微信联系顾客付款', icon: 'none' });
  },

  // 删除订单（仅未付款的 pending 订单可删）
  async onDelete(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    const res = await wx.showModal({
      title: '确认删除',
      content: '删除前会先核实微信支付状态，未付款才会删除；删除后库存自动回补且无法恢复。确认删除该订单吗？',
      confirmText: '确认删除',
      confirmColor: '#E74C3C'
    });
    if (!res.confirm) return;

    wx.showLoading({ title: '删除中...', mask: true });
    try {
      const r = await wx.cloud.callFunction({
        name: 'bossUpdateOrder',
        data: { orderId: id, status: 'delete', password: getApp().globalData.bossPassword }
      });
      if (r.result && r.result.code !== 'OK') throw new Error(r.result.msg);
      wx.hideLoading();
      wx.showToast({ title: '已删除', icon: 'success' });
      this.refresh();
    } catch (err) {
      console.error('删除订单失败', err);
      wx.hideLoading();
      wx.showToast({ title: err.message || '删除失败', icon: 'none' });
    }
  }
});
