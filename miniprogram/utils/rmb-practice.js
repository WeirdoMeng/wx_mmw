const MAX_MONEY_PIECES = 100
const CAMPAIGN_VERSION = 4
const RECENT_LEVELS = 30
const MAX_UNLOCK_LEVELS = 50

const MONEY = [
  { value: 10000, numeral: '100', unit: '元', tint: 'red' },
  { value: 5000, numeral: '50', unit: '元', tint: 'jade' },
  { value: 2000, numeral: '20', unit: '元', tint: 'gold' },
  { value: 1000, numeral: '10', unit: '元', tint: 'blue' },
  { value: 500, numeral: '5', unit: '元', tint: 'plum' },
  { value: 100, numeral: '1', unit: '元', tint: 'jade' },
  { value: 50, numeral: '5', unit: '角', tint: 'gold', coin: true },
  { value: 10, numeral: '1', unit: '角', tint: 'silver', coin: true },
]

const PRODUCTS = [
  { name: '练习本', icon: '📒', price: 240 },
  { name: '铅笔', icon: '✏️', price: 180 },
  { name: '小尺子', icon: '📏', price: 310 },
  { name: '牛奶', icon: '🥛', price: 350 },
  { name: '面包', icon: '🍞', price: 450 },
  { name: '苹果', icon: '🍎', price: 260 },
  { name: '玉米', icon: '🌽', price: 520 },
  { name: '草莓', icon: '🍓', price: 780 },
]

const ROUND_KINDS = ['identify', 'pay', 'basket']
const LEGACY_KINDS = { identify: 'identify', pay: 'pay', change: 'pay', bonus: 'basket' }
const BASKETS = []
for (const primary of PRODUCTS) {
  const others = PRODUCTS.filter(item => item !== primary)
  for (const quantity of [2, 3]) {
    for (const [index, first] of others.entries()) {
      BASKETS.push({ primary, quantity, others: [first] })
      for (const second of others.slice(index + 1)) BASKETS.push({ primary, quantity, others: [first, second] })
    }
  }
}
const BASKET_VARIANTS = BASKETS.length * 21

function randomUint32() {
  return Math.floor(Math.random() * 4294967296)
}

function inRange(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

function formatMoney(fen) {
  if (!fen) return '0 元'
  const yuan = Math.floor(fen / 100)
  const jiao = Math.floor((fen % 100) / 10)
  const remainder = fen % 10
  return [yuan ? yuan + ' 元' : '', jiao ? jiao + ' 角' : '', remainder ? remainder + ' 分' : '']
    .filter(Boolean).join(' ')
}

function randomFromSeed(seed) {
  let state = seed
  return (count) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state / 4294967296 * count)
  }
}

function shuffle(items, random) {
  const shuffled = [...items]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = random(i + 1)
    const item = shuffled[i]
    shuffled[i] = shuffled[j]
    shuffled[j] = item
  }
  return shuffled
}

function cashTotal(cash) {
  return cash.reduce((total, value) => total + value, 0)
}

function readCash(cash) {
  return Array.isArray(cash) && cash.length <= MAX_MONEY_PIECES
    && cash.every(value => MONEY.some(note => note.value === value)) ? cash : []
}

function splitCash(amount) {
  if (!Number.isSafeInteger(amount) || amount < 0) return []
  const pieces = []
  for (const { value } of MONEY) {
    const count = Math.floor(amount / value)
    if (pieces.length + count > MAX_MONEY_PIECES) return []
    for (let i = 0; i < count; i += 1) pieces.push(value)
    amount %= value
  }
  return amount === 0 ? pieces : []
}

