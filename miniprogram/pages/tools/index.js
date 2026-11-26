const { request, usesLocalApi } = require('../../utils/api')
const { canUseTools, getNavigationInsets, goHome, syncTab } = require('../../utils/navigation')
const { isToolKey, toolPackageUrl, toolPresentation } = require('../../utils/tool-registry')
const { takeMembershipRewardPopupCheckout } = require('../../utils/membership-reward-popup')
const {
  getToolMembershipStatus, subscribeToolMembershipStatus, formatToolMembershipPrice, paymentSupportMessage,
  createToolMembershipOrder, requestToolMembershipPayment, confirmToolMembershipOrder,
} = require('../../utils/tool-membership')

const TOOLS_TAB_ID = 3
const LOCAL_PREVIEW_PRICE_FEN = 3990

function membershipPriceView(priceFen, localPreview) {
  const membershipPrice = formatToolMembershipPrice(priceFen)
  if (membershipPrice) return { membershipPrice, membershipPriceFen: priceFen }
  if (localPreview) {
    return {
      membershipPrice: formatToolMembershipPrice(LOCAL_PREVIEW_PRICE_FEN),
      membershipPriceFen: LOCAL_PREVIEW_PRICE_FEN,
    }
  }
  return { membershipPrice: '', membershipPriceFen: null }
}

function catalogView(categories) {
  return categories.map(category => ({
    id: category.id,
    name: category.name,
    tools: category.tools.filter(tool => isToolKey(tool?.key)).map(toolPresentation).filter(tool => tool.name),
  })).filter(category => category.tools.length)
}

