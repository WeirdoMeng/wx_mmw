const { getNavigationInsets, syncTab } = require('../../utils/navigation')

Page({
  data: {
    topInset: 20,
    menuHeight: 44,
    menuWidth: 80,
    role: '',
    organizationId: '',
    organizationName: '托管中心',
    canSwitchOrganization: false,
    choosingOrganization: false,
    organizationError: '',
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
    if (!sameContext) {
      this.setData({ loading: true, error: '', role: '', canSwitchOrganization: false, organizationError: '',
        organizationName: current?.organization?.name || '托管中心', teacher: null, hasChildren: false, choosingOrganization: false })
    }
    try {
      const session = await app.ensureSession({ refresh: true })
      if (this._loadId !== loadId) return
      const { role, organization } = session
      if (role === 'guest' || !organization) {
        this.setData({ role: 'guest', hasChildren: false, teacher: null, organizationId: '',
          organizationName: '托管中心', choosingOrganization: false, canSwitchOrganization: false, organizationError: '',
          loading: false, error: '' })
        syncTab(this, 2, 'guest')
        return
      }

      this.setData({
        role,
        organizationId: organization.id,
        organizationName: organization.name,
        hasChildren: role === 'parent' && Boolean(session.students?.length),
        teacher: role === 'teacher' ? session.teacher || null : null,
        loading: false,
        error: ''
      })
      syncTab(this, 2, role, this.data.choosingOrganization)
    } catch (error) {
      if (this._loadId === loadId) this.setData({ loading: false, error: error.message })
    }
  },

  onUnload() {
    this._loadId = 0
  },

  onOrganizationAvailability({ detail }) {
    this.setData({ canSwitchOrganization: detail.available, organizationError: detail.error })
  },

  onOrganizationPickerChange({ detail }) {
    this.setData({ choosingOrganization: detail.open })
  },

  onChooseOrganization() {
    if (!this.data.loading && !this.data.error && this.data.canSwitchOrganization) {
      this.selectComponent('#organization-switch')?.openPicker()
    }
  },

  onRetryOrganizations() {
    return this.selectComponent('#organization-switch')?.retryOrganizations()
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
