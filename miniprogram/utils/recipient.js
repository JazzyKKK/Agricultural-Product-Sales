const emptyRecipient = { customerName: '', phone: '', address: '' };
const required = {
  customerName: '请填写收货人姓名',
  phone: '请填写手机号',
  address: '请填写收货地址'
};

// 只取收货三项，避免将订单备注、商品等写入缓存。
function recipientFields(data) {
  const fields = {};
  for (const key of Object.keys(emptyRecipient)) {
    fields[key] = typeof data[key] === 'string' ? data[key].trim() : '';
  }
  return fields;
}

function storageKey() {
  const { openid } = getApp().globalData;
  return openid ? 'recipient:' + openid : '';
}

function saveRecipient(fields) {
  const key = storageKey();
  if (!key) return false;
  try {
    if (fields === null) wx.removeStorageSync(key);
    else wx.setStorageSync(key, recipientFields(fields));
    return true;
  } catch (err) {
    return false;
  }
}

const recipientMethods = {
  async loadRecipient() {
    const app = getApp();
    if (!app.globalData.openid) await app.loginReady;
    const key = storageKey();
    let saved;
    if (key) {
      try {
        saved = wx.getStorageSync(key);
      } catch (err) {
        wx.showToast({ title: '读取收货信息失败', icon: 'none' });
      }
    }
    // 登录完成前顾客可能已经开始填写，不能覆盖或混入另一位收货人的资料。
    const fields = saved && recipientFields(saved);
    const hasSaved = !!(fields && fields.customerName && fields.phone && fields.address);
    this.setData({
      recipientReady: true,
      canSave: !!key,
      hasSaved,
      ...(hasSaved && !this.recipientEdited ? fields : {})
    });
  },

  onRecipientInput(e) {
    this.recipientEdited = true;
    this.setData({ invalidField: '', [e.currentTarget.dataset.field]: e.detail.value });
  },

  validatedRecipient() {
    const fields = recipientFields(this.data);
    for (const key of Object.keys(required)) {
      if (!fields[key]) {
        this.setData({ invalidField: key });
        wx.showToast({ title: required[key], icon: 'none' });
        return null;
      }
    }
    return fields;
  }
};

module.exports = { emptyRecipient, recipientMethods, saveRecipient };
