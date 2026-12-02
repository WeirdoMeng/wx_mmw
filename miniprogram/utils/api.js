const config = require('../config')
const { getEnvVersion, localDebugConnection } = require('./local-debug')

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const PROOF_IMAGE_BYTES = 2 * 1024 * 1024
const FINANCE_PREFIX = '/api/v1/finance'
const MEAL_EXPENSE_PREFIX = '/api/v1/meal-expenses'
const STORY_PREFIX = '/api/v1/stories'
const TOOL_MEMBERSHIP_PREFIX = '/api/v1/tools/membership'
const PHOTO_SOLVING_PREFIX = '/api/v1/tools/photo-solving'
const HANDWRITING_ERASE_PREFIX = '/api/v1/tools/handwriting-erase'
const HOMEWORK_ATTACHMENT_PATH = '/api/v1/homework/attachments'
const MAX_LOCAL_PREVIEWS = 80
const localPreviewFiles = new Map()
const MEDIA_READERS = {
  getDay: (data) => [...data.assignments.flatMap((entry) => entry.images), ...(data.feedback?.images || [])],
  listPosts: (data) => data.items.flatMap((post) => post.images),
  getPost: (data) => data.post?.images || [],
  getWeeklyMenu: (data) => data.menu?.images || (data.menu?.image ? [data.menu.image] : []),
}
const ORGANIZATION_KEY = 'mmw.organization'
const ORGANIZATION_FREE = new Set([
  'getSession', 'listOrganizations', 'selectOrganization',
  'enrollmentInspect', 'enrollmentSubmit', 'enrollmentList',
])
const TOOL_SETTINGS_ACTIONS = new Set(['listTools', 'getBannerSettings'])
const ORGANIZATION_MESSAGE = '当前机构已变更，请刷新页面后重试。'

class ServiceError extends Error {
  constructor(code, message, status) {
    super(message)
    this.name = 'ServiceError'
    this.code = code
    this.status = status
  }
}

const fallbackAuth = { token: '', pendingLogin: null }
let fallbackScope = { id: '', revision: 0 }

function setRequestOrganization(id) {
  if (id !== fallbackScope.id) fallbackScope = { id, revision: fallbackScope.revision + 1 }
  rememberOrganization(id)
}

function rememberOrganization(id) {
  try {
    if (id) wx.setStorageSync(ORGANIZATION_KEY, id)
    else wx.removeStorageSync(ORGANIZATION_KEY)
  } catch {}
}

function currentScope() {
  const app = typeof getApp === 'function' ? getApp() : null
  return typeof app?.getRequestScope === 'function' ? app.getRequestScope() : fallbackScope
}

function organizationHint() {
  const { id } = currentScope()
  if (id) return id
  try {
    const cached = wx.getStorageSync(ORGANIZATION_KEY)
    if (typeof cached === 'string') return cached
  } catch {}
  return ''
}

