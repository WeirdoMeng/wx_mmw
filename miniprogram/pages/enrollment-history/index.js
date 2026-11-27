const { request } = require('../../utils/api')
const { fillShortList } = require('../../utils/list-pagination')

const PAGE_SIZE = 15
const statuses = {
  pending: '待审核',
  approved: '已通过',
  active: '已办理',
  rejected: '未通过',
}

function recordView(item) {
  const updatedAt = new Date(item.updatedAt || item.createdAt)
  const date = Number.isFinite(updatedAt.getTime()) ?
    `${updatedAt.getFullYear()}年${updatedAt.getMonth() + 1}月${updatedAt.getDate()}日` : ''
  const type = item.type === 'teacher' ? '教师登记' : '孩子登记'
  const status = Object.hasOwn(statuses, item.status) ? item.status : ''
  return {
    id: item.id,
    organizationName: item.organization?.name || '托管机构',
    applicant: [type, item.applicantName].filter(Boolean).join(' · '),
    status,
    statusText: statuses[status] || '状态待确认',
    date,
  }
}

Page({
  data: { items: [], loading: true, error: '', hasMore: false },

  onShow() { return this.loadRecords() },

  onUnload() { this._loadId = 0 },

  onPullDownRefresh() {
    return this.loadRecords().finally(() => wx.stopPullDownRefresh())
  },

  async loadRecords() {
    const loadId = (this._loadId || 0) + 1
    this._loadId = loadId
    this.setData({ loading: true, error: '', items: [], hasMore: false })
    try {
      const { items } = await request('enrollmentList')
      if (this._loadId !== loadId) return
      this._records = items.map(recordView)
      this.setData({ loading: false })
      this.onReachBottom()
    } catch (error) {
      if (this._loadId === loadId) this.setData({ loading: false, error: error.message || '暂时无法读取登记记录。' })
    }
  },

  onReachBottom() {
    if (!this._loadId || !this._records || this.data.loading || this.data.error) return
    const limit = this.data.items.length + PAGE_SIZE
    if (this.data.items.length && !this.data.hasMore) return
    this.setData({ items: this._records.slice(0, limit), hasMore: this._records.length > limit }, () => {
      fillShortList(this, {
        edge: '#enrollment-history-pagination',
        canLoad: () => Boolean(this._loadId && !this.data.loading && !this.data.error && this.data.hasMore),
        load: () => this.onReachBottom(),
      })
    })
  },

  onScan() {
    wx.navigateTo({ url: '/pages/index/index?join=1' })
  },
})
