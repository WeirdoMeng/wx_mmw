const { toolMembershipRequest, usesLocalApi } = require('./api')
const { canUseTools } = require('./navigation')
const { getToolMembershipStatus, subscribeToolMembershipStatus } = require('./tool-membership')

const TOOLS_ROUTE = 'pages/tools/index'
const PRESENTATION_DELAY_MS = 300
const OFFER_WINDOW_MS = 10_000
const CHECKOUT_WINDOW_MS = 15_000

const hosts = new Set()
let pendingPopup
let visibleOffer
let checkoutIntent

function canPresent(auth) {
  const app = getApp()
  return auth === app.getRequestAuth() && canUseTools(app.globalData.session)
}

function dismissMembershipRewardPopup() {
  pendingPopup = null
  const popup = visibleOffer
  visibleOffer = null
  popup?.host.hide()
}

function activeHost() {
  return [...hosts].reverse().find(host => host.isActive())
}

function refreshMembershipRewardPopupHost() {
  if (visibleOffer && (!canPresent(visibleOffer.auth) || !visibleOffer.host.isActive())) {
    dismissMembershipRewardPopup()
  }
  const pending = pendingPopup
  if (!pending || visibleOffer) return
  const now = Date.now()
  if (!canPresent(pending.auth) || now >= pending.expiresAt) {
    pendingPopup = null
    return
  }
  if (!pending.ready) return
  const host = activeHost()
  if (!host) return
  if (!pending.offer) {
    if (!pending.claiming) void claimMembershipRewardPopup(pending)
    return
  }
  pendingPopup = null
  visibleOffer = { ...pending, host }
  host.show(pending.offer)
}

function registerMembershipRewardPopupHost(host) {
  hosts.add(host)
  refreshMembershipRewardPopupHost()
  return () => {
    hosts.delete(host)
    if (visibleOffer?.host === host) dismissMembershipRewardPopup()
  }
}

subscribeToolMembershipStatus(({ lifetimeMember }) => {
  if (lifetimeMember === true) {
    checkoutIntent = null
    dismissMembershipRewardPopup()
  }
})

async function claimMembershipRewardPopup(pending) {
  pending.claiming = true
  try {
    const { lifetimeMember } = await getToolMembershipStatus()
    if (pendingPopup !== pending) return
    if (lifetimeMember === true || !canPresent(pending.auth) || Date.now() >= pending.expiresAt) {
      pendingPopup = null
      return
    }
    if (!activeHost()) return
    const result = await toolMembershipRequest('reward-popup')
    if (pendingPopup !== pending) return
    if (result?.show !== true || !Number.isSafeInteger(result.priceFen) || result.priceFen <= 0) {
      pendingPopup = null
      return
    }
    pending.offer = { priceFen: result.priceFen, paymentAvailable: result.paymentAvailable === true }
    refreshMembershipRewardPopupHost()
  } catch {
    // A promotional offer does not affect the result of the rewarded action.
    if (pendingPopup === pending) pendingPopup = null
  } finally {
    pending.claiming = false
  }
}

function requestMembershipRewardPopup(auth) {
  if (!canPresent(auth)) return
  refreshMembershipRewardPopupHost()
  if (pendingPopup || visibleOffer) return
  if (checkoutIntent?.auth === auth && Date.now() < checkoutIntent.expiresAt) return

  const pending = { auth, expiresAt: Date.now() + OFFER_WINDOW_MS }
  pendingPopup = pending
  // Let export, playback or result navigation proceed before claiming a daily offer.
  setTimeout(() => {
    pending.ready = true
    refreshMembershipRewardPopupHost()
  }, PRESENTATION_DELAY_MS)
}

function takeMembershipRewardPopupCheckout() {
  const intent = checkoutIntent
  checkoutIntent = null
  if (!intent || !canPresent(intent.auth) || Date.now() >= intent.expiresAt) return null
  return intent.offer
}

function openMembershipRewardPopupCheckout(offer) {
  const popup = visibleOffer
  if (!popup || !popup.host.isActive() || !canPresent(popup.auth) || popup.offer.priceFen !== offer?.priceFen) return
  if (!popup.offer.paymentAvailable && !usesLocalApi()) {
    wx.showToast({ title: '会员支付暂未开放', icon: 'none' })
    return
  }

  const intent = { auth: popup.auth, offer: popup.offer, expiresAt: Date.now() + CHECKOUT_WINDOW_MS }
  checkoutIntent = intent
  dismissMembershipRewardPopup()
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  const page = pages[pages.length - 1]
  if (page?.route === TOOLS_ROUTE && typeof page.handleMembershipRewardPopupCheckout === 'function') {
    void page.handleMembershipRewardPopupCheckout()
    return
  }
  wx.switchTab({
    url: '/' + TOOLS_ROUTE,
    fail() {
      if (checkoutIntent !== intent) return
      checkoutIntent = null
      wx.showToast({ title: '暂时无法打开实用工具，请重试', icon: 'none' })
    },
  })
}

module.exports = {
  registerMembershipRewardPopupHost,
  refreshMembershipRewardPopupHost,
  dismissMembershipRewardPopup,
  requestMembershipRewardPopup,
  openMembershipRewardPopupCheckout,
  takeMembershipRewardPopupCheckout,
}
