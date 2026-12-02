const {downloadHomeworkAttachment} = require('../../utils/api')
const {consumeHomeworkGallery} = require('../../utils/homework-gallery')
const {getNavigationInsets} = require('../../utils/navigation')
const {pick} = require('../../utils/photo-picker')

const STREAM_START_TIMEOUT = 12000
const ALBUM_SCOPE = 'scope.writePhotosAlbum'

function slide(item) {
  return {
    key: item.key || item.id,
    src: item.localPath || item.url || '',
    poster: item.posterPath || item.posterUrl || '',
    video: item.kind === 'video',
  }
}

async function saveVideoToAlbum(filePath, isCurrent) {
  const save = () => pick('saveVideoToPhotosAlbum', {filePath})
  try {
    return await save()
  } catch (error) {
    if (!isCurrent()) return null
    const settings = await pick('getSetting')
    if (!isCurrent()) return null
    if (settings?.authSetting?.[ALBUM_SCOPE] !== false) throw error
    const choice = await pick('showModal', {
      title: '允许保存视频',
      content: '请在设置中允许访问相册，然后保存视频。',
      confirmText: '去设置',
    })
    if (!choice?.confirm || !isCurrent()) return null
    const updated = await pick('openSetting')
    if (isCurrent() && updated?.authSetting?.[ALBUM_SCOPE]) return save()
    return null
  }
}

