const { A4_WIDTH, A4_HEIGHT, createA4Pdf, chineseAt, latinAt } = require('../../utils/pdf-document')

const PAPER_LEFT = 34
const PAPER_WIDTH = 527
const PAPER_TOP = 40
const PAPER_HEIGHT = 750
const QUESTION_LABEL_HEIGHT = 17
const ANSWER_SPACE = 90
const MAX_IMAGE_SIDE = 2048
const MAX_PDF_BYTES = 10 * 1024 * 1024
const PDF_IMAGE_BUDGET = MAX_PDF_BYTES - 256 * 1024
const RECOGNITION_IMAGE_SIDE = 1800
// Leave room for the image header when the backend encodes the JPEG as Base64.
const MAX_RECOGNITION_JPEG_BYTES = Math.floor((2_000_000 - 64) / 4) * 3
const RECOGNITION_SCALE = 2
const RECOGNITION_WIDTH = PAPER_WIDTH * RECOGNITION_SCALE
const RECOGNITION_RASTER_HEIGHT = PAPER_HEIGHT * RECOGNITION_SCALE
const RECOGNITION_FONT_SIZE = 10 * RECOGNITION_SCALE
const RECOGNITION_FONT = RECOGNITION_FONT_SIZE + 'px sans-serif'
const RECOGNITION_ROW_HEIGHT = 16 * RECOGNITION_SCALE
const FORMULA_MAX_HEIGHT = 108
const FORMULA_PNG_HEADER = 'data:image/png;base64,'
const EXPORT_ERROR = '无法生成 PDF，请重试。'
const PDF_SIZE_ERROR = 'PDF 文件太大，请分批导出试卷或题目。'

function selectExportCanvas(page) {
  return new Promise((resolve, reject) => {
    page.createSelectorQuery().select('#erase-export-canvas').fields({ node: true }).exec((results) => {
      const canvas = results?.[0]?.node
      if (canvas) resolve(canvas)
      else reject(new Error(EXPORT_ERROR))
    })
  })
}

function loadImage(canvas, path, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const image = canvas.createImage()
    const timer = setTimeout(() => finish(false), timeout)
    function finish(loaded) {
      clearTimeout(timer)
      image.onload = null
      image.onerror = null
      if (loaded && image.width && image.height) resolve(image)
      else reject(new Error('无法读取导出图片，请重试。'))
    }
    image.onload = () => finish(true)
    image.onerror = () => finish(false)
    image.src = path
  })
}

function cropPixels(image, box) {
  const { width, height } = image
  if (!box) return { x: 0, y: 0, width, height }
  const values = [box.x, box.y, box.width, box.height]
  if (!values.every(Number.isFinite) || box.width <= 0 || box.height <= 0) throw new Error('导出的题框无效。')
  const left = Math.max(0, Math.floor(box.x * width))
  const top = Math.max(0, Math.floor(box.y * height))
  const right = Math.min(width, Math.ceil((box.x + box.width) * width))
  const bottom = Math.min(height, Math.ceil((box.y + box.height) * height))
  if (right <= left || bottom <= top) throw new Error('导出的题框超出图片范围。')
  return { x: left, y: top, width: right - left, height: bottom - top }
}

function fileOperation(method, options) {
  return new Promise((resolve, reject) => wx.getFileSystemManager()[method]({ ...options, success: resolve, fail: reject }))
}

function deleteExportFile(filePath) {
  wx.getFileSystemManager().unlink({ filePath, fail() {} })
}

function deleteExportPdf(filePath) {
  if (filePath) wx.getFileSystemManager().rmdir({ dirPath: filePath.slice(0, filePath.lastIndexOf('/')), recursive: true, fail() {} })
}

async function saveCanvasImage(canvas, isCurrent, quality = 0.86) {
  const { width, height } = canvas
  const { tempFilePath } = await new Promise((resolve, reject) => wx.canvasToTempFilePath({
    canvas, width, height, destWidth: width, destHeight: height, fileType: 'jpg', quality,
    success: resolve, fail: reject,
  }))
  if (isCurrent()) return { path: tempFilePath, width, height }
  deleteExportFile(tempFilePath)
  return null
}

async function readJpeg(image) {
  const { data } = await fileOperation('readFile', { filePath: image.path })
  const jpeg = new Uint8Array(data)
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error(EXPORT_ERROR)
  return { ...image, jpeg }
}