function apiOrigin() {
  const version = getEnvVersion()
  const develop = version === 'develop'
  const localDebug = develop ? localDebugConnection() : null
  if (localDebug) return localDebug.origin
  const devtools = develop && (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform === 'devtools'
  const origin = typeof version === 'string' && Object.prototype.hasOwnProperty.call(config.apiOrigins, version)
    ? config.apiOrigins[version]
    : undefined
  const configured = typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : ''
  if (devtools && !configured) return 'http://127.0.0.1:3000'
  if (/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(configured)) return configured
  if (devtools && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(configured)) return configured
  if (develop && !devtools && !configured) {
    throw new ServiceError('API_CONFIG', '请让手机和 Mac 连同一 Wi-Fi，再选择「本地真机联调」重新扫码。')
  }
  throw new ServiceError('API_CONFIG', '服务地址尚未配置，请联系托管中心。')
}

function usesLocalApi() {
  try {
    return apiOrigin().startsWith('http://')
  } catch {
    return false
  }
}

function call(method, options) {
  return new Promise((resolve, reject) => {
    wx[method]({ ...options, success: resolve, fail: reject })
  })
}

async function send(method, origin, path, options) {
  let response
  try {
    const connection = { url: origin + path, timeout: 30_000, ...options }
    if (method === 'request') connection.header = { 'Content-Type': 'application/json', ...options.header }
    response = await call(method, connection)
  } catch {
    if (method === 'uploadFile' && path === HOMEWORK_ATTACHMENT_PATH) {
      throw new ServiceError('ATTACHMENT_UPLOAD', '附件上传失败，请检查网络后重试。')
    }
    const upload = method === 'uploadFile'
    throw new ServiceError(
      upload ? 'IMAGE_UPLOAD' : 'API_NETWORK',
      upload ? '图片上传失败，请重试。' : '连接失败，请检查网络后重试。',
    )
  }

  const status = response.statusCode
  let body = response.data
  if (status >= 200 && status < 300) {
    if (method === 'downloadFile' && response.tempFilePath) return response.tempFilePath
    if (options.responseType === 'arraybuffer' && body instanceof ArrayBuffer) return body
  }
  if (body instanceof ArrayBuffer) {
    try {
      body = decodeURIComponent(Array.from(new Uint8Array(body), (byte) => '%' + byte.toString(16).padStart(2, '0')).join(''))
    } catch {
      body = null
    }
  }
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      body = null
    }
  }
  if (status >= 200 && status < 300 && body?.ok === true) return body.data
  const downloadForbidden = method === 'downloadFile' && status === 403
  const proofForbidden = path.startsWith(MEAL_EXPENSE_PREFIX + '/') ? 'MEAL_EXPENSES_FORBIDDEN' : 'FINANCE_FORBIDDEN'
  const code = body?.error?.code || (status === 401 ? 'UNAUTHENTICATED' : downloadForbidden ? proofForbidden : 'SERVICE')
  const message = code === 'ORG_CHANGED'
    ? ORGANIZATION_MESSAGE
    : body?.error?.message || (downloadForbidden ? '当前账号无法查看本机构的凭证。' : '服务暂时无法完成这次操作，请重试。')
  throw new ServiceError(code, message, status)
}

async function signIn(origin) {
  const localDebug = localDebugConnection()
  let code
  try {
    code = (await call('login', {})).code
  } catch {
    throw new ServiceError('WX_LOGIN', '无法确认当前微信账号，请重试。')
  }
  if (!code) throw new ServiceError('WX_LOGIN', '未获取到微信登录凭证，请重试。')

  const data = { code }
  const organizationId = organizationHint()
  if (organizationId) data.organizationId = organizationId
  const header = localDebug?.origin === origin ? { 'X-Tuoguan-Dev-Key': localDebug.key } : undefined
  const result = await send('request', origin, '/api/v1/session', { method: 'POST', data, header })
  if (!result || typeof result.token !== 'string' || !result.token) {
    throw new ServiceError('AUTH_RESPONSE', '登录服务未返回有效凭证，请重试。')
  }
  return result.token
}

function authToken(origin, expiredToken) {
  const app = typeof getApp === 'function' ? getApp() : null
  const auth = typeof app?.getRequestAuth === 'function' ? app.getRequestAuth() : fallbackAuth
  if (auth.token && auth.token !== expiredToken) return Promise.resolve(auth.token)
  if (!auth.pendingLogin) {
    auth.token = ''
    auth.pendingLogin = signIn(origin)
      .then((token) => { auth.token = token; return token })
      .finally(() => { auth.pendingLogin = null })
  }
  return auth.pendingLogin
}

function assertScope(expected, allowUnbound = false) {
  if (!expected) return
  const current = currentScope()
  if ((!allowUnbound && !expected.id) || expected.id !== current.id || expected.revision !== current.revision) {
    throw new ServiceError('ORG_CHANGED', ORGANIZATION_MESSAGE)
  }
}

async function authenticated(method, path, options, expected, allowUnbound = false) {
  const origin = apiOrigin()
  const sendWithToken = async (credential) => {
    assertScope(expected, allowUnbound)
    const header = { Authorization: 'Bearer ' + credential }
    if (expected?.id) header['X-Organization-Id'] = expected.id
    const data = await send(method, origin, path, { ...options, header })
    assertScope(expected, allowUnbound)
    return data
  }
  const credential = await authToken(origin)
  try {
    return await sendWithToken(credential)
  } catch (error) {
    if (error.status !== 401 && error.code !== 'UNAUTHENTICATED') throw error
    assertScope(expected, allowUnbound)
    return sendWithToken(await authToken(origin, credential))
  }
}

