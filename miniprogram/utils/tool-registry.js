const { WRITING_MODES } = require('./writing-tools')

const RMB_TOOL_KEY = 'rmb-practice'
const PHOTO_SOLVING_TOOL_KEY = 'photo-solving'
const HANDWRITING_ERASE_TOOL_KEY = 'handwriting-erase'

const BUILTIN_TOOLS = new Map([
  ['focus-timer', { name: '专注计时', icon: 'timer', tint: 'mint' }],
  ['unit-converter', { name: '单位换算', icon: 'ruler', tint: 'sand' }],
  ['date-calculator', { name: '日期计算', icon: 'calendar', tint: 'lime' }],
  ['image-compressor', { name: '图片压缩', icon: 'gallery', tint: 'blue' }],
  ['story-library', { name: '启蒙故事', icon: 'document', localIcon: '/images/tool-icons/story-library.png', tint: 'sand' }],
  ['idiom-stories', { name: '成语故事', icon: 'document', localIcon: '/images/tool-icons/idiom-stories.png', tint: 'sand' }],
  ['sst-make', { name: '算术题生成', icon: 'homework', localIcon: '/images/tool-icons/sst-make.png', tint: 'lime' }],
  ['sd-make', { name: '数独生成', icon: 'homework', localIcon: '/images/tool-icons/sd-make.png', tint: 'lime' }],
  [RMB_TOOL_KEY, { name: '认识人民币', icon: 'school', localIcon: '/images/tool-icons/rmb-practice.png', tint: 'sand' }],
  [PHOTO_SOLVING_TOOL_KEY, { name: '拍照解题', icon: 'homework', localIcon: '/images/tool-icons/photo-solving.png', tint: 'mint' }],
  [HANDWRITING_ERASE_TOOL_KEY, { name: '试卷手写擦除', icon: 'document', localIcon: '/images/tool-icons/handwriting-erase.png', tint: 'sand' }],
  ['pybz', { name: '拼音标注', icon: 'document', localIcon: '/images/tool-icons/pybz.png', tint: 'sand' }],
  ['kpyxhz', { name: '看拼音写汉字', icon: 'homework', localIcon: '/images/tool-icons/kpyxhz.png', tint: 'sand' }],
  ...WRITING_MODES.map(({ key, name }) => ['zitie-' + key, {
    name, writingMode: key, icon: 'edit', localIcon: '/images/writing-tools/' + key + '.png', tint: 'sand',
  }]),
])
const TOOL_ICONS = new Set([
  'toolbox', 'timer', 'ruler', 'calendar', 'gallery', 'school',
  'homework', 'document', 'qr', 'meal', 'message', 'search',
])

function isToolKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(key)
}

function isStoryTool(key) {
  return key === 'story-library' || key === 'idiom-stories'
}

function toolPackageUrl(key, org, categoryId) {
  if (key !== RMB_TOOL_KEY && key !== PHOTO_SOLVING_TOOL_KEY && key !== HANDWRITING_ERASE_TOOL_KEY) return null
  const page = key === HANDWRITING_ERASE_TOOL_KEY ? 'capture' : 'index'
  return '/packages/' + key + '/' + page + '?org=' + encodeURIComponent(org) +
    '&categoryId=' + encodeURIComponent(categoryId)
}

function rmbPracticeUrl(org, categoryId) {
  return toolPackageUrl(RMB_TOOL_KEY, org, categoryId)
}

function rmbPracticeSettings({
  regularBeforeBonus, bonusOrdersPerSet,
} = {}) {
  return {
    regularBeforeBonus: Number.isInteger(regularBeforeBonus) && regularBeforeBonus >= 0 && regularBeforeBonus <= 100
      ? regularBeforeBonus : 3,
    bonusOrdersPerSet: Number.isInteger(bonusOrdersPerSet) && bonusOrdersPerSet >= 1 && bonusOrdersPerSet <= 50
      ? bonusOrdersPerSet : 5,
  }
}

function toolPresentation({ key, name, icon, iconUrl }) {
  const builtin = BUILTIN_TOOLS.get(key)
  const label = typeof name === 'string' ? name.trim() : ''
  return {
    key,
    name: label || builtin?.name || '',
    icon: TOOL_ICONS.has(icon) ? icon : (builtin?.icon || 'toolbox'),
    ...(typeof iconUrl === 'string' && iconUrl ? { iconUrl } : {}),
    ...(builtin?.writingMode ? { writingMode: builtin.writingMode } : {}),
    ...(builtin?.localIcon ? { localIcon: builtin.localIcon } : {}),
    storyLibrary: isStoryTool(key),
    tint: builtin?.tint || 'mint',
    connected: Boolean(builtin),
  }
}

module.exports = {
  RMB_TOOL_KEY, PHOTO_SOLVING_TOOL_KEY, HANDWRITING_ERASE_TOOL_KEY, isToolKey, isStoryTool, toolPackageUrl,
  rmbPracticeUrl, rmbPracticeSettings, toolPresentation,
}
