const {uploadImages} = require('./api')
const {MAX_PHOTOS} = require('./photo-picker')

async function prepareImages(photos, isCurrent, onUploaded) {
  const result = photos.slice()
  for (const [index, photo] of result.entries()) {
    if (!isCurrent()) return null
    if (photo.id) continue
    const uploaded = await uploadImages([photo.localPath])
    if (!uploaded[0]?.id) throw new Error('照片尚未完整上传，请重试')
    result[index] = {...photo, ...uploaded[0]}
    onUploaded(result.slice())
  }
  return result
}

function appendPhotos(previous, selected) {
  return [...new Map(previous.concat(selected).map(photo => [photo.key, photo])).values()].slice(0, MAX_PHOTOS)
}

module.exports = {prepareImages, appendPhotos}