function toolTransport(method, path, options, scope = currentScope()) {
  return authenticated(method, path, options, scope, true)
}

function toolIconPhotos(data, selection) {
  if (!Array.isArray(data?.categories)) return []
  return data.categories.filter(category => !selection.categoryId || category?.id === selection.categoryId)
    .flatMap(category => Array.isArray(category?.tools) ? category.tools : [])
    .filter(tool => typeof tool?.iconUrl === 'string' && tool.iconUrl && (!selection.key || tool.key === selection.key))
    .map(tool => ({ id: tool.iconId || tool.iconUrl, url: tool.iconUrl, tool }))
}

function request(action, payload = {}, { feedbackPhotosOnly = false, toolIconPreviews = false, skipLocalPhotos = false } = {}) {
  const expected = ORGANIZATION_FREE.has(action) ? null : currentScope()
  const allowUnbound = TOOL_SETTINGS_ACTIONS.has(action)
  const response = authenticated('request', '/api/v1/actions', {
    method: 'POST',
    data: { ...payload, action },
  }, expected, allowUnbound)
  const readPhotos = action === 'listTools' && toolIconPreviews
    ? data => toolIconPhotos(data, toolIconPreviews)
    : MEDIA_READERS[action]
  if (skipLocalPhotos || !readPhotos || !usesLocalApi()) return response
  const mediaOrigin = apiOrigin() + '/api/v1/media/'
  return response.then(async (data) => {
    const photos = action === 'getDay' && feedbackPhotosOnly ? data.feedback?.images || [] : readPhotos(data)
    const display = photos.map(photo => () => downloadLocalPhoto(photo, mediaOrigin))
    if (action === 'getDay') {
      const records = feedbackPhotosOnly ? [data.feedback] : [...data.assignments, data.feedback]
      for (const item of records.flatMap(record => record?.media || [])) {
        if (item.posterUrl) display.push(() => downloadLocalPoster(item, mediaOrigin))
      }
    }
    for (let offset = 0; offset < display.length; offset += 4) {
      assertScope(expected, allowUnbound)
      await Promise.all(display.slice(offset, offset + 4).map(load => load()))
    }
    assertScope(expected, allowUnbound)
    if (action === 'getWeeklyMenu' && data.menu) data.menu.image = photos[0] || null
    if (action === 'listTools') {
      for (const photo of photos) photo.tool.iconUrl = photo.url
    }
    return data
  })
}

async function downloadLocalPhoto(photo, mediaOrigin) {
  if (!photo?.url?.startsWith(mediaOrigin)) return
  const key = mediaOrigin + photo.id
  const cached = localPreviewFiles.get(key)
  if (cached) {
    try {
      if (await sizeOf(cached) > 0) {
        photo.url = cached
        return
      }
    } catch {}
    localPreviewFiles.delete(key)
  }
  try {
    const file = await call('downloadFile', { url: photo.url, timeout: 8_000 })
    if (file.statusCode !== 200 || !file.tempFilePath) throw new Error()
    photo.url = file.tempFilePath
    localPreviewFiles.set(key, photo.url)
    if (localPreviewFiles.size > MAX_LOCAL_PREVIEWS) localPreviewFiles.delete(localPreviewFiles.keys().next().value)
  } catch {
    photo.url = ''
    photo.failed = true
  }
}

async function downloadLocalPoster(item, mediaOrigin) {
  const poster = {id: item.id + ':poster', url: item.posterUrl}
  await downloadLocalPhoto(poster, mediaOrigin)
  item.posterUrl = poster.url
}

async function readRecordShare(token) {
  const origin = apiOrigin()
  const record = await send('request', origin, '/api/v1/shared-records/read', {
    method: 'POST', data: { token },
  })
  if (origin.startsWith('http://')) {
    const mediaOrigin = origin + '/api/v1/media/shared/' + token + '/'
    await Promise.all([
      ...record.images.map(photo => downloadLocalPhoto(photo, mediaOrigin)),
      ...(record.media || []).filter(item => item.posterUrl).map(item => downloadLocalPoster(item, mediaOrigin)),
    ])
  }
  return record
}

