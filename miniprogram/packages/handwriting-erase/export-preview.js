const { requestHandwritingRecognition } = require('../../utils/api')
const { canUseTools, getNavigationInsets } = require('../../utils/navigation')
const { isToolKey } = require('../../utils/tool-registry')
const {
  selectExportCanvas, prepareExportImage, recognizeExportImage, layoutExportPages, previewExportPages,
  writeA4Pdf, openA4Pdf, deleteExportFile, deleteExportPdf,
} = require('./pdf')

const PREVIEW_ERROR = '暂时无法预览，请重试。'
const INPUT_MISSING = '导出内容已失效，请返回重新选择。'
const DENIED = '当前账号无法使用试卷手写擦除。'
const ACCESS_ERRORS = ['NOT_BOUND', 'ORG_CHANGED', 'UNAUTHENTICATED', 'FORBIDDEN']

function validEntry(entry, questions) {
  if (!entry || typeof entry.path !== 'string') return false
  const directory = wx.env.USER_DATA_PATH + '/'
  if (!entry.path.startsWith(directory) || !/^[a-z0-9_-]+\.(jpe?g|png|webp)$/i.test(entry.path.slice(directory.length))) return false
  if (!questions) return entry.box === undefined
  const { x, y, width, height } = entry.box || {}
  return [x, y, width, height].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0
    && x + width <= 1.001 && y + height <= 1.001
}

function accessError(error) {
  return error?.status === 401 || error?.status === 403 || ACCESS_ERRORS.includes(error?.code)
}

Page({
  data: {
    topInset: 20, navHeight: 48, pages: [], loading: true, error: '', retryable: false,
    recognizing: false, canExport: false, exporting: false,
  },

  onLoad() {
    this._active = true
    this._scope = getApp().getRequestScope()
    this._files = new Set()
    const { topInset, navHeight } = getNavigationInsets()
    this.setData({ topInset, navHeight })
    this._channel = this.getOpenerEventChannel()
    this._receive = (input) => {
      if (!this._active || this._entries) return
      const { entries, categoryId } = input || {}
      clearTimeout(this._handoff)
      if (!this.hasScope()) return this.denyAccess()
      const questions = Array.isArray(entries) && entries[0]?.box !== undefined
      if (!isToolKey(categoryId) || !Array.isArray(entries) || !entries.length || !entries.every(entry => validEntry(entry, questions))) {
        this.setData({ loading: false, error: INPUT_MISSING })
        return
      }
      this._entries = entries
      this._questions = questions
      this._categoryId = categoryId
      void this.prepare()
    }
    this._handoff = setTimeout(() => {
      if (this._active && !this._entries) this.setData({ loading: false, error: INPUT_MISSING })
    }, 1000)
    this._channel?.on('handwritingExport', this._receive)
  },

  onReady() {
    this._ready = true
    void this.prepare()
  },

  onShow() {
    if (this._entries && !this.hasScope()) this.denyAccess()
  },

  onUnload() {
    this._active = false
    clearTimeout(this._handoff)
    this._channel?.off('handwritingExport', this._receive)
    this.clearFiles()
  },

  hasScope() {
    const app = getApp()
    const current = app.getRequestScope()
    return Boolean(this._scope?.id && current.id === this._scope.id && current.revision === this._scope.revision
      && canUseTools(app.globalData.session) && app.globalData.session.organization?.id === this._scope.id)
  },

  clearFiles() {
    for (const path of this._files) deleteExportFile(path)
    this._files.clear()
    this._paper = []
    deleteExportPdf(this._pdf)
    this._pdf = ''
  },

  denyAccess() {
    clearTimeout(this._handoff)
    this._scope = null
    this._entries = null
    this.clearFiles()
    this.setData({ pages: [], loading: false, error: DENIED, retryable: false, recognizing: false, canExport: false })
  },

  showPages(items) {
    this._paper = layoutExportPages(items, this._questions)
    this.setData({ pages: previewExportPages(this._paper) })
  },

  async prepare() {
    if (!this._active || !this._ready || !this._entries || this._preparing || this.data.canExport) return
    if (!this.hasScope()) return this.denyAccess()
    this._preparing = true
    this.clearFiles()
    this.setData({ pages: [], loading: true, error: '', retryable: false, recognizing: this._questions })
    const scope = this._scope
    const current = () => this._active && this.hasScope()
    const items = []
    try {
      this._canvas = await selectExportCanvas(this)
      for (const entry of this._entries || []) {
        if (!current()) return
        const image = await prepareExportImage(this._canvas, entry, current)
        if (!image) return
        if (!current()) return deleteExportFile(image.path)
        this._files.add(image.path)
        items.push({ image, number: items.length + 1, loading: this._questions })
        this.showPages(items)
      }

      if (this._questions) for (const item of items) {
        if (!current()) return
        let recognition
        try {
          recognition = await recognizeExportImage(this._canvas, item.image, current,
            path => requestHandwritingRecognition(path, this._categoryId, scope))
        } catch (error) {
          if (accessError(error)) throw error
        }
        if (!current()) {
          for (const raster of recognition || []) deleteExportFile(raster.path)
          return
        }
        if (recognition) {
          for (const raster of recognition) this._files.add(raster.path)
          deleteExportFile(item.image.path)
          this._files.delete(item.image.path)
          item.recognition = recognition
        }
        item.loading = false
        this.showPages(items)
      }

      if (current()) this.setData({ canExport: true })
    } catch (error) {
      if (!this._active) return
      if (!this.hasScope() || accessError(error)) this.denyAccess()
      else {
        this.clearFiles()
        this.setData({ pages: [], error: PREVIEW_ERROR, retryable: true })
      }
    } finally {
      this._preparing = false
      if (this._active) {
        if (!this.hasScope()) this.denyAccess()
        else this.setData({ loading: false, recognizing: false })
      }
    }
  },

  goBack() {
    if (this.data.exporting) return
    wx.navigateBack({
      fail: () => wx.switchTab({ url: canUseTools(getApp().globalData.session) ? '/pages/tools/index' : '/pages/home/index' }),
    })
  },

  async exportPdf() {
    if (this.data.exporting || this.data.error) return
    if (!this.hasScope()) return this.denyAccess()
    if (!this.data.canExport) {
      wx.showToast({ title: this.data.recognizing ? '题目识别中，请稍候' : '排版中，请稍候', icon: 'none' })
      return
    }
    const current = () => this._active && this.hasScope()
    this.setData({ exporting: true })
    try {
      if (!this._pdf) {
        const path = await writeA4Pdf(this._paper, this._questions, current)
        if (!path) return
        if (!current()) return deleteExportPdf(path)
        this._pdf = path
      }
      await openA4Pdf(this._pdf, current)
    } catch {
      if (current()) wx.showToast({ title: this._pdf ? 'PDF 已生成，暂时无法打开' : 'PDF 生成失败，请重试', icon: 'none' })
    } finally {
      if (this._active) {
        if (!this.hasScope()) this.denyAccess()
        this.setData({ exporting: false })
      }
    }
  },
})
