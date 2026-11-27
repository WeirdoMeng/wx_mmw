const documents = new Map()
let sequence = 0

function createPdfPreviewDocument(title, source, toolKey, categoryId) {
  const id = 'tool-pdf-' + Date.now() + '-' + ++sequence
  const content = typeof source === 'string' ? { filePath: source } : { bytes: source }
  documents.set(id, { title, toolKey, categoryId, ...content })
  return id
}

function getPdfPreviewDocument(id) {
  return documents.get(id)
}

function releasePdfPreviewDocument(id) {
  documents.delete(id)
}

module.exports = { createPdfPreviewDocument, getPdfPreviewDocument, releasePdfPreviewDocument }