function orderFor(round) {
  if (round.kind === 'basket' && round.basket !== undefined) {
    const { primary, quantity, others } = BASKETS[round.basket % BASKETS.length]
    const price = primary.price + Math.floor(round.basket / BASKETS.length) * 10
    const items = [{ ...primary, price, quantity }, ...others.map(item => ({ ...item, quantity: 1 }))]
      .map(item => ({ ...item, priceText: formatMoney(item.price), lineTotal: item.price * item.quantity }))
    return { items, step: 'pay', answer: items.reduce((amount, item) => amount + item.lineTotal, 0), options: [] }
  }
  const random = randomFromSeed(round.seed)
  const isBasket = round.kind === 'basket'
  const items = shuffle(PRODUCTS, random).slice(0, isBasket ? 2 + random(2) : 1)
    .map((item, index) => {
      const quantity = isBasket && index === 0 ? 2 + random(2) : 1
      return { ...item, quantity, priceText: formatMoney(item.price), lineTotal: item.price * quantity }
    })
  if (round.kind !== 'identify') {
    return { items, step: 'pay', answer: items.reduce((amount, item) => amount + item.lineTotal, 0), options: [] }
  }
  const note = MONEY[random(MONEY.length)]
  const alternatives = shuffle(MONEY.filter(other => other.value !== note.value), random).slice(0, 3)
  return { items: [], step: 'identify', answer: note.value, options: shuffle([note, ...alternatives], random) }
}

function newRound(kind, seed, basket) {
  return { kind, seed, ...(basket === undefined ? {} : { basket }), picked: null, cash: [], finished: false }
}

function restoreRound(raw) {
  if (!ROUND_KINDS.includes(raw?.kind) || !inRange(raw.seed, 0, 4294967295)) return null
  const basket = raw.kind === 'basket' && inRange(raw.basket, 0, BASKET_VARIANTS - 1) ? raw.basket : undefined
  const round = { ...newRound(raw.kind, raw.seed, basket), finished: raw.finished === true }
  const order = orderFor(round)
  if (order.step === 'identify') {
    if (order.options.some(option => option.value === raw.picked)) round.picked = raw.picked
  } else {
    const cash = readCash(raw.cash)
    round.cash = round.finished && cashTotal(cash) !== order.answer ? splitCash(order.answer) : cash
  }
  return round
}

function migrateRound(raw) {
  const kind = LEGACY_KINDS[raw?.kind]
  if (!kind || !inRange(raw.step, 0, raw.kind === 'bonus' ? 2 : 0)) return null
  const finished = raw.finished === true || (raw.kind === 'bonus' && raw.step > 0)
  const cash = raw.kind === 'change' ? [] : readCash(raw.cash)
  return restoreRound({ ...raw, kind, finished, cash: raw.kind !== 'change' && !cash.length ? splitCash(raw.picked) : cash })
}

function roundSignature(round) {
  const order = orderFor(round)
  if (round.kind === 'identify') return 'identify:' + order.answer
  const products = order.items.map(item => [item.name, item.quantity, item.price].join(':')).sort()
  return [round.kind, ...products].join('|')
}

function migrateSignature(signature) {
  if (signature.startsWith('identify:')) return signature
  const [kind, ...parts] = signature.split('|')
  return [LEGACY_KINDS[kind], ...parts.slice(0, -1)].join('|')
}

function createUniqueRound(kind, reserved) {
  const seed = randomUint32()
  // Spread the first candidates around the random seed, then scan a fixed set if they were all used.
  // The fixed set covers more distinct composite orders than the maximum queue and history combined.
  for (let attempt = 0; attempt < 528; attempt += 1) {
    const origin = attempt < 16 ? seed : 0
    const offset = attempt < 16 ? attempt : attempt - 16
    const candidate = newRound(kind, (origin + Math.imul(offset, 0x9e3779b9)) >>> 0)
    const signature = roundSignature(candidate)
    if (reserved.has(signature)) continue
    reserved.add(signature)
    return candidate
  }
  return null
}

function levelKind(cleared) {
  return ROUND_KINDS[cleared] || 'basket'
}

