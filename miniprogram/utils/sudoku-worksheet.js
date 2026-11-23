const SUDOKU_DIFFICULTIES = [
  { id: 'beginner', label: '入门', clueCount: 48 },
  { id: 'easy', label: '简单', clueCount: 41 },
  { id: 'medium', label: '中等', clueCount: 35 },
  { id: 'hard', label: '困难', clueCount: 30 },
  { id: 'expert', label: '专家', clueCount: 25 },
]
const MAX_SUDOKU_PUZZLES = 12
const BOARD_SIZE = 9
const BOX_SIZE = 3
const MAX_SEARCH_NODES = 6000
const DIGIT_BITS = Array.from({ length: BOARD_SIZE }, (_, index) => 1 << index)
const ALL_DIGITS = (1 << BOARD_SIZE) - 1
const DIGIT_FOR_BIT = Object.fromEntries(DIGIT_BITS.map((bit, index) => [bit, index + 1]))
const BIT_COUNTS = [0]
for (let mask = 1; mask <= ALL_DIGITS; mask++) {
  BIT_COUNTS[mask] = BIT_COUNTS[mask >> 1] + (mask & 1)
}

const CELLS = Array.from({ length: BOARD_SIZE ** 2 }, (_, index) => {
  const row = Math.floor(index / BOARD_SIZE)
  const column = index % BOARD_SIZE
  const box = Math.floor(row / BOX_SIZE) * BOX_SIZE + Math.floor(column / BOX_SIZE)
  return { index, row, column, box }
})

function shuffled(values, random) {
  const result = values.slice()
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    const value = result[index]
    result[index] = result[other]
    result[other] = value
  }
  return result
}

function searchSudoku(board, limit, random) {
  const rowMasks = Array(BOARD_SIZE).fill(0)
  const columnMasks = Array(BOARD_SIZE).fill(0)
  const boxMasks = Array(BOARD_SIZE).fill(0)
  const empty = CELLS.filter(({ index, row, column, box }) => {
    if (!board[index]) return true
    const bit = DIGIT_BITS[board[index] - 1]
    rowMasks[row] |= bit
    columnMasks[column] |= bit
    boxMasks[box] |= bit
    return false
  })
  const openCells = random ? shuffled(empty, random) : empty
  const digits = random ? shuffled(DIGIT_BITS, random) : DIGIT_BITS
  let solutions = 0
  let remaining = MAX_SEARCH_NODES
  let solution = null

  function visit(position) {
    if (solutions >= limit || remaining === 0) return
    remaining--
    if (position === openCells.length) {
      solutions++
      if (random) solution = board.slice()
      return
    }

    // Branch on the square with the fewest candidates to prune failed attempts early.
    let chosen = position
    let allowed = 0
    let smallest = BOARD_SIZE + 1
    for (let index = position; index < openCells.length; index++) {
      const { row, column, box } = openCells[index]
      const mask = ALL_DIGITS & ~(rowMasks[row] | columnMasks[column] | boxMasks[box])
      const size = BIT_COUNTS[mask]
      if (size === 0) return
      if (size < smallest) {
        chosen = index
        allowed = mask
        smallest = size
        if (size === 1) break
      }
    }

    const cell = openCells[chosen]
    const { index, row, column, box } = cell
    openCells[chosen] = openCells[position]
    openCells[position] = cell
    for (const bit of digits) {
      if (!(allowed & bit)) continue
      if (random) board[index] = DIGIT_FOR_BIT[bit]
      rowMasks[row] |= bit
      columnMasks[column] |= bit
      boxMasks[box] |= bit
      visit(position + 1)
      rowMasks[row] ^= bit
      columnMasks[column] ^= bit
      boxMasks[box] ^= bit
      if (solutions >= limit || remaining === 0) break
    }
    if (random) board[index] = 0
    openCells[position] = openCells[chosen]
    openCells[chosen] = cell
  }

  visit(0)
  // An exhausted search cannot certify uniqueness, so treat it as inconclusive.
  return { solutions: remaining > 0 ? solutions : limit, solution }
}

function makePuzzle(clueCount, random) {
  const { solution } = searchSudoku(Array(CELLS.length).fill(0), 1, random)
  if (!solution) return null
  const puzzle = solution.slice()
  let clues = CELLS.length
  for (const { index } of shuffled(CELLS, random)) {
    puzzle[index] = 0
    if (searchSudoku(puzzle, 2).solutions !== 1) {
      puzzle[index] = solution[index]
      continue
    }
    clues--
    if (clues === clueCount) return { puzzle, solution }
  }
  return null
}

function toRows(board) {
  return Array.from({ length: BOARD_SIZE }, (_, row) => board.slice(row * BOARD_SIZE, (row + 1) * BOARD_SIZE))
}

function generateSudokuPuzzles({ difficulty = 'medium', count = 1 } = {}, random = Math.random) {
  const level = SUDOKU_DIFFICULTIES.find(item => item.id === difficulty)
  if (!level) throw new Error('请选择有效的数独难度。')
  if (!Number.isInteger(count) || count < 1 || count > MAX_SUDOKU_PUZZLES) {
    throw new Error('题数须在 1 到 ' + MAX_SUDOKU_PUZZLES + ' 之间。')
  }

  const puzzles = []
  const seen = new Set()
  for (let attempt = 0; puzzles.length < count && attempt < count * 12; attempt++) {
    const result = makePuzzle(level.clueCount, random)
    if (!result) continue
    const key = result.puzzle.join('')
    if (seen.has(key)) continue
    seen.add(key)
    puzzles.push({ puzzle: toRows(result.puzzle), solution: toRows(result.solution) })
  }
  if (puzzles.length < count) throw new Error('未能生成足够的唯一解题目，请重新生成。')
  return puzzles
}

module.exports = { SUDOKU_DIFFICULTIES, MAX_SUDOKU_PUZZLES, generateSudokuPuzzles }
