const { listStories, getStory, localStoryCover, storyAudioSource } = require('../../utils/api')
const { shouldPlayToolAd, startToolAd, MEMBER_AD_EXEMPT } = require('../../utils/tool-rewarded-ad')
const { runToolActionWithAd } = require('../../utils/tool-action-ad')
const { fillShortList } = require('../../utils/list-pagination')
const { canUseTools } = require('../../utils/navigation')

const PAGE_SIZE = 12
const BUSY_MESSAGE = '正在准备音频…'

function formatTime(value) {
  const seconds = Math.max(0, Math.floor(value) || 0)
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
}

function isAccessError(error) {
  return [401, 403].includes(error?.status) || ['ORG_CHANGED', 'NOT_BOUND', 'TOOLS_FORBIDDEN'].includes(error?.code)
}

function adFailureMessage(failure) {
  const code = String(failure?.code ?? '')
  if (code === 'AD_NOT_COMPLETED') return '广告未看完，点按重试播放。'
  const suffix = /^[\w-]{1,30}$/.test(code) ? `（${code}）` : ''
  if (code === 'UNSUPPORTED') return `当前环境不支持激励广告${suffix}。`
  const phase = failure?.stage === 'show' ? '广告展示' : '广告加载'
  const reason = code === 'LOAD_TIMEOUT' || code === 'DISPLAY_TIMEOUT' ? '超时' : '失败'
  return `${phase}${reason}${suffix}，请重试。`
}

