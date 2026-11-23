const { request } = require('../../utils/api')
const { canUseTools } = require('../../utils/navigation')
const { RMB_TOOL_KEY, isToolKey, rmbPracticeSettings } = require('../../utils/tool-registry')

Page({
  data: { loading: true, ready: false, error: '', retry: false },

  onLoad({ org, categoryId } = {}) {
    this._organization = org
    this._categoryId = categoryId
    void this.loadPractice()
  },

  onShow() {
    if (this.data.ready && !this.hasScope()) this.showUnavailable()
  },

  onUnload() {
    this._closed = true
  },

  hasScope(scope = this._scope) {
    const app = getApp()
    const active = app.getRequestScope()
    return Boolean(scope && active.id === scope.id && active.revision === scope.revision &&
      canUseTools(app.globalData.session))
  },

  showUnavailable() {
    this.setData({ loading: false, ready: false, retry: false, error: '这个工具当前不可用。' })
  },

  async loadPractice() {
    const { _organization: org, _categoryId: categoryId } = this
    const app = getApp()
    if (!isToolKey(org) || !isToolKey(categoryId) || app.getRequestScope().id !== org) return this.showUnavailable()
    const attempt = {}
    this._loadAttempt = attempt
    const isLatest = () => !this._closed && this._loadAttempt === attempt
    this.setData({ loading: true, ready: false, error: '', retry: false })
    try {
      await app.ensureSession({ refresh: true })
      if (!isLatest()) return
      const session = app.globalData.session
      if (!canUseTools(session) || session.organization.id !== org) return this.showUnavailable()
      const scope = app.getRequestScope()
      const { enabled, categories } = await request('listTools')
      if (!isLatest()) return
      if (!this.hasScope(scope) || enabled !== true) return this.showUnavailable()
      if (!Array.isArray(categories)) throw new Error('暂时无法读取工具配置，请重试。')
      const tools = categories.find(category => category.id === categoryId)?.tools
      const tool = Array.isArray(tools) && tools.find(item => item.key === RMB_TOOL_KEY)
      const owner = session.role === 'parent' ? session.student?.id : 'teacher'
      if (!tool || !owner) return this.showUnavailable()
      this._scope = scope
      this.setData({
        ready: true, loading: false, categoryId,
        progressKey: 'mmw.rmbPractice.' + org + '.' + session.role + '.' + owner,
        settings: rmbPracticeSettings(tool.rmbPractice ?? {}),
      })
    } catch (error) {
      if (!isLatest()) return
      if ([401, 403].includes(error?.status) || ['NOT_BOUND', 'ORG_CHANGED'].includes(error?.code)) {
        return this.showUnavailable()
      }
      this.setData({ loading: false, error: error?.message || '暂时无法打开练习，请重试。', retry: true })
    }
  },

  goBack() {
    wx.navigateBack({
      fail: () => wx.switchTab({ url: canUseTools(getApp().globalData.session) ? '/pages/tools/index' : '/pages/home/index' }),
    })
  },
})
