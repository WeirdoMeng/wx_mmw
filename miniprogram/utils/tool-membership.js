const { ServiceError, toolMembershipRequest } = require('./api')

const STATUS_MAX_AGE_MS = 30_000
const listeners = new Set()
let snapshot
let pendingStatus

function currentAuth() {
  return getApp().getRequestAuth()
}

function currentSnapshot(auth) {
  return auth === currentAuth() && snapshot?.auth === auth && snapshot.token === auth.token ? snapshot : null
}

function remember(status, auth) {
  if (auth !== currentAuth()) {
    throw new ServiceError('ACCOUNT_CHANGED', '当前微信登录已变更，请重试。')
  }
  if (typeof status?.lifetimeMember !== 'boolean') {
    throw new ServiceError('MEMBERSHIP_STATUS', '暂时无法确认会员状态，请重试。')
  }
  const previous = currentSnapshot(auth)
  const value = { ...previous?.value, ...status }
  snapshot = { auth, token: auth.token, value, savedAt: Date.now() }
  for (const listener of listeners) listener(value)
  return value
}

function getToolMembershipStatus({ force = false } = {}) {
  const auth = currentAuth()
  const previous = currentSnapshot(auth)
  if (pendingStatus?.auth === auth) return pendingStatus.promise
  if (!force && previous && Date.now() - previous.savedAt < STATUS_MAX_AGE_MS) {
    return Promise.resolve(previous.value)
  }

  const started = snapshot
  const promise = toolMembershipRequest('status').then(status => {
    const latest = currentSnapshot(auth)
    if (latest && latest !== started) {
      const { lifetimeMember, pendingOutTradeNo } = latest.value
      return remember({ ...status, lifetimeMember, pendingOutTradeNo }, auth)
    }
    return remember(status, auth)
  }).catch(error => {
    const cached = currentSnapshot(auth)
    if (!force && auth === currentAuth() && cached?.value.lifetimeMember) return cached.value
    throw error
  }).finally(() => {
    if (pendingStatus?.promise === promise) pendingStatus = null
  })
  pendingStatus = { auth, promise }
  return promise
}

function subscribeToolMembershipStatus(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function formatToolMembershipPrice(priceFen) {
  if (!Number.isSafeInteger(priceFen) || priceFen <= 0) return ''
  const digits = String(priceFen).padStart(3, '0')
  return digits.slice(0, -2) + '.' + digits.slice(-2)
}

function versionAtLeast(actual, minimum) {
  const parts = String(actual || '').split('.').map(Number)
  for (let index = 0; index < minimum.length; index += 1) {
    const part = parts[index] || 0
    if (part !== minimum[index]) return part > minimum[index]
  }
  return true
}

function paymentSupportMessage() {
  if (typeof wx.requestVirtualPayment !== 'function') return '请更新微信后再开通会员。'
  const device = wx.getDeviceInfo?.() || wx.getSystemInfoSync?.() || {}
  const app = wx.getAppBaseInfo?.() || wx.getSystemInfoSync?.() || {}
  if (device.platform === 'ios' && !versionAtLeast(app.version, [8, 0, 68])) {
    return 'iOS 开通会员需要微信 8.0.68 或以上版本。'
  }
  return ''
}

function loginForPayment() {
  return new Promise((resolve, reject) => {
    const failure = () => reject(new ServiceError('WX_LOGIN', '无法确认当前微信账号，请重试。'))
    wx.login({
      success: ({ code }) => code ? resolve(code) : failure(),
      fail: failure,
    })
  })
}

async function createToolMembershipOrder(expectedPriceFen) {
  const auth = currentAuth()
  const code = await loginForPayment()
  if (auth !== currentAuth()) throw new ServiceError('ACCOUNT_CHANGED', '当前微信登录已变更，请重试。')
  const result = await toolMembershipRequest('create-order', { code, expectedPriceFen })
  if (auth !== currentAuth()) throw new ServiceError('ACCOUNT_CHANGED', '当前微信登录已变更，请重试。')
  if (result?.lifetimeMember === true) remember({ lifetimeMember: true, pendingOutTradeNo: '' }, auth)
  return result
}

async function requestToolMembershipPayment(payment, expectedPriceFen) {
  const { signData, mode, paySig, signature } = payment || {}
  if (mode !== 'short_series_goods' || typeof signData !== 'string' || !paySig || !signature) {
    throw new ServiceError('PAYMENT_PARAMETERS', '支付参数异常，请重新下单。')
  }
  let goodsPrice
  try {
    goodsPrice = JSON.parse(signData)?.goodsPrice
  } catch {
    throw new ServiceError('PAYMENT_PARAMETERS', '支付参数异常，请重新下单。')
  }
  if (goodsPrice !== expectedPriceFen) {
    throw new ServiceError('PAYMENT_PRICE_CHANGED', '会员价格已更新，请重新确认。')
  }
  return new Promise((resolve, reject) => {
    wx.requestVirtualPayment({
      signData, mode, paySig, signature,
      success: resolve,
      fail(error) {
        const errCode = Number(error?.errCode)
        const cancelled = errCode === -2 || /cancel/i.test(error?.errMsg || '')
        const reason = Number.isSafeInteger(errCode) && errCode !== 0 ? `（微信错误码 ${errCode}）` : ''
        reject(new ServiceError(cancelled ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED',
          cancelled ? '已取消支付。' : `支付暂未完成${reason}，请重试。`))
      },
    })
  })
}

async function confirmToolMembershipOrder(outTradeNo, { waitForPayment = false } = {}) {
  const auth = currentAuth()
  const delays = waitForPayment ? [0, 850, 1300, 1900] : [0]
  let result
  for (const delay of delays) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    if (auth !== currentAuth()) throw new ServiceError('ACCOUNT_CHANGED', '当前微信登录已变更，请重试。')
    const started = currentSnapshot(auth)
    result = await toolMembershipRequest('confirm-order', { outTradeNo })
    if (auth !== currentAuth()) throw new ServiceError('ACCOUNT_CHANGED', '当前微信登录已变更，请重试。')
    const latest = currentSnapshot(auth)
    if (result?.lifetimeMember === false && latest?.value.lifetimeMember === true
        && (latest !== started || result.status !== 'refunded')) {
      return { ...result, lifetimeMember: true }
    }
    const status = remember({
      lifetimeMember: result?.lifetimeMember,
      pendingOutTradeNo: !result?.lifetimeMember && result?.status === 'pending' ? outTradeNo : '',
    }, auth)
    if (status.lifetimeMember || result.status !== 'pending') break
  }
  return result
}

module.exports = {
  getToolMembershipStatus,
  subscribeToolMembershipStatus,
  formatToolMembershipPrice,
  paymentSupportMessage,
  createToolMembershipOrder,
  requestToolMembershipPayment,
  confirmToolMembershipOrder,
}
