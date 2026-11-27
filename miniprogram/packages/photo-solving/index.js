const { request, requestPhotoSolving, requestPhotoSolvingAccess } = require('../../utils/api')
const { canUseTools } = require('../../utils/navigation')
const { chooseAlbum } = require('../../utils/photo-picker')
const { startToolAd, toolAdFailureMessage, MEMBER_AD_EXEMPT } = require('../../utils/tool-rewarded-ad')
const { getToolMembershipStatus } = require('../../utils/tool-membership')
const { PHOTO_SOLVING_TOOL_KEY, isToolKey } = require('../../utils/tool-registry')
const { solutionSections } = require('./formatter')
const {
  DEFAULT_CROP, selectCanvas, stagePhoto, stagePreprocessedPhoto, composePhoto, rotatePhoto, rotateBox, fitPhoto, validBoxes,
  fitCrop, fitQuestionBoxes, hitCrop, cropHandles, moveCrop, releaseJpeg,
} = require('./image')

const MODES = [
  { value: 'single', label: '单题' },
  { value: 'multi', label: '多题' },
  { value: 'cross', label: '跨页题' },
]
const CAMERA_TIMEOUT = 7500
const CROP_TURN_DURATION = 300
const PAGE_LIMIT = 5
const NOT_AVAILABLE = '这个工具当前不可用。'
const SOLVE_ERROR = '暂时无法解答，请重试。'
const MANUAL_SELECTION = '未找到可直接选择的题目，点「手动框选」选择题目。'
const PERMIT_REQUIRED = 'PHOTO_SOLVING_PERMIT_REQUIRED'
const AD_REQUIRED = 'PHOTO_SOLVING_AD_REQUIRED'

function failureText(error, fallback) {
  return error instanceof Error && error.message ? error.message : fallback
}

function makeSubmissionId() {
  const part = () => Math.floor(Math.random() * 0x100000000).toString(36).padStart(7, '0')
  return 'photo_' + Date.now().toString(36) + '_' + part() + part() + part()
}