function createQueue(state, count) {
  const reserved = new Set(state.recent)
  if (state.round) reserved.add(roundSignature(state.round))
  for (const round of state.queue) reserved.add(roundSignature(round))
  const first = state.cleared + (state.round && !state.round.finished ? 1 : 0)
  const queue = []
  let { basketCursor } = state
  for (let index = 0; index < count; index += 1) {
    const kind = levelKind(first + index)
    if (kind !== 'basket') {
      const round = createUniqueRound(kind, reserved)
      if (!round) break
      queue.push(round)
      continue
    }
    while (basketCursor < BASKET_VARIANTS) {
      // 7919 与题库大小互质，沿固定步长遍历时每种价格与购物篮组合只会用到一次。
      const basket = (state.basketStart + basketCursor * 7919) % BASKET_VARIANTS
      basketCursor += 1
      const round = newRound('basket', 0, basket)
      if (reserved.has(roundSignature(round))) continue
      queue.push(round)
      break
    }
    if (queue.length === index) break
  }
  return { queue, basketCursor }
}

function levelCount(value) {
  return inRange(value, 0, Number.MAX_SAFE_INTEGER) ? value : 0
}

function remainingLevels(state) {
  return state.queue.length + (state.source === 'unlocked' && state.round && !state.round.finished ? 1 : 0)
}

function advanceCampaign(state, trialLimit = 3) {
  if (state.round && !state.round.finished) return state
  if (state.queue.length) {
    const [round, ...queue] = state.queue
    return { ...state, round, source: 'unlocked', queue }
  }
  if (state.trialCleared < trialLimit) {
    const { queue: [round], basketCursor } = createQueue(state, 1)
    if (round) return { ...state, round, source: 'trial', basketCursor }
  }
  return state.round ? { ...state, round: null, source: null } : state
}

function unlockCampaign(state, count) {
  if (state.round || state.queue.length || !inRange(count, 1, MAX_UNLOCK_LEVELS)) return state
  const { queue: [round, ...queue], basketCursor } = createQueue(state, count)
  return round ? { ...state, round, source: 'unlocked', queue, basketCursor } : state
}

function nextGroupSize(state, count) {
  return createQueue(state, count).queue.length
}

function updateCampaignRound(state, round) {
  const previous = state.round
  if (!previous || previous.finished || round.kind !== previous.kind || round.seed !== previous.seed || round.basket !== previous.basket) return state
  if (!round.finished) return { ...state, round }
  return {
    ...state, round,
    cleared: Math.min(Number.MAX_SAFE_INTEGER, state.cleared + 1),
    trialCleared: Math.min(Number.MAX_SAFE_INTEGER, state.trialCleared + Number(state.source === 'trial')),
    recent: round.basket === undefined ? [...state.recent, roundSignature(round)] : state.recent,
  }
}

function legacyCampaign(raw, trialLimit) {
  const regular = migrateRound(raw?.regular)
  const trialCleared = levelCount(raw?.regularDone)
  const bonusRaw = raw?.bonus?.round
  const bonusRound = bonusRaw?.kind === 'bonus' ? migrateRound(bonusRaw) : null
  const bonusSize = raw?.bonus?.size
  const bonusDone = raw?.bonus?.done
  const bonus = bonusRound && inRange(bonusSize, 1, MAX_UNLOCK_LEVELS) && inRange(bonusDone, 0, bonusSize)
  const queued = bonus ? bonusSize - bonusDone : 0
  const activeBonus = bonus && (queued > 0 || (raw.mode === 'bonus' && bonusRaw.finished === true))
  const completedOnMigration = activeBonus && bonusRound.finished && bonusRaw.finished !== true
  const state = {
    version: CAMPAIGN_VERSION,
    cleared: Math.min(Number.MAX_SAFE_INTEGER, trialCleared + (bonus ? bonusDone : 0) + Number(!!completedOnMigration)),
    trialCleared,
    round: null, source: null, queue: [], basketStart: randomUint32() % BASKET_VARIANTS, basketCursor: 0,
    recent: [regular, bonus && bonusRound].filter(round => round?.finished).map(roundSignature),
  }
  if (activeBonus) {
    state.round = bonusRound
    state.source = 'unlocked'
    Object.assign(state, createQueue(state, queued - Number(bonusRaw.finished !== true)))
  } else if (regular && (regular.finished || trialCleared < trialLimit)) {
    state.round = regular
    state.source = 'trial'
  }
  return state
}

