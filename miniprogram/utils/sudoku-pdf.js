const { A4_WIDTH, A4_HEIGHT, chineseAt, latinAt, line, createA4Pdf } = require('./pdf-document')

const SUDOKU_PDF_TITLE = '数独练习题'
const MARGIN = 42
const BOARDS_PER_PAGE = 4

function pageHeading(difficulty, count) {
  return chineseAt(SUDOKU_PDF_TITLE, MARGIN, 779, 24)
    + chineseAt('难度  ' + difficulty, MARGIN, 752, 12)
    + chineseAt('共', MARGIN + 149, 752, 12)
    + latinAt(count, MARGIN + 165, 752, 12)
    + chineseAt('题', MARGIN + 183, 752, 12)
    + chineseAt('姓名', MARGIN, 717, 12)
    + line(MARGIN + 33, 715, 280, 715)
    + chineseAt('日期', 312, 717, 12)
    + line(345, 715, A4_WIDTH - MARGIN, 715)
}

function boardDrawing({ puzzle, solution }, question, left, top, cell, answers) {
  const size = 9 * cell
  const fontSize = Math.min(22, cell * 0.65)
  let drawing = chineseAt('第', left, top + 12, 11)
    + latinAt(question, left + 15, top + 12, 11)
    + chineseAt('题', left + 15 + String(question).length * 6.6 + 4, top + 12, 11)

  const shown = answers ? solution : puzzle
  for (let row = 0; row < 9; row += 1) {
    for (let column = 0; column < 9; column += 1) {
      const value = shown[row][column]
      if (!value) continue
      const x = left + column * cell
      const y = top - (row + 1) * cell
      const printedNumber = latinAt(value, x + (cell - fontSize * 0.6) / 2, y + (cell - fontSize * 0.57) / 2, fontSize)
      if (puzzle[row][column]) {
        drawing += `q 0.93 g ${x.toFixed(2)} ${y.toFixed(2)} ${cell} ${cell} re f Q\n` + printedNumber
      } else {
        drawing += 'q 0.32 g\n' + printedNumber + 'Q\n'
      }
    }
  }

  for (let index = 0; index <= 9; index += 1) {
    const major = index % 3 === 0
    const x = left + index * cell
    const y = top - index * cell
    drawing += line(x, top, x, top - size, major ? 0.1 : 0.46, major ? 1.4 : 0.48)
    drawing += line(left, y, left + size, y, major ? 0.1 : 0.46, major ? 1.4 : 0.48)
  }
  return drawing
}

function drawPage({ boards, start }, pageIndex, pageCount, difficulty, count, answers) {
  const first = !answers && pageIndex === 0
  const top = first ? 679 : A4_HEIGHT - 89
  let drawing = first ? pageHeading(difficulty, count) : ''
  if (answers) drawing += chineseAt('参考答案', MARGIN, 782, 19)

  const columns = boards.length > 2 ? 2 : 1
  const cell = columns === 2 ? 26 : boards.length === 2 ? 30 : 43
  const size = 9 * cell
  boards.forEach((board, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const left = columns === 1 ? (A4_WIDTH - size) / 2 : column ? A4_WIDTH - MARGIN - size : MARGIN
    drawing += boardDrawing(board, start + index + 1, left, top - row * (size + 44), cell, answers)
  })

  const pageLabel = `${pageIndex + 1} / ${pageCount}`
  return drawing + line(MARGIN, 58, A4_WIDTH - MARGIN, 58)
    + latinAt(pageLabel, (A4_WIDTH - pageLabel.length * 6) / 2, 40, 10)
}

function createSudokuPdf(puzzles, { difficulty = '', includeKey = true } = {}) {
  if (!Array.isArray(puzzles) || !puzzles.length) throw new Error('请先生成数独题。')
  const groups = []
  for (let start = 0; start < puzzles.length; start += BOARDS_PER_PAGE) {
    groups.push({ boards: puzzles.slice(start, start + BOARDS_PER_PAGE), start })
  }
  const pages = includeKey ? [...groups, ...groups] : groups
  const drawings = pages.map((page, index) => drawPage(
    page, index, pages.length, difficulty, puzzles.length, index >= groups.length,
  ))
  return createA4Pdf(drawings, SUDOKU_PDF_TITLE)
}

module.exports = { SUDOKU_PDF_TITLE, createSudokuPdf }
