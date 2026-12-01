const {request} = require('../../utils/api')
const {fillShortList} = require('../../utils/list-pagination')
const {getNavigationInsets} = require('../../utils/navigation')
const {parseDate, dateLabel} = require('../../components/mmw-calendar/date')
const {MAX_PHOTOS} = require('../../utils/photo-picker')
const {
  chooseHomeworkMedia, savedMedia, savedAttachments, appendHomeworkMedia, prepareHomeworkMedia, openHomeworkAttachment,
} = require('../../utils/homework-media')
const {previewDetailImages, previewDetailMedia, consumeDetailPreviewReturn} = require('../../utils/detail-photo-preview')

const NO_ACCESS = '当前账号没有这条作业记录的查看权限。'
const OTHER_ORGANIZATION = '当前机构已变更，请重新打开此记录。'
const PAGE_SIZE = 15

function displayRecord(record) {
  return record ? {...record, media: savedMedia(record), attachments: savedAttachments(record)} : null
}

function staffRole(role) {
  return role === 'teacher'
}

function accessDenied(error) {
  return /^(FORBIDDEN|NOT_BOUND|UNAUTHENTICATED|UNAUTHORIZED|NOT_FOUND|ACCESS_DENIED|BINDING_REQUIRED)$/i
    .test((error && error.code) || '')
}

function safeOption(value) {
  if (typeof value !== 'string') return ''
  try {
    return decodeURIComponent(value)
  } catch {
    return ''
  }
}

