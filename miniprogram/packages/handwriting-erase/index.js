const {
  request, requestHandwritingErase, requestHandwritingCut,
  requestHandwritingEraseAccess, compressImageForUpload,
} = require('../../utils/api')
const { canUseTools } = require('../../utils/navigation')
const { MAX_WORKSHEET_PAGES, CAMERA_RESULT, WORKSHEET_CAPTURE_ACCEPTED, openWorksheetCapture } = require('../../utils/photo-picker')
const { startToolAd, toolAdFailureMessage, MEMBER_AD_EXEMPT } = require('../../utils/tool-rewarded-ad')
const { getToolMembershipStatus } = require('../../utils/tool-membership')
const { HANDWRITING_ERASE_TOOL_KEY, isToolKey } = require('../../utils/tool-registry')

const PAGE_LIMIT = MAX_WORKSHEET_PAGES
const MAX_ERASE_UPLOAD_BYTES = 3 * 1024 * 1024
const MAX_CUT_UPLOAD_BYTES = 5 * 1024 * 1024
const UNAVAILABLE = '这个工具当前不可用。'
const ACCESS_ERRORS = ['NOT_BOUND', 'ORG_CHANGED', 'UNAUTHENTICATED', 'FORBIDDEN']
const BOX_TOUCH_SLOP = 24
const BOX_EDGE_INSET = 4.95
const BOX_MINIMUM = 16

function newSubmissionId() {
  const part = () => Math.floor(Math.random() * 0x100000000).toString(36).padStart(7, '0')
  return 'erase_' + Date.now().toString(36) + '_' + part() + part() + part()
}

function invoke(method, options) {
  return new Promise((resolve, reject) => wx[method]({ ...options, success: resolve, fail: reject }))
}

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value))
}

function validBoxes(boxes) {
  if (!Array.isArray(boxes)) return []
  return boxes.flatMap(box => {
    if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)) return []
    const x = clamp(box.x)
    const y = clamp(box.y)
    const width = clamp(box.x + box.width) - x
    const height = clamp(box.y + box.height) - y
    return width > 0 && height > 0 ? [{ x, y, width, height }] : []
  })
}

function questionOrder(left, right) {
  const rowTolerance = Math.min(left.height, right.height) / 2
  return Math.abs(left.y - right.y) < rowTolerance ? left.x - right.x : left.y - right.y
}

function containsPoint(box, point) {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height
}

function boxHandle(box, point, frame) {
  const slopX = BOX_TOUCH_SLOP / frame.width
  const slopY = BOX_TOUCH_SLOP / frame.height
  const right = box.x + box.width
  const bottom = box.y + box.height
  if (point.x < box.x - slopX || point.x > right + slopX || point.y < box.y - slopY || point.y > bottom + slopY) return ''
  const insideX = Math.min(slopX, box.width * .3)
  const insideY = Math.min(slopY, box.height * .3)
  const horizontal = point.x <= box.x + insideX ? 'w' : point.x >= right - insideX ? 'e' : ''
  const vertical = point.y <= box.y + insideY ? 'n' : point.y >= bottom - insideY ? 's' : ''
  return vertical + horizontal || 'move'
}

function boxAxis(start, end, delta, size, move, leading, trailing) {
  const span = end - start
  const inset = Math.min(BOX_EDGE_INSET / size, .1)
  const minSpan = Math.min(BOX_MINIMUM / size, 1 - 2 * inset)
  if (move) {
    const minStart = Math.min(inset, 1 - span)
    const from = clamp(start + delta, minStart, Math.max(minStart, 1 - inset - span))
    return [from, span]
  }
  if (leading) {
    const maxStart = Math.max(0, end - minSpan)
    const from = clamp(start + delta, Math.min(inset, maxStart), maxStart)
    return [from, end - from]
  }
  if (trailing) {
    const minEnd = Math.min(1, start + minSpan)
    return [start, clamp(end + delta, minEnd, Math.max(1 - inset, minEnd)) - start]
  }
  return [start, span]
}

function unlink(filePath) {
  wx.getFileSystemManager().unlink({ filePath, fail: () => {} })
}