Page({
  data: {
    topInset: 20,
    menuHeight: 44,
    menuWidth: 96,
    organizationId: '',
    organizationName: '',
    role: 'guest',
    categories: [],
    loading: true,
    error: '',
    lifetimeMember: false,
    membershipChecked: false,
    membershipBusy: false,
    membershipPaymentAvailable: false,
    membershipLocalPreview: false,
    membershipOrderPending: false,
    membershipAwaitingConfirmation: false,
    membershipPrice: '',
    membershipPriceFen: null,
  },

  onLoad() {
    const { topInset, navHeight, menuWidth } = getNavigationInsets()
    this.setData({ topInset, menuHeight: navHeight, menuWidth })
    this._unsubscribeMembership = subscribeToolMembershipStatus(status => this.applyMembershipStatus(status))
  },

  onShow() {
    this._hidden = false
    if (!this.data.membershipBusy || this._membershipAuth !== getApp().getRequestAuth()) {
      void this.refreshMembership()
    }
    return this.loadCatalog().then(() => this.handleMembershipRewardPopupCheckout())
  },

  onHide() {
    this._hidden = true
    this._loadId = 0
    this._openingTool = null
  },

  onUnload() {
    this._unsubscribeMembership?.()
    this._unloaded = true
    this.onHide()
  },

  async onPullDownRefresh() {
    try {
      if (!this.data.membershipBusy) void this.refreshMembership()
      await this.loadCatalog()
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  applyMembershipStatus({ lifetimeMember, priceFen, paymentAvailable, pendingOutTradeNo }) {
    const membershipLocalPreview = usesLocalApi()
    if (lifetimeMember) this._acceptedMembershipOrder = ''
    this.setData({
      lifetimeMember, membershipChecked: true,
      membershipPaymentAvailable: paymentAvailable === true,
      membershipLocalPreview,
      membershipOrderPending: !lifetimeMember && !!pendingOutTradeNo,
      membershipAwaitingConfirmation: !lifetimeMember && !!this._acceptedMembershipOrder,
      ...membershipPriceView(priceFen, membershipLocalPreview),
    })
  },

  async checkMembershipOrder(outTradeNo, options) {
    const confirmed = await confirmToolMembershipOrder(outTradeNo, options)
    if (this._acceptedMembershipOrder === outTradeNo && (confirmed.lifetimeMember || confirmed.status !== 'pending')) {
      this._acceptedMembershipOrder = ''
      if (!this._unloaded) this.setData({ membershipAwaitingConfirmation: false })
    }
    return confirmed
  },

  async refreshMembership() {
    const app = getApp()
    const auth = app.getRequestAuth()
    if (this._membershipAuth !== auth) {
      const membershipLocalPreview = usesLocalApi()
      this._membershipAuth = auth
      this._acceptedMembershipOrder = ''
      this.setData({
        lifetimeMember: false, membershipChecked: membershipLocalPreview, membershipPaymentAvailable: false,
        membershipLocalPreview,
        membershipOrderPending: false, membershipAwaitingConfirmation: false,
        ...membershipPriceView(null, membershipLocalPreview),
      })
    }
    const active = () => !this._hidden && auth === app.getRequestAuth()
    let status
    try {
      status = await getToolMembershipStatus({ force: true })
    } catch {
      if (active()) {
        const membershipLocalPreview = usesLocalApi()
        this.setData({
          membershipChecked: true, membershipPaymentAvailable: false, membershipLocalPreview,
          ...(membershipLocalPreview && !this.data.membershipPrice ? membershipPriceView(null, true) : {}),
        })
      }
      return
    }
    if (!active() || this.data.membershipBusy) return
    this.applyMembershipStatus(status)
    const pending = this._acceptedMembershipOrder || status.pendingOutTradeNo
    if (!status.lifetimeMember && pending) {
      await this.checkMembershipOrder(pending).catch(() => {})
    }
  },

  onOpenMembership() {
    return this.beginMembershipCheckout()
  },

  handleMembershipRewardPopupCheckout() {
    if (this._hidden || this._unloaded) return
    const offer = takeMembershipRewardPopupCheckout()
    if (offer) return this.beginMembershipCheckout(offer)
  },

  async beginMembershipCheckout(offer) {
    const app = getApp()
    const auth = app.getRequestAuth()
    if (this._membershipAuth !== auth) {
      await this.refreshMembership()
      if (!offer || auth !== app.getRequestAuth() || this._hidden || this._unloaded) return
    }
    const accepted = this._acceptedMembershipOrder
    const expectedPriceFen = offer?.priceFen ?? this.data.membershipPriceFen
    const localPreview = usesLocalApi()
    const canOpen = localPreview || (offer ? offer.paymentAvailable : this.data.membershipPaymentAvailable)
    if (this.data.membershipBusy || this.data.lifetimeMember || !canUseTools(app.globalData.session)
        || (!accepted && (!canOpen || !expectedPriceFen))) return
    if (!accepted && localPreview) {
      wx.showToast({ title: '本地支付预览，不会扣款', icon: 'none' })
      return
    }
    const sameAccount = () => auth === app.getRequestAuth()
    const visible = () => !this._hidden && !this._unloaded && sameAccount()

    this.setData({ membershipBusy: true })
    let paymentAccepted = Boolean(accepted)
    try {
      const status = await getToolMembershipStatus({ force: true })
      if (!visible() || status.lifetimeMember) return
      this.applyMembershipStatus(status)
      let outTradeNo = accepted
      if (!outTradeNo) {
        if (status.paymentAvailable !== true) {
          wx.showToast({ title: '会员支付暂未开放', icon: 'none' })
          return
        }
        if (status.priceFen !== expectedPriceFen) {
          wx.showToast({ title: '会员价格已更新，请重新确认', icon: 'none' })
          return
        }
        const supportMessage = paymentSupportMessage()
        if (supportMessage) {
          wx.showToast({ title: supportMessage, icon: 'none' })
          return
        }
        const order = await createToolMembershipOrder(expectedPriceFen)
        if (!visible() || order?.lifetimeMember || !canUseTools(app.globalData.session)) return
        if (!order?.outTradeNo) throw new Error('支付订单未建立，请重试。')
        outTradeNo = order.outTradeNo
        this.setData({ membershipOrderPending: true })
        await requestToolMembershipPayment(order.payment, expectedPriceFen)
        paymentAccepted = true
        if (!sameAccount()) return
        this._acceptedMembershipOrder = outTradeNo
        if (!this._unloaded) this.setData({ membershipAwaitingConfirmation: true })
      }
      const confirmed = await this.checkMembershipOrder(outTradeNo, { waitForPayment: !accepted })
      if (!visible()) return
      wx.showToast({
        title: confirmed.lifetimeMember ? '终身会员已开通' :
          confirmed.status === 'pending' ? '订单待确认，请稍后查询' : '订单未完成，请重新开通',
        icon: confirmed.lifetimeMember ? 'success' : 'none',
      })
    } catch (error) {
      if (!visible() || error.code === 'PAYMENT_CANCELLED') return
      if (['PAYMENT_PRICE_CHANGED', 'PAYMENT_UNAVAILABLE'].includes(error.code)) {
        void getToolMembershipStatus({ force: true }).catch(() => {})
      }
      wx.showToast({
        title: paymentAccepted ? '订单待确认，请稍后查询' : error.message || '暂时无法开通会员',
        icon: 'none',
      })
    } finally {
      if (!this._unloaded) this.setData({ membershipBusy: false })
    }
  },

  async loadCatalog() {
    const app = getApp()
    const current = app.globalData.session
    const loadId = {}
    this._loadId = loadId
    const keep = canUseTools(current) && (current.organization?.id || '') === this.data.organizationId
      && current.role === this.data.role
    syncTab(this, TOOLS_TAB_ID, current?.role || 'guest')
    this.setData({
      error: '',
      ...(keep ? {} : { loading: true, organizationId: '', organizationName: '', role: 'guest', categories: [] }),
    })

    try {
      const session = await app.ensureSession({ refresh: true })
      if (this._loadId !== loadId) return
      if (!canUseTools(session)) {
        this.leaveCatalog(session)
        return
      }

      const { id: organizationId = '', name: organizationName = '' } = session.organization || {}
      const { role } = session
      const scope = app.getRequestScope()
      const changed = organizationId !== this.data.organizationId || role !== this.data.role
      this.setData({
        organizationId,
        organizationName,
        role,
        ...(changed ? { categories: [], loading: true } : {}),
      })
      syncTab(this, TOOLS_TAB_ID, role)

      const { enabled, categories } = await request('listTools', {}, { toolIconPreviews: {} })
      if (this._loadId !== loadId) return
      const latest = app.globalData.session
      const nextScope = app.getRequestScope()
      if (organizationId !== nextScope.id || scope.revision !== nextScope.revision || role !== latest?.role) {
        this.leaveCatalog(latest)
        return
      }
      if (enabled !== true || !canUseTools(latest)) {
        const disabled = enabled === true ? latest : app.setSession({ ...latest, toolsEnabled: false })
        this.leaveCatalog(disabled)
        return
      }
      if (!Array.isArray(categories) || categories.some(category => !Array.isArray(category?.tools))) {
        throw new Error('工具目录暂时无法读取，请重试。')
      }
      this.setData({ categories: catalogView(categories), loading: false })
    } catch (error) {
      if (this._loadId !== loadId) return
      if (['NOT_BOUND', 'FORBIDDEN', 'ORG_CHANGED'].includes(error.code)) {
        this.leaveCatalog(app.globalData.session)
        return
      }
      this.setData({ loading: false, error: error.message || '暂时无法加载实用工具。' })
    }
  },

  leaveCatalog(session) {
    this._loadId = 0
    this.setData({ categories: [], organizationId: '', organizationName: '', role: 'guest', loading: true, error: '' })
    syncTab(this, TOOLS_TAB_ID, session?.role || 'guest', true)
    if (session?.role === 'guest' || session?.organization) goHome()
    else wx.reLaunch({ url: '/pages/index/index' })
  },

  onIconError(event) {
    const { categoryIndex, toolIndex, iconUrl } = event.currentTarget.dataset
    if (iconUrl && this.data.categories[categoryIndex]?.tools[toolIndex]?.iconUrl === iconUrl) {
      this.setData({ [`categories[${categoryIndex}].tools[${toolIndex}].iconUrl`]: '' })
    }
  },

  async onOpenTool(event) {
    const { key, categoryId } = event.currentTarget.dataset
    const app = getApp()
    const session = app.globalData.session
    if (this._openingTool || !canUseTools(session) || (session.organization?.id || '') !== this.data.organizationId
      || session.role !== this.data.role
      || !this.data.categories.some(category => category.id === categoryId && category.tools.some(tool => tool.key === key))) return

    const tap = {}
    this._openingTool = tap
    const scope = app.getRequestScope()
    const canOpen = () => {
      const latest = app.globalData.session
      const nextScope = app.getRequestScope()
      return !this._hidden && this._openingTool === tap && canUseTools(latest) && latest.role === session.role
        && scope.id === nextScope.id && scope.revision === nextScope.revision
    }

    try {
      const { enabled, categories } = await request('listTools')
      if (!canOpen()) return
      if (enabled !== true) {
        this.leaveCatalog(app.setSession({ ...app.globalData.session, toolsEnabled: false }))
        return
      }
      if (!Array.isArray(categories) || categories.some(category => !Array.isArray(category?.tools))) {
        throw new Error('工具目录暂时无法读取，请重试。')
      }
      if (!categories.find(category => category.id === categoryId)?.tools.some(item => item.key === key)) {
        this.setData({ categories: catalogView(categories) })
        wx.showToast({ title: '这个工具当前不可用', icon: 'none' })
        return
      }

      const url = toolPackageUrl(key, scope.id, categoryId)
        || '/pages/tool/index?key=' + encodeURIComponent(key) + '&org=' + encodeURIComponent(scope.id)
          + '&categoryId=' + encodeURIComponent(categoryId)
      await new Promise(complete => wx.navigateTo({ url, complete }))
    } catch (error) {
      if (!canOpen()) return
      if (['NOT_BOUND', 'FORBIDDEN', 'ORG_CHANGED'].includes(error.code)) {
        this.leaveCatalog(app.globalData.session)
        return
      }
      wx.showToast({ title: error.message || '暂时无法打开工具', icon: 'none' })
    } finally {
      if (this._openingTool === tap) this._openingTool = null
    }
  },
})
