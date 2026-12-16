// pages/shop/orderDetail/orderDetail.js 订单详情
const dbApi = require('../../../utils/db.js');
const util = require('../../../utils/util.js');
const payment = require('../../../utils/payment');

// 微信支付 V3 发货信息管理 API 支持的快递公司编码（与老板端保持一致）
const COURIER_MAP = {
  SF: '顺丰速运', YTO: '圆通速递', ZTO: '中通快递', STO: '申通快递',
  YD: '韵达快递', EMS: '邮政EMS', JD: '京东物流', DBKD: '德邦快递',
  HTKY: '百世快递', ZJS: '宅急送', YZPY: '邮政快递包裹', OTHER: '其他快递'
};

Page({
  data: {
    id: '',
    order: null,
    items: [],
    totalText: '0.00',
    statusLabel: '',
    statusCls: '',
    loading: true
  },

  retryLoad() {
    this.loadOrder();
  },

  onLoad(query) {
    this.setData({ id: query.id });
  },

  onHide() { this._hidden = true; payment.stop(this); },
  onUnload() { this.onHide(); },

  onPay(e) {
    return payment.retry(this, this.data.id, () => this.loadOrder());
  },

  onShow() {
    this._hidden = false;
    if (this.data.id) this.loadOrder();
  },

  // 加载订单
  loadOrder() {
    payment.stop(this);
    const request = this._request = {};
    this.setData({ loading: true, loadFailed: false });
    dbApi.getOrder(this.data.id).then(o => {
      if (request !== this._request) return;
      if (!o) {
        this.setData({ loading: false });
        wx.showToast({ title: '订单不存在', icon: 'none' });
        return;
      }
      const items = (o.items || []).map(it => Object.assign({}, it, {
        priceText: util.formatMoney(it.price),
        subtotalText: util.formatMoney((it.price || 0) * (it.qty || 0))
      }));
      const statusMap = {
        pending: { label: '待付款', cls: 'status-pending' },
        paid: { label: '待发货', cls: 'status-paid' },
        shipped: { label: '已发货', cls: 'status-shipped' },
        done: { label: '已完成', cls: 'status-done' },
        closed: { label: '已关闭', cls: 'status-closed' }
      };
      const st = statusMap[o.status] || { label: o.status, cls: '' };
      const info = payment.pendingInfo(o);
      // 关键：把订单真实的 _id 回写，避免从微信支付发货管理入口
      // （传入 out_trade_no，即 orderNo）进入时，后续取消/确认收货
      // 调用 updateOrderStatus 时拿到的还是 orderNo 导致 doc(id) 失败
      this.setData({
        id: o._id,
        order: Object.assign({}, o, info, {
          timeText: util.formatTime(o.createTime),
          deadlineText: util.formatTime(payment.deadline(o), 'MM-DD HH:mm:ss'),
          shippingCompanyName: COURIER_MAP[o.shippingCompany] || o.shippingCompany || ''
        }),
        items,
        totalText: util.formatMoney(o.totalAmount),
        statusLabel: info.pendingLabel || st.label,
        statusCls: st.cls,
        loading: false
      });
      payment.watch(this, [o], () => this.loadOrder());
    }).catch(err => {
      if (request !== this._request) return;
      console.error('加载订单失败', err);
      this.setData({ loading: false, loadFailed: true });
      wx.showToast({ title: '加载失败', icon: 'none' });
    });
  },

  // 拨打电话
  onCall() {
    const phone = this.data.order && this.data.order.phone;
    if (!phone) return;
    wx.makePhoneCall({ phoneNumber: phone });
  },

  // 复制快递单号
  onCopyTracking() {
    const trackingNumber = this.data.order && this.data.order.trackingNumber;
    if (!trackingNumber) return;
    wx.setClipboardData({
      data: trackingNumber,
      success: () => {
        wx.showToast({ title: '单号已复制', icon: 'success' });
      }
    });
  },

  // 取消订单
  onCancel() {
    if (this.data.busy) return;
    wx.showModal({
      title: '提示',
      content: '确定要取消该订单吗？',
      success: res => {
        if (!res.confirm || this.data.busy) return;
        payment.stop(this);
        wx.showLoading({ title: '处理中...', mask: true });
        this.setData({ busy: 'cancel' });
        payment.orderAction(this.data.id, 'cancel').then(result => {
          if (result.status !== 'closed') throw new Error('订单已付款，无法取消');
          wx.hideLoading();
          wx.showToast({ title: '已取消', icon: 'success' });
          this.loadOrder();
        }).catch(err => {
          wx.hideLoading();
          wx.showToast({ title: err.message || '取消失败', icon: 'none' });
          this.loadOrder();
        }).finally(() => this.setData({ busy: '' }));
      }
    });
  },

  // 确认收货
  onConfirm() {
    wx.showModal({
      title: '提示',
      content: '确认已收到商品？',
      success: res => {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中...', mask: true });
        dbApi.updateOrderStatus(this.data.id, 'done').then(() => {
          wx.hideLoading();
          wx.showToast({ title: '已确认收货', icon: 'success' });
          this.loadOrder();
        }).catch(() => {
          wx.hideLoading();
          wx.showToast({ title: '操作失败', icon: 'none' });
        });
      }
    });
  }
});
