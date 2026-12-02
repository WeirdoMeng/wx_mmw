const {rememberDetailPreview} = require('./detail-photo-preview')

let pendingGallery

function openHomeworkGallery(page, items, key, options = {}) {
  const current = items.findIndex(item => (item.key || item.id) === key)
  if (current < 0) return Promise.reject(new Error('附件已更新，请重新选择。'))
  if (pendingGallery) return Promise.reject(new Error('预览正在打开。'))
  const gallery = {items, current, ...options}
  pendingGallery = gallery

  const clearPreview = page ? rememberDetailPreview(page) : null
  return new Promise((resolve, reject) => {
    function fail() {
      if (pendingGallery === gallery) pendingGallery = null
      clearPreview?.()
      reject(new Error('无法打开附件预览，请重试。'))
    }
    try {
      wx.navigateTo({url: '/pages/homework-preview/index', success: resolve, fail})
    } catch {
      fail()
    }
  })
}

function consumeHomeworkGallery() {
  const gallery = pendingGallery
  pendingGallery = null
  return gallery
}

module.exports = {openHomeworkGallery, consumeHomeworkGallery}