async function readBoundedJpeg(canvas, image, size, limit, isCurrent) {
  if (size <= limit) return readJpeg(image)
  const source = await loadImage(canvas, image.path)
  // Only resample an image when the original document would exceed the upload limit.
  let scale = Math.min(1, Math.sqrt(limit / size))
  for (const quality of [0.82, 0.72, 0.64]) {
    if (!isCurrent()) return null
    canvas.width = Math.max(1, Math.round(source.width * scale))
    canvas.height = Math.max(1, Math.round(source.height * scale))
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height)
    const compact = await saveCanvasImage(canvas, isCurrent, quality)
    if (!compact) return null
    try {
      const compressed = await readJpeg(compact)
      if (compressed.jpeg.length <= limit) return compressed
      scale *= Math.min(0.9, Math.sqrt(limit / compressed.jpeg.length))
    } finally {
      deleteExportFile(compact.path)
    }
  }
  throw new Error(PDF_SIZE_ERROR)
}

async function prepareExportImage(canvas, { path, box }, isCurrent) {
  const image = await loadImage(canvas, path)
  if (!isCurrent()) return null
  const rect = cropPixels(image, box)
  const maxSide = box ? RECOGNITION_IMAGE_SIDE : MAX_IMAGE_SIDE
  const scale = Math.min(1, maxSide / Math.max(rect.width, rect.height))
  canvas.width = Math.max(1, Math.round(rect.width * scale))
  canvas.height = Math.max(1, Math.round(rect.height * scale))
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height)
  return saveCanvasImage(canvas, isCurrent)
}

async function recognizeExportImage(canvas, image, isCurrent, recognizeQuestion) {
  const { stats } = await fileOperation('stat', { path: image.path })
  if (!isCurrent() || !stats?.size || stats.size > MAX_RECOGNITION_JPEG_BYTES) return null
  const result = await recognizeQuestion(image.path)
  if (!isCurrent()) return null
  return renderRecognition(canvas, result?.lines, isCurrent)
}

async function formulaImage(canvas, part, paths) {
  const { imageBase64, width, height } = part
  if (typeof imageBase64 !== 'string' || !imageBase64.startsWith(FORMULA_PNG_HEADER)
    || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) throw new Error(EXPORT_ERROR)
  const path = wx.env.USER_DATA_PATH + '/erase_formula_' + Date.now() + '_' + Math.random().toString(36).slice(2) + '.png'
  paths.push(path)
  await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({
    filePath: path, data: imageBase64.slice(FORMULA_PNG_HEADER.length), encoding: 'base64', success: resolve, fail: reject,
  }))
  const image = await loadImage(canvas, path, 5000)
  const heightLimit = Math.min(FORMULA_MAX_HEIGHT, Math.max(RECOGNITION_FONT_SIZE, image.height))
  const scale = Math.min(RECOGNITION_WIDTH / image.width, heightLimit / image.height)
  if (image.height * scale < RECOGNITION_FONT_SIZE / 2) throw new Error(EXPORT_ERROR)
  return { image, width: image.width * scale, height: image.height * scale }
}