function sizeOf(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().stat({
      path: filePath,
      success: (result) => resolve(result.stats.size),
      fail: reject,
    })
  })
}

async function compressImageForUpload(path, maxBytes = MAX_IMAGE_BYTES) {
  let filePath
  try {
    const { width, height } = await call('getImageInfo', { src: path })
    const longestSide = width >= height ? 'compressedWidth' : 'compressedHeight'
    const length = Math.max(width, height)
    const compress = async (quality, maximum) => {
      const result = await call('compressImage', { src: path, quality, [longestSide]: Math.min(length, maximum) })
      return result.tempFilePath
    }
    filePath = await compress(82, 1920)
    let size = await sizeOf(filePath)
    if (size > maxBytes) {
      filePath = await compress(68, 1280)
      size = await sizeOf(filePath)
    }
    if (size > maxBytes) {
      throw new ServiceError('IMAGE_TOO_LARGE', '压缩后仍超过 ' + (maxBytes / (1024 * 1024)) + ' MB，请选择较小的图片。')
    }
    await call('getImageInfo', { src: filePath })
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError('IMAGE_READ', '这张图片无法读取或压缩，请重新选择。')
  }
  return filePath
}

async function uploadImages(paths) {
  const expected = currentScope()
  const uploaded = []
  for (const path of paths) {
    const filePath = await compressImageForUpload(path)
    assertScope(expected)
    uploaded.push(await authenticated('uploadFile', '/api/v1/media', { filePath, name: 'file' }, expected))
  }
  return uploaded
}

function uploadHomeworkAttachment({localPath, kind, name}) {
  return authenticated('uploadFile', HOMEWORK_ATTACHMENT_PATH, {
    filePath: localPath, name: 'file', formData: {kind, name}, timeout: 120_000,
  }, currentScope())
}

async function downloadHomeworkAttachment(url, {onTask} = {}) {
  if (typeof url !== 'string' || !url.startsWith(apiOrigin() + '/api/v1/media/')) {
    throw new ServiceError('ATTACHMENT_UNAVAILABLE', '附件已失效，请重新打开作业记录。')
  }
  const result = await new Promise((resolve, reject) => {
    const task = wx.downloadFile({url, timeout: 120_000, success: resolve, fail: reject})
    onTask?.(task)
  })
  if (result.statusCode !== 200 || !result.tempFilePath) {
    throw new ServiceError('ATTACHMENT_DOWNLOAD', '附件下载失败，请重试。')
  }
  return result.tempFilePath
}

function financeTransport(method, path, options) {
  return authenticated(method, FINANCE_PREFIX + path, options, currentScope())
}

function mealExpenseTransport(method, path, options) {
  return authenticated(method, MEAL_EXPENSE_PREFIX + path, options, currentScope())
}

function listStories(categoryId, { keyword, page, pageSize, toolKey = 'story-library' }) {
  return toolTransport('request', STORY_PREFIX, { method: 'GET', data: { categoryId, keyword, page, pageSize, toolKey } })
}

function getStory(categoryId, id, toolKey = 'story-library') {
  return toolTransport('request', STORY_PREFIX + '/' + encodeURIComponent(id), { method: 'GET', data: { categoryId, toolKey } })
}

function toolMembershipRequest(action, data = {}) {
  return authenticated('request', TOOL_MEMBERSHIP_PREFIX + '/' + action, { method: 'POST', data })
}

async function localStoryCover(url, coverId) {
  if (!usesLocalApi()) return ''
  const mediaOrigin = apiOrigin() + STORY_PREFIX + '/media/'
  if (typeof url !== 'string' || !url.startsWith(mediaOrigin)) return ''
  const photo = { url, id: coverId || url }
  await downloadLocalPhoto(photo, mediaOrigin)
  return photo.url
}

async function storyAudioSource(url) {
  if (typeof url !== 'string' || !url.startsWith(apiOrigin() + STORY_PREFIX + '/media/')) {
    throw new ServiceError('STORY_AUDIO', '音频地址无效，请重试。')
  }
  if (!usesLocalApi()) return url
  const result = await call('downloadFile', { url, timeout: 30_000 })
  if (result.statusCode !== 200 || !result.tempFilePath) throw new ServiceError('STORY_AUDIO', '音频下载失败，请重试。')
  return result.tempFilePath
}

