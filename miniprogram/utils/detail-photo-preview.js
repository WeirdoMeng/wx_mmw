function previewDetail(page, method, { fail, ...options }) {
  const app = getApp()
  const preview = { auth: app.getRequestAuth(), scope: app.getRequestScope() }
  page._detailPhotoPreview = preview
  const clear = () => {
    if (page._detailPhotoPreview === preview) page._detailPhotoPreview = null
  }
  try {
    wx[method]({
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

function previewDetailImages(page, options) {
  return previewDetail(page, 'previewImage', options)
}

function previewDetailMedia(page, options) {
  return new Promise((resolve, reject) => previewDetail(page, 'previewMedia', {...options, success: resolve, fail: reject}))
}

module.exports = { previewDetailImages, previewDetailMedia, consumeDetailPreviewReturn }
