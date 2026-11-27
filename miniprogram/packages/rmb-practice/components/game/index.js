const { RMB_TOOL_KEY, rmbPracticeSettings } = require('../../../../utils/tool-registry')
const { runToolActionWithAd } = require('../../../../utils/tool-action-ad')
const { canUseTools } = require('../../../../utils/navigation')
const { getToolMembershipStatus } = require('../../../../utils/tool-membership')
const {
  MAX_MONEY_PIECES, restoreCampaign, advanceCampaign, unlockCampaign, updateCampaignRound,
  remainingLevels, nextGroupSize, questionView, checkAnswer,
} = require('../../../../utils/rmb-practice')

const MONEY_ASSETS = '/packages/rmb-practice/assets/money/'
const MONEY_IMAGES = {
  10000: 'note-100.jpg',
  5000: 'note-50.jpg',
  2000: 'note-20.jpg',
  1000: 'note-10.jpg',
  500: 'note-5.png',
  100: 'note-1.jpg',
  50: 'coin-5j.png',
  10: 'coin-1j.png',
}

function moneyPicture(item) {
  const file = MONEY_IMAGES[item.value]
  return { ...item, image: file ? MONEY_ASSETS + file : '' }
}

function levelQuestion(round) {
  const question = questionView(round)
  return {
    ...question,
    options: question.options.map(moneyPicture),
    notes: question.notes.map(moneyPicture),
    resultMoney: round.finished && question.step === 'pay' ? '已付金额 ' + question.paidText : '',
  }
}

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    categoryId: String,
    progressKey: String,
    settings: { type: Object, value: null },
  },
  data: {
    ready: false, stage: 'gate', levelNumber: 1, cleared: 0, question: null, source: null,
    trialRemaining: 0, remaining: 0, unlockSize: 5, unlocking: false, rewardReady: false,
    feedback: '', offerMessage: '', storageError: '', revealedAmount: '', lifetimeMember: false,
  },
  observers: {
    settings(settings) {
      this._settings = rmbPracticeSettings(settings ?? {})
      if (this._active && this._progress) this.render()
    },
    progressKey(key) {
      if (this._active && key !== this._progressKey) this.loadProgress()
    },
  },
  lifetimes: {
    attached() {
      this._active = true
      this._visible = true
      this._settings = rmbPracticeSettings(this.data.settings ?? {})
      this.loadProgress()
    },
    detached() {
      this._active = false
      this._visible = false
      this.cancelUnlock()
    },
  },
  pageLifetimes: {
    show() {
      this._visible = true
      void this.refreshMembership({ force: true })
      const request = this._unlockRequest
      if (!request?.adCovered) return
      request.adCovered = false
      request.resumeOnShow?.(true)
      request.resumeOnShow = null
    },
    hide() {
      this._visible = false
      this.hideAmount()
      this._visibilityVersion = (this._visibilityVersion || 0) + 1
      const request = this._unlockRequest
      if (request && this._toolActionAd?.isOpening()) request.adCovered = true
      else this.cancelUnlock()
    },
  },
  methods: {
    loadProgress() {
      this.cancelUnlock()
      this._progressKey = this.data.progressKey
      this._scope = getApp().getRequestScope()
      this._reward = null
      this.hideAmount()
      this.setData({ lifetimeMember: false })
      if (!this._progressKey) {
        this._progress = null
        this.setData({ ready: false })
        return
      }
      let saved
      try { saved = wx.getStorageSync(this._progressKey) } catch {}
      const progress = restoreCampaign(saved, this._settings.regularBeforeBonus)
      this.saveProgress(progress, { feedback: '', offerMessage: '' })
      void this.refreshMembership()
    },
    async refreshMembership({ force = false, start = true } = {}) {
      if (!this.isAvailable()) return
      const scope = this._scope
      try {
        const { lifetimeMember } = await getToolMembershipStatus({ force })
        if (!this.isAvailable() || this._scope !== scope) return
        if (lifetimeMember !== this.data.lifetimeMember) this.setData({ lifetimeMember })
        if (start && lifetimeMember && !this._progress.round && !this._unlockRequest) {
          const next = unlockCampaign(this._progress, 1)
          if (next !== this._progress) this.saveProgress(next, { offerMessage: '' })
        }
        return lifetimeMember
      } catch {}
    },
    isAvailable(requireVisible = true) {
      if (!this._active || !this._progress || this._progressKey !== this.data.progressKey ||
          (requireVisible && !this._visible)) return false
      const app = getApp()
      const scope = app.getRequestScope()
      return !!this._scope && scope.id === this._scope.id && scope.revision === this._scope.revision
        && canUseTools(app.globalData.session)
    },
    saveProgress(progress, changes = {}, requireSaved = false) {
      let stored = true
      try {
        wx.setStorageSync(this._progressKey, progress)
      } catch {
        stored = false
      }
      const storageError = stored ? '' : '暂时无法保存闯关进度，请重试。'
      if (!stored && requireSaved) {
        this.setData({ storageError, rewardReady: true })
        return false
      }
      this._progress = progress
      this.render({ ...changes, storageError })
      return true
    },
    render(changes = {}) {
      const { cleared, trialCleared, round, source } = this._progress
      const remaining = remainingLevels(this._progress)
      const atBoundary = (!round || round.finished) && !remaining
      const unlockSize = atBoundary
        ? nextGroupSize(this._progress, this._settings.bonusOrdersPerSet)
        : this._settings.bonusOrdersPerSet
      const stage = atBoundary && !unlockSize ? 'complete' : round ? (round.finished ? 'cleared' : 'playing') : 'gate'
      this.setData({
        ready: true, stage, cleared, source, levelNumber: cleared + Number(stage === 'playing' || stage === 'gate'),
        trialRemaining: Math.max(0, this._settings.regularBeforeBonus - trialCleared),
        remaining, unlockSize,
        rewardReady: !!this._reward,
        question: round ? levelQuestion(round) : null,
        revealedAmount: stage === 'playing' ? this.data.revealedAmount : '',
        ...changes,
      })
    },
    getRound() {
      return this._progress?.round
    },
    saveRound(round) {
      this.saveProgress(updateCampaignRound(this._progress, round), { feedback: '', offerMessage: '' })
    },
    revealAmount({ currentTarget: { dataset: { amount } } }) {
      if (!this.isAvailable() || this.data.stage !== 'playing' || this.data.question.step !== 'pay') return
      if (amount === 'total' || amount === 'paid') this.setData({ revealedAmount: amount })
    },
    hideAmount(event) {
      const { revealedAmount } = this.data
      if (revealedAmount && (!event || event.currentTarget.dataset.amount === revealedAmount)) {
        this.setData({ revealedAmount: '' })
      }
    },
    pickAnswer({ currentTarget: { dataset: { value } } }) {
      if (!this.isAvailable() || this.data.stage !== 'playing' || this.data.question.step !== 'identify') return
      const amount = Number(value)
      if (!this.data.question.options.some(option => option.value === amount)) return
      this.saveRound({ ...this.getRound(), picked: amount })
    },
    addCash({ currentTarget: { dataset: { value } } }) {
      if (!this.isAvailable() || this.data.stage !== 'playing') return
      const round = this.getRound()
      const amount = Number(value)
      if (round.cash.length >= MAX_MONEY_PIECES ||
          !this.data.question.notes.some(note => note.value === amount)) return
      this.saveRound({ ...round, cash: [...round.cash, amount] })
    },
    undoCash() {
      if (!this.isAvailable() || this.data.stage !== 'playing' || !this.data.question.canUndo) return
      const round = this.getRound()
      this.saveRound({ ...round, cash: round.cash.slice(0, -1) })
    },
    clearCash() {
      if (!this.isAvailable() || this.data.stage !== 'playing' || !this.data.question.canUndo) return
      this.saveRound({ ...this.getRound(), cash: [] })
    },
    submitAnswer() {
      if (!this.isAvailable() || this.data.stage !== 'playing' || !this.data.question.canSubmit) return
      const result = checkAnswer(this.getRound())
      if (result.error) {
        this.setData({ feedback: result.error })
        return
      }
      this.saveRound(result.round)
    },
    cancelUnlock() {
      const request = this._unlockRequest
      if (!request) return
      request.cancelled = true
      request.resumeOnShow?.(false)
      this._cancelActionAd?.()
    },
    applyReward() {
      if (!this._reward || !this.isAvailable()) return
      if (this.saveProgress(this._reward, { feedback: '', offerMessage: '', rewardReady: false }, true)) {
        this._reward = null
      }
    },
    async nextLevel() {
      if (!this.isAvailable() || ['playing', 'complete'].includes(this.data.stage) || this._unlockRequest) return
      if (this._reward) {
        this.applyReward()
        return
      }
      const next = advanceCampaign(this._progress, this._settings.regularBeforeBonus)
      if (next !== this._progress) this.saveProgress(next, { feedback: '', offerMessage: '' })
      if (next.round) return

      const request = {}
      this._unlockRequest = request
      const requestCurrent = () => this._unlockRequest === request && !request.cancelled && this.isAvailable(false)
      this.setData({ unlocking: true, offerMessage: '' })
      try {
        const lifetimeMember = await this.refreshMembership({ force: true, start: false })
        if (!requestCurrent() || !this._visible) return
        if (lifetimeMember === undefined) {
          this.setData({ offerMessage: '暂时无法确认会员状态，请重试。' })
          return
        }
        if (lifetimeMember) {
          this.saveProgress(unlockCampaign(this._progress, 1), { offerMessage: '' })
          return
        }
        await runToolActionWithAd(this, {
          toolKey: RMB_TOOL_KEY,
          isActionCurrent: requestCurrent,
          onConfigError: offerMessage => this.setData({ offerMessage }),
          prepare: tool => {
            this._settings = rmbPracticeSettings(tool.rmbPractice ?? {})
            const freeLevel = advanceCampaign(this._progress, this._settings.regularBeforeBonus)
            if (freeLevel.round) {
              this.saveProgress(freeLevel)
              return false
            }
            request.reward = unlockCampaign(this._progress, this._settings.bonusOrdersPerSet)
            this.render()
            return Boolean(request.reward.round)
          },
          confirmAd: () => new Promise(resolve => wx.showModal({
            title: '开启下一组',
            content: '完整观看一段视频，解锁接下来的 ' + remainingLevels(request.reward) + ' 关。关卡可以下次接着玩。',
            confirmText: '看视频', cancelText: '稍后再玩',
            success: ({ confirm }) => resolve(confirm === true && requestCurrent()),
            fail: () => resolve(false),
          })),
          run: async (canProceed) => {
            if (!this._visible && request.adCovered) {
              await new Promise(resolve => { request.resumeOnShow = resolve })
            }
            if (!canProceed() || !this.isAvailable()) return
            this._reward = request.reward
            this.applyReward()
          },
        })
      } catch {
        if (requestCurrent()) this.setData({ offerMessage: '这一组暂时无法开启，请重试。' })
      } finally {
        if (this._unlockRequest === request) this._unlockRequest = null
        if (this._active) this.setData({ unlocking: false })
      }
    },
  },
})