Page({
  data: {
    publicShare: false,
    publicShareToken: '',
    navTitle: '查看作业',
    kind: 'work',
    dateLabel: '',
    statusBar: 20,
    navHeight: 66,
    studentName: '',
    role: '',
    loading: true,
    needsBinding: false,
    error: '',
    retryable: false,
    previewing: false,
    maxAssets: MAX_PHOTOS,
    assignments: [],
    hasMore: false,
    loadingMore: false,
    moreError: '',
    feedback: null,
    editing: null,
    picking: false,
    saving: false,
    editError: '',
    editConflict: false,
  },

  onLoad(options = {}) {
    if (typeof options.share === 'string') {
      wx.hideShareMenu?.({ menus: ['shareAppMessage', 'shareTimeline'] })
      this.setData({ publicShare: true, publicShareToken: options.share })
      return
    }
    const {topInset, navHeight} = getNavigationInsets()
    const kind = safeOption(options.kind) === 'feedback' ? 'feedback' : 'work'
    const date = safeOption(options.date)
    const studentId = safeOption(options.studentId)
    const organizationId = safeOption(options.org)
    const validStudent = options.studentId === undefined || /^[a-f0-9]{32}$/.test(studentId)
    const validOrganization = options.org === undefined || /^[a-zA-Z0-9_-]{1,64}$/.test(organizationId)
    this._scope = parseDate(date) && validStudent && validOrganization ? {date, studentId, kind, organizationId} : null
    this._disposed = false
    this._sequence = 0
    this.setData({
      kind,
      navTitle: kind === 'feedback' ? '作业反馈' : '查看作业',
      dateLabel: dateLabel(date),
      statusBar: topInset || 20,
      navHeight: topInset + navHeight,
    })
  },

  onShow() {
    if (consumeDetailPreviewReturn(this) || this.data.editing || this.data.saving || this.data.previewing) return
    return this.loadDetail()
  },

  onUnload() {
    this._disposed = true
  },

  async loadDetail() {
    if (this.data.publicShare) return
    if (!this._scope) {
      this.setData({loading: false, error: '这条作业记录链接无效，请从首页重新打开。'})
      return
    }

    const sequence = ++this._sequence
    const scope = this._scope
    const stale = () => this._disposed || sequence !== this._sequence
    this._studentId = ''
    this._workPage = 0
    this.setData({
      loading: true, needsBinding: false, error: '', retryable: false, previewing: false,
      studentName: '', assignments: [], hasMore: false, loadingMore: false, moreError: '', feedback: null,
      editing: null, editError: '', editConflict: false,
    })
    try {
      const app = getApp()
      let session = await app.ensureSession({refresh: true})
      if (stale()) return
      if (scope.organizationId && session?.organization && session.organization.id !== scope.organizationId) {
        session = await app.changeContext('selectOrganization', {organizationId: scope.organizationId})
        if (stale()) return
      }
      const role = session && session.role
      const student = session && session.student
      const organizationId = session?.organization?.id
      this.setData({role: role || ''})
      if (!role || role === 'guest' || !organizationId || (role === 'parent' && !student)) {
        this.setData({loading: false, needsBinding: Boolean(scope.organizationId || scope.studentId)})
        return
      }
      const studentId = scope.studentId || (student && student.id)
      const target = role === 'parent' ? (session.students || [student]).find((child) => child?.id === studentId) : null
      if ((scope.organizationId && scope.organizationId !== organizationId) || !studentId
        || (role === 'parent' && !target) || (!staffRole(role) && role !== 'parent')) {
        this.setData({loading: false, error: NO_ACCESS})
        return
      }

      const work = scope.kind === 'work'
      const day = await request('getDay', {
        date: scope.date, studentId, section: work ? 'assignments' : 'feedback',
        ...(work ? {page: 1, pageSize: PAGE_SIZE} : {}),
      })
      if (stale()) return
      this._studentId = studentId
      this._organizationId = organizationId
      this._workPage = work ? 1 : 0
      this.setData({
        studentName: day.student?.name || target?.name || '',
        assignments: work ? (day.assignments || []).map(displayRecord) : [],
        hasMore: work && day.hasMore === true,
        feedback: work ? null : displayRecord(day.feedback),
        loading: false,
      }, () => this.fillAssignments(sequence))
    } catch (error) {
      if (stale()) return
      const unauthorized = accessDenied(error)
      this.setData({
        loading: false,
        error: unauthorized
          ? NO_ACCESS
          : (error && error.message) || '暂时无法读取此记录，请重试。',
        retryable: !unauthorized,
      })
    }
  },

  canAutoLoadAssignments() {
    const {kind, loading, loadingMore, previewing, hasMore, error, moreError} = this.data
    return kind === 'work' && !this._disposed && this._studentId && hasMore && !loading && !loadingMore && !previewing
      && !error && !moreError && !this.data.editing && !this.data.saving
  },

  fillAssignments(sequence) {
    fillShortList(this, {
      edge: '#work-pagination', canLoad: () => sequence === this._sequence && this.canAutoLoadAssignments(),
      load: () => this.onReachBottom(),
    })
  },

  onReachBottom() {
    if (this.canAutoLoadAssignments()) return this.loadMoreAssignments()
  },

  async loadMoreAssignments() {
    const {loading, loadingMore, previewing, hasMore} = this.data
    if (loading || loadingMore || previewing || !hasMore || !this._studentId) return
    const sequence = this._sequence
    const current = () => !this._disposed && sequence === this._sequence
    const page = this._workPage + 1
    this.setData({loadingMore: true, moreError: ''})
    try {
      if (getApp().globalData.session?.organization?.id !== this._organizationId) {
        this._studentId = ''
        this.setData({error: OTHER_ORGANIZATION, retryable: true, studentName: '', assignments: [], hasMore: false})
        return
      }
      const day = await request('getDay', {
        date: this._scope.date, studentId: this._studentId, section: 'assignments', page, pageSize: PAGE_SIZE,
      })
      if (!current()) return
      const assignments = [...new Map([...this.data.assignments, ...day.assignments.map(displayRecord)].map(item => [item.id, item])).values()]
      this._workPage = page
      this.setData({assignments, hasMore: day.hasMore === true})
    } catch (error) {
      if (!current()) return
      const changed = error.code === 'ORG_CHANGED'
      if (changed || accessDenied(error)) {
        this._studentId = ''
        this.setData({error: changed ? error.message : NO_ACCESS, retryable: changed, studentName: '', assignments: [], hasMore: false})
      } else {
        this.setData({moreError: error.message || '后续作业加载失败，请重试。'})
      }
    } finally {
      if (current()) this.setData({loadingMore: false}, () => this.fillAssignments(sequence))
    }
  },

  canChangeAssignment() {
    const session = getApp().globalData.session
    return !this._disposed && this._studentId && this.data.kind === 'work' && this.data.role === 'parent'
      && session?.role === 'parent' && session.organization?.id === this._organizationId
  },

  openAssignmentEditor(event) {
    if (!this.canChangeAssignment() || this.data.loading || this.data.saving || this.data.editing || this.data.previewing) return
    const assignment = this.data.assignments.find(item => item.id === event.currentTarget.dataset.id && item.canEdit)
    if (!assignment) return
    const {id, note, media, attachments, revision} = assignment
    this.setData({editing: {
      id, note: note || '', date: this._scope.date, revision,
      media, attachments,
    }, editError: '', editConflict: false})
  },

  cancelAssignmentEditor() {
    if (this.data.saving || this.data.picking) return
    if (this.data.editConflict) return this.loadDetail()
    this.setData({editing: null, editError: ''}, () => this.fillAssignments(this._sequence))
  },

  onAssignmentNote(event) {
    this.setData({'editing.note': event.detail.value || '', editError: ''})
  },

  onAssignmentDate(event) {
    this.setData({'editing.date': event.detail.value, editError: ''})
  },

  async addAssignmentMedia() {
    const {editing, picking, saving} = this.data
    if (!editing || picking || saving || !this.canChangeAssignment()) return
    this.setData({picking: true, editError: ''})
    try {
      const selected = await chooseHomeworkMedia(MAX_PHOTOS - editing.media.length - editing.attachments.length)
      if (this.canChangeAssignment() && this.data.editing?.id === editing.id) {
        const {media, attachments} = appendHomeworkMedia(this.data.editing, selected)
        this.setData({'editing.media': media, 'editing.attachments': attachments, editError: selected.hint || ''})
      }
    } catch (error) {
      if (!this._disposed) this.setData({editError: error.message || '无法获取附件，请重试'})
    } finally {
      if (!this._disposed) this.setData({picking: false})
    }
  },

  removeAssignmentMedia(event) {
    const {index, key} = event.detail
    const {editing, picking, saving} = this.data
    if (!editing || picking || saving || editing.media[index]?.key !== key) return
    this.setData({'editing.media': editing.media.filter((_, position) => position !== index), editError: ''})
  },

  removeAssignmentAttachment(event) {
    const {editing, picking, saving} = this.data
    if (!editing || picking || saving) return
    this.setData({'editing.attachments': editing.attachments.filter(item => item.key !== event.detail.key), editError: ''})
  },

  async previewAssignmentDraft(event) {
    const draft = this.data.editing
    const selected = draft?.media[event.detail.index]
    if (!selected || selected.key !== event.detail.key || this.data.previewing) return
    const isCurrent = () => this.canChangeAssignment() && this.data.editing?.id === draft.id
    this.setData({previewing: true})
    try {
      if (selected.kind === 'video') {
        const item = selected.localPath || selected.key.startsWith('local:') ? selected
          : (await this.fetchLatestRecord(draft.id, {skipLocalPhotos: true}))?.attachments.find(item => item.id === selected.id)
        if (!item) throw new Error('视频已更新，请重新打开作业记录。')
        await openHomeworkAttachment(item, isCurrent, options => previewDetailMedia(this, options))
      } else {
        const current = selected.localPath || selected.url
        if (current && isCurrent()) previewDetailImages(this, {
          current, urls: draft.media.filter(item => !item.kind).map(item => item.localPath || item.url).filter(Boolean),
        })
      }
    } catch (error) {
      if (isCurrent()) wx.showToast({title: error.message || '附件打开失败，请重试', icon: 'none'})
    } finally {
      if (!this._disposed) this.setData({previewing: false})
    }
  },

  async saveAssignmentEdit() {
    const {editing, saving, picking} = this.data
    if (!editing || saving || picking || this.data.editConflict || !this.canChangeAssignment()) return
    const isCurrent = () => this.canChangeAssignment() && this.data.editing?.id === editing.id
    const note = editing.note.trim()
    if (!note && !editing.media.length && !editing.attachments.length) {
      this.setData({editError: '请填写作业说明或添加附件。'})
      return
    }
    this.setData({saving: true, editError: ''})
    try {
      const ready = await prepareHomeworkMedia(editing, isCurrent, uploaded => {
        if (isCurrent()) this.setData({'editing.media': uploaded.media, 'editing.attachments': uploaded.attachments})
      })
      if (!ready || !isCurrent()) return
      const result = await request('updateAssignment', {
        studentId: this._studentId, assignmentId: editing.id, revision: editing.revision,
        date: editing.date, note, mediaIds: ready.media.map(item => item.id), attachmentIds: ready.attachments.map(item => item.id),
      })
      if (!isCurrent()) return
      this._scope.date = result.date
      this.setData({editing: null, dateLabel: dateLabel(result.date)})
      wx.showToast({title: '作业已更新', icon: 'success'})
      await this.loadDetail()
    } catch (error) {
      if (!this._disposed) {
        const editConflict = error.code === 'CONFLICT' || error.code === 'NOT_FOUND'
        this.setData({editConflict, editError: editConflict
          ? '这条作业已更新或撤回，请刷新后查看。' : error.message || '保存失败，请重试。'})
      }
    } finally {
      if (!this._disposed) this.setData({saving: false})
    }
  },

  async withdrawAssignment(event) {
    if (!this.canChangeAssignment() || this.data.saving || this.data.editing) return
    const assignment = this.data.assignments.find(item => item.id === event.currentTarget.dataset.id && item.canEdit)
    if (!assignment) return
    this.setData({saving: true})
    try {
      const confirmed = await new Promise(resolve => wx.showModal({
        title: '撤回作业', content: '撤回后，这次提交的说明和附件将从作业记录中移除。',
        confirmText: '撤回', success: ({confirm}) => resolve(confirm), fail: () => resolve(false),
      }))
      if (!confirmed || !this.canChangeAssignment()) return
      await request('withdrawAssignment', {
        studentId: this._studentId, assignmentId: assignment.id, revision: assignment.revision,
      })
      if (!this.canChangeAssignment()) return
      wx.showToast({title: '作业已撤回', icon: 'success'})
      await this.loadDetail()
    } catch (error) {
      if (!this._disposed) {
        wx.showToast({title: error.message || '撤回失败，请重试。', icon: 'none'})
        if (error.code === 'CONFLICT') await this.loadDetail()
      }
    } finally {
      if (!this._disposed) this.setData({saving: false})
    }
  },

  mediaFrom(event) {
    const {assignment} = event.currentTarget.dataset
    const {index, key} = event.detail
    const feedback = this.data.kind === 'feedback'
    const entry = feedback
      ? this.data.feedback
      : this.data.assignments[Number(assignment)]
    const photo = entry?.media?.[index]
    return {entry, photo: photo?.key === key ? photo : null}
  },

  async fetchLatestRecord(assignmentId, {skipLocalPhotos = false} = {}) {
    const feedback = this.data.kind === 'feedback'
    const day = await request('getDay', {
      date: this._scope.date, studentId: this._studentId, section: feedback ? 'feedback' : 'assignments',
      ...(!feedback ? {assignmentId} : {}),
    }, {skipLocalPhotos})
    return feedback ? day.feedback : day.assignments?.find(assignment => assignment.id === assignmentId)
  },

  async openAttachment(event) {
    if (this.data.previewing || this.data.loading || this.data.saving || this.data.picking || !this._studentId) return
    const {assignmentId, draft} = event.currentTarget.dataset
    const key = event.detail.key
    const record = draft ? this.data.editing : this.data.kind === 'feedback' ? this.data.feedback
      : this.data.assignments.find(assignment => assignment.id === assignmentId)
    let item = record?.attachments?.find(attachment => (attachment.key || attachment.id) === key)
    if (!item) return
    const sequence = this._sequence
    const isCurrent = () => !this._disposed && this._sequence === sequence
      && getApp().globalData.session?.organization?.id === this._organizationId
      && (!draft || this.data.editing?.id === record.id)
    if (!isCurrent()) return
    this.setData({previewing: true})
    try {
      if (!item.localPath) {
        const latest = await this.fetchLatestRecord(record.id, {skipLocalPhotos: true})
        if (!isCurrent()) return
        item = latest?.attachments?.find(attachment => attachment.id === item.id)
        if (!item) throw new Error('附件已更新，请重新打开作业记录。')
      }
      await openHomeworkAttachment(item, isCurrent)
    } catch (error) {
      if (isCurrent()) wx.showToast({title: error.message || '附件打开失败，请重试', icon: 'none'})
    } finally {
      if (!this._disposed && this._sequence === sequence) this.setData({previewing: false})
    }
  },

  async previewPhoto(event) {
    if (this.data.previewing || this.data.loading || !this._studentId) return
    const {entry, photo} = this.mediaFrom(event)
    if (!photo) return

    const sequence = this._sequence
    const stale = () => this._disposed || sequence !== this._sequence
    this.setData({previewing: true})
    try {
      if (getApp().globalData.session?.organization?.id !== this._organizationId) {
        this._studentId = ''
        this.setData({error: OTHER_ORGANIZATION, retryable: true, studentName: '', assignments: [], feedback: null})
        return
      }
      const feedback = this.data.kind === 'feedback'
      const latest = await this.fetchLatestRecord(entry.id)
      if (stale()) return
      const record = displayRecord(latest)
      if (feedback) this.setData({feedback: record})
      else if (record) this.setData({assignments: this.data.assignments.map(assignment => assignment.id === record.id ? record : assignment)})
      const media = record?.media || []
      const selected = media.find(item => item.id === photo.id)
      if (selected?.kind === 'video') {
        await openHomeworkAttachment(selected, () => !stale(), options => previewDetailMedia(this, options))
        return
      }
      if (!selected || !selected.url) {
        wx.showToast({title: selected ? '照片暂不可用，请重试' : '照片已更新，请重新选择', icon: 'none'})
        return
      }
      previewDetailImages(this, {
        current: selected.url,
        urls: media.filter(item => !item.kind).map(item => item.url).filter(Boolean),
        fail: () => {
          if (!stale()) wx.showToast({title: '照片预览失败，请重试', icon: 'none'})
        },
      })
    } catch (error) {
      if (stale()) return
      if (accessDenied(error) || error.code === 'ORG_CHANGED') {
        this._studentId = ''
        const changed = error.code === 'ORG_CHANGED'
        this.setData({error: changed ? error.message : NO_ACCESS, retryable: changed, studentName: '', assignments: [], feedback: null})
      } else {
        wx.showToast({title: error.message || '附件加载失败，请重试', icon: 'none'})
      }
    } finally {
      if (!stale()) this.setData({previewing: false})
    }
  },

  openEntry() {
    wx.reLaunch({url: '/pages/index/index'})
  },

  goBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack()
    } else if (this.data.role && this.data.role !== 'guest' && !this.data.needsBinding) {
      wx.switchTab({url: '/pages/home/index'})
    } else {
      this.openEntry()
    }
  },
})
