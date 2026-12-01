const {pick, chooseAlbum, openCamera, MAX_PHOTOS} = require('./photo-picker')
const {uploadImages, uploadHomeworkAttachment, downloadHomeworkAttachment, usesLocalApi} = require('./api')

const videoTypes = new Set(['mp4', 'mov', 'm4v', '3gp', 'webm'])
const imageTypes = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp'])
const inAppDocumentTypes = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'])
const documentTypes = new Set([...inAppDocumentTypes,
  'docm', 'xlsm', 'pptm', 'wps', 'et', 'dps', 'odt', 'ods', 'odp', 'rtf', 'txt', 'csv', 'tsv', 'md', 'pages', 'numbers', 'key', 'epub',
])
const MiB = 1024 * 1024

function extension(name) {
  return (typeof name === 'string' && /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()) || ''
}

function localPhoto(localPath) {
  return {localPath, key: 'local:' + localPath}
}

function pickedMedia(files, limit, defaultType) {
  const media = []
  const attachments = []
  const rejected = []
  for (const file of files.slice(0, limit)) {
    const localPath = file.path || file.tempFilePath
    if (typeof localPath !== 'string' || !localPath) continue
    const type = file.fileType || file.type || defaultType
    const ext = extension(file.name) || extension(localPath)
    if (type === 'image' || (type !== 'video' && imageTypes.has(ext))) {
      media.push(localPhoto(localPath))
      continue
    }
    const video = type === 'video' || videoTypes.has(ext)
    const pathExt = extension(localPath)
    const fallbackExt = video && !videoTypes.has(ext) && type === 'video'
      ? (videoTypes.has(pathExt) ? pathExt : 'mp4') : ext
    if (!(video ? videoTypes : documentTypes).has(fallbackExt)) {
      rejected.push('有文件的格式暂不支持')
      continue
    }
    if (file.size > (video ? 30 : 20) * MiB) {
      rejected.push(video ? '单个视频最多 30 MB' : '单个文档最多 20 MB')
      continue
    }
    const supplied = (file.name || '').split(/[\\/]/).pop().trim()
    const dot = supplied.lastIndexOf('.')
    const basename = (dot > 0 ? supplied.slice(0, dot) : supplied).slice(0, 159 - fallbackExt.length).trim()
    const name = (basename || (video ? '视频' : '文档')) + '.' + fallbackExt
    const item = {kind: video ? 'video' : 'file', name, size: file.size || 0, localPath, key: 'local:' + localPath}
    if (video) {
      item.posterPath = file.thumbTempFilePath || ''
      media.push(item)
    } else {
      attachments.push(item)
    }
  }
  return {media, attachments, hint: [...new Set(rejected)].join('，')}
}

async function chooseHomeworkMedia(remaining) {
  const limit = Math.min(MAX_PHOTOS, remaining)
  if (!Number.isInteger(limit) || limit < 1) return {media: [], attachments: []}
  const choice = await pick('showActionSheet', {itemList: ['连续拍照', '从相册选择', '从聊天选择']})
  if (choice?.tapIndex === 0) return {media: (await openCamera(limit)).map(localPhoto), attachments: []}
  if (choice?.tapIndex === 1) {
    if (typeof wx.chooseMedia !== 'function') return {media: (await chooseAlbum(limit)).map(localPhoto), attachments: []}
    const result = await pick('chooseMedia', {
      count: Math.min(limit, 9), sourceType: ['album'], mediaType: ['mix'], sizeType: ['original'],
    })
    return pickedMedia(result?.tempFiles || [], limit, result?.type)
  }
  if (choice?.tapIndex === 2) {
    if (typeof wx.chooseMessageFile !== 'function') throw new Error('当前微信版本不支持从聊天选择，请更新微信。')
    const result = await pick('chooseMessageFile', {count: limit, type: 'all'})
    return pickedMedia(result?.tempFiles || [], limit)
  }
  return {media: [], attachments: []}
}

function savedMedia(record) {
  const photos = record?.images || []
  const media = record?.media || photos.concat((record?.attachments || []).filter(item => item.kind === 'video'))
  const photoById = new Map(photos.map(item => [item.id, item]))
  return media.map(item => ({...item, ...photoById.get(item.id), key: 'asset:' + item.id}))
}

function savedAttachments(record) {
  return (record?.attachments || []).filter(item => item.kind === 'file').map(item => ({...item, key: 'asset:' + item.id}))
}

function appendHomeworkMedia(current, selected) {
  const merge = (list, picks) => [...new Map(list.concat(picks).map(item => [item.key, item])).values()]
  const attachments = merge(current.attachments, selected.attachments)
  const media = merge(current.media, selected.media)
  return {media, attachments}
}

async function prepareHomeworkMedia({media, attachments}, isCurrent, onUploaded) {
  const result = {media: media.slice(), attachments: attachments.slice()}
  for (const items of [result.media, result.attachments]) {
    for (const [index, item] of items.entries()) {
      if (!isCurrent()) return null
      if (item.id) continue
      const uploaded = item.kind ? await uploadHomeworkAttachment(item) : (await uploadImages([item.localPath]))[0]
      if (!isCurrent()) return null
      if (!uploaded?.id) throw new Error('附件尚未上传成功，请重试。')
      items[index] = {...item, ...uploaded}
      onUploaded({media: result.media.slice(), attachments: result.attachments.slice()})
    }
  }
  return result
}

async function openHomeworkAttachment(item, isCurrent, previewVideo = options => pick('previewMedia', options)) {
  if (!item || !isCurrent()) return
  const name = item.name
  const fileType = extension(name)
  if (item.kind === 'video') {
    if (typeof wx.previewMedia !== 'function') throw new Error('当前微信版本无法播放视频，请更新微信。')
    const url = item.localPath || (usesLocalApi() ? await downloadForPreview(item.url) : item.url)
    if (isCurrent()) return previewVideo({sources: [{url, type: 'video', poster: item.posterPath || item.posterUrl || ''}]})
    return
  }
  const filePath = item.localPath || await downloadForPreview(item.url)
  if (!isCurrent()) return
  if (item.kind === 'file' && inAppDocumentTypes.has(fileType) && typeof wx.openDocument === 'function') {
    return pick('openDocument', {filePath, fileType, showMenu: true})
  }
  if (typeof wx.shareFileMessage !== 'function') throw new Error('当前微信版本无法打开此格式，请更新微信。')
  const confirm = await pick('showModal', {
    title: '打开附件',
    content: '此格式可转发到微信聊天，再用支持该格式的应用打开。',
    confirmText: '转发文件',
  })
  if (confirm?.confirm && isCurrent()) return pick('shareFileMessage', {filePath, fileName: name})
}

async function downloadForPreview(url) {
  wx.showLoading({title: '正在打开附件', mask: true})
  try {
    return await downloadHomeworkAttachment(url)
  } finally {
    wx.hideLoading()
  }
}

module.exports = {chooseHomeworkMedia, savedMedia, savedAttachments, appendHomeworkMedia, prepareHomeworkMedia, openHomeworkAttachment}
