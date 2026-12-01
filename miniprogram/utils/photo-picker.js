const MAX_PHOTOS = 20
const MAX_WORKSHEET_PAGES = 5
const CAMERA_RESULT = 'photoCaptureResult'
const WORKSHEET_CAPTURE_ACCEPTED = 'worksheetCaptureAccepted'

function pick(method, options) {
  return new Promise((resolve, reject) => {
    wx[method]({
      ...options,
      success: resolve,
      fail: (error) => {
        if (/cancel/i.test(error?.errMsg || '')) resolve(null)
        else reject(error)
      },
    })
  })
}

function uniquePaths(paths, limit) {
  return [...new Set(paths.filter(path => typeof path === 'string' && path))].slice(0, limit)
}

async function chooseAlbum(limit) {
  const supportsMedia = typeof wx.chooseMedia === 'function'
  const count = Math.min(limit, 9)
  const options = { count, sourceType: ['album'], sizeType: ['original'] }
  const result = supportsMedia
    ? await pick('chooseMedia', { ...options, mediaType: ['image'] })
    : await pick('chooseImage', options)
  const paths = supportsMedia
    ? (result?.tempFiles || []).map(file => file.tempFilePath)
    : result?.tempFilePaths || []
  return uniquePaths(paths, count)
}

function openPhotoPage(url, limit) {
  return new Promise((resolve, reject) => {
    wx.navigateTo({
      url,
      events: {
        [CAMERA_RESULT]: (paths) => resolve(uniquePaths(Array.isArray(paths) ? paths : [], limit)),
      },
      fail: reject,
    })
  })
}

function openCamera(limit) {
  return openPhotoPage('/pages/camera/index?limit=' + limit, limit)
}

function openWorksheetCapture(limit, source = 'camera') {
  const count = Math.min(MAX_WORKSHEET_PAGES, limit)
  if (!Number.isInteger(count) || count < 1) return Promise.resolve([])
  const entry = source === 'album' ? 'album' : 'camera'
  return openPhotoPage('/packages/handwriting-erase/capture?limit=' + count + '&source=' + entry, count)
}

async function choosePhotos(count) {
  const limit = Math.min(count, MAX_PHOTOS)
  if (!Number.isInteger(limit) || limit < 1) return []
  const option = await pick('showActionSheet', { itemList: ['连续拍照', '从相册选择'] })
  if (!option) return []
  if (option.tapIndex === 0) return openCamera(limit)
  return option.tapIndex === 1 ? chooseAlbum(limit) : []
}

module.exports = {
  MAX_PHOTOS, MAX_WORKSHEET_PAGES, CAMERA_RESULT, WORKSHEET_CAPTURE_ACCEPTED,
  choosePhotos, chooseAlbum, openCamera, openWorksheetCapture, pick,
}
