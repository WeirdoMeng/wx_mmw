const { SUDOKU_DIFFICULTIES, MAX_SUDOKU_PUZZLES, generateSudokuPuzzles } = require('../../utils/sudoku-worksheet')
const { SUDOKU_PDF_TITLE, createSudokuPdf } = require('../../utils/sudoku-pdf')
const { runToolActionWithAd } = require('../../utils/tool-action-ad')
const { createPdfPreviewDocument, getPdfPreviewDocument, releasePdfPreviewDocument } = require('../../utils/pdf-preview-document')

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9]
const COUNTS = Array.from({ length: MAX_SUDOKU_PUZZLES }, (_, index) => index + 1)

function duplicates(board, row, column) {
  const digit = board[row][column]
  if (!digit) return false
  const blockRow = row - row % 3
  const blockColumn = column - column % 3
  return board.some((values, otherRow) => values.some((value, otherColumn) =>
    value === digit && (otherRow !== row || otherColumn !== column)
    && (otherRow === row || otherColumn === column
      || (otherRow >= blockRow && otherRow < blockRow + 3
        && otherColumn >= blockColumn && otherColumn < blockColumn + 3))))
}

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { toolKey: String, categoryId: String },

  data: {
    difficulties: SUDOKU_DIFFICULTIES.map(item => item.label),
    difficultyIndex: SUDOKU_DIFFICULTIES.findIndex(item => item.id === 'medium'),
    digitKeys: DIGITS,
    puzzleCounts: COUNTS.map(count => count + ' 题'),
    countIndex: 0,
    includeKey: true,
    board: [],
    activePuzzle: 0,
    totalPuzzles: 0,
    puzzleDifficulty: '',
    selectedCell: -1,
    canFill: false,
    hasEntries: false,
    solved: false,
    showingAnswer: false,
    pdfDocumentId: '',
    generating: false,
    exporting: false,
    error: '',
    exportError: '',
  },

  lifetimes: {
    attached() {
      this._active = true
      this.generatePuzzles()
    },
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
    chooseDifficulty(event) {
      const difficultyIndex = Number(event.detail.value)
      if (!this._operation && SUDOKU_DIFFICULTIES[difficultyIndex]) this.setData({ difficultyIndex, error: '' })
    },

    chooseCount(event) {
      const countIndex = Number(event.detail.value)
      if (!this._operation && COUNTS[countIndex]) this.setData({ countIndex, error: '' })
    },

    async requestGenerate() {
      if (this._operation) return
      this._operation = true
      this.setData({ generating: true, error: '' })
      try {
        await runToolActionWithAd(this, {
          toolKey: this.data.toolKey,
          playAd: false,
          onConfigError: error => this.setData({ error }),
          run: () => this.generatePuzzles(),
        })
      } finally {
        this._operation = false
        if (this._active) this.setData({ generating: false })
      }
    },

    generatePuzzles() {
      const { difficultyIndex, countIndex, includeKey } = this.data
      const { id, label } = SUDOKU_DIFFICULTIES[difficultyIndex]
      try {
        const puzzles = generateSudokuPuzzles({ difficulty: id, count: COUNTS[countIndex] })
        const pdfDocumentId = this.createPreview(puzzles, label, includeKey)
        this._puzzles = puzzles.map(puzzle => ({ ...puzzle, entries: Array(81).fill(0) }))
        this.updatePreview(pdfDocumentId, { totalPuzzles: puzzles.length, puzzleDifficulty: label, error: '' })
        this.renderBoard(0, -1, false)
      } catch (error) {
        this.setData({ error: error.message || '生成失败，请重试。' })
      }
    },

    createPreview(puzzles, difficulty, includeKey) {
      const bytes = createSudokuPdf(puzzles, { difficulty, includeKey })
      return createPdfPreviewDocument(SUDOKU_PDF_TITLE, bytes, this.data.toolKey, this.data.categoryId)
    },

    updatePreview(pdfDocumentId, changes) {
      const previous = this.data.pdfDocumentId
      this.setData({ ...changes, pdfDocumentId, exportError: '' })
      releasePdfPreviewDocument(previous)
    },

    changeIncludeKey(event) {
      if (this._operation || !this._puzzles?.length) return
      const includeKey = event.detail.value
      try {
        const pdfDocumentId = this.createPreview(this._puzzles, this.data.puzzleDifficulty, includeKey)
        this.updatePreview(pdfDocumentId, { includeKey })
      } catch {
        this.setData({ exportError: '暂时无法更新题纸，请重试。' })
      }
    },

    renderBoard(activePuzzle, selectedCell, showingAnswer) {
      const { puzzle, solution, entries } = this._puzzles[activePuzzle]
      const enteredBoard = puzzle.map((values, row) => values.map((given, column) => given || entries[row * 9 + column]))
      const shown = showingAnswer ? solution : enteredBoard
      const selectedRow = Math.floor(selectedCell / 9)
      const selectedColumn = selectedCell % 9
      const board = shown.flatMap((values, row) => values.map((value, column) => {
        const index = row * 9 + column
        const given = puzzle[row][column] !== 0
        const conflict = !showingAnswer && !given && duplicates(enteredBoard, row, column)
        const peer = !showingAnswer && (row === selectedRow || column === selectedColumn)
        return {
          index, given, conflict, peer, value: value || '',
          rowDivider: row === 3 || row === 6,
          columnDivider: column === 3 || column === 6,
          label: `第 ${row + 1} 行第 ${column + 1} 列，${value ? (given ? '已知 ' : '') + value : '空格'}${conflict ? '，数字重复' : ''}`,
        }
      }))
      this.setData({
        activePuzzle, selectedCell, showingAnswer, board,
        canFill: !showingAnswer && selectedCell >= 0 && !board[selectedCell].given,
        hasEntries: entries.some(Boolean),
        solved: enteredBoard.every((values, row) => values.every((value, column) => value === solution[row][column])),
      })
    },

    movePuzzle(event) {
      const direction = Number(event.currentTarget.dataset.direction)
      const next = this.data.activePuzzle + direction
      if ((direction === -1 || direction === 1) && this._puzzles?.[next]) this.renderBoard(next, -1, false)
    },

    selectCell(event) {
      const selectedCell = Number(event.currentTarget.dataset.index)
      if (!this.data.showingAnswer && this.data.board[selectedCell]) this.renderBoard(this.data.activePuzzle, selectedCell, false)
    },

    fillCell(event) {
      const digit = Number(event.currentTarget.dataset.digit)
      const { canFill, activePuzzle, selectedCell } = this.data
      if (!canFill || (digit !== 0 && !DIGITS.includes(digit))) return
      this._puzzles[activePuzzle].entries[selectedCell] = digit
      this.renderBoard(activePuzzle, selectedCell, false)
    },

    clearPuzzle() {
      if (this.data.showingAnswer || !this.data.hasEntries) return
      const { activePuzzle, selectedCell } = this.data
      this._puzzles[activePuzzle].entries.fill(0)
      this.renderBoard(activePuzzle, selectedCell, false)
    },

    toggleAnswer() {
      const { activePuzzle, selectedCell, showingAnswer } = this.data
      this.renderBoard(activePuzzle, selectedCell, !showingAnswer)
    },

    async exportPdf() {
      const { pdfDocumentId } = this.data
      if (this._operation || !pdfDocumentId) return
      const document = getPdfPreviewDocument(pdfDocumentId)
      if (!document) return
      this._operation = true
      this.setData({ exporting: true, exportError: '' })
      try {
        await runToolActionWithAd(this, {
          toolKey: this.data.toolKey,
          isActionCurrent: () => this.data.pdfDocumentId === pdfDocumentId,
          onConfigError: exportError => this.setData({ exportError }),
          run: async canProceed => {
            const { title, bytes } = document
            const filePath = wx.env.USER_DATA_PATH + '/' + title + '.pdf'
            try {
              await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({
                filePath, data: bytes.buffer, success: resolve, fail: reject,
              }))
              if (!canProceed()) return
              await new Promise((resolve, reject) => wx.openDocument({
                filePath, fileType: 'pdf', showMenu: true, success: resolve, fail: reject,
              }))
            } catch {
              if (canProceed()) this.setData({ exportError: '暂时无法打开 PDF，请重试。' })
            }
          },
        })
      } finally {
        this._operation = false
        if (this._active) this.setData({ exporting: false })
      }
    },
  },
})
