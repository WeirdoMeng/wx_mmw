const pageStacks = new WeakMap()
const EDGE_WIDTH = 20
const MIN_SWIPE = 48

Component({
  options: { virtualHost: true },
  properties: { open: Boolean },
  data: {
    ownsContainer: false,
    containerVisible: false,
    portalSupported: false,
  },
  observers: {
    open() { this.syncOpen() },
  },
  lifetimes: {
    attached() {
      const pages = getCurrentPages()
      this._page = pages[pages.length - 1]
      this.setData({ portalSupported: typeof wx.canIUse === 'function' && wx.canIUse('root-portal') })
      this.syncOpen()
    },
    detached() {
      this._page = null
      this.release()
    },
  },
  methods: {
    syncOpen() {
      if (!this._page) return
      if (!this.data.open) {
        if (!this.data.ownsContainer) {
          this.release()
          return
        }
        // The native container restores page scrolling when hidden, not when detached.
        this.setData({ containerVisible: false }, () => {
          if (!this._page) return
          if (this.data.open) this.claimContainer()
          else {
            this.setData({ ownsContainer: false })
            this.release()
          }
        })
        return
      }
      if (this._stack) return
      let stack = pageStacks.get(this._page)
      if (!stack) {
        stack = []
        pageStacks.set(this._page, stack)
      }
      this._stack = stack
      stack.push(this)
      if (stack.length === 1) this.claimContainer()
    },
    claimContainer() {
      if (this.data.open && this._stack?.[0] === this) {
        this.setData({ ownsContainer: true, containerVisible: true })
      }
    },
    release() {
      this._touchOrigin = null
      this._nativeTarget = null
      const stack = this._stack
      if (!stack) return
      this._stack = null
      const index = stack.indexOf(this)
      stack.splice(index, 1)
      // Let the old native container detach before promoting another popup.
      if (index === 0 && stack.length) wx.nextTick(() => stack[0]?.claimContainer())
    },
    onNativeWillBack() {
      if (this.data.containerVisible && this._stack?.[0] === this) {
        this._nativeTarget = this._stack[this._stack.length - 1]
      }
    },
    onNativeBack() {
      const target = this._nativeTarget
      this._nativeTarget = null
      if (!target || !this.data.containerVisible || this._stack?.[0] !== this) return
      // The native container has already hidden itself. Re-arm it if a parent
      // popup is still open, or if the dismiss handler was busy saving.
      this.setData({ containerVisible: false }, () => wx.nextTick(() => this.claimContainer()))
      if (target._stack === this._stack) target.triggerEvent('dismiss')
    },
    onSwipeStart(event) {
      this._touchOrigin = null
      if (this._stack?.[this._stack.length - 1] !== this || event.touches.length !== 1) return
      const system = !wx.getDeviceInfo || !wx.getWindowInfo ? wx.getSystemInfoSync() : null
      const platform = system?.platform || wx.getDeviceInfo().platform
      // iOS already handles the left-edge back gesture. Capture its right-edge
      // equivalent here. Android system Back is handled by the native container.
      if (platform !== 'ios') return
      const width = system?.windowWidth || wx.getWindowInfo().windowWidth
      const { clientX, clientY, identifier } = event.touches[0]
      if (clientX >= width - EDGE_WIDTH) this._touchOrigin = { clientX, clientY, identifier }
    },
    onSwipeEnd(event) {
      const origin = this._touchOrigin
      this._touchOrigin = null
      if (!origin || this._stack?.[this._stack.length - 1] !== this || event.touches.length) return
      const point = event.changedTouches.find(touch => touch.identifier === origin.identifier)
      if (!point) return
      const inward = origin.clientX - point.clientX
      if (inward >= MIN_SWIPE && inward >= Math.abs(point.clientY - origin.clientY) * 1.5) {
        this.triggerEvent('dismiss')
      }
    },
    onSwipeCancel() { this._touchOrigin = null },
  },
})
