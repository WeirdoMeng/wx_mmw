const { A4_WIDTH } = require('./pdf-document')
const { toPinyin } = require('./writing-pinyin')

const PINYIN_PRACTICE_LIMIT = 100
const PINYIN_PRACTICE_INPUT_LENGTH = 400
const PINYIN_PRACTICE_MODES = {
  pybz: { title: '看汉字写拼音', cellSize: 42, rowHeight: 56 },
  kpyxhz: { title: '看拼音写汉字', cellSize: 42, rowHeight: 70 },
}
const PINYIN_PRACTICE_PAGE = { margin: 40, firstTop: 727, nextTop: 786, bottom: 61 }

const hanzi = /[〇\u4e00-\u9fff]/
const hanziRuns = new RegExp('(' + hanzi.source + '+)')
const originalTextCharacter = /^[\u0020-\u007e\u00b7\u2010-\u2027\u3000-\u301f\uff01-\uff5e]$/

function inspectPinyinPractice(text) {
  let value = ''
  let count = 0
  let length = 0
  let limited = false
  let invalid = false
  if (typeof text !== 'string') return { value, count, limited, invalid }
  for (const char of text.replace(/\r\n?/g, '\n').replace(/\t/g, ' ')) {
    if (length === PINYIN_PRACTICE_INPUT_LENGTH) {
      limited = true
      break
    }
    if (hanzi.test(char)) {
      if (count === PINYIN_PRACTICE_LIMIT) {
        limited = true
        continue
      }
      count += 1
    } else if (char !== '\n' && !originalTextCharacter.test(char)) {
      invalid = true
    }
    value += char
    length += 1
  }
  return { value, count, limited, invalid }
}

function makeRows(text, cellSize, includeReadings) {
  const rows = []
  // Keep phrase readings local to each run of Hanzi separated by punctuation or a line break.
  const pinyin = includeReadings
    ? text.split(hanziRuns).flatMap(part => hanzi.test(part) ? toPinyin(part) : Array.from(part, () => ''))
    : []
  const maxWidth = A4_WIDTH - 2 * PINYIN_PRACTICE_PAGE.margin
  let cells = []
  let usedWidth = 0
  function startRow() {
    rows.push(cells)
    cells = []
    usedWidth = 0
  }

  Array.from(text).forEach((character, index) => {
    if (character === '\n') {
      startRow()
      return
    }
    const isHanzi = hanzi.test(character)
    const reading = isHanzi ? pinyin[index] || '' : ''
    if (isHanzi && includeReadings && !reading) {
      throw new Error('「' + character + '」暂无拼音，请修改后再生成。')
    }
    const width = isHanzi ? cellSize : cellSize * 0.55
    if (usedWidth + width > maxWidth) startRow()
    cells.push({ character, isHanzi, reading, width })
    usedWidth += width
  })
  startRow()
  return rows
}

function paginate(rows, rowHeight, includeHeader) {
  const { firstTop, nextTop, bottom } = PINYIN_PRACTICE_PAGE
  const pages = []
  let offset = 0
  while (offset < rows.length) {
    const top = offset === 0 && includeHeader ? firstTop : nextTop
    const capacity = Math.floor((top - bottom) / rowHeight)
    pages.push({ top, rows: rows.slice(offset, offset + capacity) })
    offset += capacity
  }
  return pages
}

function buildPinyinPractice({ mode, text, includeHeader = true, includeAnswers = false } = {}) {
  if (!Object.prototype.hasOwnProperty.call(PINYIN_PRACTICE_MODES, mode)) {
    throw new Error('拼音工具设置有误，请重新选择。')
  }
  const { value, count, limited, invalid } = inspectPinyinPractice(text)
  if (invalid) throw new Error('请输入常用汉字，可保留标点、数字和英文字母。')
  if (limited) throw new Error('每份练习最多输入 100 个汉字，全文最多 400 个字符。')
  if (!count) throw new Error('请至少输入 1 个汉字。')
  const { title, cellSize, rowHeight } = PINYIN_PRACTICE_MODES[mode]
  const keepAnswers = includeAnswers === true
  const heading = includeHeader === true
  const rows = makeRows(value.trim(), cellSize, mode === 'kpyxhz' || keepAnswers)
  const questionPages = paginate(rows, rowHeight, heading)
  const pages = questionPages.map((page, index) => ({ ...page, questionNumber: index + 1, answer: false }))
  if (keepAnswers) {
    questionPages.forEach((page, index) => pages.push({ ...page, questionNumber: index + 1, answer: true }))
  }
  return { mode, title, cellSize, rowHeight, includeHeader: heading, includeAnswers: keepAnswers, pages }
}

module.exports = {
  PINYIN_PRACTICE_LIMIT, PINYIN_PRACTICE_INPUT_LENGTH, PINYIN_PRACTICE_PAGE, inspectPinyinPractice, buildPinyinPractice,
}
