const SYMBOLS = {
  times: '×', div: '÷', cdot: '·', ast: '∗', pm: '±', mp: '∓', ge: '≥', geq: '≥', geqslant: '≥',
  le: '≤', leq: '≤', leqslant: '≤', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃',
  cong: '≅', propto: '∝', ll: '≪', gg: '≫', infty: '∞', circ: '°', degree: '°', prime: '′',
  pi: 'π', theta: 'θ', vartheta: 'ϑ', alpha: 'α', beta: 'β', gamma: 'γ', lambda: 'λ', delta: 'δ',
  Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', mu: 'μ', rho: 'ρ', omega: 'ω', sigma: 'σ', phi: 'φ', varphi: 'φ',
  epsilon: 'ε', varepsilon: 'ε', eta: 'η', xi: 'ξ', tau: 'τ', psi: 'ψ', chi: 'χ', kappa: 'κ', nu: 'ν',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐',
  Leftrightarrow: '⇔', implies: '⇒', iff: '⇔', mapsto: '↦', therefore: '∴', because: '∵',
  angle: '∠', triangle: '△', perp: '⊥', parallel: '∥', square: '□', vert: '|', Vert: '∥',
  lvert: '|', rvert: '|', lVert: '∥', rVert: '∥', langle: '⟨', rangle: '⟩',
  lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', ldots: '…', cdots: '⋯', dots: '…',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', partial: '∂', nabla: '∇', forall: '∀', exists: '∃',
  neg: '¬', in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cap: '∩', cup: '∪', emptyset: '∅', varnothing: '∅', setminus: '∖', land: '∧', lor: '∨',
  quad: '  ', qquad: '    ', enspace: ' ', thinspace: ' ', medspace: ' ', newline: '\n', cr: '\n',
  displaystyle: '', textstyle: '', scriptstyle: '', limits: '', nolimits: '',
}
const WRAPPERS = new Set(['text', 'mathrm', 'textrm', 'textnormal', 'mathbf', 'mathit', 'mathsf', 'mathbb', 'mathcal', 'textbf', 'textit', 'boldsymbol', 'boxed', 'operatorname', 'mbox'])
const OPERATORS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'log', 'ln', 'lim', 'min', 'max', 'gcd', 'det', 'exp', 'mod', 'bmod'])
const DELIMITERS = /^(?:left|right|middle|[bB]igg?[lrm]?)$/
const ALIGNMENT = /^(?:align(?:ed|at|edat)?|flalign|gather(?:ed)?|split|equation|multline)\*?$/
const MATRICES = { matrix: '[]', pmatrix: '()', bmatrix: '[]', Bmatrix: '{}', vmatrix: '||', Vmatrix: '∥∥', smallmatrix: '[]', array: '[]', cases: '{}', dcases: '{}' }
const SUPERSCRIPTS = Object.fromEntries(Array.from('0123456789+-=()inxy°′').map((value, index) =>
  [value, Array.from('⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁱⁿˣʸ°′')[index]]))
const SUBSCRIPTS = Object.fromEntries(Array.from('0123456789+-=()aeioxhklmnpst').map((value, index) =>
  [value, Array.from('₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑᵢₒₓₕₖₗₘₙₚₛₜ')[index]]))
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: '  ', thinsp: ' ',
  times: '×', divide: '÷', middot: '·', plusmn: '±', minus: '−', le: '≤', ge: '≥', ne: '≠', approx: '≈',
  deg: '°', radic: '√', infin: '∞', pi: 'π', theta: 'θ', alpha: 'α', beta: 'β', delta: 'δ', sum: '∑',
  frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', prime: '′', Prime: '″',
  rarr: '→', larr: '←', harr: '↔', rArr: '⇒', hellip: '…', yen: '¥', euro: '€', pound: '£',
  ndash: '–', mdash: '—', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', bull: '•', hbar: 'ℏ',
}
const PNG_PREFIX = 'data:image/png;base64,'
const MAX_FORMULAS = 64
const MAX_RECURSION = 32
const MAX_GROUP_LENGTH = 16 * 1024
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

function decodeEntities(value) {
  const entity = /&(#(?:[xX][\da-fA-F]+|\d+)|[A-Za-z][A-Za-z0-9]*);/g
  const decode = text => text.replace(entity, (whole, key) => {
    if (key[0] !== '#') return own(ENTITIES, key) ? ENTITIES[key] : whole
    const point = /^#[xX]/.test(key) ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    if (!Number.isInteger(point) || point < 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)
      || (point < 32 && ![9, 10, 13].includes(point))) return whole
    return String.fromCodePoint(point)
  })
  return decode(decode(value))
}

