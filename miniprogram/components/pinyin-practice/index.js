const {
  PINYIN_PRACTICE_LIMIT, PINYIN_PRACTICE_INPUT_LENGTH, inspectPinyinPractice, buildPinyinPractice,
} = require('../../utils/pinyin-practice')
const { createPinyinPracticePdf } = require('../../utils/pinyin-practice-pdf')
const { runToolActionWithAd } = require('../../utils/tool-action-ad')
const {
  createPdfPreviewDocument, getPdfPreviewDocument, releasePdfPreviewDocument,
} = require('../../utils/pdf-preview-document')

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { toolKey: String, categoryId: String },

  data: {
    text: '',
    textCount: 0,
    maxHanzi: PINYIN_PRACTICE_LIMIT,
    maxLength: PINYIN_PRACTICE_INPUT_LENGTH,
    invalidInput: false,
    inputNotice: '',
    includeHeader: true,
    includeAnswers: false,
    pdfDocumentId: '',
    generating: false,
    exporting: false,
    error: '',
  },

  lifetimes: {
    attached() { this._active = true },
    detached() {
      this._active = false
      this._cancelActionAd?.()
      releasePdfPreviewDocument(this.data.pdfDocumentId)
    },
  },

  pageLifetimes: {
    hide() { this._visibilityVersion = (this._visibilityVersion || 0) + 1 },
  },

  methods: {
    setDraft(update) {
      this._draftVersion = (this._draftVersion || 0) + 1
      releasePdfPreviewDocument(this.data.pdfDocumentId)
      this.setData({ ...update, pdfDocumentId: '', error: '' })
    },

    changeText(event) {
      this.updateText(event.detail.value)
    },

    fillExample() {
      this.updateText(this.data.toolKey === 'kpyxhz' ? '春风吹，花儿开。\n我爱读书。' : '我爱学习。\n重庆的朝霞真美！')
    },

    updateText(text) {
      const { value, count, invalid, limited } = inspectPinyinPractice(text)
      this.setDraft({
        text: value,
        textCount: count,
        invalidInput: invalid,
        inputNotice: invalid ? '请输入汉字、标点、数字或英文字母。'
          : limited ? `已限制为 ${PINYIN_PRACTICE_LIMIT} 个汉字，全文最多 ${PINYIN_PRACTICE_INPUT_LENGTH} 个字符。` : '',
      })
    },

    toggleOption(event) {
      const { field } = event.currentTarget.dataset
      if (field === 'includeHeader' || field === 'includeAnswers') this.setDraft({ [field]: event.detail.value })
    },

    async generate() {
      const { generating, exporting, text, invalidInput, textCount, includeHeader, includeAnswers, toolKey } = this.data
      if (generating || exporting || invalidInput || !textCount) return
      const version = this._draftVersion
      this.setData({ generating: true, error: '' })
      try {
        const worksheet = buildPinyinPractice({ mode: toolKey, text, includeHeader, includeAnswers })
        await runToolActionWithAd(this, {
          toolKey,
          playAd: false,
          isActionCurrent: () => this._draftVersion === version,
          onConfigError: error => this.setData({ error }),
          run: () => {
            const bytes = createPinyinPracticePdf(worksheet)
            const id = createPdfPreviewDocument(worksheet.title, bytes, toolKey, this.data.categoryId)
            releasePdfPreviewDocument(this.data.pdfDocumentId)
            this.setData({ pdfDocumentId: id })
          },
        })
      } catch (error) {
        if (this._active && this._draftVersion === version) this.setData({ error: error.message || '生成失败，请重试。' })
      } finally {
        if (this._active) this.setData({ generating: false })
      }
    },

    async exportPdf() {
      const { pdfDocumentId, generating, exporting, toolKey } = this.data
      const document = getPdfPreviewDocument(pdfDocumentId)
      if (!document || generating || exporting) return
      this.setData({ exporting: true, error: '' })
      try {
        await runToolActionWithAd(this, {
          toolKey,
          isActionCurrent: () => this.data.pdfDocumentId === pdfDocumentId,
          onConfigError: error => this.setData({ error }),
          run: async canProceed => {
            const { title, bytes } = document
            const filePath = `${wx.env.USER_DATA_PATH}/${title}.pdf`
            await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({
              filePath, data: bytes.buffer, success: resolve, fail: reject,
            }))
            if (!canProceed()) return
            await new Promise((resolve, reject) => wx.openDocument({
              filePath, fileType: 'pdf', showMenu: true, success: resolve, fail: reject,
            }))
          },
        })
      } catch {
        if (this._active && this.data.pdfDocumentId === pdfDocumentId) this.setData({ error: '暂时无法打开 PDF，请重试。' })
      } finally {
        if (this._active) this.setData({ exporting: false })
      }
    },
  },
})
