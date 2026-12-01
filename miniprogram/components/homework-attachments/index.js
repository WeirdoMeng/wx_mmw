function sizeLabel(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

Component({
  properties: {
    items: {type: Array, value: [], observer: 'updateRows'},
    editable: {type: Boolean, value: false},
    disabled: {type: Boolean, value: false},
  },
  data: {rows: []},
  methods: {
    updateRows(items) {
      this.setData({rows: items.map(item => ({
        key: item.key || item.id,
        name: item.name,
        meta: [/\.([a-z0-9]+)$/i.exec(item.name)?.[1].toUpperCase() || '文档', sizeLabel(item.size)].filter(Boolean).join(' · '),
      }))})
    },
    open(event) {
      if (!this.data.disabled) this.triggerEvent('open', {key: event.currentTarget.dataset.key})
    },
    remove(event) {
      if (this.data.editable && !this.data.disabled) this.triggerEvent('remove', {key: event.currentTarget.dataset.key})
    },
  },
})
