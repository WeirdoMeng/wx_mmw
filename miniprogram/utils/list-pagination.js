function activePage(owner) {
  if (!owner.route || typeof getCurrentPages !== 'function') return true
  const stack = getCurrentPages()
  return !stack.length || stack[stack.length - 1] === owner
}

function fillShortList(owner, { edge, scroller, canLoad, load }) {
  if (!activePage(owner) || !canLoad()) return
  const query = owner.createSelectorQuery?.() || wx.createSelectorQuery?.()
  if (!query) return
  query.select(edge).boundingClientRect()
  if (scroller) query.select(scroller).boundingClientRect()
  query.exec(([end, container] = []) => {
    if (!end?.height || !activePage(owner) || !canLoad()) return
    if (scroller && !container?.height) return
    const top = container ? Math.max(0, container.top) : 0
    const viewport = wx.getWindowInfo?.() || wx.getSystemInfoSync?.()
    const viewportHeight = viewport?.windowHeight
    const bottom = container ? Math.min(container.bottom, viewportHeight ?? container.bottom) : viewportHeight
    if (Number.isFinite(bottom) && end.bottom >= top && end.bottom <= bottom + 1) load()
  })
}

module.exports = { fillShortList }