function scriptText(operator, value) {
  const map = operator === '^' ? SUPERSCRIPTS : SUBSCRIPTS
  const characters = Array.from(value)
  return characters.every(character => map[character]) ? characters.map(character => map[character]).join('')
    : operator + '(' + value + ')'
}

function groupAt(source, start, open = '{', close = '}') {
  if (source[start] !== open) return null
  let depth = 1
  const limit = Math.min(source.length, start + MAX_GROUP_LENGTH)
  for (let index = start + 1; index < limit; index++) {
    if (source[index] === '\\') index++
    else if (source[index] === open) depth++
    else if (source[index] === close && --depth === 0) return { value: source.slice(start + 1, index), end: index + 1 }
  }
  return null
}

function argumentAt(source, start, depth, numeric = false) {
  const index = start + (/^[ \t]*/.exec(source.slice(start))[0].length)
  const group = groupAt(source, index)
  if (group) return { text: texText(group.value, true, '', depth + 1), end: group.end }
  const token = /^(?:\\[A-Za-z]+|\\[^\n])/.exec(source.slice(index))?.[0]
    || (numeric && /^\d+/.exec(source.slice(index))?.[0]) || source[index]
  if (!token || '{}&$\\\n'.includes(token)) return null
  return { text: token.startsWith('\\') ? texText(token, true, '', depth + 1) : token, end: index + token.length }
}

function parenthesize(value) {
  return /^[\dA-Za-zα-ωΑ-Ω.°′∞]+$/.test(value) ? value : '(' + value + ')'
}

function environmentAt(source, start, depth) {
  const name = groupAt(source, start)
  if (!name || (!ALIGNMENT.test(name.value) && !own(MATRICES, name.value))) return null
  let nested = 1
  const ends = /\\(begin|end)\{([A-Za-z*]+)\}/g
  ends.lastIndex = name.end
  for (let match = ends.exec(source); match && match.index - start < MAX_GROUP_LENGTH; match = ends.exec(source)) {
    if (match[2] !== name.value) continue
    nested += match[1] === 'begin' ? 1 : -1
    if (nested !== 0) continue
    let begin = name.end
    if (name.value === 'array' || name.value.startsWith('alignat') || name.value === 'alignedat') {
      begin = groupAt(source, begin)?.end ?? begin
    }
    const braces = MATRICES[name.value]
    const cells = texText(source.slice(begin, match.index), true, braces ? ', ' : ' ', depth + 1).trim()
    const rows = cells.split(/\s*\n\s*/).filter(Boolean)
    const content = !braces ? rows.join('\n') : [braces[0], rows.join(name.value.endsWith('cases') ? '\n' : '; '), braces[1]].join('')
    return { text: content, end: ends.lastIndex }
  }
  return null
}

function dollarEnd(source, start) {
  const delimiter = source[start + 1] === '$' ? '$$' : '$'
  const contentStart = start + delimiter.length
  const end = source.indexOf(delimiter, contentStart)
  if (end <= contentStart || source[end - 1] === '\\') return null
  const body = source.slice(contentStart, end)
  if (delimiter === '$') {
    if (/\d/.test(source[end + 1] || '') || /^\s|\s$|\n/.test(body)) return null
    if (!/\\[A-Za-z]|[=<>^_≤≥≠×÷√]/.test(body) && !/^[0-9A-Za-zα-ωΑ-Ωπ∞\s.+\-*/()[\],:·°]+$/.test(body)) return null
  }
  return { body, end: end + delimiter.length }
}

