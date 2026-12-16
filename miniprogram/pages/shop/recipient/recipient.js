const { emptyRecipient, recipientMethods, saveRecipient } = require('../../../utils/recipient');

Page({
  ...recipientMethods,
  data: {
    ...emptyRecipient,
    invalidField: '',
    recipientReady: false,
    canSave: false,
    hasSaved: false
  },

  onLoad() {
    this.loadRecipient();
  },

  onSave() {
    const fields = this.validatedRecipient();
    if (!fields) return;
    if (!saveRecipient(fields)) {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      return;
    }
    this.setData({ ...fields, hasSaved: true });
    wx.showToast({ title: '已保存' });
  },

  onClear() {
    wx.showModal({
      title: '清空收货信息？',
      content: '只清空本机保存的收货信息，已有订单不受影响。',
      confirmText: '清空',
      confirmColor: '#BE3026',
      success: ({ confirm }) => {
        if (!confirm) return;
        if (!saveRecipient(null)) {
          wx.showToast({ title: '清空失败，请重试', icon: 'none' });
          return;
        }
        this.setData({ ...emptyRecipient, invalidField: '', hasSaved: false });
        wx.showToast({ title: '已清空' });
      }
    });
  }
});
