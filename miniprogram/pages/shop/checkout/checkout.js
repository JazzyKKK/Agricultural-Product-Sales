// pages/shop/checkout/checkout.js 确认订单
const app = getApp();
const util = require('../../../utils/util.js');
const { payOrder } = require('../../../utils/payment');
const { emptyRecipient, recipientMethods, saveRecipient } = require('../../../utils/recipient');

Page({
  ...recipientMethods,
  data: {
    invalidField: '',
    from: 'cart',
    items: [],     // 含 subtotalText、priceText、name、qty、spec、image
    totalText: '0.00',
    ...emptyRecipient,
    remark: '',
    submitting: false,
    loading: true
  },

  onLoad(query) {
    const from = query.from || 'cart';
    this.setData({ from });
    this.loadRecipient();
    if (from === 'cart') {
      this.loadFromCart();
    } else {
      // buynow：根据 productId + qty 查商品
      this.loadFromBuynow(query.productId, parseInt(query.qty) || 1);
    }
  },

  // 从购物车加载
  loadFromCart() {
    const cart = app.globalData.cart || [];
    if (!cart.length) {
      this.setData({ items: [], totalText: '0.00', loading: false });
      wx.showToast({ title: '购物车为空', icon: 'none' });
      return;
    }
    let total = 0;
    const items = cart.map(it => {
      const subtotal = (it.price || 0) * (it.qty || 0);
      total += subtotal;
      return {
        productId: it.productId,
        name: it.name,
        category: it.category,
        spec: it.spec || '',
        image: it.image || '',
        price: it.price,
        qty: it.qty,
        priceText: util.formatMoney(it.price),
        subtotalText: util.formatMoney(subtotal)
      };
    });
    this.setData({ items, totalText: util.formatMoney(total), loading: false });
  },

  // 立即购买：查询单个商品组成清单
  loadFromBuynow(productId, qty) {
    const db = wx.cloud.database();
    db.collection('products').doc(productId).get().then(res => {
      const p = res.data;
      if (!p) {
        wx.showToast({ title: '商品不存在', icon: 'none' });
        this.setData({ loading: false });
        return;
      }
      const subtotal = (p.price || 0) * qty;
      const items = [{
        productId: p._id,
        name: p.name,
        category: p.category,
        spec: p.spec || '',
        image: p.image || '',
        price: p.price,
        qty: qty,
        priceText: util.formatMoney(p.price),
        subtotalText: util.formatMoney(subtotal)
      }];
      this.setData({ items, totalText: util.formatMoney(subtotal), loading: false });
    }).catch(err => {
      console.error('加载商品失败', err);
      this.setData({ loading: false });
      wx.showToast({ title: '加载失败', icon: 'none' });
    });
  },

  // 表单输入
  onRemarkInput(e) { this.setData({ remark: e.detail.value }); },

  // 提交订单
  onSubmit() {
    if (this.data.submitting) return;
    const { items, remark } = this.data;
    const recipient = this.validatedRecipient();
    if (!recipient) return;
    if (!items.length) { wx.showToast({ title: '没有商品', icon: 'none' }); return; }

    this.setData({ submitting: true });
    wx.showLoading({ title: '提交中...', mask: true });

    // 传给云函数的 items 只含 productId 和 qty，价格由云函数核价
    const payload = {
      items: items.map(it => ({ productId: it.productId, qty: it.qty })),
      ...recipient,
      remark: (remark || '').trim()
    };

    wx.cloud.callFunction({
      name: 'createOrder',
      data: payload
    }).then(res => {
      wx.hideLoading();
      const result = (res && res.result) ? res.result : {};
      if (!result || result.code !== 'OK') {
        this.setData({ submitting: false });
        wx.showToast({ title: (result && result.msg) || '下单失败', icon: 'none' });
        return;
      }
      // 仅保存已建单时提交的资料，缓存异常不影响后续支付。
      if (result.orderId) this.saveOrderRecipient(recipient);
      this.handlePayResult(result);
    }).catch(err => {
      console.error('下单失败', err);
      wx.hideLoading();
      this.setData({ submitting: false });
      wx.showToast({ title: '下单失败，请重试', icon: 'none' });
    });
  },

  async saveOrderRecipient(recipient) {
    if (!app.globalData.openid) await app.loginReady;
    if (!saveRecipient(recipient)) {
      wx.showToast({ title: '已下单，收货信息未保存到本机', icon: 'none' });
    }
  },

  async handlePayResult(result) {
    const id = result.orderId;
    if (!id) {
      this.setData({ submitting: false });
      wx.showToast({ title: '缺少订单号，请检查订单列表', icon: 'none' });
      return;
    }
    // 已建单的商品从购物车移除，退出支付后直接在原订单续付。
    if (this.data.from === 'cart') {
      app.globalData.cart = [];
      app.saveCart();
    }
    let url = '/pages/shop/orderDetail/orderDetail?id=' + id;
    if (result.paymentAvailable !== false) {
      try {
        await payOrder(id, result);
        url = '/pages/shop/paySuccess/paySuccess';
      } catch (err) {
        wx.showToast({ title: err.message || '请在订单中继续支付', icon: 'none', duration: 2400 });
      }
    }
    wx.redirectTo({ url, fail: () => wx.switchTab({ url: '/pages/shop/orders/orders' }) });
  }
});