Page({
  data: {
    phase: 'loading', mode: 'single', modes: MODES, categoryId: '',
    cameraOpen: false, cameraId: 0, cameraReady: false, cameraIssue: '', cameraPermission: false,
    capturing: false, choosing: false, flash: 'off', photos: [], pageLimit: PAGE_LIMIT,
    busy: false, busyText: '', error: '', loadRetry: false,
    source: null, frame: { width: 0, height: 0 }, cropBox: DEFAULT_CROP, cropNumber: 1,
    manual: false, manualSelection: false, boxes: [], activeBoxIndex: -1, cutHint: '',
    showHorizontalHandles: false, showVerticalHandles: false, cropLoupe: null, cropTurnScale: 0,
    submitted: [], results: [], selectedIndex: 0, remainingUses: null,
    sheetLevel: 'mid', sheetDragHeight: null, resultImageHeight: 0, resultImageTop: 0,
  },

  onLoad({ org = '', categoryId } = {}) {
    this._active = true
    this._organization = org
    this._categoryId = categoryId
    this._files = new Set()
    this._boxId = 0
    this._crossParts = []
    void this.loadTool()
  },

  onShow() {
    this._visible = true
    if (this._scope && !this.hasScope()) return this.showUnavailable()
    this._task?.resume?.(true)
    if (this.data.phase === 'result' && !this.data.busy && this.data.results[this.data.selectedIndex]?.status === 'idle') {
      void this.runSolve(this.data.selectedIndex)
    }
    this.startCamera()
  },

  onResize() {
    this.updateReviewFrame()
    this.updateResultLayout()
  },

  onHide() {
    this._visible = false
    const ad = this._task?.ad
    if (ad && !ad.isOpening()) ad.cancel()
    if (this.data.cameraOpen) this.resetCamera()
  },

  onUnload() {
    this._active = false
    this._visible = false
    this._task?.ad?.cancel()
    this._task?.resume?.(false)
    clearTimeout(this._capture?.timer)
    clearTimeout(this._cameraInit)
    this._capture = null
    this.clearFiles()
  },

  hasScope(scope = this._scope) {
    const app = getApp()
    const current = app.getRequestScope()
    return Boolean(scope && scope.id === current.id && scope.revision === current.revision &&
      scope.id === this._organization && canUseTools(app.globalData.session))
  },

  showUnavailable(error = NOT_AVAILABLE, retry = false) {
    this._scope = null
    this._task?.ad?.cancel()
    this._task?.resume?.(false)
    this._task = null
    this._submission = null
    this._crossParts = []
    this.resetCamera()
    this.clearFiles()
    this.setData({
      phase: 'unavailable', error, loadRetry: retry, busy: false, source: null, photos: [], submitted: [], results: [], remainingUses: null,
      boxes: [], activeBoxIndex: -1, selectedIndex: 0,
    })
  },

  async loadTool() {
    const app = getApp()
    const { _organization: org, _categoryId: categoryId } = this
    if (!isToolKey(categoryId) || app.getRequestScope().id !== org) return this.showUnavailable()
    const attempt = {}
    this._loadAttempt = attempt
    const latest = () => this._active && this._loadAttempt === attempt
    this.setData({ phase: 'loading', error: '', loadRetry: false })
    try {
      await app.ensureSession({ refresh: true })
      if (!latest()) return
      const scope = app.getRequestScope()
      if (!this.hasScope(scope)) return this.showUnavailable()
      const { enabled, categories } = await request('listTools')
      if (!latest()) return
      if (!this.hasScope(scope) || enabled !== true) return this.showUnavailable()
      if (!Array.isArray(categories)) throw new Error('暂时无法读取工具配置，请重试。')
      const tools = categories.find(item => item.id === categoryId)?.tools
      if (!Array.isArray(tools) || !tools.some(item => item.key === PHOTO_SOLVING_TOOL_KEY)) return this.showUnavailable()
      this._scope = scope
      this.setData({ phase: 'capture', categoryId, error: '' })
      this.startCamera()
    } catch (error) {
      if (!latest()) return
      if ([401, 403].includes(error?.status) || ['ORG_CHANGED', 'NOT_BOUND'].includes(error?.code)) return this.showUnavailable()
      this.showUnavailable(failureText(error, '暂时无法打开拍照解题，请重试。'), true)
    }
  },

  goBack() {
    wx.navigateBack({
      fail: () => wx.switchTab({ url: canUseTools(getApp().globalData.session) ? '/pages/tools/index' : '/pages/home/index' }),
    })
  },

  startCamera(force = false) {
    if (!this._visible || !this.hasScope() || this.data.phase !== 'capture' || this._albumPicking || this.data.cameraOpen) return
    if (this.data.cameraIssue && force !== true) return
    const cameraId = this.data.cameraId + 1
    clearTimeout(this._cameraInit)
    this._cameraInit = setTimeout(() => {
      if (this._active && this._visible && this.data.cameraOpen && this.data.cameraId === cameraId && !this.data.cameraReady) {
        this.resetCamera('相机打开超时，也可以从相册选图。', false)
      }
    }, CAMERA_TIMEOUT)
    this.setData({ cameraOpen: true, cameraReady: false, cameraId, cameraIssue: '', cameraPermission: false })
  },

  resetCamera(issue = this.data.cameraIssue, permission = this.data.cameraPermission) {
    clearTimeout(this._capture?.timer)
    clearTimeout(this._cameraInit)
    this._capture = null
    this._camera = null
    this.setData({ cameraOpen: false, cameraReady: false, capturing: false, cameraIssue: issue, cameraPermission: permission })
  },

  isCurrentCamera(event) {
    const cameraId = event?.currentTarget?.dataset?.id
    return this._visible && this.data.cameraOpen && (cameraId == null || Number(cameraId) === this.data.cameraId)
  },

  onCameraReady(event) {
    if (!this.isCurrentCamera(event)) return
    clearTimeout(this._cameraInit)
    this.setData({ cameraReady: true })
  },

  onCameraError(event) {
    if (this.isCurrentCamera(event)) this.resetCamera('无法打开相机，也可以从相册选图。', true)
  },

  onCameraStop(event) {
    if (this.isCurrentCamera(event)) this.resetCamera('相机已暂停，可重新打开。', false)
  },

  reopenCamera() {
    if (!this.data.cameraPermission) return this.startCamera(true)
    wx.openSetting({
      success: result => {
        if (this._active && result.authSetting?.['scope.camera']) this.startCamera(true)
      },
      fail: () => this._active && wx.showToast({ title: '请在微信设置中开启相机权限', icon: 'none' }),
    })
  },

  switchFlash() {
    const { cameraReady, busy, capturing, choosing, flash } = this.data
    if (cameraReady && !busy && !capturing && !choosing) this.setData({ flash: flash === 'torch' ? 'off' : 'torch' })
  },

  changeMode(event) {
    const { mode } = event.currentTarget.dataset
    if (this.data.phase !== 'capture' || !MODES.some(item => item.value === mode) || this.data.busy || this._capture || this._albumPicking ||
      this.data.photos.length || mode === this.data.mode) return
    this.setData({ mode, error: '' })
  },

  takePhoto() {
    if (!this.data.cameraReady || !this.hasScope() || this._capture || this._albumPicking || this.data.busy ||
      Date.now() < (this._captureAt || 0) || this.data.photos.length >= PAGE_LIMIT) return
    const capture = {}
    this._capture = capture
    this.setData({ capturing: true, error: '' })
    const finish = (path, timedOut) => {
      if (!this._active || this._capture !== capture) return
      clearTimeout(capture.timer)
      this._capture = null
      this._captureAt = Date.now() + 300
      this.setData({ capturing: false })
      if (path) void this.prepareReview(path)
      else if (timedOut) this.resetCamera('相机响应超时，请重新打开。', false)
      else this.setData({ error: '拍照失败，请重试或从相册选图。' })
    }
    capture.timer = setTimeout(() => finish('', true), CAMERA_TIMEOUT)
    try {
      if (!this._camera) this._camera = wx.createCameraContext()
      this._camera.takePhoto({
        quality: 'high',
        success: result => finish(result?.tempImagePath),
        fail: () => finish(),
      })
    } catch {
      finish()
    }
  },

  async openAlbum() {
    if (!this.hasScope() || this.data.phase !== 'capture' || this.data.busy || this._capture || this._albumPicking) return
    if (this.data.photos.length >= PAGE_LIMIT) return
    this._albumPicking = true
    this.setData({ choosing: true, error: '' })
    try {
      const [path] = await chooseAlbum(1)
      if (this._active && this.hasScope() && path) void this.prepareReview(path, true)
    } catch {
      if (this._active) this.setData({ error: '无法读取相册，请重新选择。' })
    } finally {
      this._albumPicking = false
      if (this._active) {
        this.setData({ choosing: false })
        if (!this.data.busy) this.startCamera()
      }
    }
  },

  discardCrossParts() {
    if (this.data.busy || this._capture || this._albumPicking || !this._crossParts.length) return
    wx.showModal({
      title: '清空已拍摄片段', content: '当前已确认的题目片段将被清空，需要重新拍摄。', confirmText: '清空',
      success: ({ confirm }) => {
        if (!confirm || !this._active || this.data.phase !== 'capture' || this.data.busy ||
          this._capture || this._albumPicking) return
        this.clearFiles()
        this._crossParts = []
        this._submission = null
        this.setData({ photos: [], error: '' })
      },
    })
  },

  reviewBatch() {
    if (this.data.phase !== 'capture' || this.data.mode !== 'cross' || !this._crossParts.length ||
      this._capture || this._albumPicking) return
    return this.startSolving([this._crossParts.map(({ photo, box }) => ({ photo, box }))])
  },

  trackFile(photo, current = () => this._active && this.hasScope()) {
    if (current()) this._files.add(photo.path)
    else releaseJpeg(photo.path)
    return photo
  },

  releaseFile(path) {
    if (this._files?.delete(path)) releaseJpeg(path)
  },

  clearFiles() {
    for (const path of this._files || []) releaseJpeg(path)
    this._files?.clear()
  },

  async prepareReview(path, album = false) {
    if (!this.hasScope() || this.data.busy || this.data.phase !== 'capture') return
    this._submission = null
    const task = {}
    this._task = task
    const current = () => this._active && this._task === task && this.hasScope()
    this.setData({ busy: true, busyText: '正在准备照片…', error: '' })
    try {
      const viewfinder = album || this.data.mode === 'multi' ? null : await new Promise(resolve => {
        wx.createSelectorQuery().in(this).select('.viewfinder').boundingClientRect(resolve).exec()
      })
      if (!current()) return
      this.resetCamera('', false)
      this.setData({ phase: 'preparing' })
      const canvas = await selectCanvas(this)
      if (!current()) return
      let source = this.trackFile(await stagePhoto(canvas, path), current)
      if (!current()) return
      this._source = source
      this._cutHint = MANUAL_SELECTION
      this.setData({ source, frame: this.frameFor(source), busyText: '正在查找题目…' })
      let boxes = []
      if (!this._cutDisabled) {
        try {
          const result = await requestPhotoSolving('cut', source.path, this.data.categoryId, this._scope)
          if (!current()) return
          if (typeof result?.preprocessedImageBase64 === 'string') {
            const corrected = this.trackFile(await stagePreprocessedPhoto(result.preprocessedImageBase64), current)
            if (!current()) return
            this.releaseFile(source.path)
            source = corrected
            this._source = corrected
          }
          boxes = validBoxes(result?.boxes)
        } catch (error) {
          if (error?.code === 'PHOTO_SOLVING_CUT_DISABLED') this._cutDisabled = true
          else this._cutHint = failureText(error, '识别失败，可手动框选题目。')
        }
      }
      if (!current()) return
      if (this._cutDisabled) this._cutHint = '自动切题暂未开通，可手动框选题目。'
      if (this.data.mode === 'multi') {
        this._manualSelection = boxes.length === 0
        this.showBoxes(boxes.map(box => ({ ...box, key: ++this._boxId })))
      } else {
        this.showCrop(this.initialCrop(boxes, source, viewfinder))
      }
    } catch (error) {
      if (!current()) return
      this.resumeCapture(failureText(error, '无法处理这张照片，请重新选择。'))
    } finally {
      if (this._task === task) this._task = null
    }
  },

  initialCrop(boxes, photo, viewfinder) {
    const scale = viewfinder && Math.max(viewfinder.width / photo.width, viewfinder.height / photo.height)
    const half = scale ? 0.2 * viewfinder.height / (photo.height * scale) : 0
    if (!boxes.length) {
      if (!half) return DEFAULT_CROP
      const width = 0.974 * viewfinder.width / (photo.width * scale)
      return { x: (1 - width) / 2, y: 0.5 - half, width, height: half * 2 }
    }
    const area = box => box.width * box.height
    const largest = boxes.reduce((best, box) => area(box) > area(best) ? box : best)
    if (!half) return largest
    const overlap = box => box.width * Math.max(0, Math.min(box.y + box.height, 0.5 + half) - Math.max(box.y, 0.5 - half))
    const centered = boxes.reduce((best, box) => overlap(box) > overlap(best) ? box : best)
    return overlap(centered) > 0 ? centered : largest
  },

  frameFor(photo) {
    const view = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    return fitPhoto(photo, Math.max(1, view.windowWidth - 28), Math.max(1, view.windowHeight - 190))
  },

  updateReviewFrame() {
    const { phase, source } = this.data
    if ((phase !== 'select' && phase !== 'crop') || !source) return
    const measure = {}
    this._reviewMeasure = measure
    this.createSelectorQuery().select('.editor-stage').boundingClientRect().exec(([stage] = []) => {
      if (!this._active || measure !== this._reviewMeasure || phase !== this.data.phase ||
          source.path !== this.data.source?.path || !stage?.width || !stage?.height) return
      const frame = fitPhoto(source, Math.floor(stage.width), Math.floor(stage.height))
      this._reviewLayout = {
        ...stage, pictureLeft: stage.left + (stage.width - frame.width) / 2,
        pictureTop: stage.top + (stage.height - frame.height) / 2,
      }
      this._drag = null
      const boxes = phase === 'select' ? fitQuestionBoxes(this.data.boxes, frame) : this.data.boxes
      const box = phase === 'select' ? boxes[this.data.activeBoxIndex] || DEFAULT_CROP : fitCrop(this._crop, frame)
      this._crop = box
      this.setData({ frame, boxes, cropBox: box, cropLoupe: null, ...cropHandles(box, frame) })
    })
  },

  showBoxes(boxes = this.data.boxes, index = 0) {
    const activeBoxIndex = Math.min(index, boxes.length - 1)
    this._crop = boxes[activeBoxIndex] || DEFAULT_CROP
    this._drag = null
    this._reviewLayout = null
    this.setData({
      phase: 'select', source: this._source, frame: this.frameFor(this._source), boxes,
      activeBoxIndex, cropBox: this._crop, manual: false, manualSelection: this._manualSelection,
      busy: false, error: '', cutHint: boxes.length ? '' : this._cutHint, cropLoupe: null, cropTurnScale: 0,
    }, () => this.updateReviewFrame())
  },

  toggleBox(event) {
    if (this.data.busy || this.data.phase !== 'select' || this._drag || Date.now() < (this._cropIgnoreTap || 0)) return
    this.activateBox(Number(event.currentTarget.dataset.index))
  },

  activateBox(index) {
    const { boxes, activeBoxIndex, frame } = this.data
    const box = boxes[index]
    if (!box || index === activeBoxIndex) return
    this._crop = box
    this.setData({ activeBoxIndex: index, cropBox: box, error: '', ...cropHandles(box, frame) })
  },

  manualBox() {
    if (this.data.busy || this.data.phase !== 'select' || !this._manualSelection) return
    this.showCrop(DEFAULT_CROP, true)
  },

  removeBox() {
    if (this.data.busy || this.data.phase !== 'select' || !this._manualSelection || this.data.activeBoxIndex < 0) return
    const index = this.data.activeBoxIndex
    this.showBoxes(this.data.boxes.filter((_, item) => item !== index), index)
  },

  showCrop(box, manual = false) {
    this._crop = box
    this._drag = null
    this._reviewLayout = null
    this.setData({
      phase: 'crop', source: this._source, frame: this.frameFor(this._source), cropBox: box,
      cropNumber: this.data.mode === 'cross' ? this._crossParts.length + 1 : 1,
      manual, busy: false, error: '', cropLoupe: null, cropTurnScale: 0,
    }, () => this.updateReviewFrame())
  },

  onCropStart(event) {
    const { phase, busy, activeBoxIndex, frame, boxes } = this.data
    const layout = this._reviewLayout
    if (!layout || busy || this._drag || event.touches.length !== 1 ||
        (phase !== 'crop' && !(phase === 'select' && activeBoxIndex >= 0))) return
    const touch = event.touches[0]
    const x = touch.clientX - layout.pictureLeft
    const y = touch.clientY - layout.pictureTop
    const handle = hitCrop(this._crop, frame, x, y)
    if (handle) {
      this._drag = { id: touch.identifier, x, y, handle }
      this.setData({ cropLoupe: this.cropLoupe(handle, x, y) })
      return
    }
    if (phase !== 'select') return
    const nx = x / frame.width
    const ny = y / frame.height
    for (let index = boxes.length - 1; index >= 0; index--) {
      const box = boxes[index]
      if (nx >= box.x && nx < box.x + box.width && ny >= box.y && ny < box.y + box.height) {
        this.activateBox(index)
        return
      }
    }
  },

  onCropMove(event) {
    const drag = this._drag
    if (!drag) return
    const touch = event.touches.find(item => item.identifier === drag.id)
    if (!touch) return
    const frame = this.data.frame
    const x = touch.clientX - this._reviewLayout.pictureLeft
    const y = touch.clientY - this._reviewLayout.pictureTop
    this._crop = moveCrop(this._crop, drag.handle, (x - drag.x) / frame.width, (y - drag.y) / frame.height, frame)
    drag.x = x
    drag.y = y
    this.setData({
      cropBox: this._crop, cropLoupe: this.cropLoupe(drag.handle, x, y), ...cropHandles(this._crop, frame),
    })
  },

  cropLoupe(handle, x, y) {
    if (handle === 'move') return null
    const { frame } = this.data
    const { width, pictureLeft, pictureTop, left, top } = this._reviewLayout
    const box = this._crop
    const l = box.x * frame.width
    const r = (box.x + box.width) * frame.width
    const t = box.y * frame.height
    const b = (box.y + box.height) * frame.height
    const focusX = handle.includes('w') ? l : handle.includes('e') ? r : Math.max(l, Math.min(r, x))
    const focusY = handle.includes('n') ? t : handle.includes('s') ? b : Math.max(t, Math.min(b, y))
    const size = width / 4
    const margin = 8
    const distance = Math.hypot(focusX + pictureLeft - left - size / 2 - margin, focusY + pictureTop - top - size / 2 - margin)
    return {
      left: distance < size * 1.1 ? width - size - margin : margin, top: margin, size,
      imageLeft: size / 2 - focusX * 2, imageTop: size / 2 - focusY * 2,
      imageWidth: frame.width * 2, imageHeight: frame.height * 2,
    }
  },

  onCropEnd() {
    if (!this._drag) return
    this._drag = null
    this._cropIgnoreTap = Date.now() + 220
    const { activeBoxIndex, boxes, phase } = this.data
    const selected = phase === 'select' ? boxes[activeBoxIndex] : null
    this.setData({ cropLoupe: null, ...(selected ? { [`boxes[${activeBoxIndex}]`]: this._crop } : {}) })
  },

  async rotatePhoto() {
    const { phase, busy, activeBoxIndex, boxes } = this.data
    if (busy || this._drag || !this.hasScope() || !this._source || !this._reviewLayout || !['select', 'crop'].includes(phase)) return
    const previous = this._source
    const task = {}
    this._task = task
    const current = () => this._active && this._task === task && this.hasScope()
    const { width, height } = this._reviewLayout
    const rotatedFrame = fitPhoto({ width: previous.height, height: previous.width }, width, height)
    const cropTurnScale = rotatedFrame.width / this.data.frame.height
    this.setData({ busy: true, busyText: '正在旋转…', error: '', cropTurnScale })
    const turn = new Promise(resolve => setTimeout(resolve, CROP_TURN_DURATION))
    try {
      const canvas = await selectCanvas(this)
      if (!current()) return
      const source = this.trackFile(await rotatePhoto(canvas, previous), current)
      await turn
      if (!current()) return
      this._source = source
      this.releaseFile(previous.path)
      const rotated = boxes.map(rotateBox)
      if (phase === 'select') this.showBoxes(rotated, activeBoxIndex)
      else {
        this.setData({ boxes: rotated })
        this.showCrop(rotateBox(this._crop), this.data.manual)
      }
    } catch (error) {
      if (current()) this.setData({ error: failureText(error, '无法旋转照片，请重试。') })
    } finally {
      if (this._task === task) {
        this._task = null
        this.setData({ busy: false, busyText: '', cropTurnScale: 0 })
      }
    }
  },

  resumeCapture(error = '') {
    this.releaseFile(this._source?.path)
    this._source = null
    this._drag = null
    this.setData({ phase: 'capture', source: null, busy: false, busyText: '', error, boxes: [], activeBoxIndex: -1 })
    this.startCamera()
  },

  cropBack() {
    if (this.data.busy) return
    if (this.data.manual) this.showBoxes(this.data.boxes, this.data.activeBoxIndex)
    else this.resumeCapture()
  },

  confirmCrop() {
    if (this.data.busy || this._drag || !this._reviewLayout || this.data.phase !== 'crop') return
    const box = this._crop
    if (this.data.manual) {
      const { boxes } = this.data
      return this.showBoxes([...boxes, { ...box, key: ++this._boxId }], boxes.length)
    }
    if (this.data.mode === 'cross') return this.saveCrossPart()
    return this.startSolving([[{ photo: this._source, box }]])
  },

  async saveCrossPart() {
    if (!this.hasScope() || this._crossParts.length >= PAGE_LIMIT) return
    const photo = this._source
    const box = this._crop
    const task = {}
    this._task = task
    const current = () => this._active && this._task === task && this.hasScope()
    this.setData({ busy: true, busyText: '正在保存题目片段…', error: '' })
    try {
      const canvas = await selectCanvas(this)
      if (!current()) return
      const preview = this.trackFile(await composePhoto(canvas, [{ photo, box }]), current)
      if (!current()) return
      this._crossParts.push({ preview: preview.path, photo, box })
      this._source = null
      this.setData({ photos: this._crossParts.map(part => part.preview) })
      this.resumeCapture()
    } catch (error) {
      if (current()) this.setData({ error: failureText(error, '无法保存片段，请重试。') })
    } finally {
      if (this._task === task) {
        this._task = null
        this.setData({ busy: false, busyText: '' })
      }
    }
  },

  solveSelected() {
    if (this.data.busy || this._drag || !this._reviewLayout || this.data.phase !== 'select') return
    const jobs = this.data.boxes.map(box => [{ photo: this._source, box }])
    if (jobs.length) return this.startSolving(jobs)
  },

  async getSubmission(task, current) {
    if (!this._visible || !current()) return null
    if (!this._submission || this._submission.expired) this._submission = { id: makeSubmissionId() }
    const submission = this._submission
    if (submission.ready) return submission
    const access = (action) => requestPhotoSolvingAccess(action, this.data.categoryId, submission.id, this._scope)
    try {
      let permit
      if (submission.watched) {
        permit = await access('reward')
      } else {
        permit = await access('prepare')
        if (!current()) return null
        if (permit?.state === 'ad_required' && (await getToolMembershipStatus()).lifetimeMember === true) {
          if (!current()) return null
          permit = await access('prepare')
          if (permit?.state !== 'ready') throw new Error('暂时无法确认会员权益，请重试。')
        }
        if (!current()) return null
        if (permit?.state === 'ad_required') {
          if (!this._visible) return null
          const { rewardUses } = permit
          if (!Number.isInteger(rewardUses) || rewardUses < 1) throw new Error('暂时无法读取解题次数，请重试。')
          const confirmed = await new Promise(resolve => wx.showModal({
            title: '解锁拍照解题',
            content: '完整观看一段视频，可解锁 ' + rewardUses + ' 次解题（含本次）。',
            confirmText: '看视频', cancelText: '暂不观看',
            success: ({ confirm }) => resolve(confirm === true), fail: () => resolve(false),
          }))
          const canShow = () => this._visible && current()
          if (!confirmed || !canShow()) return null
          this.setData({ busyText: '正在加载视频…' })
          const ad = startToolAd(canShow)
          task.ad = ad
          const outcome = await ad.done
          task.ad = null
          if (!current()) return null
          if (outcome !== true && outcome !== MEMBER_AD_EXEMPT) {
            const failure = ad.getFailure()
            if (failure) throw new Error(toolAdFailureMessage(failure))
            return null
          }
          submission.watched = outcome === true
          this.setData({ busyText: '正在确认解题次数…' })
          permit = await access(submission.watched ? 'reward' : 'prepare')
        }
      }
      if (!current()) return null
      if (permit?.state !== 'ready') throw new Error('暂时无法确认解题次数，请重试。')
      submission.ready = true
      const remainingUses = permit.exempt !== true && Number.isInteger(permit.remaining) && permit.remaining > 0
        ? permit.remaining : null
      this.setData({ remainingUses })
      if (!this._visible) {
        const resumed = await new Promise(resolve => { task.resume = resolve })
        task.resume = null
        if (!resumed || !current()) return null
      }
      return submission
    } catch (error) {
      if (error?.code === PERMIT_REQUIRED) submission.expired = true
      throw error
    }
  },

  startSolving(jobs) {
    return this.runSolve(0, jobs)
  },

  selectQuestion(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (this.data.phase !== 'result' || !this.hasScope() || !this.data.results[index]) return
    if (index === this.data.selectedIndex && this.data.results[index].status !== 'idle') return
    this._answerScrollTop = 0
    this.setData({ selectedIndex: index, ...this.resultImagePosition(index) })
    if (!this.data.busy && this.data.results[index].status === 'idle') return this.runSolve(index)
  },

  updateResultLayout() {
    if (this.data.phase !== 'result') return
    const measure = {}
    this._resultMeasure = measure
    const query = this.createSelectorQuery()
    query.select('.result').boundingClientRect()
    query.select('.result-sheet-header').boundingClientRect()
    query.select('.result-footer').boundingClientRect()
    query.exec(([result, header, footer] = []) => {
      if (!this._active || this._resultMeasure !== measure || this.data.phase !== 'result' ||
          !result?.width || !result?.height || !header || !footer) return
      this._resultLayout = {
        width: result.width, height: result.height,
        levels: { low: header.height + footer.height, mid: result.height * 0.66, high: result.height * 0.86 },
      }
      this.setData(this.resultImagePosition())
    })
  },

  resultImagePosition(index = this.data.selectedIndex, height = this.data.sheetDragHeight) {
    const { source, mode, boxes, sheetLevel } = this.data
    const layout = this._resultLayout
    if (!source || !layout) return {}
    const resultImageHeight = source.height * layout.width / source.width
    const gap = Math.max(0, layout.height - (height ?? layout.levels[sheetLevel]))
    const box = mode === 'multi' ? boxes[index] : null
    let resultImageTop = Math.max(0, (gap - resultImageHeight) / 2)
    if (box && resultImageHeight > gap) {
      const centered = gap / 2 - (box.y + box.height / 2) * resultImageHeight
      resultImageTop = Math.max(gap - resultImageHeight, Math.min(0, centered))
    }
    return { resultImageHeight, resultImageTop }
  },

  setSheetLevel(sheetLevel) {
    this.setData({
      sheetLevel, sheetDragHeight: null,
      ...this.resultImagePosition(this.data.selectedIndex, this._resultLayout?.levels[sheetLevel]),
    })
  },

  toggleResultSheet() {
    if (Date.now() < (this._sheetIgnoreTap || 0)) return
    this.setSheetLevel(this.data.sheetLevel === 'high' ? 'mid' : 'high')
  },

  onResultSheetTouchStart(event) {
    this.startSheetDrag(event)
  },

  onResultSheetTouchMove(event) {
    this.moveSheetDrag(event)
  },

  onResultSheetTouchEnd() {
    this.finishSheetDrag()
  },

  onResultSheetTouchCancel() {
    this.finishSheetDrag(true)
  },

  onAnswerScroll(event) {
    this._answerScrollTop = event.detail.scrollTop
  },

  onAnswerTouchStart(event) {
    if ((this._answerScrollTop || 0) <= 1 || this.data.sheetLevel !== 'high') this.startSheetDrag(event, true)
  },

  onAnswerTouchMove(event) {
    if (this._sheetDrag?.fromBody) this.moveSheetDrag(event)
  },

  onAnswerTouchEnd() {
    if (this._sheetDrag?.fromBody) this.finishSheetDrag()
  },

  onAnswerTouchCancel() {
    if (this._sheetDrag?.fromBody) this.finishSheetDrag(true)
  },

  startSheetDrag(event, fromBody = false) {
    if (!this._resultLayout || event.touches.length !== 1) return
    const { clientX, clientY } = event.touches[0]
    this._sheetDrag = { x: clientX, y: clientY, fromBody, level: this.data.sheetLevel, active: false }
  },

  moveSheetDrag(event) {
    const drag = this._sheetDrag
    const layout = this._resultLayout
    const touch = event.touches[0]
    if (!drag || !layout || !touch) return
    const dy = touch.clientY - drag.y
    if (!drag.active) {
      const dx = touch.clientX - drag.x
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return
      const bodyCanDrag = dy < 0 ? drag.level !== 'high' : (this._answerScrollTop || 0) <= 1
      if (Math.abs(dx) >= Math.abs(dy) || (drag.fromBody && !bodyCanDrag)) {
        this._sheetDrag = null
        return
      }
      drag.active = true
    }
    const { low, high } = layout.levels
    const height = Math.round(Math.max(low, Math.min(high, layout.levels[drag.level] - dy)))
    if (height !== this.data.sheetDragHeight) {
      this.setData({ sheetDragHeight: height, ...this.resultImagePosition(this.data.selectedIndex, height) })
    }
  },

  finishSheetDrag(cancelled = false) {
    const drag = this._sheetDrag
    this._sheetDrag = null
    if (!drag?.active || !this._resultLayout) return
    if (!drag.fromBody) this._sheetIgnoreTap = Date.now() + 220
    const height = this.data.sheetDragHeight
    const { levels } = this._resultLayout
    let target = drag.level
    if (!cancelled && Number.isFinite(height)) {
      target = Object.keys(levels).reduce((best, level) =>
        Math.abs(levels[level] - height) < Math.abs(levels[best] - height) ? level : best, target)
      if (target === drag.level && Math.abs(levels[target] - height) >= 24) {
        const order = ['low', 'mid', 'high']
        target = order[order.indexOf(target) + Math.sign(height - levels[target])] || target
      }
    }
    this.setSheetLevel(target)
  },

  setSolveResult(index, result) {
    this.setData({ [`results[${index}]`]: { number: index + 1, ...result } })
  },

  async runSolve(index, jobs) {
    if (this.data.busy || !this.hasScope()) return
    const task = {}
    this._task = task
    const current = () => this._active && this._task === task && this.hasScope()
    this.setData({
      busy: true, busyText: this._submission?.ready && !this._submission.expired
        ? '正在准备解题…' : '正在确认解题次数…',
      error: '',
    })
    if (!jobs) this.setSolveResult(index, { status: 'running' })
    try {
      const submission = await this.getSubmission(task, current)
      if (!current()) return
      if (!submission) {
        if (!jobs) this.setSolveResult(index, { status: 'failed', error: '完成视频后可重新解题。' })
        return
      }
      if (jobs) {
        this._jobs = jobs
        this._prepared = jobs.map(() => null)
        if (this.data.cameraOpen) this.resetCamera()
        this._answerScrollTop = 0
        this._resultLayout = null
        this._sheetDrag = null
        const multi = this.data.mode === 'multi'
        this.setData({
          phase: 'result', selectedIndex: 0, sheetLevel: multi ? 'mid' : 'high', sheetDragHeight: null,
          resultImageTop: 0, resultImageHeight: 0,
          results: jobs.map((_, item) => ({ number: item + 1, status: 'idle' })),
          submitted: jobs.map(() => ''),
          source: multi ? this._source : null,
        }, () => this.updateResultLayout())
      }
      this.setData({ busyText: '正在解题…' })
      await this.solveJob(index, current, submission)
    } catch (error) {
      if (!current()) return
      const message = failureText(error, SOLVE_ERROR)
      if (jobs && this.data.phase !== 'result') this.setData({ error: message })
      else this.setSolveResult(index, { status: 'failed', error: message })
    } finally {
      if (this._task === task) {
        this._task = null
        this.setData({ busy: false, busyText: '' })
        const selected = this.data.selectedIndex
        if (this._visible && this.data.phase === 'result' && selected !== index && this.data.results[selected]?.status === 'idle') {
          void this.runSolve(selected)
        } else if (this.data.phase === 'capture') this.startCamera()
      }
    }
  },

  async solveJob(index, current, submission) {
    this.setSolveResult(index, { status: 'running' })
    try {
      if (!this._prepared[index]) {
        const canvas = await selectCanvas(this)
        if (!current()) return
        const photo = this.trackFile(await composePhoto(canvas, this._jobs[index]), current)
        if (!current()) return
        this._prepared[index] = photo
      }
      const photo = this._prepared[index]
      this.setData({
        [`submitted[${index}]`]: photo.path,
        ...(this.data.mode === 'multi' ? {} : { source: photo }),
      }, () => this.updateResultLayout())
      const result = await requestPhotoSolving('solve', photo.path, this.data.categoryId, this._scope, submission.id)
      if (!current()) return
      const viewport = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      const sections = await solutionSections(result, {
        maxInlineWidth: Math.floor(viewport.windowWidth * 0.82),
        saveImage: data => this.saveFormulaImage(data, current),
      })
      if (!current()) return
      if (!sections.length) throw new Error('这张照片未返回解题信息，请调整题框或重试。')
      this.setSolveResult(index, { status: 'complete', sections, learning: result?.learning === true })
    } catch (error) {
      if (error?.code === PERMIT_REQUIRED) submission.expired = true
      if (error?.code === AD_REQUIRED) {
        submission.ready = false
        submission.watched = false
      }
      if (current()) this.setSolveResult(index, { status: 'failed', error: failureText(error, SOLVE_ERROR) })
    }
  },

  saveFormulaImage(data, current) {
    if (!current()) return ''
    const path = wx.env.USER_DATA_PATH + '/formula-' + makeSubmissionId() + '.png'
    return new Promise(resolve => wx.getFileSystemManager().writeFile({
      filePath: path, data, encoding: 'base64',
      success: () => {
        this.trackFile({ path }, current)
        resolve(current() ? path : '')
      },
      fail: () => { releaseJpeg(path); resolve('') },
    }))
  },

  onFormulaError(event) {
    const { question, section, part, path } = event.currentTarget.dataset
    const formula = this.data.results[question]?.sections?.[section]?.parts?.[part]
    if (!this._active || !formula || formula.src !== path) return
    this.setData({ [`results[${question}].sections[${section}].parts[${part}].src`]: '' })
  },

  retrySolve(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (!this.hasScope() || this.data.busy || this.data.results[index]?.status !== 'failed') return
    return this.runSolve(index)
  },

  previewQuestion(event) {
    const current = event.currentTarget.dataset.path
    if (current) wx.previewImage({ current, urls: [...new Set([current, this.data.source?.path, ...this.data.submitted].filter(Boolean))] })
  },

  retake() {
    if (this.data.phase !== 'result' || !this.hasScope()) return
    this._task?.ad?.cancel()
    this._task?.resume?.(false)
    this._task = null
    this._source = null
    this._jobs = null
    this._prepared = null
    this._crossParts = []
    this._submission = null
    this.clearFiles()
    this.setData({
      phase: 'capture', photos: [], source: null, boxes: [], activeBoxIndex: -1, selectedIndex: 0,
      submitted: [], results: [], remainingUses: null, error: '', busy: false, busyText: '',
      cameraIssue: '', cameraPermission: false,
    })
    this.startCamera(true)
  },
})
