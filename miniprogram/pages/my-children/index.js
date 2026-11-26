const { request } = require('../../utils/api')
const { fillShortList } = require('../../utils/list-pagination')
const { GRADES, FIELDS, CHILD_FIELDS, PARENT_FIELDS, toForm, toStudent, toParent, onFieldInput } = require('../profile/fields')

const PAGE_SIZE = 10

function childCard(student) {
  const values = toForm(student)
  const rows = FIELDS.filter(({ key }) => key !== 'name').map(({ key, label }) => ({
    key,
    label,
    value: key === 'age' && values[key] !== ''
      ? values[key] + ' 岁'
      : values[key] || (key === 'contact2' ? '选填' : '—')
  }))
  return { ...student, rows }
}

Page({
  onFieldInput,

  data: {
    organizationId: '',
    loading: true,
    error: '',
    children: [],
    childrenPage: 0,
    childrenHasMore: false,
    childrenLoading: false,
    childrenError: '',
    childFields: CHILD_FIELDS,
    parentFields: PARENT_FIELDS,
    grades: ['请选择年级', ...GRADES],
    gradeIndex: 0,
    form: {},
    editing: false,
    editingStudentId: '',
    editingStudentName: '',
    saving: false,
    formError: ''
  },

  async onShow() {
    const loadId = (this._loadId || 0) + 1
    this._loadId = loadId
    this.setData({ loading: true, error: '', childrenLoading: false })
    try {
      const { role, organization, students } = await getApp().ensureSession({ refresh: true })
      if (this._loadId !== loadId) return
      if (role === 'guest' || !organization) {
        wx.reLaunch({ url: '/pages/index/index' })
        return
      }
      if (role !== 'parent') {
        wx.switchTab({ url: '/pages/profile/index' })
        return
      }

      const keepEditor = organization.id === this.data.organizationId && this.data.editing
        && students?.some(child => child.id === this.data.editingStudentId)
      this.setData({
        loading: false,
        organizationId: organization.id,
        ...(!keepEditor ? {
          children: [], childrenPage: 0, childrenHasMore: false, childrenError: '',
          form: {}, editing: false, editingStudentId: '', editingStudentName: '', saving: false, formError: '',
        } : {})
      })
      if (!keepEditor) await this.loadChildren()
    } catch (error) {
      if (this._loadId === loadId) this.setData({ loading: false, error: error.message })
    }
  },

  onUnload() {
    this._loadId = 0
  },

  isCurrentParent(organizationId) {
    const session = getApp().globalData.session
    return Boolean(organizationId && session?.organization?.id === organizationId && session.role === 'parent')
  },

  async loadChildren(append = false) {
    const loadId = this._loadId
    const { organizationId, loading, childrenLoading, childrenHasMore, childrenPage } = this.data
    if (!loadId || loading || childrenLoading || !this.isCurrentParent(organizationId)) return
    if (append && !childrenHasMore) return
    const page = append ? childrenPage + 1 : 1
    const relevant = () => this._loadId === loadId && this.isCurrentParent(organizationId)
    this.setData({ childrenLoading: true, childrenError: '' })
    try {
      const result = await request('listLinkedStudents', { page, pageSize: PAGE_SIZE })
      if (!relevant()) return
      const items = result.items.map(childCard)
      const previous = append ? this.data.children : []
      this.setData({
        children: [...new Map(previous.concat(items).map(item => [item.id, item])).values()],
        childrenPage: result.page,
        childrenHasMore: result.hasMore,
      })
    } catch (error) {
      if (relevant()) this.setData({ childrenError: error.message })
    } finally {
      if (relevant()) this.setData({ childrenLoading: false }, () => {
        fillShortList(this, {
          edge: '#my-children-pagination', canLoad: () => relevant() && this.canAutoLoadChildren(),
          load: () => this.onReachBottom(),
        })
      })
    }
  },

  onRetryChildren() {
    return this.loadChildren(this.data.childrenPage > 0)
  },

  canAutoLoadChildren() {
    const { loading, error, childrenHasMore, childrenLoading, childrenError, editing } = this.data
    return childrenHasMore && !loading && !error && !childrenLoading && !childrenError && !editing
  },

  onReachBottom() {
    if (this.canAutoLoadChildren()) return this.loadChildren(true)
  },

  onAddChild() {
    const { organizationId, loading, error } = this.data
    if (!loading && !error && this.isCurrentParent(organizationId)) {
      wx.navigateTo({ url: '/pages/register/index?organizationId=' + encodeURIComponent(organizationId) })
    }
  },

  onEdit(event) {
    const { organizationId, loading, error, children, editing } = this.data
    if (loading || error || editing || !this.isCurrentParent(organizationId)) return
    const child = children.find(student => student.id === event.currentTarget.dataset.id)
    if (!child) return
    const form = toForm(child)
    this._initialProfile = form
    this.setData({
      form: { ...form }, gradeIndex: GRADES.indexOf(form.grade) + 1,
      editing: true, editingStudentId: child.id, editingStudentName: child.name, formError: ''
    })
  },

  onGradeChange(event) {
    if (this.data.saving) return
    const gradeIndex = Number(event.detail.value)
    if (Number.isInteger(gradeIndex) && this.data.grades[gradeIndex]) {
      this.setData({ gradeIndex, 'form.grade': GRADES[gradeIndex - 1] || '' })
    }
  },

  onCloseEdit() {
    if (this.data.saving) return
    this.setData({ editing: false, editingStudentId: '', editingStudentName: '' })
  },

  async onSave() {
    if (!this.data.editing || this.data.loading || this.data.saving) return
    const { organizationId, editingStudentId } = this.data
    const app = getApp()
    if (!this.isCurrentParent(organizationId)
      || !app.globalData.session.students?.some(child => child.id === editingStudentId)) {
      this.setData({ formError: '当前绑定已变更，请刷新页面后重试。' })
      return
    }
    const stillEditing = () => this._loadId && this.isCurrentParent(organizationId)
      && this.data.organizationId === organizationId && this.data.editingStudentId === editingStudentId
    try {
      const { form } = this.data
      const initial = this._initialProfile
      const preserveGrade = form.grade === initial.grade && !GRADES.includes(form.grade)
      const details = toStudent(form, { preserveGrade })
      const parent = toParent(form)
      const studentPatch = Object.fromEntries(
        Object.entries(details).filter(([key, value]) => String(value) !== initial[key])
      )
      this.setData({ saving: true, formError: '' })
      const { student } = await request('saveProfile', {
        studentId: editingStudentId, student: studentPatch, parent
      })
      if (!stillEditing()) return
      const children = this.data.children.map(child => child.id === editingStudentId ? childCard(student) : child)
      this.setData({ children, saving: false, editing: false, editingStudentId: '', editingStudentName: '' })
      wx.showToast({ title: '资料已保存', icon: 'success' })
      app.ensureSession({ refresh: true }).catch(() => {})
    } catch (error) {
      if (stillEditing()) this.setData({ saving: false, formError: error.message })
    }
  }
})