function restoreCampaign(raw, trialLimit = 3) {
  const migrating = raw?.version === 2
  if (!migrating && raw?.version !== 3 && raw?.version !== CAMPAIGN_VERSION) {
    const migrated = legacyCampaign(raw, trialLimit)
    return migrated.round ? migrated : advanceCampaign(migrated, trialLimit)
  }
  const readRound = migrating ? migrateRound : restoreRound
  const validSource = raw.source === 'trial' || raw.source === 'unlocked'
  const round = validSource ? readRound(raw.round) : null
  const completedOnMigration = migrating && round?.finished && raw.round.finished !== true
  const cleared = Math.min(Number.MAX_SAFE_INTEGER, levelCount(raw.cleared) + Number(!!completedOnMigration))
  const trialCleared = levelCount(raw.trialCleared) + Number(!!completedOnMigration && raw.source === 'trial')
  let queue = Array.isArray(raw.queue) ? raw.queue.slice(0, MAX_UNLOCK_LEVELS - 1)
    .map(readRound).filter(item => item && !item.finished) : []
  let recent = Array.isArray(raw.recent) ? raw.recent.slice(-(RECENT_LEVELS + MAX_UNLOCK_LEVELS + 2))
    .filter(signature => typeof signature === 'string' && signature.length <= 256) : []
  if (migrating) {
    recent = recent.map(migrateSignature)
    if (completedOnMigration) recent = [...recent, roundSignature(round)].slice(-RECENT_LEVELS)
    const reserved = new Set(recent)
    if (round) reserved.add(roundSignature(round))
    queue = queue.map(item => {
      const signature = roundSignature(item)
      if (reserved.has(signature)) return createUniqueRound(item.kind, reserved) || item
      reserved.add(signature)
      return item
    })
  }
  const state = {
    version: CAMPAIGN_VERSION, cleared, trialCleared: Math.min(cleared, trialCleared),
    round, source: round ? raw.source : null, queue, recent,
    basketStart: inRange(raw.basketStart, 0, BASKET_VARIANTS - 1) ? raw.basketStart : randomUint32() % BASKET_VARIANTS,
    basketCursor: inRange(raw.basketCursor, 0, BASKET_VARIANTS) ? raw.basketCursor : 0,
  }
  return state.round ? state : advanceCampaign(state, trialLimit)
}

function questionView(round) {
  const { step, answer, items, options } = orderFor(round)
  const paid = cashTotal(round.cash)
  const isIdentify = step === 'identify'
  const showTotal = round.kind === 'pay'
  const notes = isIdentify ? [] : MONEY.filter(note => !showTotal || note.value <= answer).map(note => ({
    ...note, count: round.cash.filter(value => value === note.value).length,
  }))
  return {
    step, items, options, notes,
    title: isIdentify ? '找一找 ' + formatMoney(answer) : showTotal ? '选钱结账' : '算好总价，再选钱结账',
    label: isIdentify ? '认面额' : showTotal ? '单件付款' : '多件付款',
    paid, paidText: formatMoney(paid), totalText: formatMoney(answer), showTotal,
    canSubmit: !round.finished && (isIdentify ? round.picked !== null : paid > 0),
    canUndo: !round.finished && !isIdentify && paid > 0,
    selected: round.picked,
    done: round.finished,
  }
}

function checkAnswer(round) {
  const { step, answer } = orderFor(round)
  const chosen = step === 'identify' ? round.picked : cashTotal(round.cash)
  if (chosen === answer) return { round: { ...round, finished: true } }
  if (step === 'identify') return { error: '再看看数字和单位，元和角表示的金额不同。' }
  return { error: (chosen < answer ? '还差 ' : '多付了 ') + formatMoney(Math.abs(chosen - answer)) + '。' }
}

module.exports = {
  MAX_MONEY_PIECES, orderFor, roundSignature, questionView, checkAnswer,
  restoreCampaign, advanceCampaign, unlockCampaign, updateCampaignRound, remainingLevels, nextGroupSize,
}