function isPermitError(error) {
  return error?.code === 'HANDWRITING_ERASE_PERMIT_REQUIRED' || error?.code === 'PHOTO_SOLVING_PERMIT_REQUIRED'
}

function isAdError(error) {
  return error?.code === 'HANDWRITING_ERASE_AD_REQUIRED' || error?.code === 'PHOTO_SOLVING_AD_REQUIRED'
}

class EraseAdError extends Error {}

function settled(status) {
  return status === 'done' || status === 'failed'
}

Page({
  data: {
    phase: 'loading', categoryId: '', pages: [], pageIndex: 0, busy: false, processing: false, busyText: '',
    pageLimit: PAGE_LIMIT, hasSettledPage: false,
    error: '', loadRetry: false, comparing: false, remainingUses: null, accessHint: '',
    selecting: false, selectedQuestions: [], frame: null, cutLoading: false, cutError: '',
    editing: false, editorBoxes: [], editBoxId: '', headerTop: 26,
  },

  onLoad({ org = '', categoryId, from } = {}) {
    this._active = true
    this._organization = org
    this._categoryId = categoryId
    this._fromCapture = from === 'capture'
    this._uploads = new Map()
    this._files = new Set()
    this._cutRequests = new Map()
    this._pageId = 0
    this._boxId = 0
    const top = wx.getWindowInfo?.().statusBarHeight || 0
    const menu = wx.getMenuButtonBoundingClientRect?.()
    this.setData({ headerTop: Math.max(top, menu?.bottom || 0) })
    if (this._fromCapture) this.receiveCapture()
    else void this.loadTool()
  },

  onShow() {
    this._visible = true
    if (this._scope && !this.hasScope()) return this.showUnavailable()
    this._task?.resume?.(true)
  },

  onHide() {
    this._visible = false
    const ad = this._task?.ad
    if (ad && !ad.isOpening()) ad.cancel()
    if (this.data.comparing) this.stopComparing()
  },

  onResize() {
    this.measureFrame()
  },

  onUnload() {
    this._active = false
    this._visible = false
    this.stopCaptureHandoff()
    this.stopTask()
    this.clearFiles()
  },

  receiveCapture() {
    this._captureScope = getApp().getRequestScope()
    this._captureChannel = this.getOpenerEventChannel()
    const missing = () => this.showUnavailable('未收到照片，请返回相机重试。')
    this._receiveBatch = photos => {
      this.stopCaptureHandoff()
      if (!this._active) return
      const paths = Array.isArray(photos) ? photos.filter(path => typeof path === 'string' && path) : []
      this._capturedPhotos = [...new Set(paths)].slice(0, PAGE_LIMIT)
      if (!this._capturedPhotos.length) return missing()
      void this.loadTool()
    }
    this._captureTimer = setTimeout(() => {
      this.stopCaptureHandoff()
      if (this._active) missing()
    }, 5000)
    this._captureChannel?.on(CAMERA_RESULT, this._receiveBatch)
  },

  stopCaptureHandoff() {
    clearTimeout(this._captureTimer)
    if (this._receiveBatch) this._captureChannel?.off(CAMERA_RESULT, this._receiveBatch)
    this._receiveBatch = null
  },

  stopTask() {
    this._task?.ad?.cancel()
    this._task?.resume?.(false)
    this._task = null
    this._boxGesture = null
    this._cutRequests.clear()
  },

  clearFiles() {
    for (const path of this._files) unlink(path)
    this._files.clear()
  },

  dropFile(path) {
    if (path && this._files.delete(path)) unlink(path)
  },

  hasScope(scope = this._scope) {
    const app = getApp()
    const session = app.globalData.session
    const current = app.getRequestScope()
    return Boolean(scope && scope.id === current.id && scope.revision === current.revision
      && scope.id === this._organization && canUseTools(session))
  },

  handleUnavailable(error) {
    if (!this.hasScope() || error?.status === 401 || ACCESS_ERRORS.includes(error?.code)) {
      this.showUnavailable(error?.message || UNAVAILABLE)
      return true
    }
    return false
  },

  showUnavailable(error = UNAVAILABLE, loadRetry = false) {
    this.stopTask()
    this._scope = null
    this._uploads.clear()
    this.clearFiles()
    this.setData({
      phase: 'unavailable', error, loadRetry, busy: false, processing: false, busyText: '', pages: [], pageIndex: 0,
      comparing: false, selecting: false, selectedQuestions: [], editing: false, editorBoxes: [], hasSettledPage: false,
      cutLoading: false, cutError: '', frame: null, editBoxId: '',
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
      if (!this.hasScope(this._captureScope || scope)) return this.showUnavailable()
      const { enabled, categories } = await request('listTools')
      if (!latest()) return
      if (!this.hasScope(scope) || enabled !== true) return this.showUnavailable()
      const tool = Array.isArray(categories) && categories.find(item => item.id === categoryId)?.tools
        ?.find(item => item.key === HANDWRITING_ERASE_TOOL_KEY)
      if (!tool) return this.showUnavailable()
      this._scope = scope
      const { freeUses, rewardUses } = tool.handwritingEraseAd || {}
      const session = app.globalData.session
      const usesAds = tool.adEnabled === true && tool.adProbability !== 0
        && !(session.role === 'teacher' && tool.teacherAdExempt === true)
      const accessHint = usesAds && Number.isInteger(freeUses) && Number.isInteger(rewardUses) && rewardUses > 0
        ? '免费额度 ' + freeUses + ' 页，观看视频可解锁 ' + rewardUses + ' 页。' : ''
      if (this._fromCapture) {
        this.setData({ categoryId, accessHint, busy: true, busyText: '正在读取照片…' })
        const current = () => latest() && this.hasScope(scope)
        let installed
        try {
          installed = await this.setCapturedPhotos(this._capturedPhotos, current)
        } catch {
          if (current()) this.showUnavailable('无法读取照片，请重试或返回相机。', true)
          else if (latest()) this.showUnavailable()
          return
        }
        if (!latest()) return
        if (!installed || !current()) return this.showUnavailable()
        this._capturedPhotos = null
        this._captureChannel?.emit(WORKSHEET_CAPTURE_ACCEPTED)
        return
      }
      this.setData({ phase: 'input', categoryId, error: '', accessHint }, () => {
        if (!this._captureOpened) {
          this._captureOpened = true
          void this.pickPhotos(null, true)
        }
      })
    } catch (error) {
      if (!latest()) return
      const denied = [401, 403].includes(error?.status) || ACCESS_ERRORS.includes(error?.code)
      this.showUnavailable(denied ? UNAVAILABLE : error?.message || '暂时无法加载试卷手写擦除，请重试。', !denied)
    }
  },

  goBack() {
    wx.navigateBack({
      fail: () => wx.switchTab({ url: canUseTools(getApp().globalData.session) ? '/pages/tools/index' : '/pages/home/index' }),
    })
  },

  navigateBack() {
    if (this.data.phase === 'result') this.backFromResult()
    else if (!this.data.busy) this.goBack()
  },

  async pickPhotos(event, initial = false) {
    if (!this.hasScope() || this.data.busy || this.data.cutLoading || this.data.selecting) return
    const source = event?.currentTarget?.dataset?.source === 'album' ? 'album' : 'camera'
    const scope = this._scope
    const current = () => this._active && this.hasScope(scope)
    let confirmed = false
    this.setData({ busy: true, busyText: '正在读取照片…', error: '' })
    try {
      const photos = await openWorksheetCapture(PAGE_LIMIT, source)
      if (!current()) return
      if (!photos.length) {
        if (initial) this.goBack()
        return
      }
      confirmed = await this.setCapturedPhotos(photos, current)
    } catch {
      if (current()) this.setData({ error: '无法读取照片，请重新拍摄或选择。' })
    } finally {
      if (!confirmed && current()) this.setData({ busy: false, busyText: '' })
    }
  },

  async setCapturedPhotos(photos, current) {
    const pages = await Promise.all(photos.slice(0, PAGE_LIMIT).map(async original => {
      const { width, height } = await invoke('getImageInfo', { src: original })
      return { key: 'page-' + ++this._pageId, original, originalWidth: width, originalHeight: height,
        width, height, status: 'pending', path: '', error: '', boxes: [] }
    }))
    if (!current()) return false
    this.clearFiles()
    this._uploads.clear()
    this._cutRequests.clear()
    this.setData({ phase: 'result', pages, pageIndex: 0, selectedQuestions: [], frame: null, busy: false,
      hasSettledPage: false, cutLoading: false, cutError: '' }, () => {
      if (!current()) return
      this.measureFrame()
      this.erasePages()
    })
    return true
  },

  async saveResult(data, current) {
    const header = typeof data === 'string' && /^data:image\/(jpeg|jpg|png|webp);base64,/i.exec(data)
    if (!header || data.length <= header[0].length) throw new Error('服务未返回可读取的试卷图片，请重试。')
    const format = header[1].toLowerCase()
    const path = wx.env.USER_DATA_PATH + '/' + newSubmissionId() + '.' + (format === 'jpeg' ? 'jpg' : format)
    try {
      await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({
        filePath: path, data: data.slice(header[0].length), encoding: 'base64', success: resolve, fail: reject,
      }))
      const { width, height } = await invoke('getImageInfo', { src: path })
      if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) throw new Error()
      if (!current()) {
        unlink(path)
        return null
      }
      this._files.add(path)
      return { path, width, height }
    } catch {
      unlink(path)
      throw new Error('无法读取清除后的试卷图片，请重试。')
    }
  },

  async acquirePermit(submission, task, current) {
    if (submission.ready) return true
    const access = action => requestHandwritingEraseAccess(action, this.data.categoryId, submission.id, this._scope)
    let permit = await access(submission.watched ? 'reward' : 'prepare')
    if (!current()) return false
    if (permit?.state === 'ad_required' && (await getToolMembershipStatus()).lifetimeMember === true) {
      if (!current()) return false
      permit = await access('prepare')
      if (permit?.state !== 'ready') throw new Error('暂时无法确认会员权益，请重试。')
    }
    if (!current()) return false
    if (permit?.state === 'ad_required') {
      const { rewardUses } = permit
      if (!Number.isInteger(rewardUses) || rewardUses < 1) throw new Error('暂时无法读取擦除次数，请重试。')
      if (!this._visible) return false
      const choice = await invoke('showModal', {
        title: '解锁试卷手写擦除', content: '完整观看一段视频，可解锁 ' + rewardUses + ' 页（含当前页）。',
        confirmText: '看视频', cancelText: '暂不观看',
      }).catch(() => null)
      const canShow = () => current() && this._visible
      if (!choice?.confirm || !canShow()) return false
      this.setData({ busyText: '正在加载视频…' })
      const ad = startToolAd(canShow)
      task.ad = ad
      const outcome = await ad.done
      task.ad = null
      if (!current()) return false
      if (outcome !== true && outcome !== MEMBER_AD_EXEMPT) {
        const failure = ad.getFailure()
        if (failure) throw new EraseAdError(toolAdFailureMessage(failure))
        return false
      }
      submission.watched = outcome === true
      this.setData({ busyText: '正在确认擦除次数…' })
      permit = await access(submission.watched ? 'reward' : 'prepare')
    }
    if (!current()) return false
    if (permit?.state !== 'ready') throw new Error('暂时无法确认擦除次数，请重试。')
    submission.ready = true
    this.setData({ remainingUses: permit.exempt !== true && Number.isInteger(permit.remaining) ? permit.remaining : null })
    if (this._visible) return true
    const resumed = await new Promise(resolve => { task.resume = resolve })
    task.resume = null
    return resumed && current()
  },

  updatePage(index, fields) {
    const update = {}
    for (const [key, value] of Object.entries(fields)) update['pages[' + index + '].' + key] = value
    if (fields.status) update.hasSettledPage = this.data.pages.some((page, position) =>
      settled(position === index ? fields.status : page.status))
    this.setData(update)
  },

  erasePages() {
    const pending = this.data.pages.map((item, index) => item.status === 'done' ? -1 : index).filter(index => index >= 0)
    if (pending.length) void this.runErase(pending)
    else if (this.data.pages.length) this.setData({ phase: 'result' })
  },

  retryPage() {
    if (this.data.pages[this.data.pageIndex]?.status !== 'done') void this.runErase([this.data.pageIndex])
  },

  async runErase(indexes) {
    if (!this.hasScope() || this.data.busy || this.data.cutLoading || this.data.selecting || !indexes.length) return
    const task = {}
    this._task = task
    const current = () => this._active && this._task === task && this.hasScope()
    this.setData({ phase: 'result', pageIndex: indexes[0], busy: true, processing: true, error: '', comparing: false }, () => this.measureFrame())
    try {
      for (const index of indexes) {
        if (!current()) return
        const item = this.data.pages[index]
        const upload = this._uploads.get(item.key) || { id: newSubmissionId() }
        this._uploads.set(item.key, upload)
        this.updatePage(index, { status: 'working', error: '' })
        this.setData({ busyText: '正在确认第 ' + (index + 1) + ' 页的擦除次数…' })
        try {
          if (!upload.path) upload.path = await compressImageForUpload(item.original, MAX_ERASE_UPLOAD_BYTES)
          if (!current()) return
          if (!await this.acquirePermit(upload, task, current)) {
            if (current()) this.updatePage(index, { status: 'pending' })
            break
          }
          if (!current()) return
          this.setData({ busyText: '正在擦除第 ' + (index + 1) + ' 页…' })
          const result = await requestHandwritingErase(upload.path, this.data.categoryId, upload.id, this._scope)
          if (!current()) return
          const clean = await this.saveResult(result?.imageBase64, current)
          if (clean && current()) {
            this.updatePage(index, { ...clean, status: 'revealing' })
            await new Promise(resolve => setTimeout(resolve, 900))
            if (current()) {
              this.updatePage(index, { status: 'done' })
              if (this.data.pageIndex === index) this.measureFrame()
              void this.loadBoxes(index)
            }
          }
        } catch (error) {
          if (!current() || this.handleUnavailable(error)) return
          if (error instanceof EraseAdError) {
            this.updatePage(index, { status: 'failed', error: error.message })
            break
          }
          if (isPermitError(error) || isAdError(error)) {
            upload.ready = false
            upload.watched = false
          }
          this.updatePage(index, { status: 'failed', error: isAdError(error)
            ? '擦除次数不足，请完成激励视频后重试。' : '网络不稳定或服务繁忙，请重试。' })
        }
      }
    } finally {
      if (this._task === task) {
        this._task = null
        this.setData({ busy: false, processing: false, busyText: '' })
      }
    }
  },

  async removePage() {
    if (!this.hasScope() || this.data.busy || this.data.cutLoading || this.data.selecting || this.data.pages.length < 2) return
    const { pages, pageIndex } = this.data
    const item = pages[pageIndex]
    if (!item) return
    const scope = this._scope
    const answer = await invoke('showModal', { title: '删除此页', confirmText: '删除', confirmColor: '#806000' }).catch(() => null)
    if (!answer?.confirm || !this._active || !this.hasScope(scope) || this.data.busy || this.data.selecting ||
      this.data.pages[this.data.pageIndex]?.key !== item.key) return
    this._uploads.delete(item.key)
    this._cutRequests.delete(item.key)
    this.dropFile(item.path)
    const remaining = pages.filter(page => page.key !== item.key)
    this.setData({
      pages: remaining, pageIndex: Math.min(pageIndex, Math.max(remaining.length - 1, 0)),
      phase: remaining.length ? this.data.phase : 'input', comparing: false, error: '',
      hasSettledPage: remaining.some(page => settled(page.status)),
    }, () => this.measureFrame())
    this.questionList(this.data.selectedQuestions.filter(selection => selection.pageKey !== item.key))
  },

  changePage(event) {
    this.showPage(event.detail.current)
  },

  turnPage(event) {
    this.showPage(this.data.pageIndex + Number(event.currentTarget.dataset.step))
  },

  showPage(index) {
    if (this.data.editing || !Number.isInteger(index) || index < 0 || index >= this.data.pages.length || index === this.data.pageIndex) return
    this._boxGesture = null
    this.setData({
      pageIndex: index, comparing: false, error: '', frame: null, cutError: '',
    }, () => {
      this.measureFrame()
      this.syncCutState()
      if (this.data.selecting) void this.loadBoxes(index)
    })
  },

  compareOriginal() {
    if (!this.data.selecting && this.data.pages[this.data.pageIndex]?.path) {
      this.setData({ comparing: true }, () => this.measureFrame())
    }
  },

  stopComparing() {
    if (this.data.comparing) this.setData({ comparing: false }, () => this.measureFrame())
  },

  async enterSelection() {
    if (!this.hasScope() || this.data.busy || this.data.selecting || this.data.pages[this.data.pageIndex]?.status !== 'done') return
    this.setData({ selecting: true, comparing: false, frame: null, error: '', cutError: '' }, () => this.measureFrame())
    await this.loadBoxes(this.data.pageIndex)
  },

  leaveSelection() {
    this._boxGesture = null
    this.setData({ selecting: false, editing: false, editorBoxes: [], cutLoading: false, cutError: '', editBoxId: '' })
  },

  backFromResult() {
    if (!this.hasScope() || (this.data.busy && !this.data.processing)) return
    if (this._fromCapture && !this.data.editing && !this.data.selecting) {
      this.stopTask()
      this.goBack()
      return
    }
    if (this.data.processing) {
      const pages = this.data.pages.map(page => {
        if (page.status === 'working') return { ...page, status: 'pending' }
        if (page.status === 'revealing') return { ...page, status: 'done' }
        return page
      })
      this.stopTask()
      this.setData({ busy: false, processing: false, busyText: '', pages, cutLoading: false, cutError: '',
        hasSettledPage: pages.some(page => settled(page.status)) }, () => this.pickPhotos())
      return
    }
    if (this.data.editing) {
      void this.discardEditing()
    } else if (this.data.selecting) {
      this.leaveSelection()
    } else {
      this._cutRequests.clear()
      this.setData({ cutLoading: false, cutError: '' }, () => this.pickPhotos())
    }
  },

  syncCutState() {
    if (!this._active) return
    const page = this.data.selecting && this.data.pages[this.data.pageIndex]
    const loading = Boolean(page && this._cutRequests.has(page.key))
    this.setData({ cutLoading: loading, cutError: page && !loading ? page.cutError || '' : '' })
  },

  loadBoxes(index) {
    const item = this.data.pages[index]
    if (item?.status !== 'done' || !item.path || item.boxesLoaded) {
      this.syncCutState()
      return
    }
    let attempt = this._cutRequests.get(item.key)
    if (!attempt) {
      attempt = {}
      this._cutRequests.set(item.key, attempt)
      attempt.promise = this.requestBoxes(item, attempt, this._scope)
    }
    this.syncCutState()
    return attempt.promise
  },

  async requestBoxes(item, attempt, scope) {
    const current = () => this._active && this._cutRequests.get(item.key) === attempt && this.hasScope(scope)
    const pageIndex = () => this.data.pages.findIndex(page => page.key === item.key && page.path === item.path)
    try {
      const source = await compressImageForUpload(item.path, MAX_CUT_UPLOAD_BYTES)
      if (!current()) return
      const result = await requestHandwritingCut(source, this.data.categoryId, scope)
      if (!current()) return
      const index = pageIndex()
      if (index < 0) return
      const boxes = validBoxes(result?.boxes).map(box => ({ ...box, id: 'q-' + ++this._boxId }))
      const combined = [...boxes, ...this.data.pages[index].boxes].sort(questionOrder)
      this.updatePage(index, { boxesLoaded: true, boxes: combined, cutError: '' })
    } catch (error) {
      if (current() && !this.handleUnavailable(error)) {
        const index = pageIndex()
        if (index >= 0) this.updatePage(index, { cutError: '无法自动识别题框，可手动添加。' })
      }
    } finally {
      if (this._cutRequests.get(item.key) === attempt) {
        this._cutRequests.delete(item.key)
        if (this.hasScope(scope)) this.syncCutState()
      }
    }
  },

  measureFrame() {
    const index = this.data.pageIndex
    const item = this.data.pages[index]
    if (!item?.width || !item?.height) return
    wx.createSelectorQuery().in(this).select('.erase-slide--active .erase-paper-stage').boundingClientRect(rect => {
      if (!this._active || this.data.pages[index]?.key !== item.key || this.data.pageIndex !== index || !rect?.width || !rect.height) return
      const original = this.data.comparing || !item.path || item.status === 'revealing'
      const sourceWidth = original ? item.originalWidth || item.width : item.width
      const sourceHeight = original ? item.originalHeight || item.height : item.height
      const ratio = Math.min(rect.width / sourceWidth, rect.height / sourceHeight)
      const width = sourceWidth * ratio
      const height = sourceHeight * ratio
      this._frameOrigin = { x: rect.left + (rect.width - width) / 2, y: rect.top + (rect.height - height) / 2 }
      this.setData({ frame: { width, height } })
    }).exec()
  },

  questionList(selections) {
    this.setData({
      selectedQuestions: selections,
      pages: this.data.pages.map(page => ({
        ...page,
        boxes: page.boxes.map(box => ({
          ...box, number: selections.findIndex(item => item.pageKey === page.key && item.boxId === box.id) + 1,
        })),
      })),
    })
  },

  toggleQuestion(event) {
    if (!this.data.selecting || this.data.editing || this.data.cutLoading || this.data.busy) return
    const boxId = event.currentTarget.dataset.id
    const page = this.data.pages[this.data.pageIndex]
    if (!page?.boxes.some(box => box.id === boxId)) return
    const items = this.data.selectedQuestions
    const selected = items.findIndex(item => item.pageKey === page.key && item.boxId === boxId)
    this.questionList(selected < 0 ? [...items, { pageKey: page.key, boxId }] : items.filter((_, index) => index !== selected))
  },

  enterEditing() {
    const page = this.data.pages[this.data.pageIndex]
    if (!page?.path || !this.data.selecting || this.data.cutLoading || this.data.busy || this.data.editing) return
    this._editDirty = false
    this.setData({
      editing: true, editorBoxes: page.boxes.map(box => ({ ...box })),
      editBoxId: page.boxes[0]?.id || '', cutError: '',
    }, () => this.measureFrame())
  },

  leaveEditing() {
    this._editDirty = false
    this._boxGesture = null
    this.setData({ editing: false, editorBoxes: [], editBoxId: '' }, () => this.measureFrame())
  },

  async discardEditing() {
    if (this._editDirty) {
      if (this._confirmingEdit) return
      this._confirmingEdit = true
      const answer = await invoke('showModal', {
        title: '放弃题框编辑？', confirmText: '放弃', confirmColor: '#806000',
      }).catch(() => null)
      this._confirmingEdit = false
      if (!answer?.confirm || !this._active || !this.data.editing) return
    }
    this.leaveEditing()
  },

  commitEditing() {
    if (!this.data.editing) return
    if (this._editDirty) {
      const index = this.data.pageIndex
      const page = this.data.pages[index]
      const boxes = this.data.editorBoxes.slice().sort(questionOrder)
      const kept = new Set(boxes.map(box => box.id))
      this.updatePage(index, { boxes })
      this.questionList(this.data.selectedQuestions.filter(item => item.pageKey !== page.key || kept.has(item.boxId)))
    }
    this.leaveEditing()
  },

  addBox() {
    if (!this.data.editing) return
    this._boxGesture = null
    const id = 'q-' + ++this._boxId
    const editorBoxes = [...this.data.editorBoxes, { id, x: .1, y: .08, width: .8, height: .18 }]
    this._editDirty = true
    this.setData({ editorBoxes, editBoxId: id })
  },

  deleteBox() {
    const { editing, editorBoxes, editBoxId } = this.data
    if (!editing || !editBoxId) return
    const index = editorBoxes.findIndex(box => box.id === editBoxId)
    if (index < 0) return
    this._boxGesture = null
    const remaining = editorBoxes.filter(box => box.id !== editBoxId)
    this._editDirty = true
    this.setData({ editorBoxes: remaining, editBoxId: remaining[Math.min(index, remaining.length - 1)]?.id || '' })
  },

  framePoint(touch) {
    const frame = this.data.frame
    const origin = this._frameOrigin
    if (!frame || !origin || !touch) return null
    return { x: (touch.clientX - origin.x) / frame.width, y: (touch.clientY - origin.y) / frame.height }
  },

  startBox(event) {
    if (!this.data.editing || this.data.busy || event.touches.length !== 1) return
    this._boxGesture = null
    const point = this.framePoint(event.touches[0])
    if (!point) return
    const { editorBoxes, editBoxId, frame } = this.data
    const index = editorBoxes.findIndex(box => box.id === editBoxId)
    const box = editorBoxes[index]
    const handle = box && boxHandle(box, point, frame)
    if (handle) {
      this._boxGesture = { point, index, box: { ...box }, dirty: this._editDirty, handle }
      return
    }
    for (let candidate = editorBoxes.length - 1; candidate >= 0; candidate -= 1) {
      if (containsPoint(editorBoxes[candidate], point)) {
        this.setData({ editBoxId: editorBoxes[candidate].id })
        return
      }
    }
  },

  moveBox(event) {
    const gesture = this._boxGesture
    if (!gesture || event.touches.length !== 1) return
    const point = this.framePoint(event.touches[0])
    if (!point) return
    const { box, handle, index } = gesture
    const frame = this.data.frame
    const dx = point.x - gesture.point.x
    const dy = point.y - gesture.point.y
    if (Math.abs(dx) + Math.abs(dy) < .001) {
      this._editDirty = gesture.dirty
      this.setData({ ['editorBoxes[' + index + ']']: box })
      return
    }
    const moving = handle === 'move'
    const [x, width] = boxAxis(box.x, box.x + box.width, dx, frame.width, moving, handle.includes('w'), handle.includes('e'))
    const [y, height] = boxAxis(box.y, box.y + box.height, dy, frame.height, moving, handle.includes('n'), handle.includes('s'))
    this._editDirty = true
    this.setData({ ['editorBoxes[' + index + ']']: { ...box, x, y, width, height } })
  },

  finishBox() {
    this._boxGesture = null
  },

  cancelBox() {
    const gesture = this._boxGesture
    this._boxGesture = null
    if (!gesture) return
    this._editDirty = gesture.dirty
    this.setData({ ['editorBoxes[' + gesture.index + ']']: gesture.box })
  },

  exportAll() {
    if (!this.hasScope() || this.data.selecting || this.data.editing || !this.data.pages.length) return
    if (this.data.processing) {
      wx.showToast({ title: '手写擦除中，请稍候', icon: 'none' })
      return
    }
    if (this.data.busy) return
    const index = this.data.pages.findIndex(page => page.status !== 'done' || !page.path)
    if (index >= 0) {
      this.showPage(index)
      const page = this.data.pages.length > 1 ? '第' + (index + 1) + '页' : ''
      const message = this.data.pages[index].status === 'failed' ? '擦除失败，请先重试' : '尚未擦除，请先处理'
      wx.showToast({ title: page + message, icon: 'none' })
      return
    }
    void this.exportPdf(this.data.pages.map(page => ({ path: page.path })))
  },

  exportQuestions() {
    const images = this.data.selectedQuestions.flatMap(selection => {
      const page = this.data.pages.find(item => item.key === selection.pageKey)
      const box = page?.boxes.find(item => item.id === selection.boxId)
      return page?.path && box ? [{ path: page.path, box }] : []
    })
    void this.exportPdf(images)
  },

  async exportPdf(entries) {
    if (!this.hasScope() || this.data.busy || this.data.cutLoading || !entries.length) return
    const scope = this._scope
    const current = () => this._active && this.hasScope(scope)
    this.setData({ busy: true, error: '' })
    try {
      const { eventChannel } = await invoke('navigateTo', {
        url: '/packages/handwriting-erase/export-preview',
      })
      if (current()) eventChannel.emit('handwritingExport', { entries, categoryId: this.data.categoryId })
    } catch {
      if (current()) this.setData({ error: '暂时无法打开导出预览，请重试。' })
    } finally {
      if (current()) this.setData({ busy: false, busyText: '' })
    }
  },
})
