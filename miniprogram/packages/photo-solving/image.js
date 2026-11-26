const MAX_SIDE = 4096
const MAX_BYTES = 4 * 1024 * 1024
const TARGET_BYTES = 500 * 1024
const FRAME_OUTSET = 2
const HANDLE_OUTSET = FRAME_OUTSET + 1.5 / 2 + 2.2 / 2
const EDGE_INSET = HANDLE_OUTSET + 2.2 / 2
const MIN_CROP_SIZE = 16
const TOUCH_SLOP = 24
const PHOTO_ERROR = '照片无法读取，请重新拍摄或选择图片。'

const DEFAULT_CROP = { x: 0.1, y: 0.325, width: 0.8, height: 0.35 }

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max))
}

function invoke(method, args) {
  return new Promise((resolve, reject) => wx[method]({ ...args, success: resolve, fail: reject }))
}

function selectCanvas(page) {
  return new Promise((resolve, reject) => {
    page.createSelectorQuery().select('#solving-canvas').fields({ node: true }).exec((results) => {
      const node = results?.[0]?.node
      if (node) resolve(node)
      else reject(new Error('照片编辑器暂时无法打开，请重试。'))
    })
  })
}

function readImage(canvas, path) {
  return new Promise((resolve, reject) => {
    const image = canvas.createImage()
    const timeout = setTimeout(() => finish(false), 10000)
    const finish = (loaded) => {
      clearTimeout(timeout)
      image.onload = null
      image.onerror = null
      if (loaded && image.width && image.height) resolve(image)
      else reject(new Error(PHOTO_ERROR))
    }
    image.onload = () => finish(true)
    image.onerror = () => finish(false)
    image.src = path
  })
}

function imageSize(path) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().stat({
      path,
      success: (result) => resolve(result.stats.size),
      fail: reject,
    })
  })
}

function releaseJpeg(path) {
  if (path) wx.getFileSystemManager().unlink({ filePath: path, fail() {} })
}

async function writeJpeg(canvas) {
  let path = ''
  try {
    for (const quality of [0.9, 0.76, 0.63, 0.53]) {
      releaseJpeg(path)
      path = (await invoke('canvasToTempFilePath', {
        canvas, width: canvas.width, height: canvas.height,
        destWidth: canvas.width, destHeight: canvas.height, fileType: 'jpg', quality,
      })).tempFilePath
      const size = await imageSize(path)
      if (size <= TARGET_BYTES || (quality === 0.53 && size <= MAX_BYTES)) {
        return { path, width: canvas.width, height: canvas.height }
      }
    }
    throw new Error('处理后照片仍然太大，请缩小选择范围后重试。')
  } catch (error) {
    releaseJpeg(path)
    if (error instanceof Error) throw error
    throw new Error('照片处理失败，请重试。')
  }
}

function sourceRect(photo, box) {
  const left = Math.floor(photo.width * box.x)
  const top = Math.floor(photo.height * box.y)
  const right = Math.ceil(photo.width * (box.x + box.width))
  const bottom = Math.ceil(photo.height * (box.y + box.height))
  return {
    left, top, width: clamp(right - left, 1, photo.width - left),
    height: clamp(bottom - top, 1, photo.height - top),
  }
}

async function stagePhoto(canvas, path) {
  const image = await readImage(canvas, path)
  const scale = Math.min(1, 2400 / Math.max(image.width, image.height))
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(image.height * scale))
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return writeJpeg(canvas)
}

async function stagePreprocessedPhoto(dataUrl) {
  const header = /^data:image\/(jpeg|png);base64,/i.exec(dataUrl)
  if (!header) throw new Error('预处理图片无法读取，可手动框选题目。')
  const suffix = header[1].toLowerCase() === 'png' ? '.png' : '.jpg'
  const path = wx.env.USER_DATA_PATH + '/question-' + Date.now() + '-' + Math.random().toString(36).slice(2) + suffix
  try {
    await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({
      filePath: path, data: dataUrl.slice(header[0].length), encoding: 'base64', success: resolve, fail: reject,
    }))
    const { width, height } = await invoke('getImageInfo', { src: path })
    if (!width || !height) throw new Error(PHOTO_ERROR)
    return { path, width, height }
  } catch {
    releaseJpeg(path)
    throw new Error('预处理图片无法读取，可手动框选题目。')
  }
}

// Stack the confirmed fragments at one width, in capture order.
async function composePhoto(canvas, pages) {
  const regions = pages.map(({ photo, box }) => ({ photo, ...sourceRect(photo, box) }))
  const width = Math.min(1800, Math.max(...regions.map(region => region.width)))
  const heightRatio = regions.reduce((sum, region) => sum + region.height / region.width, 0)
  const scale = Math.min(1, Math.sqrt(6000000 / (width * width * heightRatio)), MAX_SIDE / (width * heightRatio))
  canvas.width = Math.max(1, Math.floor(width * scale))
  const heights = regions.map(region => Math.max(1, Math.floor(canvas.width * region.height / region.width)))
  canvas.height = heights.reduce((sum, height) => sum + height, 0)
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  let top = 0
  for (const [index, region] of regions.entries()) {
    const image = await readImage(canvas, region.photo.path)
    const height = heights[index]
    context.drawImage(image, region.left, region.top, region.width, region.height, 0, top, canvas.width, height)
    top += height
  }
  return writeJpeg(canvas)
}

