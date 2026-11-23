const { A4_WIDTH, chineseAt, latinAt, line, createA4Pdf } = require('./pdf-document')
const { PINYIN_PRACTICE_PAGE } = require('./pinyin-practice')
const { findHanziOutline } = require('./writing-hanzi-outlines')
const { layoutLatin } = require('./writing-latin')

const pathOperations = { M: 'm', L: 'l', C: 'c', Z: 'h' }

function drawPath(commands, x, y, scale = 1) {
  return commands.map(([verb, ...points]) => {
    const coordinates = points.map((point, index) => (
      index % 2 === 0 ? x + point * scale : y - point * scale
    ).toFixed(2))
    return [...coordinates, pathOperations[verb]].join(' ')
  }).join('\n') + '\n'
}

function drawReading(reading, left, baseline, width, height) {
  const { paths } = layoutLatin(reading, { width, height, variant: 'pinyin' })
  const alignedTop = baseline + height * 2 / 3
  const strokes = paths.map(({ commands, strokeWidth }) => (
    `${strokeWidth.toFixed(3)} w\n${drawPath(commands, left, alignedTop)}S\n`
  )).join('')
  return 'q 0.15 0.28 0.24 RG 1 J 1 j\n' + strokes + 'Q\n'
}

function drawCharacter(character, center, baseline, size) {
  if (character === ' ' || character === '　') return ''
  if (/^[\x21-\x7e]$/.test(character)) {
    return latinAt(character, center - 0.3 * size, baseline, size)
  }
  const left = center - size / 2
  const outline = findHanziOutline(character)
  return outline
    ? drawPath(outline.commands, left, baseline, size) + 'f\n'
    : chineseAt(character, left, baseline, size)
}

function drawTianGrid(left, top, size) {
  const right = left + size
  const bottom = top - size
  const border = line(left, top, right, top) + line(left, bottom, right, bottom)
    + line(left, bottom, left, top) + line(right, bottom, right, top)
  const guides = 'q [2 2] 0 d\n'
    + line(left, top - size / 2, right, top - size / 2, 0.76, 0.45)
    + line(left + size / 2, top, left + size / 2, bottom, 0.76, 0.45) + 'Q\n'
  return border + guides
}

function drawPinyinLines(left, top, width, height) {
  const right = left + width
  return line(left, top, right, top) + line(left, top - height, right, top - height)
    + 'q [2 2] 0 d\n'
    + line(left, top - height / 3, right, top - height / 3, 0.7, 0.45)
    + line(left, top - 2 * height / 3, right, top - 2 * height / 3, 0.7, 0.45) + 'Q\n'
}

function drawHeader(title) {
  const { margin } = PINYIN_PRACTICE_PAGE
  const dateX = A4_WIDTH / 2 + 16
  return chineseAt(title, margin, 783, 25)
    + chineseAt('姓名', margin, 751, 12) + line(margin + 30, 749, dateX - 29, 749)
    + chineseAt('日期', dateX, 751, 12) + line(dateX + 30, 749, A4_WIDTH - margin, 749)
}

function drawRow(cells, top, worksheet, answer) {
  const writesHanzi = worksheet.mode === 'kpyxhz'
  let left = PINYIN_PRACTICE_PAGE.margin
  let result = ''
  for (const { character, isHanzi, reading, width } of cells) {
    const center = left + width / 2
    if (writesHanzi && isHanzi) {
      result += drawReading(reading, left, top - 15, width, 16)
      const gridSize = worksheet.cellSize - 2
      const gridTop = top - 22
      result += drawTianGrid(left + 1, gridTop, gridSize)
      if (answer) result += drawCharacter(character, center, gridTop - gridSize / 2 - 9, 25)
    } else {
      if (isHanzi) {
        const lineHeight = 22.5
        const lineLeft = left + 3
        const lineWidth = width - 6
        result += drawPinyinLines(lineLeft, top, lineWidth, lineHeight)
        if (answer) result += drawReading(reading, lineLeft, top - 2 * lineHeight / 3, lineWidth, lineHeight)
      }
      const size = isHanzi ? 19 : /^[\x21-\x7e]$/.test(character) ? 14 : 17
      const baseline = writesHanzi ? top - 51 : top - 46
      result += drawCharacter(character, center, baseline, size)
    }
    left += width
  }
  return result
}

function createPinyinPracticePdf(worksheet) {
  if (!worksheet?.pages?.length) throw new Error('请先生成练习。')
  const { title, includeHeader, rowHeight, pages } = worksheet
  const { margin } = PINYIN_PRACTICE_PAGE
  const drawings = pages.map(({ rows, top, questionNumber, answer }, index) => {
    let drawing = 'q 0.1 0.13 0.12 rg\n'
    if (index === 0 && includeHeader) drawing += drawHeader(title)
    if (answer) drawing += chineseAt('参考答案（题纸第' + questionNumber + '页）', margin, 808, 13)
    rows.forEach((cells, row) => {
      drawing += drawRow(cells, top - row * rowHeight, worksheet, answer)
    })
    const pageLabel = (index + 1) + ' / ' + pages.length
    return drawing + line(margin, 47, A4_WIDTH - margin, 47, 0.72, 0.45)
      + latinAt(pageLabel, (A4_WIDTH - 6 * pageLabel.length) / 2, 29, 10) + 'Q\n'
  })
  return createA4Pdf(drawings, title)
}

module.exports = { createPinyinPracticePdf }