function currentPage() {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  return pages[pages.length - 1]
}

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    categoryId: String,
    toolKey: { type: String, value: 'story-library' },
    playerOnly: Boolean,
    storyId: String,
    startPage: { type: Number, value: 1 },
    startKeyword: String,
  },
  data: {
    searchText: '', keyword: '', stories: [], page: 0, total: 0, hasMore: false,
    loading: false, loadingMore: false, loadError: '', player: null, copying: false, copyError: '',
  },
  lifetimes: {
    attached() {
      this._active = true
      this._visible = true
      this._scope = getApp().getRequestScope()
      if (this.data.playerOnly) void this.openInitialStory()
      else void this.loadPage(1, '')
    },
    detached() {
      this._active = false
      this.closePlayer()
    },
  },
  pageLifetimes: {
    show() {
      if (!this._active || this._visible) return
      this._visible = true
      const copy = this._copyRequest
      if (copy?.adCovered) {
        copy.adCovered = false
        copy.resumeOnShow?.(true)
        return
      }
      const request = this._playerRequest
      if (request?.adCovered && request.isCurrent()) {
        request.adCovered = false
        request.resumeOnShow?.(true)
        request.resumeOnShow = null
        return
      }
      if (!this.isAvailable()) {
        this.closePlayer()
        return
      }
      const { playerOnly, player, page, loading, loadingMore, keyword } = this.data
      if (playerOnly && !player && !page) void this.openInitialStory()
      else if (loading || loadingMore) void this.loadPage(page + 1, keyword)
    },
    hide() {
      if (!this._visible) return
      this._visible = false
      this._visibilityVersion = (this._visibilityVersion || 0) + 1
      this._listRequest = null
      if (this._copyRequest && this._toolActionAd?.isOpening()) {
        this._copyRequest.adCovered = true
        return
      }
      const request = this._playerRequest
      // 等待广告关闭并回到同一页后才允许出声。
      if (request?.ad?.isOpening() && request.isCurrent()) {
        request.adCovered = true
        return
      }
      this.cancelCopy()
      if (this._audio && request?.isCurrent()) {
        this.setData({ 'player.status': 'paused', 'player.message': '' })
        this._audio.pause()
        return
      }
      this.cancelPlayback()
      if (['playing', 'buffering', 'loading'].includes(this.data.player?.status)) {
        this.setData({ 'player.status': 'paused', 'player.message': '' })
      }
    },
  },
  methods: {
    isAvailable(requireVisible = true) {
      if (!this._active || (requireVisible && !this._visible) || !this._scope || !this.data.categoryId) return false
      const app = getApp()
      const scope = app.getRequestScope()
      return scope.id === this._scope.id && scope.revision === this._scope.revision && canUseTools(app.globalData.session)
    },

    async loadPage(page, keyword) {
      if (!this.isAvailable()) return
      const request = {}
      const isCurrent = () => this._listRequest === request && this.isAvailable()
      this._listRequest = request
      const first = page === 1 || this.data.page === 0
      if (first && keyword !== this.data.keyword) {
        if (this._playerRequest?.automatic && this.data.player?.status === 'loading') {
          this.closePlayer()
        } else if (this._nextStory) {
          this._nextStory = null
          this.setData({ 'player.message': '' })
        }
      }
      this.setData({
        loadError: '', loading: first, loadingMore: !first,
        ...(first ? { keyword, stories: [], page: 0, total: 0, hasMore: false } : {}),
      })
      try {
        const result = await listStories(this.data.categoryId, { keyword, page, pageSize: PAGE_SIZE, toolKey: this.data.toolKey })
        if (!isCurrent()) return
        if (!Array.isArray(result?.items) || result.page !== page) throw new Error('故事列表暂时无法读取。')
        const known = new Set(this.data.stories.map(({ id }) => id))
        const fresh = result.items.filter(({ id }) => !known.has(id))
        this.setData({
          stories: [...this.data.stories, ...fresh], page: result.page, total: result.total, hasMore: result.hasMore,
        })
      } catch (error) {
        if (!isCurrent()) return
        if (isAccessError(error)) {
          this.closePlayer()
          this.setData({ stories: [], page: 0, total: 0, hasMore: false })
        }
        this.setData({ loadError: error.message || '暂时无法加载故事，请重试。' })
      } finally {
        if (isCurrent()) this.setData({ loading: false, loadingMore: false }, () => {
          if (!isCurrent()) return
          this.playNextStory()
          if (this.data.playerOnly) return
          fillShortList(this, {
            edge: '#story-pagination-end',
            canLoad: () => isCurrent() && this.canLoadMore(),
            load: () => this.loadMore(),
          })
        })
      }
    },

    inputSearch(event) {
      this.setData({ searchText: event.detail.value })
    },

    search() {
      const keyword = this.data.searchText.trim()
      if (keyword !== this.data.keyword || this.data.loadError) void this.loadPage(1, keyword)
    },

    clearSearch() {
      this.setData({ searchText: '' })
      if (this.data.keyword) void this.loadPage(1, '')
    },

    canLoadMore() {
      return this.isAvailable() && !this.data.loading && !this.data.loadingMore && this.data.hasMore && !this.data.loadError
    },

    loadMore() {
      if (this.canLoadMore()) void this.loadPage(this.data.page + 1, this.data.keyword)
    },

    retryList() {
      if (!this.data.loadError) return
      if (this.data.playerOnly && !this.data.player) void this.openInitialStory()
      else void this.loadPage(this.data.page + 1, this.data.keyword)
    },

    async openInitialStory() {
      const { storyId, startPage, startKeyword } = this.data
      await this.loadPage(startPage, startKeyword)
      if (!this.isAvailable() || this.data.page !== startPage || this.data.player) return
      const entry = this.data.stories.find(({ id }) => id === storyId)
      void this.startStory(entry || { id: storyId, title: '故事', coverId: '', coverUrl: '' })
    },

    async onCoverError(event) {
      const { id, url, coverId } = event.currentTarget.dataset
      const update = (newUrl) => {
        const storyIndex = this.data.stories.findIndex((item) => item.id === id && item.coverUrl === url)
        const patch = {}
        if (storyIndex >= 0) patch[`stories[${storyIndex}].coverUrl`] = newUrl
        if (this.data.player?.id === id && this.data.player.coverUrl === url) patch['player.coverUrl'] = newUrl
        if (Object.keys(patch).length) this.setData(patch)
      }
      if (!this.isAvailable() || !url) return
      const newUrl = await localStoryCover(url, coverId).catch(() => '')
      if (this.isAvailable()) update(newUrl)
    },

    selectStory(event) {
      const { id } = event.currentTarget.dataset
      const index = this.data.stories.findIndex((item) => item.id === id)
      if (!this.isAvailable() || this._openingPlayer || index < 0) return
      this._openingPlayer = true
      const { toolKey, categoryId, keyword } = this.data
      const parameters = {
        toolKey, categoryId, storyId: id, keyword, org: this._scope.id, page: Math.floor(index / PAGE_SIZE) + 1,
      }
      const query = Object.entries(parameters).map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&')
      wx.navigateTo({
        url: '/pages/story-player/index?' + query,
        fail: () => wx.showToast({ title: '暂时无法打开故事。', icon: 'none' }),
        complete: () => { this._openingPlayer = false },
      })
    },

    backToStories() {
      this.closePlayer()
      wx.navigateBack({
        fail: () => wx.switchTab({ url: canUseTools(getApp().globalData.session) ? '/pages/tools/index' : '/pages/home/index' }),
      })
    },

    cancelCopy() {
      const request = this._copyRequest
      if (!request) return
      this._copyRequest = null
      this._cancelActionAd?.()
      request.resumeOnShow?.(false)
      if (this._active) this.setData({ copying: false, copyError: '' })
    },

    async copyTranscript() {
      const { player, playerOnly, toolKey } = this.data
      if (!playerOnly || toolKey !== 'idiom-stories' || !player?.transcript || this._copyRequest ||
          !this.isAvailable() || player.status === 'loading') return
      if (this._audio && ['playing', 'buffering'].includes(player.status)) this.togglePlayer()
      this._nextStory = null
      const request = {}
      this._copyRequest = request
      const isCurrent = () => this._copyRequest === request && this.isAvailable(false) &&
        this.data.player?.id === player.id
      const showError = (message) => {
        if (isCurrent()) this.setData({ copyError: message })
      }
      this.setData({ copying: true, copyError: '' })
      try {
        await runToolActionWithAd(this, {
          toolKey, isActionCurrent: isCurrent, onConfigError: showError,
          run: async (canProceed) => {
            if (!this._visible && request.adCovered) {
              await new Promise(resolve => { request.resumeOnShow = resolve })
            }
            if (!canProceed() || !this._visible) return
            await new Promise((resolve, reject) => wx.setClipboardData({
              data: player.transcript, success: resolve, fail: reject,
            }))
          },
        })
      } catch {
        showError('复制失败，请重试。')
      } finally {
        if (this._copyRequest === request) {
          this._copyRequest = null
          if (this._active) this.setData({ copying: false })
        }
      }
    },

    releaseAudio() {
      const audio = this._audio
      this._audio = null
      this._dragging = false
      if (audio) audio.destroy()
    },

    cancelPlayback() {
      const request = this._playerRequest
      this._playerRequest = null
      this._nextStory = null
      request?.ad?.cancel()
      request?.resumeOnShow?.(false)
      this.releaseAudio()
    },

    closePlayer() {
      this.cancelCopy()
      this.cancelPlayback()
      if (this._active) this.setData({ player: null })
    },

    async startStory(entry, resumeAt = 0, { automatic = false, retry = false } = {}) {
      if (!this.isAvailable()) return
      const { categoryId, toolKey } = this.data
      const page = currentPage()
      const app = getApp()
      const role = app.globalData.session?.role
      const auth = app.getRequestAuth()
      const token = auth.token
      const previous = this._playerRequest
      const samePlayback = retry && previous?.id === entry.id && previous.isCurrent()
      this.cancelPlayback()
      const request = { id: entry.id, automatic, adRequired: samePlayback && previous.adRequired,
        adCleared: samePlayback && previous.adCleared,
        isCurrent: () => this._playerRequest === request && this.isAvailable(false)
        && this.data.categoryId === categoryId && this.data.toolKey === toolKey
        && app.globalData.session?.role === role && app.getRequestAuth() === auth && auth.token === token && currentPage() === page }
      this._playerRequest = request
      const canStart = () => this._visible && request.isCurrent()
      const { id, title, coverId, coverUrl } = entry
      this.setData({ copyError: '', player: {
        id, title, coverId, coverUrl, transcript: entry.transcript || '', status: 'loading', message: BUSY_MESSAGE,
        elapsed: resumeAt, elapsedLabel: formatTime(resumeAt), duration: 0, durationLabel: '—:—',
      } })
      try {
        const { story } = await getStory(categoryId, id, toolKey)
        if (!canStart()) return
        if (story?.id !== id) throw new Error('未找到这个故事。')
        this.setData({
          'player.title': story.title,
          'player.transcript': toolKey === 'idiom-stories' ? story.transcript || '' : '',
          ...(story.coverId !== coverId || !coverUrl ? { 'player.coverId': story.coverId, 'player.coverUrl': story.coverUrl } : {}),
        })
        const playAd = !request.adCleared && await shouldPlayToolAd(
          request.adRequired && story.adProbability > 0 ? { ...story, adProbability: 100 } : story, role,
        )
        if (!canStart()) return
        if (playAd) {
          request.adRequired = true
          this.setData({ 'player.message': '正在加载激励视频…' })
          let completed = false
          let failure = null
          try {
            request.ad = startToolAd(canStart)
            const outcome = await request.ad.done
            completed = outcome === true || outcome === MEMBER_AD_EXEMPT
            if (!completed) failure = request.ad.getFailure()
          } catch (error) {
            failure = { code: error?.errCode ?? error?.code }
          } finally {
            request.ad = null
          }
          if (!request.isCurrent()) {
            if (this._playerRequest === request) this.closePlayer()
            return
          }
          if (!this._visible && request.adCovered) {
            await new Promise(resolve => { request.resumeOnShow = resolve })
          }
          if (!canStart()) return
          if (!completed) {
            const message = automatic && failure?.stage === 'show' && failure.code !== 'AD_NOT_COMPLETED'
              ? '未能自动打开激励视频，点按重试播放。' : adFailureMessage(failure)
            throw new Error(message)
          }
          request.adRequired = false
          request.adCleared = true
          this.setData({ 'player.status': 'loading', 'player.message': BUSY_MESSAGE })
        }
        const source = await storyAudioSource(story.audioUrl)
        if (!canStart()) return
        this.playSource(source, resumeAt, canStart)
      } catch (error) {
        if (!canStart()) return
        this.releaseAudio()
        this.setData({ 'player.status': 'error', 'player.message': error.message || '暂时无法播放，请重试。' })
      }
    },

    playSource(source, resumeAt, isCurrent) {
      const audio = wx.createInnerAudioContext()
      this._audio = audio
      const currentAudio = () => this._audio === audio && isCurrent()
      const setStatus = (status, message = '') => {
        if (currentAudio()) this.setData({ 'player.status': status, 'player.message': message })
      }
      const syncTime = () => {
        if (!currentAudio()) return
        const duration = Number.isFinite(audio.duration) ? Math.ceil(audio.duration) : 0
        const elapsed = Number.isFinite(audio.currentTime) ? Math.floor(audio.currentTime) : 0
        const player = this.data.player
        const patch = {}
        if (duration > 0 && duration !== player.duration) {
          patch['player.duration'] = duration
          patch['player.durationLabel'] = formatTime(audio.duration)
        }
        if (!this._dragging && elapsed !== player.elapsed) {
          patch['player.elapsed'] = elapsed
          patch['player.elapsedLabel'] = formatTime(elapsed)
        }
        if (player.status === 'buffering' && !audio.paused && elapsed > 0) {
          patch['player.status'] = 'playing'
          patch['player.message'] = ''
        }
        if (Object.keys(patch).length) this.setData(patch)
      }
      audio.onCanplay(syncTime)
      audio.onPlay(() => setStatus('playing'))
      audio.onPause(() => setStatus('paused'))
      audio.onWaiting(() => {
        if (currentAudio() && this.data.player.status === 'playing') setStatus('buffering', '正在缓冲…')
      })
      audio.onTimeUpdate(syncTime)
      audio.onEnded(() => {
        if (!currentAudio()) return
        const { id, duration, durationLabel } = this.data.player
        this.setData({ 'player.status': 'finished', 'player.elapsed': duration, 'player.elapsedLabel': durationLabel })
        this.releaseAudio()
        this._nextStory = { id, keyword: this.data.keyword }
        this.playNextStory()
      })
      audio.onError(() => {
        setStatus('error', '音频播放失败，点按重试。')
        if (currentAudio()) this.releaseAudio()
      })
      setStatus('buffering', BUSY_MESSAGE)
      audio.startTime = resumeAt
      audio.src = source
      audio.play()
    },

    togglePlayer() {
      const player = this.data.player
      if (!player || this.data.copying || !this.isAvailable()) return
      if (this._audio && (player.status === 'playing' || player.status === 'buffering')) {
        this.setData({ 'player.status': 'paused', 'player.message': '' })
        this._audio.pause()
      } else if (this._audio && player.status === 'paused' && this._playerRequest?.isCurrent()) {
        this.setData({ 'player.status': 'buffering', 'player.message': '正在缓冲…' })
        this._audio.play()
      } else if (player.status !== 'loading') {
        const currentTime = this._audio?.currentTime
        const position = Number.isFinite(currentTime) ? currentTime : player.elapsed
        void this.startStory(player, player.status === 'finished' ? 0 : position, { retry: player.status !== 'finished' })
      }
    },

    playNextStory() {
      const queued = this._nextStory
      if (!queued || !this.isAvailable()) return
      const { keyword, player, stories, hasMore, loadError } = this.data
      if (queued.keyword !== keyword || player?.id !== queued.id || player.status !== 'finished') {
        this._nextStory = null
        return
      }
      const index = stories.findIndex(story => story.id === queued.id)
      if (index >= 0 && stories[index + 1]) {
        void this.startStory(stories[index + 1], 0, { automatic: true })
      } else if (index >= 0 && hasMore) {
        this.setData({ 'player.message': loadError ? '下一篇加载失败，请重试。' : '正在加载下一篇…' })
        this.loadMore()
      } else {
        this._nextStory = null
        this.setData({ 'player.message': '' })
      }
    },

    slideProgress(event) {
      if (!this._audio || !this.isAvailable()) return
      this._dragging = true
      this.setData({ 'player.elapsedLabel': formatTime(event.detail.value) })
    },

    seek(event) {
      this._dragging = false
      if (!this._audio || !this.isAvailable()) return
      const duration = this._audio.duration
      const seconds = Math.min(event.detail.value, Number.isFinite(duration) && duration > 0 ? duration : event.detail.value)
      this._audio.seek(seconds)
      this.setData({ 'player.elapsed': event.detail.value, 'player.elapsedLabel': formatTime(seconds) })
    },
  },
})