async function rotatePhoto(canvas, photo) {
  const image = await readImage(canvas, photo.path)
  canvas.width = image.height
  canvas.height = image.width
  const context = canvas.getContext('2d')
  context.translate(canvas.width, 0)
  context.rotate(Math.PI / 2)
  context.drawImage(image, 0, 0)
  return writeJpeg(canvas)
}

function rotateBox(box) {
  return { ...box, x: Math.max(0, 1 - box.y - box.height), y: box.x, width: box.height, height: box.width }
}

function fitPhoto(photo, maxWidth, maxHeight) {
  const scale = Math.min(maxWidth / photo.width, maxHeight / photo.height)
  return {
    width: Math.max(1, Math.round(photo.width * scale)),
    height: Math.max(1, Math.round(photo.height * scale)),
  }
}

function validBoxes(values) {
  if (!Array.isArray(values)) return []
  return values.flatMap((box) => {
    if (!box || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(box[key]))) return []
    const x = clamp(box.x, 0, 1)
    const y = clamp(box.y, 0, 1)
    const width = clamp(box.x + box.width, 0, 1) - x
    const height = clamp(box.y + box.height, 0, 1) - y
    return width > 0 && height > 0 ? [{ x, y, width, height }] : []
  })
}

function cropLimits(frame) {
  const x = Math.min(EDGE_INSET / frame.width, 0.1)
  const y = Math.min(EDGE_INSET / frame.height, 0.1)
  return { x, y, minWidth: Math.min(MIN_CROP_SIZE / frame.width, 1 - 2 * x),
    minHeight: Math.min(MIN_CROP_SIZE / frame.height, 1 - 2 * y) }
}

function fitCrop(box, frame) {
  const { x, y, minWidth, minHeight } = cropLimits(frame)
  const width = clamp(box.width, minWidth, 1 - 2 * x)
  const height = clamp(box.height, minHeight, 1 - 2 * y)
  return { ...box, x: clamp(box.x, x, 1 - x - width), y: clamp(box.y, y, 1 - y - height), width, height }
}

function fitQuestionBoxes(boxes, frame) {
  const fitted = boxes.map(box => fitCrop(box, frame))
  const ordered = fitted.slice().sort((a, b) => a.y - b.y)
  const gap = 2 * FRAME_OUTSET / frame.height
  const { minHeight } = cropLimits(frame)
  for (let index = 1; index < ordered.length; index++) {
    const first = ordered[index - 1]
    const second = ordered[index]
    const overlap = Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x)
    const missing = gap - (second.y - (first.y + first.height))
    if (overlap <= Math.min(first.width, second.width) / 2 || missing <= 0) continue
    first.height -= clamp(missing / 2, 0, Math.max(0, first.height - minHeight))
    const shift = clamp(missing / 2, 0, Math.max(0, second.height - minHeight))
    second.y += shift
    second.height -= shift
  }
  return fitted
}

function hitCrop(box, frame, x, y) {
  const width = box.width * frame.width
  const height = box.height * frame.height
  const localX = x - box.x * frame.width
  const localY = y - box.y * frame.height
  if (localX < -TOUCH_SLOP || localX > width + TOUCH_SLOP ||
      localY < -TOUCH_SLOP || localY > height + TOUCH_SLOP) return ''
  const insetX = Math.min(TOUCH_SLOP, width * 0.3)
  const insetY = Math.min(TOUCH_SLOP, height * 0.3)
  const horizontal = localX <= insetX ? 'w' : localX >= width - insetX ? 'e' : ''
  const vertical = localY <= insetY ? 'n' : localY >= height - insetY ? 's' : ''
  return vertical + horizontal || 'move'
}

function cropHandles(box, frame) {
  const width = box.width * frame.width
  const height = box.height * frame.height
  const cornerRadius = 8 + HANDLE_OUTSET - FRAME_OUTSET
  const cornerLength = clamp((Math.min(width, height) + 2 * HANDLE_OUTSET - 5) / 2 - cornerRadius, 0, 12)
  const minimumEdge = 2 * (8 + cornerRadius + cornerLength + 2.2 + 6 - HANDLE_OUTSET)
  return { showHorizontalHandles: width >= minimumEdge, showVerticalHandles: height >= minimumEdge }
}

function moveCrop(box, handle, dx, dy, frame) {
  const { x, y, minWidth, minHeight } = cropLimits(frame)
  const right = box.x + box.width
  const bottom = box.y + box.height
  if (handle === 'move') {
    return { ...box, x: clamp(box.x + dx, x, 1 - x - box.width), y: clamp(box.y + dy, y, 1 - y - box.height) }
  }
  const left = handle.includes('w') ? clamp(box.x + dx, x, right - minWidth) : box.x
  const top = handle.includes('n') ? clamp(box.y + dy, y, bottom - minHeight) : box.y
  return {
    ...box, x: left, y: top,
    width: (handle.includes('e') ? clamp(right + dx, left + minWidth, 1 - x) : right) - left,
    height: (handle.includes('s') ? clamp(bottom + dy, top + minHeight, 1 - y) : bottom) - top,
  }
}

module.exports = {
  DEFAULT_CROP, selectCanvas, stagePhoto, stagePreprocessedPhoto, composePhoto, rotatePhoto, rotateBox, fitPhoto, validBoxes,
  fitCrop, fitQuestionBoxes, hitCrop, cropHandles, moveCrop, releaseJpeg,
}
