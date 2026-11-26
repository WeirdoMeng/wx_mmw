const { formatToolMembershipPrice } = require('../../utils/tool-membership')
const {
  registerMembershipRewardPopupHost, dismissMembershipRewardPopup, openMembershipRewardPopupCheckout,
} = require('../../utils/membership-reward-popup')

function currentPage() {
  const pages = getCurrentPages()
  return pages[pages.length - 1]
}

Component({
  data: { visible: false, price: '' },

  lifetimes: {
    attached() {
      this._mounted = true
      this.connectHost()
    },
    detached() {
      this._mounted = false
      this.disconnectHost()
    },
  },

  pageLifetimes: {
    show() { this.connectHost() },
    hide() { this.disconnectHost() },
  },

  methods: {
    connectHost() {
      if (this._disconnect) return
      const page = currentPage()
      this._disconnect = registerMembershipRewardPopupHost({
        isActive: () => this._mounted && page === currentPage(),
        show: offer => {
          this._offer = offer
          this.setData({ visible: true, price: formatToolMembershipPrice(offer.priceFen) })
        },
        hide: () => {
          this._offer = null
          if (this._mounted && this.data.visible) this.setData({ visible: false, price: '' })
        },
      })
    },

    disconnectHost() {
      this._disconnect?.()
      this._disconnect = null
    },

    dismiss() {
      dismissMembershipRewardPopup()
    },

    checkout() {
      if (this._offer) openMembershipRewardPopupCheckout(this._offer)
    },

    keepPosition() {},
  },
})
