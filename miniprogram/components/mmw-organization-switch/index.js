const { request } = require('../../utils/api')
const { fillShortList } = require('../../utils/list-pagination')
const { resetHome } = require('../../utils/navigation')

const PAGE_SIZE = 10

Component({
  properties: {
    label: String,
    icon: { type: String, value: '/images/ui/organization.png' },
    variant: { type: String, value: 'bar' },
    enabled: Boolean,
    busy: Boolean,
  },

  data: {
    items: [],
    page: 0,
    total: 0,
    hasMore: false,
    loading: false,
    listError: '',
    currentId: '',
    open: false,
    switching: false,
    switchError: '',
  },

  observers: {
    enabled() { this.refresh() },
  },

  lifetimes: {
    attached() {
      const pages = getCurrentPages()
      this._page = pages[pages.length - 1]
      this._visible = true
      this.refresh()
    },
    detached() {
      this.updateTabBar(false)
      this._visible = false
      this._page = null
      this._loadRequest = null
    },
  },

  pageLifetimes: {
    show() {
      this._visible = true
      this.refresh()
    },
    hide() {
      this._visible = false
      this._loadRequest = null
      this.setData({ loading: false })
      this.closePicker()
    },
  },

  methods: {
    currentOrganization() {
      if (!this._page || !this._visible || !this.data.enabled) return ''
      const session = getApp().globalData.session
      return ['teacher', 'parent'].includes(session?.role) ? session.organization?.id || '' : ''
    },

    refresh() {
      const currentId = this.currentOrganization()
      if (currentId !== this.data.currentId) {
        this._loadRequest = null
        this.closePicker()
        this.setData({ currentId, items: [], page: 0, total: 0, hasMore: false, loading: false, listError: '' })
        this.reportAvailability()
      }
      if (currentId) return this.loadOrganizations()
    },

    async loadOrganizations(append = false) {
      const currentId = this.currentOrganization()
      if (!currentId || this.data.loading || this.data.switching || (append && !this.data.hasMore)) return
      const page = append ? this.data.page + 1 : 1
      const ticket = {}
      this._loadRequest = ticket
      this.setData({ loading: true, listError: '' })
      try {
        const { items, total, hasMore } = await request('listOrganizations', { page, pageSize: PAGE_SIZE })
        if (this._loadRequest !== ticket || this.currentOrganization() !== currentId) return
        const merged = append ? [...new Map(this.data.items.concat(items).map(item => [item.id, item])).values()] : items
        this.setData({ items: merged, page, total, hasMore })
      } catch (error) {
        if (this._loadRequest !== ticket || this.currentOrganization() !== currentId) return
        this._retryAppend = append
        this.setData({ listError: error.message })
      } finally {
        if (this._loadRequest === ticket) {
          this._loadRequest = null
          this.setData({ loading: false }, () => this.fillOrganizations())
          this.reportAvailability()
        }
      }
    },

    reportAvailability() {
      this.triggerEvent('availability', { available: this.data.total > 1, error: this.data.listError })
    },

    retryOrganizations() {
      return this.loadOrganizations(this._retryAppend === true)
    },

    canLoadMore() {
      const { open, switching, hasMore, loading, listError } = this.data
      return Boolean(this.currentOrganization() && open && !switching && hasMore && !loading && !listError)
    },

    fillOrganizations() {
      fillShortList(this, {
        edge: '#organization-picker-pagination',
        scroller: '#organization-picker-scroll',
        canLoad: () => this.canLoadMore(),
        load: () => this.loadMore(),
      })
    },

    loadMore() {
      if (this.canLoadMore()) return this.loadOrganizations(true)
    },

    updateTabBar(open) {
      const page = this._page
      if (!page || getCurrentPages().slice(-1)[0] !== page) return
      const bar = page.getTabBar?.()
      if (!bar) return
      if (open) {
        this._wasTabBarHidden = bar.data.hidden
        bar.setData({ hidden: true })
      } else if (this._wasTabBarHidden !== undefined) {
        bar.setData({ hidden: this._wasTabBarHidden })
        this._wasTabBarHidden = undefined
      }
    },

    openPicker() {
      const { open, busy, total, listError, currentId } = this.data
      if (open || busy || !currentId || this.currentOrganization() !== currentId || (total < 2 && !listError)) return
      this.updateTabBar(true)
      this.setData({ open: true, switchError: '' }, () => this.fillOrganizations())
      this.triggerEvent('openchange', { open: true })
    },

    closePicker() {
      if (!this.data.open || this.data.switching) return
      this.setData({ open: false, switchError: '' })
      this.updateTabBar(false)
      this.triggerEvent('openchange', { open: false })
    },

    stopTap() {},

    async selectOrganization(event) {
      const { id } = event.currentTarget.dataset
      const { open, busy, switching, currentId, items } = this.data
      if (!open || busy || switching || this.currentOrganization() !== currentId || !items.some(item => item.id === id)) return
      if (id === currentId) return this.closePicker()

      this.setData({ switching: true, switchError: '' })
      try {
        await getApp().changeContext('selectOrganization', { organizationId: id })
        if (this._page) resetHome()
      } catch (error) {
        if (this._page) this.setData({ switching: false, switchError: error.message })
      }
    },
  },
})
