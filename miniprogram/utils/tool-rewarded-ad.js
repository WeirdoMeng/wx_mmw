const { createAdRotation } = require('./ad-rotation')
const { getToolMembershipStatus, subscribeToolMembershipStatus } = require('./tool-membership')
const { requestMembershipRewardPopup } = require('./membership-reward-popup')

const AD_UNITS = [
  'adunit-1cc44158d2d8e345',
  'adunit-3de020e4f0c3c6e3',
  'adunit-37e6bc57ba73f268',
  'adunit-647f8879fedd04a9',
  'adunit-b7be724ba1e9fe3e',
  'adunit-16590c6119fef076',
  'adunit-c6526f1668488767',
  'adunit-b6a25811a4142be3',
  'adunit-bbd009658582d988',
  'adunit-c84aabd32c4728e1',
  'adunit-b99bcc48ec5705d6',
]
const rotation = createAdRotation(AD_UNITS, 'mmw.tools.lastRewardedAd')
const LOAD_TIMEOUT_MS = 20000
const DISPLAY_TIMEOUT_MS = 10000
const NON_RETRYABLE_CODES = new Set([1001, 1002, 1005, 1006, 1007, 1008, 1010, 2002])
const MEMBER_AD_EXEMPT = Symbol('member-ad-exempt')

async function shouldPlayToolAd({ adEnabled, adProbability, teacherAdExempt }, role) {
  if (adEnabled !== true || (role === 'teacher' && teacherAdExempt === true)
      || !Number.isInteger(adProbability) || adProbability <= 0 || adProbability > 100) return false
  const { lifetimeMember } = await getToolMembershipStatus()
  return lifetimeMember !== true && (adProbability === 100 || Math.random() * 100 < adProbability)
}

function toolAdFailureMessage(failure) {
  const code = String(failure?.code ?? '')
  if (code === 'AD_NOT_COMPLETED') return '广告未看完，请重试。'
  if (code === 'UNSUPPORTED') return '当前微信环境不支持激励广告。'
  const phase = failure?.stage === 'show' ? '广告展示' : '广告加载'
  const reason = code === 'LOAD_TIMEOUT' || code === 'DISPLAY_TIMEOUT' ? '超时' : '失败'
  const suffix = /^[\w-]{1,30}$/.test(code) ? `（${code}）` : ''
  return `${phase}${reason}${suffix}，请重试。`
}

function startToolAd(canStart, { waitForDisplay } = {}) {
  const adUnitId = rotation.choose()
  const auth = getApp().getRequestAuth()
  let ad
  let resolve
  let finished = false
  let opening = false
  let shown = false
  let stage = 'create'
  let stageStarted = Date.now()
  let failure = null
  let waiting = null
  let unsubscribeMembership
  const done = new Promise(complete => { resolve = complete })

  function markShown() {
    if (shown) return
    shown = true
    rotation.remember(adUnitId)
  }

  function finish(outcome = false) {
    if (finished) return
    finished = true
    waiting?.()
    unsubscribeMembership?.()
    try {
      ad?.offLoad?.(onLoad)
      ad?.offClose?.(onClose)
      ad?.offError?.(onError)
      ad?.destroy?.()
    } catch {}
    resolve(outcome)
  }

  function onClose(result) {
    if (finished || !opening) return
    markShown()
    const rewarded = result?.isEnded === true
    if (!rewarded) failure = { code: 'AD_NOT_COMPLETED', message: '', stage: 'show' }
    finish(rewarded)
    void requestMembershipRewardPopup(auth)
  }

  function onLoad() {
    if (stage === 'load') waiting?.()
  }

  function onError(error) {
    if (finished) return
    if (shown) fail(error)
    else waiting?.(error || { code: 'UNKNOWN' })
  }

  function errorCode(error) {
    return error?.errCode ?? error?.code
  }

  function fail(error) {
    if (finished) return
    failure = {
      code: errorCode(error) ?? 'UNKNOWN',
      message: error?.errMsg || error?.message || '',
      stage,
    }
    console.warn('激励视频请求失败', { adUnitId, ...failure, elapsedMs: Date.now() - stageStarted })
    finish()
  }

  function waitForSdk(method, timeout, timeoutCode) {
    stage = method
    stageStarted = Date.now()
    return new Promise(complete => {
      const timer = setTimeout(() => settle({ code: timeoutCode }), timeout)
      function settle(error) {
        if (waiting !== settle) return
        waiting = null
        clearTimeout(timer)
        complete(error || null)
      }
      waiting = settle
      try {
        const result = ad[method]()
        if (typeof result?.then === 'function') {
          Promise.resolve(result).then(() => settle(), error => settle(error || { code: 'UNKNOWN' }))
        }
      } catch (error) {
        settle(error || { code: 'UNKNOWN' })
      }
    })
  }

  async function readAdPermission(force = false) {
    const { lifetimeMember } = await getToolMembershipStatus({ force })
    if (finished || !canStart()) {
      finish()
      return false
    }
    if (lifetimeMember === true) {
      finish(MEMBER_AD_EXEMPT)
      return false
    }
    return true
  }

  async function display() {
    if (!await readAdPermission(true)) return null
    if (finished || !canStart()) {
      finish()
      return null
    }
    opening = true
    const error = await waitForSdk('show', DISPLAY_TIMEOUT_MS, 'DISPLAY_TIMEOUT')
    if (!finished && !error) markShown()
    return error
  }

  async function show() {
    try {
      if (!canStart()) return finish()
      if (!await readAdPermission()) return
      if (finished || !canStart()) return finish()
      if (typeof wx.createRewardedVideoAd !== 'function') return fail({ code: 'UNSUPPORTED' })
      ad = wx.createRewardedVideoAd({ adUnitId, multiton: true })
      if (!ad || typeof ad.load !== 'function' || typeof ad.show !== 'function'
        || typeof ad.onClose !== 'function' || typeof ad.onError !== 'function') {
        return fail({ code: 'UNSUPPORTED' })
      }
      ad.onLoad?.(onLoad)
      ad.onClose(onClose)
      ad.onError(onError)
      const loadError = await waitForSdk('load', LOAD_TIMEOUT_MS, 'LOAD_TIMEOUT')
      if (finished) return
      if (loadError) return fail(loadError)
      if (!canStart()) return finish()
      if (waitForDisplay) {
        const confirmed = await waitForDisplay()
        if (!confirmed || finished || !canStart()) return finish()
      }

      const displayError = await display()
      if (finished || !displayError) return
      opening = false
      const code = errorCode(displayError)
      // Without a show result the video may still be opening, so do not show it a second time.
      if (!canStart() || code === 'DISPLAY_TIMEOUT' || NON_RETRYABLE_CODES.has(Number(code))) return fail(displayError)
      const refreshError = await waitForSdk('load', LOAD_TIMEOUT_MS, 'LOAD_TIMEOUT')
      if (finished || !canStart()) return finish()
      if (refreshError) return fail(refreshError)
      const retryError = await display()
      if (retryError) fail(retryError)
    } catch (error) {
      fail(error)
    }
  }

  unsubscribeMembership = subscribeToolMembershipStatus(({ lifetimeMember }) => {
    if (lifetimeMember === true && !opening) finish(MEMBER_AD_EXEMPT)
  })
  show()
  return { done, cancel: () => finish(), isOpening: () => opening && !finished, getFailure: () => failure }
}

module.exports = { shouldPlayToolAd, startToolAd, toolAdFailureMessage, MEMBER_AD_EXEMPT }