function texText(source, inMath = false, alignment = '', depth = 0) {
  if (depth >= MAX_RECURSION) return source
  let text = ''
  let cursor = 0
  while (cursor < source.length) {
    const start = cursor
    const character = source[cursor++]
    const before = source[start - 1] || ''
    if (character === '$' && !inMath) {
      const expression = dollarEnd(source, start)
      if (expression) {
        text += texText(expression.body, true, '', depth + 1)
        cursor = expression.end
        continue
      }
    }
    if ((character === '^' || character === '_')
      && (inMath || source[cursor] === '{' || (character === '^' && /[\dA-Za-zπ)]/.test(before)))) {
      const argument = argumentAt(source, cursor, depth, true)
      if (argument?.text) {
        text += scriptText(character, argument.text)
        cursor = argument.end
        continue
      }
    }
    if (character === '&' && alignment) {
      text = text.trimEnd() + alignment
      while (source[cursor] === ' ' || source[cursor] === '\t') cursor++
      continue
    }
    if (character !== '\\') {
      text += character
      continue
    }
    const sign = source[cursor]
    const endToken = sign === '(' ? '\\)' : sign === '[' ? '\\]' : ''
    const closing = endToken ? source.indexOf(endToken, cursor + 1) : -1
    if (closing >= 0) {
      text += texText(source.slice(cursor + 1, closing), true, '', depth + 1)
      cursor = closing + 2
      continue
    }
    const name = /^[A-Za-z]+/.exec(source.slice(cursor))?.[0]
    if (!name) {
      if (sign === '\\') {
        cursor += 1 + (/^(?:\[[^\]\n]{1,12}\])?[ \t]*(?:\r?\n)?/.exec(source.slice(cursor + 1))[0].length)
        text += '\n'
      } else if (sign && ',;:! %&#_${}'.includes(sign)) {
        text += sign === '!' ? '' : ',;:'.includes(sign) ? ' ' : sign
        cursor++
      } else text += '\\'
      continue
    }
    cursor += name.length
    if (name === 'begin') {
      const environment = environmentAt(source, cursor, depth)
      if (environment) {
        text += environment.text
        cursor = environment.end
        continue
      }
    }
    if (name === 'sqrt' || ['frac', 'dfrac', 'tfrac'].includes(name) || WRAPPERS.has(name)) {
      const root = name === 'sqrt'
      const degree = root ? groupAt(source, cursor, '[', ']') : null
      const first = argumentAt(source, degree?.end ?? cursor, depth)
      const fraction = !root && !WRAPPERS.has(name)
      const second = fraction && first ? argumentAt(source, first.end, depth) : null
      if (first && (!fraction || second)) {
        if (fraction) text += parenthesize(first.text) + '⁄' + parenthesize(second.text)
        else if (root) text += '√' + (degree ? '[' + texText(degree.value, true, '', depth + 1) + ']' : '') + parenthesize(first.text)
        else text += first.text
        cursor = (second || first).end
        continue
      }
    }
    if (DELIMITERS.test(name)) {
      while (source[cursor] === ' ' || source[cursor] === '\t') cursor++
      if (source[cursor] === '.') cursor++
    } else if (own(SYMBOLS, name)) text += SYMBOLS[name]
    else if (OPERATORS.has(name)) text += name
    else text += '\\' + name
  }
  return text
}

function asText(value) {
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value).replace(/<br\s*\/?\s*>|<\/(?:p|div|li)>/gi, '\n')
      .replace(/<(?:p|div|li|strong|b|em)(?:\s[^>]*)?>|<\/(?:strong|b|em)>/gi, '').trim()
  }
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join('\n')
  if (value && typeof value === 'object') return asText(value.text ?? value.content ?? value.steps ?? value.analysis)
  return ''
}

