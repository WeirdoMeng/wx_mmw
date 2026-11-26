const { request } = require('./api')
const { canUseTools } = require('./navigation')
const { shouldPlayToolAd, startToolAd, toolAdFailureMessage, MEMBER_AD_EXEMPT } = require('./tool-rewarded-ad')

function currentPage() {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  return pages[pages.length - 1]
}

async function runToolActionWithAd(component, {
  toolKey, run, onConfigError: showError, isActionCurrent = () => true, playAd = true,
  prepare, confirmAd,
}) {
  const { categoryId } = component.data
  const app = getApp()
  const session = app.globalData.session
  if (!categoryId || !toolKey || !canUseTools(session)) {
    showError('这个工具当前不可用。')
    return
  }

  const scope = app.getRequestScope()
  const page = currentPage()
  const visibility = component._visibilityVersion
  const isCurrent = () => {
    const latest = app.globalData.session
    const activeScope = app.getRequestScope()
    return component._active && currentPage() === page && component.data.categoryId === categoryId
      && canUseTools(latest) && latest.role === session.role && activeScope.id === scope.id
      && activeScope.revision === scope.revision && isActionCurrent()
  }
  const canStart = () => isCurrent() && component._visibilityVersion === visibility
  let tool
  let rewarded = false
  try {
    const { enabled, categories } = await request('listTools')
    if (!canStart()) return
    if (enabled === true && (!Array.isArray(categories) || categories.some(item => !Array.isArray(item?.tools)))) {
      throw new Error('Invalid tools response')
    }
    tool = enabled === true && categories.find(item => item.id === categoryId)
      ?.tools.find(item => item.key === toolKey)
    if (!tool) {
      showError('这个工具当前不可用。')
      return
    }
    if (prepare?.(tool) === false) return
    if (playAd && await shouldPlayToolAd(tool, session.role)) {
      if (!canStart()) return
      if (confirmAd && await confirmAd(tool) !== true) return
      if (!canStart()) return
      const ad = startToolAd(canStart)
      component._toolActionAd = ad
      component._cancelActionAd = ad.cancel
      const outcome = await ad.done
      rewarded = outcome === true
      if (!rewarded && outcome !== MEMBER_AD_EXEMPT) {
        if (isCurrent()) showError(toolAdFailureMessage(ad.getFailure()))
        return
      }
    }
  } catch {
    if (isCurrent()) showError('暂时无法读取工具配置，请重试。')
    return
  } finally {
    component._toolActionAd = null
    component._cancelActionAd = null
  }

  // A native ad may hide the page. Resume only on the same page and organization.
  const canProceed = () => canStart() || (rewarded && isCurrent())
  if (canProceed()) await run(canProceed, tool)
}

module.exports = { runToolActionWithAd }