async function renderRecognition(canvas, lines, isCurrent) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 80) throw new Error(EXPORT_ERROR)
  const paths = []
  const measure = canvas.getContext('2d')
  measure.font = RECOGNITION_FONT
  const rows = []
  let items = []
  let x = 0
  let rowHeight = RECOGNITION_ROW_HEIGHT
  let characterCount = 0
  let formulaBytes = 0
  const rasters = []
  let retained = false

  function finishRow() {
    if (!items.length) return
    rows.push({ items, height: rowHeight })
    x = 0
    rowHeight = RECOGNITION_ROW_HEIGHT
    items = []
  }

  function addItem(item) {
    if (x + item.width > RECOGNITION_WIDTH) finishRow()
    if (!items.length && item.text === ' ') return
    items.push({ ...item, x })
    x += item.width
    rowHeight = Math.max(rowHeight, Math.ceil(item.height + 8))
  }

  try {
    for (const line of lines) {
      if (!Array.isArray(line) || !line.length || line.length > 120) throw new Error(EXPORT_ERROR)
      for (const part of line) {
        if (!isCurrent()) return null
        if (typeof part?.text === 'string' && part.text.trim()) {
          characterCount += part.text.length
          if (characterCount > 3200) throw new Error(EXPORT_ERROR)
          for (const word of part.text.match(/[A-Za-z0-9]+(?:[’'_-][A-Za-z0-9]+)*|\s+|./gu) || []) {
            const text = /^\s+$/u.test(word) ? ' ' : word
            const width = measure.measureText(text).width
            if (width <= RECOGNITION_WIDTH) addItem({ text, width, height: RECOGNITION_FONT_SIZE })
            else for (const character of text) {
              addItem({ text: character, width: measure.measureText(character).width, height: RECOGNITION_FONT_SIZE })
            }
          }
        } else if (typeof part?.imageBase64 === 'string') {
          formulaBytes += part.imageBase64.length
          if (paths.length >= 24 || formulaBytes > 3_000_000) throw new Error(EXPORT_ERROR)
          addItem(await formulaImage(canvas, part, paths))
        } else {
          throw new Error(EXPORT_ERROR)
        }
      }
      finishRow()
    }
    if (!rows.length || !isCurrent()) return null
    let start = 0
    while (start < rows.length) {
      let end = start
      let height = 0
      while (end < rows.length && height + rows[end].height <= RECOGNITION_RASTER_HEIGHT) {
        height += rows[end].height
        end++
      }
      const chunk = rows.slice(start, end)
      const image = await renderRecognitionRows(canvas, chunk, height, isCurrent)
      if (!image) return null
      rasters.push({ ...image, rowHeights: chunk.map(row => row.height / RECOGNITION_SCALE) })
      start = end
    }
    retained = true
    return rasters
  } finally {
    for (const filePath of paths) deleteExportFile(filePath)
    if (!retained) for (const raster of rasters) deleteExportFile(raster.path)
  }
}

function renderRecognitionRows(canvas, rows, height, isCurrent) {
  canvas.width = RECOGNITION_WIDTH
  canvas.height = Math.ceil(height)
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#1a1a1a'
  context.textBaseline = 'middle'
  context.font = RECOGNITION_FONT
  let top = 0
  for (const row of rows) {
    const center = top + row.height / 2
    for (const item of row.items) {
      if (item.image) context.drawImage(item.image, item.x, center - item.height / 2, item.width, item.height)
      else context.fillText(item.text, item.x, center)
    }
    top += row.height
  }
  return saveCanvasImage(canvas, isCurrent)
}

function fitImage(image, maxHeight) {
  const scale = Math.min(PAPER_WIDTH / image.width, maxHeight / image.height)
  return { width: image.width * scale, height: image.height * scale }
}

function imageDrawing({ name }, size, left, bottom) {
  return `q ${size.width.toFixed(3)} 0 0 ${size.height.toFixed(3)} ${left.toFixed(3)} ${bottom.toFixed(3)} cm\n` +
    `/${name} Do\nQ\n`
}

function pageNumber(index) {
  const pageLabel = '- ' + (index + 1) + ' -'
  return 'q 0.54 g\n' +
    latinAt(pageLabel, (A4_WIDTH - pageLabel.length * 4.8) / 2, 20, 8) + 'Q\n'
}

function layoutExportPages(items, questions) {
  const pages = []
  let sheet = []
  let occupiedHeight = 0
  function finishPage() {
    if (!sheet.length) return
    pages.push(sheet)
    sheet = []
    occupiedHeight = 0
  }
  for (const { image, number, recognition } of items) {
    if (!questions) {
      const { width, height } = fitImage(image, PAPER_HEIGHT)
      pages.push([{ image, number, x: PAPER_LEFT + (PAPER_WIDTH - width) / 2,
        y: PAPER_TOP + (PAPER_HEIGHT - height) / 2, width, height, offset: 0, fullHeight: height }])
      continue
    }

    const photoHeight = PAPER_WIDTH * image.height / image.width
    const available = PAPER_HEIGHT - occupiedHeight - QUESTION_LABEL_HEIGHT
    const nextHeight = recognition ? recognition[0].rowHeights[0]
      : photoHeight <= PAPER_HEIGHT ? photoHeight : 80
    if (occupiedHeight > 0 && available < nextHeight) finishPage()

    let labelTop = PAPER_TOP + occupiedHeight
    occupiedHeight += QUESTION_LABEL_HEIGHT
    function place(image, height, offset, fullHeight) {
      sheet.push({ image, number, labelTop, x: PAPER_LEFT, y: PAPER_TOP + occupiedHeight,
        width: PAPER_WIDTH, height, offset, fullHeight })
      occupiedHeight += height
      labelTop = undefined
    }

    if (recognition) {
      for (const raster of recognition) {
        const fullHeight = raster.height / RECOGNITION_SCALE
        let offset = 0
        let height = 0
        for (const rowHeight of raster.rowHeights) {
          if (occupiedHeight + height + rowHeight > PAPER_HEIGHT) {
            if (height > 0) place(raster, height, offset, fullHeight)
            offset += height
            height = 0
            finishPage()
          }
          height += rowHeight
        }
        if (height > 0) place(raster, height, offset, fullHeight)
      }
    } else {
      let offset = 0
      while (offset < photoHeight - 0.001) {
        const height = Math.min(photoHeight - offset, PAPER_HEIGHT - occupiedHeight)
        place(image, height, offset, photoHeight)
        offset += height
        if (offset < photoHeight - 0.001) finishPage()
      }
    }
    occupiedHeight = Math.min(PAPER_HEIGHT, occupiedHeight + ANSWER_SPACE)
  }
  finishPage()
  return pages
}

function exportFileName(title, now) {
  const padded = value => String(value).padStart(2, '0')
  const date = [now.getFullYear(), padded(now.getMonth() + 1), padded(now.getDate())].join('-')
  const time = padded(now.getHours()) + padded(now.getMinutes())
  return title + '_' + date + '_' + time + '.pdf'
}

async function writeA4Pdf(canvas, pages, questions, isCurrent) {
  if (!pages.length || !isCurrent()) return ''
  const sources = new Map(pages.flatMap(items => items.map(({ image }) => [image.path, image])))
  const sizes = new Map()
  let totalSize = 0
  for (const path of sources.keys()) {
    if (!isCurrent()) return ''
    const { stats } = await fileOperation('stat', { path })
    sizes.set(path, stats.size)
    totalSize += stats.size
  }
  const limit = totalSize > PDF_IMAGE_BUDGET ? Math.floor(PDF_IMAGE_BUDGET / sources.size) : MAX_PDF_BYTES
  const images = new Map()
  for (const [path, image] of sources) {
    if (!isCurrent()) return ''
    const source = await readBoundedJpeg(canvas, image, sizes.get(path), limit, isCurrent)
    if (!source) return ''
    images.set(path, { ...source, name: 'Im' + (images.size + 1) })
  }
  if (!isCurrent()) return ''
  const drawings = []
  for (const items of pages) {
    let drawing = ''
    for (const item of items) {
      if (!isCurrent()) return ''
      const { image, number, x, y, width, height, offset, fullHeight, labelTop } = item
      if (labelTop !== undefined) {
        const baseline = A4_HEIGHT - labelTop - 10
        drawing += 'q 0.10 g\n' + chineseAt('题目', x, baseline, 10) + latinAt(number, x + 20, baseline, 10) + 'Q\n'
      }
      const bottom = A4_HEIGHT - y - height
      const placement = imageDrawing(images.get(image.path), { width, height: fullHeight }, x, A4_HEIGHT - y + offset - fullHeight)
      drawing += fullHeight > height
        ? `q ${x} ${bottom.toFixed(3)} ${width} ${height.toFixed(3)} re W n\n${placement}Q\n`
        : placement
    }
    drawings.push(drawing + pageNumber(drawings.length))
  }
  if (!isCurrent()) return ''
  const title = questions ? '选题练习' : '去手写试卷'
  const bytes = createA4Pdf(drawings, title, [], [...images.values()])
  if (bytes.length > MAX_PDF_BYTES) throw new Error(PDF_SIZE_ERROR)
  const now = new Date()
  const dirPath = wx.env.USER_DATA_PATH + '/erase-export-' + now.getTime() + '-' + Math.random().toString(36).slice(2)
  const path = dirPath + '/' + exportFileName(title, now)
  await fileOperation('mkdir', { dirPath })
  try {
    if (isCurrent()) await fileOperation('writeFile', { filePath: path, data: bytes.buffer })
    if (isCurrent()) return path
  } catch {
    deleteExportPdf(path)
    throw new Error(EXPORT_ERROR)
  }
  deleteExportPdf(path)
  return ''
}

async function openA4Pdf(path, isCurrent) {
  if (!isCurrent()) return
  if (typeof wx.shareFileMessage === 'function') {
    try {
      await new Promise((resolve, reject) => wx.shareFileMessage({
        filePath: path, fileName: path.slice(path.lastIndexOf('/') + 1), success: resolve, fail: reject,
      }))
      return
    } catch (error) {
      if (/\bcancel(?:led|ed)?\b|取消/i.test(error?.errMsg || error?.message || '')) return
    }
  }
  if (isCurrent()) {
    await new Promise((resolve, reject) => wx.openDocument({
      filePath: path, fileType: 'pdf', showMenu: true, success: resolve, fail: reject,
    }))
  }
}

module.exports = {
  selectExportCanvas, prepareExportImage, recognizeExportImage, layoutExportPages,
  writeA4Pdf, openA4Pdf, deleteExportFile, deleteExportPdf,
}