function formatMath(value) {
  return texText(decodeEntities(value)
    .replace(/<(sup|sub)>([^<>]*)<\/\1>/gi, (_, tag, content) => scriptText(tag.toLowerCase() === 'sup' ? '^' : '_', content))
    .replace(/^[ \t]*```[A-Za-z\d_-]*[ \t]*(?:\r?\n|$)/gm, '')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/(\*\*|__)([^\n]+?)\1/g, '$2')
    .replace(/\`([^`\n]+)\`/g, '$1')
    .replace(/^[ \t]{0,3}[-*+][ \t]+/gm, '• '))
    .replace(/\n{3,}/g, '\n\n')
}

const HEADING = /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*|__)?(?:【(解题分析|解题解析|解析|分析|解题步骤|解题过程|题目内容|题目|题干|参考答案|答案)】(?:\*\*|__)?[ \t]*[:：]?|(解题分析|解题解析|解析|分析|解题步骤|解题过程|题目内容|题目|题干|参考答案|答案)(?:\*\*|__)?[ \t]*(?:[:：]|(?=\n|$)))(?:\*\*|__)?[ \t]*/gm

function splitSections(answer, extra) {
  const headings = []
  for (let heading = HEADING.exec(answer); heading; heading = HEADING.exec(answer)) headings.push(heading)
  const sections = []
  if (!headings.length) {
    if (answer) sections.push({ label: extra ? '答案' : '解题结果', kind: 'answer', source: answer })
  } else {
    const intro = answer.slice(0, headings[0].index).trim()
    if (intro) sections.push({ label: '', kind: 'text', source: intro })
    headings.forEach((heading, index) => {
      const label = heading[1] || heading[2]
      const source = answer.slice(heading.index + heading[0].length, headings[index + 1]?.index).trim()
      if (source) sections.push({ label, kind: label.includes('答案') ? 'answer' : 'text', source })
    })
  }
  if (extra && !sections.some(section => section.source === extra)) sections.push({ label: '解题解析', kind: 'text', source: extra })
  return sections
}

function formulaMatches(source, formulas) {
  const matches = []
  for (const formula of formulas) {
    let start = source.indexOf(formula.source)
    while (start >= 0 && matches.length < MAX_FORMULAS * 2) {
      const end = start + formula.source.length
      matches.push({ formula, start, end })
      start = source.indexOf(formula.source, end)
    }
  }
  return matches.sort((a, b) => a.start - b.start || b.end - a.end)
}

function tableMatches(source, formulas) {
  const lines = source.split('\n')
  const offsets = []
  let offset = 0
  for (const line of lines) {
    offsets.push(offset)
    offset += line.length + 1
  }
  function cells(line) {
    const value = line.trim()
    if (!value.includes('|') || /\\|\$|&vert;/.test(value)) return []
    return value.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
  }
  const tables = []
  for (let line = 0; line + 2 < lines.length; line++) {
    const header = cells(lines[line])
    const separator = cells(lines[line + 1])
    if (header.length < 2 || header.length > 12 || separator.length !== header.length
      || separator.some(cell => !/^:?-{3,}:?$/.test(cell))) continue
    const rows = [header]
    let next = line + 2
    for (; next < lines.length; next++) {
      const row = cells(lines[next])
      if (row.length !== header.length) break
      rows.push(row)
    }
    // A row with a formula or escaped pipe needs its original markup to preserve the expression.
    if (rows.length === 1 || /^\s*\|/.test(lines[next] || '')) continue
    const start = offsets[line]
    const end = next < lines.length ? offsets[next] : source.length
    if (formulas.some(formula => formula.start < end && formula.end > start)) continue
    tables.push({
      start, end, columns: header.length,
      rows: rows.map((row, id) => ({ id, cells: row.map((cell, index) => ({ id: index, text: formatMath(cell) })) })),
    })
    line = next - 1
  }
  return tables
}

async function solutionSections(result, { saveImage = () => '', maxInlineWidth = 260 } = {}) {
  const validFormulas = (Array.isArray(result?.formulas) ? result.formulas : []).slice(0, MAX_FORMULAS).filter(formula =>
    typeof formula?.source === 'string' && formula.source && typeof formula.src === 'string' && formula.src.startsWith(PNG_PREFIX)
    && Number.isFinite(formula.width) && formula.width > 0 && Number.isFinite(formula.height) && formula.height > 0)
  const formulas = Array.from(new Map(validFormulas.map(formula => [formula.source, formula])).values())
  const images = new Map()
  const sections = []
  for (const { label, kind, source } of splitSections(asText(result?.answer), asText(result?.learning))) {
    const parts = []
    const add = part => { if (part.text || part.src || part.rows || part.lineBreak) parts.push({ id: parts.length, ...part }) }
    const expressions = formulaMatches(source, formulas)
    const matches = expressions.concat(tableMatches(source, expressions)).sort((a, b) => a.start - b.start)
    const addText = value => {
      const text = formatMath(value)
      if (!matches.length) return add({ text })
      const lines = text.split('\n')
      lines.forEach((line, index) => {
        if (index) add({ lineBreak: true, blank: index > 1 && !lines[index - 1] })
        add({ text: line })
      })
    }
    let cursor = 0
    for (const { formula, rows, columns, start, end } of matches) {
      if (start < cursor) continue
      addText(source.slice(cursor, start))
      cursor = end
      if (rows) {
        add({ rows, columns })
        continue
      }
      if (!images.has(formula.src)) {
        let path = ''
        try { path = await saveImage(formula.src.slice(PNG_PREFIX.length)) } catch {}
        images.set(formula.src, path)
      }
      const scale = Math.min(1, 1600 / formula.width, 1200 / formula.height)
      const width = Math.max(1, Math.ceil(formula.width * scale))
      add({
        text: formatMath(formula.source), src: images.get(formula.src), width,
        height: Math.max(1, Math.ceil(formula.height * scale)),
        display: formula.display === true || width > maxInlineWidth,
      })
    }
    addText(source.slice(cursor))
    if (parts.length) sections.push({ id: sections.length, label, kind, parts })
  }
  return sections
}

module.exports = { formatMath, solutionSections }
