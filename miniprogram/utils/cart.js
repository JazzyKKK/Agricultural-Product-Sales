const { formatMoney } = require('./util');
const app = getApp();

function addProduct(p, qty) {
  const cart = app.globalData.cart;
  const current = cart.find(it => it.productId === p._id);
  const next = (current ? current.qty : 0) + qty;
  if (p.onSale === false || next > p.stock) {
    wx.showToast({ title: '库存不足', icon: 'none' });
    return false;
  }
  const item = {
    productId: p._id, name: p.name, category: p.category, price: p.price,
    image: p.image || '', spec: p.spec || '', unit: p.unit, qty: next
  };
  if (current) Object.assign(current, item);
  else cart.push(item);
  app.saveCart();
  return true;
}

// 商城和分类共用同一份商品列表模板和购物车。
const cartMethods = {
  refreshCart() {
    let total = 0;
    let count = 0;
    const cartItems = app.globalData.cart.map(it => {
      const subtotal = it.price * it.qty;
      total += subtotal;
      count += it.qty;
      return { ...it, subtotal: formatMoney(subtotal) };
    });
    this.setData({ cartItems, cartCount: count, cartTotal: formatMoney(total),
      cartOpen: count > 0 && !!this.data.cartOpen });
  },

  toggleCart() {
    this.setData({ cartOpen: !this.data.cartOpen });
  },

  preventScroll() {},

  addOne(e) {
    const p = this.data.products.find(p => p._id === e.currentTarget.dataset.id);
    if (!p) return wx.showToast({ title: '商品暂无库存或已下架', icon: 'none' });
    if (addProduct(p, 1)) this.refreshCart();
  },

  minusOne(e) {
    const cart = app.globalData.cart;
    const index = cart.findIndex(it => it.productId === e.currentTarget.dataset.id);
    if (index < 0) return;
    if (--cart[index].qty <= 0) cart.splice(index, 1);
    app.saveCart();
    this.refreshCart();
  },

  clearCart() {
    wx.showModal({
      title: '清空购物车', content: '确定移除全部商品吗？',
      success: res => {
        if (!res.confirm) return;
        app.globalData.cart = [];
        app.saveCart();
        this.refreshCart();
      }
    });
  },

  checkoutCart() {
    if (!app.globalData.cart.length) return;
    this.setData({ cartOpen: false });
    wx.navigateTo({ url: '/pages/shop/checkout/checkout?from=cart' });
  }
};

module.exports = { addProduct, cartMethods };