async function renderToolPdfPage({ bytes, filePath, toolKey, categoryId }, page) {
  if (filePath) {
    try {
      return await toolTransport('uploadFile', '/api/v1/tools/pdf-preview', {
        filePath, name: 'pdf', formData: { categoryId, page: String(page) }, timeout: 90_000,
      })
    } catch (error) {
      if (error?.code === 'IMAGE_UPLOAD') throw new ServiceError('PDF_UPLOAD', 'PDF 上传失败，请重试。')
      throw error
    }
  }
  const buffer = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const pdfBase64 = wx.arrayBufferToBase64(buffer)
  return toolTransport('request', '/api/v1/tools/pdf-preview', {
    method: 'POST',
    data: { pdfBase64, toolKey, categoryId, page },
  })
}

function requestPhotoSolving(action, filePath, categoryId, scope = currentScope(), submissionId) {
  if (action !== 'cut' && action !== 'solve') throw new TypeError('Invalid photo solving action')
  return toolTransport('uploadFile', PHOTO_SOLVING_PREFIX + '/' + action, {
    filePath, name: 'image',
    formData: action === 'solve' ? { categoryId, submissionId } : { categoryId },
    timeout: 90000,
  }, scope)
}

function requestPhotoSolvingAccess(action, categoryId, submissionId, scope = currentScope()) {
  if (action !== 'prepare' && action !== 'reward') throw new TypeError('Invalid photo-solving access action')
  return toolTransport('request', PHOTO_SOLVING_PREFIX + '/' + action, {
    method: 'POST', data: { categoryId, submissionId },
  }, scope)
}

function requestHandwritingErase(filePath, categoryId, submissionId, scope = currentScope()) {
  return toolTransport('uploadFile', HANDWRITING_ERASE_PREFIX + '/erase', {
    filePath, name: 'image', formData: { categoryId, submissionId }, timeout: 90000,
  }, scope)
}

function requestHandwritingCut(filePath, categoryId, scope = currentScope()) {
  return toolTransport('uploadFile', HANDWRITING_ERASE_PREFIX + '/cut', {
    filePath, name: 'image', formData: { categoryId }, timeout: 90000,
  }, scope)
}

function requestHandwritingRecognition(filePath, categoryId, scope = currentScope()) {
  return toolTransport('uploadFile', HANDWRITING_ERASE_PREFIX + '/recognize', {
    filePath, name: 'image', formData: { categoryId }, timeout: 45000,
  }, scope)
}

function requestHandwritingEraseAccess(action, categoryId, submissionId, scope = currentScope()) {
  if (action !== 'prepare' && action !== 'reward') throw new TypeError('Invalid handwriting erase access action')
  return toolTransport('request', HANDWRITING_ERASE_PREFIX + '/' + action, {
    method: 'POST', data: { categoryId, submissionId },
  }, scope)
}

async function uploadProof(endpoint, path) {
  const expected = currentScope()
  const filePath = await compressImageForUpload(path, PROOF_IMAGE_BYTES)
  return authenticated('uploadFile', endpoint, { filePath, name: 'file' }, expected)
}

function uploadFinanceProof(billId, path) {
  return uploadProof(FINANCE_PREFIX + '/bills/' + encodeURIComponent(billId) + '/proofs', path)
}

function uploadMealExpenseProof(path) {
  return uploadProof(MEAL_EXPENSE_PREFIX + '/photos', path)
}

module.exports = { request, readRecordShare, uploadImages, uploadHomeworkAttachment, downloadHomeworkAttachment,
  setRequestOrganization, rememberOrganization, usesLocalApi, ServiceError, renderToolPdfPage,
  requestPhotoSolving, requestPhotoSolvingAccess,
  requestHandwritingErase, requestHandwritingCut, requestHandwritingRecognition, requestHandwritingEraseAccess, compressImageForUpload,
  FINANCE_PREFIX, financeTransport, uploadFinanceProof, MEAL_EXPENSE_PREFIX, mealExpenseTransport, uploadMealExpenseProof,
  listStories, getStory, localStoryCover, storyAudioSource, toolMembershipRequest }