Page({
  data: {
    items: [],
    current: 0,
    topInset: 24,
    menuWidth: 96,
    zoomed: false,
    videoSrc: '',
    message: '',
    loading: false,
  },

  onLoad() {
    const {topInset, menuWidth} = getNavigationInsets()
    this.setData({topInset, menuWidth})
    wx.hideShareMenu?.({menus: ['shareAppMessage', 'shareTimeline']})
    this._gallery = consumeHomeworkGallery()
    if (!this._gallery || this._gallery.isCurrent?.() === false) {
      this.setData({message: '附件已不可用，请返回作业页面。'})
      return
    }
    this._items = this._gallery.items.slice()
    const current = this._gallery.current
    this.setData({items: this._items.map(slide), current})
    this.startSlide(current)
  },

  onUnload() {
    this.cancelPlayback()
    this._gallery = null
    if (this._videoAction) {
      this._videoAction.download?.abort()
      this.finishVideoPreparation(this._videoAction)
    }
  },

  isCurrent(index, attempt) {
    return this._gallery && this._gallery.isCurrent?.() !== false
      && this.data.current === index && this._attempt === attempt
  },

  cancelPlayback() {
    this._attempt = (this._attempt || 0) + 1
    this._playing = false
    clearTimeout(this._startup)
    this._download?.abort()
    this._download = null
  },

  showSlide(index) {
    if (index < 0 || index >= this.data.items.length || index === this.data.current) return
    this.startSlide(index)
  },

  changeSlide(event) {
    this.showSlide(event.detail.current)
  },

  changeZoom(event) {
    const zoomed = event.detail.scale > 1.01
    if (zoomed !== this.data.zoomed) this.setData({zoomed})
  },

  startSlide(index) {
    this.cancelPlayback()
    this._mode = ''
    const item = this._items[index]
    const current = slide(item)
    this.setData({current: index, zoomed: false, videoSrc: '', message: '', loading: false})
    if (!current.src) {
      this.setData({message: current.video ? '视频暂不可用。' : '照片暂不可用。'})
      return
    }
    if (!current.video) return
    if (item.localPath) {
      this._mode = 'local'
      this.setData({videoSrc: current.src})
    } else if (current.src.startsWith('https://')) {
      this._mode = 'stream'
      this.setData({videoSrc: current.src})
      this._startup = setTimeout(() => this.downloadVideo(index), STREAM_START_TIMEOUT)
    } else {
      this.downloadVideo(index)
    }
  },

  async refreshActiveItem(index, isCurrent) {
    const item = this._items[index]
    if (!item.id || item.localPath || !this._gallery.refresh) return item
    const current = await this._gallery.refresh(item.id)
    if (!isCurrent()) return null
    if (!current) throw new Error('附件已更新，请返回作业页面。')
    this._items[index] = {...item, ...current, key: item.key}
    this.setData({['items[' + index + ']']: slide(this._items[index])})
    return this._items[index]
  },

  async downloadVideo(index) {
    if (!this._gallery || this.data.current !== index) return
    this.cancelPlayback()
    const attempt = this._attempt
    if (!this.isCurrent(index, attempt)) return
    this._mode = 'download'
    this.setData({videoSrc: '', loading: true, message: '正在加载视频…'})
    try {
      const item = await this.refreshActiveItem(index, () => this.isCurrent(index, attempt))
      if (!item || !this.isCurrent(index, attempt)) return
      const path = await downloadHomeworkAttachment(item.url, {onTask: task => { this._download = task }})
      if (this.isCurrent(index, attempt)) {
        this._mode = 'local'
        this.setData({videoSrc: path, loading: false, message: ''})
      }
    } catch {
      if (this.isCurrent(index, attempt)) this.setData({loading: false, message: '视频加载失败，请重试。'})
    } finally {
      if (this._attempt === attempt) this._download = null
    }
  },

  videoReady(event) {
    const source = event.currentTarget.dataset.source
    if (source === this.data.videoSrc) clearTimeout(this._startup)
  },

  playbackChanged(event) {
    if (event.currentTarget.dataset.source === this.data.videoSrc) this._playing = event.type === 'play'
  },

  toggleVideo(event) {
    if (event.currentTarget.dataset.index !== this.data.current || !this.data.videoSrc) return
    const player = wx.createVideoContext('homework-video', this)
    if (this._playing) player.pause()
    else player.play()
  },

  finishVideoPreparation(action) {
    if (!action.preparing) return
    action.preparing = false
    wx.hideLoading()
  },

  async videoActionFile(index, action, isCurrent) {
    const localPath = this._items[index].localPath || (this._mode === 'local' && this.data.videoSrc)
    if (localPath) return localPath
    action.preparing = true
    wx.showLoading({title: '正在准备视频…', mask: true})
    try {
      const item = await this.refreshActiveItem(index, isCurrent)
      if (!item || !isCurrent()) return null
      return await downloadHomeworkAttachment(item.url, {onTask: task => { action.download = task }})
    } finally {
      action.download = null
      this.finishVideoPreparation(action)
    }
  },

  async openVideoActions(event) {
    const index = event.currentTarget.dataset.index
    const item = this._items?.[index]
    const gallery = this._gallery
    const isCurrent = () => gallery && this._gallery === gallery && gallery.isCurrent?.() !== false && this.data.current === index
    if (this._videoAction || item?.kind !== 'video' || !isCurrent()) return
    const albumSupported = !item.name || /\.mp4$/i.test(item.name)
    const shareVideo = albumSupported && typeof wx.shareVideoMessage === 'function'
    const shareFile = typeof wx.shareFileMessage === 'function'
    const itemList = []
    if (albumSupported) itemList.push('保存到相册')
    if (shareVideo || shareFile) itemList.push('转发给朋友')
    if (!itemList.length) return wx.showToast({title: '此格式暂不支持保存到相册', icon: 'none'})
    const action = {}
    this._videoAction = action
    let saving = false
    try {
      const choice = await pick('showActionSheet', {itemList})
      if (!choice || !isCurrent()) return
      saving = albumSupported && choice.tapIndex === 0
      const filePath = await this.videoActionFile(index, action, isCurrent)
      if (!filePath || !isCurrent()) return
      if (saving) {
        const saved = await saveVideoToAlbum(filePath, isCurrent)
        if (saved && isCurrent()) wx.showToast({title: '已保存到相册', icon: 'success'})
      } else if (shareVideo) {
        await pick('shareVideoMessage', {videoPath: filePath})
      } else {
        await pick('shareFileMessage', {filePath, fileName: item.name})
      }
    } catch (error) {
      if (isCurrent()) wx.showToast({title: error.message || (saving ? '视频保存失败，请重试' : '无法转发视频，请重试'), icon: 'none'})
    } finally {
      this._videoAction = null
    }
  },

  videoError(event) {
    if (event.currentTarget.dataset.source !== this.data.videoSrc || !this.data.videoSrc) return
    if (this._mode === 'stream') {
      this.downloadVideo(this.data.current)
    } else {
      this.cancelPlayback()
      this.setData({videoSrc: '', loading: false, message: '视频无法播放，请重试。'})
    }
  },

  imageError(event) {
    if (event.currentTarget.dataset.index === this.data.current) this.setData({message: '照片加载失败，请重试。'})
  },

  async retry() {
    const index = this.data.current
    const item = this._items[index]
    if (!item || this.data.loading) return
    if (item.kind === 'video' && !item.localPath) return this.downloadVideo(index)
    this.cancelPlayback()
    const attempt = this._attempt
    this.setData({loading: true, message: '正在加载…'})
    try {
      await this.refreshActiveItem(index, () => this.isCurrent(index, attempt))
      if (this.isCurrent(index, attempt)) this.startSlide(index)
    } catch {
      if (this.isCurrent(index, attempt)) this.setData({loading: false, message: '附件加载失败，请重试。'})
    }
  },

  close() {
    if (getCurrentPages().length > 1) wx.navigateBack()
    else wx.switchTab({url: '/pages/home/index'})
  },
})
