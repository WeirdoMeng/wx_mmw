const { canUseTools, getNavigationInsets } = require('../../utils/navigation')
const { MAX_WORKSHEET_PAGES, CAMERA_RESULT, WORKSHEET_CAPTURE_ACCEPTED, chooseAlbum } = require('../../utils/photo-picker')
const { isToolKey } = require('../../utils/tool-registry')

const CAMERA_TIMEOUT = 7000
const REFERENCE_WIDTH = 375
const REFERENCE_GUIDE_TOP = 114
const REFERENCE_GUIDE_HEIGHT = 500

Page({
  data: {
    limit: MAX_WORKSHEET_PAGES, photos: [], cameraGuide: null,
    cameraOpen: false, cameraReady: false, cameraId: 0, permission: false, flash: 'off',
    capturing: false, choosing: false, closing: false, error: '',
    topInset: 20, navHeight: 44, menuWidth: 88,
  },

  onLoad({ limit, source, org, categoryId } = {}) {
    this._alive = true
    if (org !== undefined || categoryId !== undefined) {
      this._entry = { org, categoryId, scope: getApp().getRequestScope() }
    }
    this._initialAlbum = source === 'album'
    const count = Number(limit)
    this.setData({ ...getNavigationInsets(), limit: Number.isInteger(count) && count > 0
      ? Math.min(count, MAX_WORKSHEET_PAGES) : MAX_WORKSHEET_PAGES })
  },

  onReady() {
    if (this._initialAlbum) {
      this._initialAlbum = false
      void this.openAlbum(true)
    }
  },

  onShow() {
    this._visible = true
    if (this._resultNavigation) {
      this._resultNavigation = null
      this.setData({ closing: false })
    }
    if (this._entry && !this.hasEntryScope()) {
      wx.showToast({ title: '这个工具当前不可用', icon: 'none' })
      this.close([])
      return
    }
    if (!this._initialAlbum && !this.data.error) this.startCamera()
  },

  onHide() {
    this._visible = false
    if (this.data.cameraOpen) this.stopCamera()
  },

  onUnload() {
    this._alive = false
    this._visible = false
    this.releaseCamera()
    if (!this._entry) this.getOpenerEventChannel()?.emit(CAMERA_RESULT, this._result || [])
  },

  onResize() {
    this.measureCameraGuide()
  },

  hasEntryScope() {
    const { org, categoryId, scope } = this._entry
    const app = getApp()
    const current = app.getRequestScope()
    return isToolKey(org) && isToolKey(categoryId) && org === scope.id && org === current.id
      && scope.revision === current.revision && canUseTools(app.globalData.session)
  },

  measureCameraGuide() {
    const cameraId = this.data.cameraId
    if (!this.data.cameraOpen) return
    wx.createSelectorQuery().in(this).select('.worksheet-camera-stage').boundingClientRect(rect => {
      if (!this._alive || !this.data.cameraOpen || this.data.cameraId !== cameraId || !rect?.width || !rect.height) return
      const scale = rect.width / REFERENCE_WIDTH
      const height = Math.min(REFERENCE_GUIDE_HEIGHT * scale, rect.height)
      const top = Math.max(0, Math.min(REFERENCE_GUIDE_TOP * scale - rect.top, rect.height - height))
      this.setData({ cameraGuide: { top, height, center: height / 2, footerOffset: rect.height - top - height } })
    }).exec()
  },

  startCamera() {
    if (!this._visible || this.data.cameraOpen || this.data.choosing || this.data.closing) return
    const cameraId = this.data.cameraId + 1
    this.setData({ cameraId, cameraOpen: true, cameraReady: false, permission: false, error: '' },
      () => this.measureCameraGuide())
    this._startupTimer = setTimeout(() => {
      if (this.data.cameraId === cameraId && !this.data.cameraReady) this.stopCamera('相机暂时无法打开，请重试。')
    }, CAMERA_TIMEOUT)
  },

  releaseCamera() {
    clearTimeout(this._startupTimer)
    clearTimeout(this._capture?.timer)
    this._capture = null
    this._camera = null
  },

  stopCamera(error = '', permission = false) {
    this.releaseCamera()
    this.setData({ cameraOpen: false, cameraReady: false, capturing: false, flash: 'off', error, permission })
  },

  isCurrentCamera(event) {
    return this._visible && this.data.cameraOpen && Number(event.currentTarget.dataset.id) === this.data.cameraId
  },

  onCameraReady(event) {
    if (!this.isCurrentCamera(event)) return
    clearTimeout(this._startupTimer)
    this.setData({ cameraReady: true }, () => this.measureCameraGuide())
  },

  onCameraError(event) {
    if (this.isCurrentCamera(event)) this.stopCamera('无法打开相机，请检查微信的相机权限。', true)
  },

  onCameraStop(event) {
    if (this.isCurrentCamera(event)) this.stopCamera('相机已暂停，可重新打开。')
  },

  reopenCamera() {
    if (!this.data.permission) return this.startCamera()
    wx.openSetting({ success: result => {
      if (this._alive && result.authSetting?.['scope.camera']) this.startCamera()
    } })
  },

  switchFlash() {
    if (this.data.cameraReady && !this.data.capturing && !this.data.choosing) {
      this.setData({ flash: this.data.flash === 'torch' ? 'off' : 'torch' })
    }
  },

  addPhotos(paths) {
    const { photos, limit } = this.data
    const known = new Set(photos)
    const additions = [...new Set(paths)].filter(path => typeof path === 'string' && path && !known.has(path))
      .slice(0, limit - photos.length)
    if (additions.length) this.setData({ photos: [...photos, ...additions] }, () => this.measureCameraGuide())
    return additions.length
  },

  takePhoto() {
    const { cameraReady, closing, choosing, photos, limit } = this.data
    if (!this._visible || !cameraReady || closing || choosing || this._capture || photos.length >= limit) return
    const task = { timer: setTimeout(() => {
      if (this._capture === task) this.stopCamera('拍摄超时，请重新打开相机。')
    }, CAMERA_TIMEOUT) }
    this._capture = task
    this.setData({ capturing: true, error: '' })
    const finish = path => {
      if (this._capture !== task) return
      clearTimeout(task.timer)
      this._capture = null
      this.setData({ capturing: false })
      if (path) this.addPhotos([path])
      else wx.showToast({ title: '拍摄失败，请重试', icon: 'none' })
    }
    try {
      if (!this._camera) this._camera = wx.createCameraContext()
      this._camera.takePhoto({ quality: 'high', success: result => finish(result?.tempImagePath), fail: () => finish() })
    } catch {
      finish()
    }
  },

  async openAlbum(entry) {
    const { capturing, choosing, closing, photos, limit } = this.data
    if (capturing || choosing || closing || photos.length >= limit) return
    this.stopCamera()
    this.setData({ choosing: true })
    try {
      const paths = await chooseAlbum(1)
      if (!this._alive) return
      const added = this.addPhotos(paths)
      if (entry === true && !added) this.close([])
    } catch {
      if (this._alive) wx.showToast({ title: '无法读取相册，请重新选择。', icon: 'none' })
    } finally {
      if (this._alive) {
        this.setData({ choosing: false })
        this.startCamera()
      }
    }
  },

  back() {
    const { choosing, closing, capturing, photos } = this.data
    if (choosing || closing || this._confirmingExit) return
    if (capturing) {
      this.stopCamera()
      this.startCamera()
      return
    }
    if (!photos.length) return this.close([])
    this.confirmDiscard('退出', () => this.close([]))
  },

  clearBatch() {
    if (this.data.capturing || this.data.choosing || this.data.closing || !this.data.photos.length) return
    this.confirmDiscard('返回', () => this.setData({ photos: [] }, () => this.measureCameraGuide()))
  },

  confirmDiscard(action, discard) {
    if (this._confirmingExit) return
    this._confirmingExit = true
    wx.showModal({
      title: '清空已拍摄',
      content: action + '后刚刚拍摄的照片将被清空，是否确认丢弃已拍摄的照片',
      cancelText: '取消', confirmText: '确定',
      success: ({ confirm }) => { if (confirm && this._alive && !this.data.closing) discard() },
      complete: () => { this._confirmingExit = false },
    })
  },

  confirmBatch() {
    const { photos, choosing, capturing, closing } = this.data
    if (!photos.length || choosing || capturing || closing) return
    if (!this._entry) return this.close(photos.slice())
    if (!this.hasEntryScope()) {
      wx.showToast({ title: '这个工具当前不可用', icon: 'none' })
      return this.close([])
    }
    const { org, categoryId } = this._entry
    const batch = photos.slice()
    const navigation = {}
    this._resultNavigation = navigation
    this.setData({ closing: true })
    const current = () => this._alive && this._resultNavigation === navigation
    wx.navigateTo({
      url: '/packages/handwriting-erase/index?from=capture&org=' + encodeURIComponent(org)
        + '&categoryId=' + encodeURIComponent(categoryId),
      events: {
        [WORKSHEET_CAPTURE_ACCEPTED]: () => {
          if (current()) this.setData({ photos: [] })
        },
      },
      success: ({ eventChannel }) => { if (current()) eventChannel.emit(CAMERA_RESULT, batch) },
      fail: () => {
        if (!current()) return
        this._resultNavigation = null
        this.setData({ closing: false })
        wx.showToast({ title: '暂时无法打开擦除结果，请重试', icon: 'none' })
      },
    })
  },

  close(result) {
    this._result = result
    this.setData({ closing: true })
    wx.navigateBack({ fail: () => {
      if (!this._alive) return
      this._result = null
      this.setData({ closing: false })
      wx.showToast({ title: '暂时无法返回，请重试', icon: 'none' })
    } })
  },
})
