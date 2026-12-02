function rememberDetailPreview(page) {
  const app = getApp()
  const preview = { auth: app.getRequestAuth(), scope: app.getRequestScope() }
  page._detailPhotoPreview = preview
  return () => {
    if (page._detailPhotoPreview === preview) page._detailPhotoPreview = null
  }
}

function previewDetailImages(page, { fail, ...options }) {
  const clear = rememberDetailPreview(page)
  try {
    wx.previewImage({
      ...options,
      fail(error) {
        clear()
        fail?.(error)
      },
    })
  } catch (error) {
    clear()
    throw error
  }
}

function consumeDetailPreviewReturn(page) {
  const preview = page._detailPhotoPreview
  page._detailPhotoPreview = null
  if (!preview) return false
  const app = getApp()
  const scope = app.getRequestScope()
  return preview.auth === app.getRequestAuth()
    && preview.scope.id === scope.id && preview.scope.revision === scope.revision
}

module.exports = { previewDetailImages, rememberDetailPreview, consumeDetailPreviewReturn }
