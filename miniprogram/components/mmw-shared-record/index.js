const { readRecordShare } = require('../../utils/api')
const { getNavigationInsets } = require('../../utils/navigation')
const { savedMedia, savedAttachments, openHomeworkAttachment } = require('../../utils/homework-media')
const { openHomeworkGallery } = require('../../utils/homework-gallery')
const { dateLabel } = require('../mmw-calendar/date')
const { DISHES, describeWeek, menuDays } = require('../../pages/menu/week')

const INVALID_SHARE = '这张卡片的链接有误。'
const RECORD_UNAVAILABLE = '原内容已删除或当前不可查看。'

Component({
  properties: {
    token: String,
    singlePage: Boolean,
    customNav: Boolean,
  },

  data: {
    loading: true,
    retryable: false,
    error: '',
    record: null,
    dateText: '',
    photos: [],
    attachments: [],
    hasContent: false,
    weekRows: [],
    dishes: DISHES,
    topInset: 0,
    openingAttachment: false,
  },

  lifetimes: {
    attached() {
      this._request = 0
      if (this.data.customNav && !this.data.singlePage) {
        const { topInset, navHeight } = getNavigationInsets()
        this.setData({ topInset: topInset + navHeight })
      }
      return this.loadRecord()
    },
    detached() {
      this._request++
    },
  },

  methods: {
    async loadRecord() {
      const id = ++this._request
      const { token } = this.data
      this.setData({ loading: true, record: null, error: '', retryable: false, openingAttachment: false })
      if (!/^[A-Za-z0-9_-]{40,1024}$/.test(token)) {
        this.setData({ loading: false, error: INVALID_SHARE })
        return
      }
      try {
        const { images = [], media, attachments = [], days, ...record } = await readRecordShare(token)
        if (this._request !== id) return
        const week = record.type === 'weeklyMenu' ? describeWeek(record.weekStart) : null
        const menu = week ? menuDays({ days }) : []
        const weekRows = week ? week.days.map((day, index) => ({ ...day, ...menu[index] })) : []
        const dateText = week?.label || (record.type === 'post' ? record.date : dateLabel(record.date))
        const photos = record.type === 'feedback' ? savedMedia({images, media, attachments}) : images
        const files = savedAttachments({attachments})
        this.setData({
          record, dateText, weekRows, photos, attachments: files,
          hasContent: Boolean(weekRows.length || record.note || photos.length || files.length),
          loading: false,
        })
      } catch (error) {
        if (this._request !== id) return
        const unavailable = error.code === 'SHARED_RECORD_UNAVAILABLE'
        const invalid = error.code === 'NOT_FOUND' || error.status === 400
        const retryable = !unavailable && !invalid
        const message = unavailable ? RECORD_UNAVAILABLE : INVALID_SHARE
        this.setData({
          loading: false, retryable,
          error: retryable ? '暂时无法读取分享内容，请重试。' : message,
        })
      }
    },

    async previewPhoto({ detail: { index, key } }) {
      const { photos } = this.data
      const item = photos[index]
      if (this.data.record?.type === 'feedback') {
        if (this.data.openingAttachment) return
        const id = this._request
        const isCurrent = () => this._request === id
        this.setData({openingAttachment: true})
        try {
          await openHomeworkGallery(null, photos, key || item?.key, {isCurrent})
        } catch (error) {
          if (isCurrent()) this.showOpenError(error.message || '附件打开失败，请重试。')
        } finally {
          if (isCurrent()) this.setData({openingAttachment: false})
        }
        return
      }
      const current = item?.url
      if (!current) return wx.showToast({ title: '照片暂不可用', icon: 'none' })
      if (!wx.previewImage) return this.showOpenError('当前微信版本暂不支持查看大图。')
      wx.previewImage({
        current,
        urls: photos.filter(photo => !photo.kind).map(photo => photo.url).filter(Boolean),
        fail: () => this.showOpenError('照片预览失败，请重试。'),
      })
    },

    async openAttachment({ detail: { key } }) {
      if (this.data.openingAttachment) return
      const item = this.data.attachments.find(item => item.key === key)
      if (!item) return
      const id = this._request
      this.setData({ openingAttachment: true })
      try {
        await openHomeworkAttachment(item, () => this._request === id)
      } catch (error) {
        if (this._request === id && !/cancel/i.test(error.errMsg || '')) {
          this.showOpenError(error.message || '附件打开失败，请重试。')
        }
      } finally {
        if (this._request === id) this.setData({ openingAttachment: false })
      }
    },

    showOpenError(message) {
      wx.showToast({ title: this.data.singlePage ? '请前往小程序查看' : message, icon: 'none' })
    },

    goHome() {
      wx.switchTab({ url: '/pages/home/index' })
    },
  },
})
