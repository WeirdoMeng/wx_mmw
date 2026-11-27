const { request } = require('../../utils/api')
const { fillShortList } = require('../../utils/list-pagination')
const { getNavigationInsets, syncTab, resetHome } = require('../../utils/navigation')

const PAGE_SIZE = 10

function appendById(previous, items) {
  return [...new Map(previous.concat(items).map(item => [item.id, item])).values()]
}

Page({
  data: {
    topInset: 20,
    menuHeight: 44,
    menuWidth: 80,
    role: '',
    organizationId: '',
    organizationName: '托管中心',
    organizations: [],
    organizationsPage: 0,
    organizationsTotal: 0,
    organizationsHasMore: false,
    organizationsLoading: false,
    choosingOrganization: false,
    switchingOrganization: false,
    organizationError: '',
    switchError: '',
    loading: true,
    error: '',
    hasChildren: false,
    teacher: null,
  },

  onLoad() {
    const { topInset, navHeight, menuWidth } = getNavigationInsets()
    this.setData({ topInset, menuHeight: navHeight, menuWidth })
  },

  async onShow() {
    const loadId = (this._loadId || 0) + 1
    this._loadId = loadId
    const app = getApp()
    const current = app.globalData.session
    const sameContext = (current?.organization?.id || '') === this.data.organizationId && current?.role === this.data.role
    syncTab(this, 2, current?.organization ? current.role : 'guest',
      Boolean(sameContext && this.data.choosingOrganization))
    const emptyLists = {
      organizations: [], organizationsPage: 0, organizationsTotal: 0, organizationsHasMore: false,
    }
    this.setData({
      organizationsLoading: false, organizationError: '',
      ...(!sameContext ? { ...emptyLists, loading: true, error: '',
        role: '', organizationName: current?.organization?.name || '托管中心',
        teacher: null, hasChildren: false, choosingOrganization: false } : {}),
    })
    try {
      const session = await app.ensureSession({ refresh: true })
      if (this._loadId !== loadId) return
      const { role, organization } = session
      if (role === 'guest' || !organization) {
        this.setData({ ...emptyLists, role: 'guest', hasChildren: false, teacher: null, organizationId: '',
          organizationName: '托管中心', choosingOrganization: false, switchingOrganization: false, switchError: '',
          loading: false, error: '' })
        syncTab(this, 2, 'guest')
        return
      }

      const changed = this.data.organizationId !== organization.id || this.data.role !== role
      this.setData({
        ...(changed ? emptyLists : {}),
        role,
        organizationId: organization.id,
        organizationName: organization.name,
        ...(changed ? { choosingOrganization: false, switchingOrganization: false, switchError: '' } : {}),
        hasChildren: role === 'parent' && Boolean(session.students?.length),
        teacher: role === 'teacher' ? session.teacher || null : null,
        loading: false,
        error: ''
      })
      syncTab(this, 2, role, this.data.choosingOrganization)
      await this.loadOrganizations(loadId)
    } catch (error) {
      if (this._loadId === loadId) this.setData({ loading: false, error: error.message })
    }
  },

  onUnload() {
    this._loadId = 0
  },

  async loadOrganizations(loadId = this._loadId, append = false) {
    if (!loadId || loadId !== this._loadId || this.data.organizationsLoading) return
    if (append && (!this.data.organizationsHasMore || this.data.switchingOrganization)) return
    const page = append ? this.data.organizationsPage + 1 : 1
    this.setData({ organizationsLoading: true, organizationError: '' })
    try {
      const result = await request('listOrganizations', { page, pageSize: PAGE_SIZE })
      if (this._loadId !== loadId) return
      this.setData({
        organizations: append ? appendById(this.data.organizations, result.items) : result.items,
        organizationsPage: result.page,
        organizationsTotal: result.total,
        organizationsHasMore: result.hasMore,
      })
    } catch (error) {
      if (this._loadId === loadId) {
        this._retryOrganizationsAppend = append
        this.setData({ organizationError: error.message })
      }
    } finally {
      if (this._loadId === loadId) this.setData({ organizationsLoading: false }, () => this.fillOrganizations(loadId))
    }
  },

  onRetryOrganizations() {
    return this.loadOrganizations(this._loadId, this._retryOrganizationsAppend === true)
  },

  canAutoLoadOrganizations() {
    const { choosingOrganization, switchingOrganization, organizationsHasMore, organizationsLoading, organizationError } = this.data
    return this._loadId && choosingOrganization && organizationsHasMore && !switchingOrganization && !organizationsLoading && !organizationError
  },

  fillOrganizations(loadId = this._loadId) {
    fillShortList(this, {
      edge: '#profile-organizations-pagination', scroller: '#profile-organizations-scroll',
      canLoad: () => this._loadId === loadId && this.canAutoLoadOrganizations(), load: () => this.onOrganizationsReachBottom(),
    })
  },

  onOrganizationsReachBottom() {
    if (this.canAutoLoadOrganizations()) return this.loadOrganizations(this._loadId, true)
  },

  onChooseOrganization() {
    if (this.data.loading || this.data.error || this.data.organizationsTotal < 2) return
    if (typeof this.getTabBar === 'function') this.getTabBar()?.setData({ hidden: true })
    this.setData({ choosingOrganization: true, switchError: '' }, () => this.fillOrganizations())
  },

  onCloseOrganizations() {
    if (this.data.switchingOrganization) return
    this.setData({ choosingOrganization: false, switchError: '' })
    syncTab(this, 2, this.data.role)
  },

  async onSelectOrganization(event) {
    const { id } = event.currentTarget.dataset
    if (!this.data.choosingOrganization || this.data.switchingOrganization || !this.data.organizations.some((item) => item.id === id)) return
    if (id === this.data.organizationId) {
      this.onCloseOrganizations()
      return
    }
    this.setData({ switchingOrganization: true, switchError: '' })
    try {
      await getApp().changeContext('selectOrganization', { organizationId: id })
      if (this._loadId) resetHome()
    } catch (error) {
      if (this._loadId) this.setData({ switchingOrganization: false, switchError: error.message })
    }
  },

  onOpenChildren() {
    const { role, organizationId, loading, error } = this.data
    if (role === 'parent' && organizationId && !loading && !error) {
      wx.navigateTo({ url: '/pages/my-children/index' })
    }
  },

  onOpenStudents() {
    if (this.data.role === 'teacher') wx.navigateTo({ url: '/pages/students/index' })
  },

  onOpenContact() {
    wx.navigateTo({ url: '/pages/contact/index' })
  },

  onOpenRegistration() {
    const { role, loading, error } = this.data
    if (role === 'guest' && !loading && !error) {
      wx.navigateTo({ url: '/pages/index/index?join=1' })
    }
  },

  onOpenEnrollmentHistory() {
    if (this.data.role === 'guest' && !this.data.loading && !this.data.error) {
      wx.navigateTo({ url: '/pages/enrollment-history/index' })
    }
  },

  onOpenReview() {
    const { role, teacher, organizationId } = this.data
    if (role === 'teacher' && teacher?.canReviewEnrollment === true && organizationId) {
      wx.navigateTo({ url: '/pages/review/index?org=' + encodeURIComponent(organizationId) })
    }
  },

  onOpenFinance() {
    const { role, teacher, organizationId } = this.data
    if (role === 'teacher' && teacher?.canManageFinance === true && organizationId) {
      wx.navigateTo({ url: '/pages/finance/index?org=' + encodeURIComponent(organizationId) })
    }
  },

  onOpenMealExpenses() {
    const { role, teacher, organizationId } = this.data
    if (role === 'teacher' && teacher?.canManageMealExpenses === true && organizationId) {
      wx.navigateTo({ url: '/pages/meal-expenses/index?org=' + encodeURIComponent(organizationId) })
    }
  }
})
