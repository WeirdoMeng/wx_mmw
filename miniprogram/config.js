const productionOrigin = 'https://app.weirdomeng.cn'

module.exports = {
  apiOrigins: {
    develop: '',
    trial: productionOrigin,
    release: productionOrigin,
  },
  // 仅填写可公开的微信号和个人好友二维码原图路径。
  contact: {
    wechatId: 'WangMeng-0927',
    qrImage: '/pages/contact/images/wechat-contact.jpg',
    // 页面只显示码区，放大时使用完整名片。使用方形好友码时可省略 qrCrop。
    qrCrop: { x: 150, y: 452, size: 812, width: 1112, height: 1609 },
  },
}
