const { contact } = require('../../config')

const crop = contact.qrCrop
const qrStyle = crop
  ? `left:${-100 * crop.x / crop.size}%;top:${-100 * crop.y / crop.size}%;width:${100 * crop.width / crop.size}%;height:${100 * crop.height / crop.size}%`
  : ''

Page({
  data: {
    wechatId: contact.wechatId.trim(),
    qrImage: contact.qrImage.trim(),
    qrStyle,
    qrFailed: false,
  },

  onPreviewQr() {
    const { qrImage, qrFailed } = this.data
    if (!qrImage || qrFailed) return
    wx.previewImage({
      current: qrImage,
      urls: [qrImage],
      showmenu: true,
      fail: () => wx.showToast({ title: '请长按页面上的二维码识别', icon: 'none' }),
    })
  },

  onCopyWechat() {
    if (!this.data.wechatId) return
    wx.setClipboardData({
      data: this.data.wechatId,
      fail: () => wx.showToast({ title: '请长按微信号手动复制', icon: 'none' }),
    })
  },

  onQrError() {
    this.setData({ qrFailed: true })
  },
})
