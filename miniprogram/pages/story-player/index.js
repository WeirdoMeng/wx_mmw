const { isStoryTool, isToolKey } = require('../../utils/tool-registry')

function decodeKeyword(value) {
  if (typeof value !== 'string') return ''
  try { return decodeURIComponent(value).slice(0, 80) }
  catch { return '' }
}

Page({
  data: { ready: false, error: '' },

  async onLoad({ toolKey, categoryId, storyId, org, page, keyword } = {}) {
    const app = getApp()
    if (!isStoryTool(toolKey) || !isToolKey(categoryId) || !isToolKey(storyId) || !org || app.getRequestScope().id !== org) {
      this.setData({ error: '这个故事当前不可用。' })
      return
    }
    try {
      const session = await app.ensureSession({ refresh: true })
      if (this._closed) return
      if (session?.organization?.id !== org || session.toolsEnabled !== true ||
          !['parent', 'teacher'].includes(session.role)) {
        this.setData({ error: '这个故事当前不可用。' })
        return
      }
      const startPage = Number(page)
      this.setData({
        ready: true, toolKey, categoryId, storyId,
        startPage: Number.isSafeInteger(startPage) && startPage > 0 ? startPage : 1,
        startKeyword: decodeKeyword(keyword),
      })
    } catch (error) {
      if (!this._closed) this.setData({ error: error.message || '暂时无法打开故事。' })
    }
  },

  onUnload() {
    this._closed = true
  },

  goBack() {
    wx.navigateBack({
      fail: () => wx.switchTab({ url: getApp().globalData.session?.toolsEnabled ? '/pages/tools/index' : '/pages/home/index' }),
    })
  },
})
