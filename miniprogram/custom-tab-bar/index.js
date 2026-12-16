// custom-tab-bar/index.js  顾客端底部导航

Component({
  data: {
    selected: 0,
    list: [
      { pagePath: '/pages/shop/home/home',     text: '商城', icon: 'store' },
      { pagePath: '/pages/shop/orders/orders', text: '订单', icon: 'orders' },
      { pagePath: '/pages/shop/profile/profile', text: '我的', icon: 'person' }
    ]
  },

  methods: {
    onTap(e) {
      const idx = e.currentTarget.dataset.index;
      const item = this.data.list[idx];
      wx.switchTab({ url: item.pagePath });
    }
  }
});
