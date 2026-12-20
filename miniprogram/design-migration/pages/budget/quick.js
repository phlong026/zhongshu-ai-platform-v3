const navigation = require('../../utils/navigation');
const getDesignApp = require('../../utils/context').getApp;
'use strict';
const { protectedPage } = require('../../utils/access');
const { scope: navigationScope } = require('../../../utils/page-navigation');
const api = require('../../utils/api');
const assertFreeBudget = require('../../utils/budget-free');
const drafts = require('../../utils/budget-draft');
const budgetRegions = require('../../utils/budget-regions');
const selection = require('../../utils/budget-selection');
const view = require('../../utils/budget-view');
const QUANTITIES = [
  ['DOOR_HOUSEHOLDS', '入户门', '户'], ['WINDOW_AREA', '窗面积', '㎡'], ['WALL_PAINT_AREA', '外墙漆核定面积', '㎡'],
  ['CULTURE_STONE_LENGTH', '文化石长度', '米'], ['LIGHTING_WASHER_LENGTH', '洗墙灯长度', '米'], ['LIGHTING_STRIP_LENGTH', '灯带长度', '米'],
  ['LIGHTING_WALL_LAMP_COUNT', '壁灯数量', '个'], ['WATERPROOF_AREA', '天沟露台防水', '㎡'], ['INSULATED_WATERPROOF_AREA', '平顶保温防水', '㎡']
];
const key = prefix => prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 12);
function clearRouteInputs(page) {
  page._sourceScope = null; page._sourceCustomer = ''; page._caseEntry = null; page._requestedId = null;
  page._openBlankDraft = false;
}
protectedPage({
  data: { draft: null, draftRows: [], draftNames: [], draftIndex: 0, draftCursor: null, loading: false, draftListError: '', draftListEmpty: false, busy: false, error: '', notice: '', storageError: '',
    values: {}, overrides: {}, regions: [], regionNames: [], regionName: '请选择', regionAvailable: false, regionsLoading: false, regionsError: '', floorNames: Array.from({ length: 20 }, (_, i) => (i + 1) + '层'),
    quantityRows: [], configCells: [], catalogReady: false, catalogLoading: false, catalogError: '', dirty: false, localConflict: false,
    projects: [], projectNames: [], projectCursor: null, projectsLoaded: false, showImport: false, regionIndex: 0, floorIndex: 0 },
  onLoad(options = {}) {
    this._sourceCustomer = drafts.id(options.customerId) || '';
    this._sourceScope = navigationScope();
    this._caseEntry = null;
    if (options.fromCase === '1') {
      const state = getDesignApp().globalData;
      const entry = state.budgetCaseEntry;
      state.budgetCaseEntry = null;
      if (entry?.sourceScope === this._sourceScope) this._caseEntry = entry;
    }
    this._openBlankDraft = options.fromCase !== '1' || !!this._caseEntry;
    this._requestedId = options.draftId == null ? null : drafts.id(options.draftId);
    if (options.draftId != null && !this._requestedId) { this.setData({ error: '草稿编号无效' }); return; }
    this.load();
  },
  onShow() {
    if (this._scope && (this._scope !== drafts.sessionScope() || this._identity !== navigationScope())) this.load();
    else if (this.data.draft && !this.data.busy) this.loadCatalog();
  },
  onUnload() { this._seq = (this._seq || 0) + 1; this._scope = null; this._identity = null; clearRouteInputs(this); },
  current(seq) {
    if (seq !== this._seq) return false;
    if (this._scope && this._scope === drafts.sessionScope() && this._identity === navigationScope()) return true;
    this._seq++;
    clearRouteInputs(this);
    this.resetContext();
    this.setData({ loading: false, busy: false, error: '登录状态已更新，请重新进入' });
    return false;
  },
  cacheKey(id) { return 'zs_ind_budget_v1:' + this._scope + ':' + id; },
  resetContext() {
    this._conflictingLocal = null; this._catalog = []; this._catalogRegion = null;
    this.setData({ draft: null, draftRows: [], draftNames: [], draftIndex: 0, draftCursor: null, values: {}, overrides: {}, quantityRows: [], configCells: [],
      projects: [], projectNames: [], projectCursor: null, projectsLoaded: false, showImport: false,
      loading: false, draftListError: '', draftListEmpty: false, regions: [], regionNames: [], regionName: '请选择', regionAvailable: false, regionsLoading: false, regionsError: '',
      dirty: false, localConflict: false, storageError: '', notice: '', catalogReady: false, catalogLoading: false, catalogError: '' });
  },
  canReplaceDraft() {
    if (!this.data.draft || !this.data.dirty || this.persist()) return true;
    this.setData({ error: '修改尚未保存，暂时不能切换或新建草稿。请先点击保存草稿，成功后再继续。' });
    return false;
  },
  async load() {
    const scope = drafts.sessionScope(), identity = scope ? navigationScope() : null;
    // Navigation includes role and login generation. Keep the established
    // per-account draft cache key, separate from this visit's route intent.
    if (!identity || this._sourceScope !== identity) clearRouteInputs(this);
    if (this._scope && this._scope === scope && this._identity === identity && (this.data.busy || !this.canReplaceDraft())) return;
    const seq = this._seq = (this._seq || 0) + 1;
    this._scope = scope; this._identity = identity; this.resetContext();
    this.setData({ busy: false, error: '' });
    if (!this._scope) { this.current(seq); return; }
    await Promise.all([this.loadDraftList(), this.loadRegions()]);
  },
  async loadDraftList() {
    const seq = this._seq;
    if (!this.current(seq) || this.data.loading || this.data.busy) return;
    this.setData({ loading: true, draftListError: '', draftListEmpty: false });
    let rows;
    try {
      rows = await api.getBudgetDrafts();
      if (!this.current(seq)) return;
      if (!Array.isArray(rows) || rows.some(row => typeof row?.draftId !== 'string' || !drafts.id(row.draftId))) {
        throw Error('预算草稿列表格式异常，请重试');
      }
    } catch (e) {
      if (!this.current(seq)) return;
      this.setData({ loading: false, draftListError: view.errorText(e) });
      // A known draft is recoverable even if its list is unavailable. A
      // failed list is never evidence that there are no drafts.
      if (!this.data.draft && this._requestedId && !this._caseEntry) await this.openDraft(this._requestedId);
      return;
    }
    this.setData({ loading: false, draftListEmpty: rows.length === 0 });
    this.applyRows(rows, rows.length === 20 ? rows.at(-1).draftId : null);
    if (this.data.draft) return; // Retry the list without replacing an open draft.
    if (this._caseEntry) await this.newDraft();
    else if (this._requestedId) await this.openDraft(this._requestedId);
    else if (this._sourceCustomer && this._openBlankDraft) await this.newDraft();
    else if (rows.length) await this.openDraft(rows[0].draftId);
    // A customer-scoped entry must never inherit an unrelated first draft.
    // It creates a blank server draft and binds the customer only when the
    // resulting budget is generated. Explicit draftId still wins above.
    // A different identity can choose to create, but must not inherit an
    // implicit write from another user's in-flight page entry.
    else if (this._openBlankDraft && this._sourceScope === this._identity) await this.newDraft();
  },
  async loadRegions() {
    const seq = this._seq;
    if (!this.current(seq) || this.data.regionsLoading || this.data.busy) return;
    // Drop catalog responses that were sent under the previous region list.
    this._catalogRequest = (this._catalogRequest || 0) + 1;
    this.setData({ regionsLoading: true, catalogReady: false, catalogLoading: false });
    this.render();
    let result;
    try { result = await budgetRegions(api); }
    catch (e) { result = { regions: [], regionsError: view.errorText(e) }; }
    if (!this.current(seq)) return;
    const regions = result.regions.filter(row => typeof row?.code === 'string' && row.code
      && typeof row.name === 'string' && row.name);
    const regionsError = [result.regionsError, regions.length !== result.regions.length && '地区配置不完整，请重试']
      .filter(Boolean).join('；');
    this.setData({ regions, regionNames: regions.map(r => r.name), regionsLoading: false, regionsError });
    this.render();
    return this.loadCatalog();
  },
  verifiedRegion(code) {
    return !!code && !this.data.regionsLoading && this.data.regions.some(r => r.code === code);
  },
  applyRows(rows, cursor = this.data.draftCursor) {
    const current = this.data.draft;
    const choices = new Map(rows.map(row => [row.draftId, row]));
    if (current) choices.set(current.draftId, current);
    const draftRows = Array.from(choices.values());
    this.setData({ draftRows, draftNames: draftRows.map(d => d.name + ' · ' + d.draftId.slice(-6)),
      draftIndex: Math.max(0, draftRows.findIndex(row => row.draftId === current?.draftId)), draftCursor: cursor });
  },
  async moreDrafts() {
    if (!this.current(this._seq) || this.data.busy || this.data.localConflict || !this.data.draftCursor) return;
    const seq = this._seq; this.setData({ busy: true, error: '' });
    try { const rows = await api.getBudgetDrafts(this.data.draftCursor); if (this.current(seq)) { this.applyRows(this.data.draftRows.concat(rows), rows.length === 20 ? rows.at(-1).draftId : null); } }
    catch (e) { if (this.current(seq)) this.setData({ error: view.errorText(e) }); }
    finally { if (this.current(seq)) this.setData({ busy: false }); }
  },
  async newDraft() {
    if (!this.current(this._seq) || this.data.busy || !this.canReplaceDraft()) return;
    const seq = this._seq; this.setData({ busy: true, error: '' });
    try {
      const pendingKey = this.cacheKey('create');
      const requestKey = wx.getStorageSync(pendingKey) || key('draft'); wx.setStorageSync(pendingKey, requestKey);
      const response = await api.createBudgetDraft(requestKey);
      if (!this.current(seq)) return;
      this.acceptDraft(response, false); wx.removeStorageSync(pendingKey);
      if (this._caseEntry) {
        const entry=this._caseEntry;this._caseEntry=null;
        const values={...entry.values};
        if (values.regionCode && !this.data.regionsLoading && !this.data.regionsError
            && !this.verifiedRegion(values.regionCode)) delete values.regionCode;
        const draft={...this.data.draft,state:{...this.data.draft.state,inputOverrides:{...this.data.draft.state.inputOverrides,...values},optionIds:[]}};
        this.setData({draft,dirty:true,notice:'已带入户型参数：'+entry.title+'，请核对建造地区及工程量。'});this.render();this.persist();this.loadCatalog();
      }
      this.applyRows([response, ...this.data.draftRows.filter(d => d.draftId !== response.draftId)]);
    } catch (e) { if (this.current(seq)) this.setData({ error: view.errorText(e) }); }
    finally { if (this.current(seq)) this.setData({ busy: false }); }
  },
  async openDraft(id) {
    if (!this.current(this._seq) || this.data.busy || !this.canReplaceDraft()) return;
    const seq = this._seq; this.setData({ busy: true, error: '' });
    try { const response = await api.getBudgetDraft(id); if (this.current(seq)) { if (response.draftId !== id) throw Error('草稿响应不匹配'); this.acceptDraft(response, true); } }
    catch (e) { if (this.current(seq)) this.setData({ error: view.errorText(e) }); }
    finally { if (this.current(seq)) this.setData({ busy: false }); }
  },
  switchDraft(event) { const row = this.data.draftRows[Number(event.detail.value)]; if (row) return this.openDraft(row.draftId); },
  acceptDraft(response, restoreLocal) {
    if (!drafts.id(response && response.draftId) || !Number.isInteger(response.version) || !response.state || !Array.isArray(response.state.optionIds)) throw Error('草稿数据不完整');
    let draft = JSON.parse(JSON.stringify(response)), dirty = false, notice = '';
    this._conflictingLocal = null;
    if (restoreLocal) {
      const saved = wx.getStorageSync(this.cacheKey(draft.draftId));
      if (saved && saved.version === draft.version && saved.state && Array.isArray(saved.state.optionIds)) { draft.state = saved.state; dirty = !!saved.dirty; }
      else if (saved && saved.dirty) { this._conflictingLocal = saved; notice = '账号草稿已有更新，本机未保存内容仍保留；请选择如何继续。'; }
    }
    this._catalog = []; this._catalogRegion = null;
    this.setData({ draft, dirty, notice, localConflict: !!this._conflictingLocal, storageError: '', catalogReady: false, catalogError: '', error: '' });
    this.applyRows(this.data.draftRows);
    this.render(); this.loadCatalog();
  },
  render() {
    const d = this.data.draft; if (!d) return;
    const overrides = d.state.inputOverrides || {};
    const values = drafts.values({ imported: d.importedValues || {}, importedSources: d.sources || {}, overrides });
    const region = this.data.regions.find(r => r.code === values.regionCode);
    const quantities = overrides.quantities || {};
    const configCells = [];
    (this._catalog || []).forEach(item => selection.groupChoices(item, { selections: d.state.optionIds }).forEach(group => {
      configCells.push({ key: item.itemId + '|' + group.name, itemId: item.itemId, group: group.name,
        label: group.label === '配置选项' ? item.name
          : item.code === 'DOORS_WINDOWS' && group.name === 'DOOR' ? '入户门'
          : item.code === 'DOORS_WINDOWS' && group.name === 'WINDOW' ? '窗户'
          : ['LIGHTING', 'WATERPROOF_LIGHTNING'].includes(item.code) ? group.label
          : item.name === group.label ? item.name : [item.name, group.label].filter(Boolean).join(' · '),
        range: ['暂不选择'].concat(group.options.map(option => option.displayLabel)),
        optionIds: group.options.map(option => option.optionId),
        index: Math.max(0, group.options.findIndex(option => option.selected) + 1) });
    }));
    const pendingRegions = this.data.regionsLoading || this.data.regionsError;
    this.setData({ values, overrides, regionAvailable: !!region && !this.data.regionsLoading, regionName: region ? region.name
      : values.regionCode ? (pendingRegions ? '原地区待核' : '原地区已不可选')
      : this.data.regions.length ? '请选择' : pendingRegions ? '地区待核' : '暂无可选地区',
      regionIndex: Math.max(0, this.data.regions.findIndex(r => r.code === values.regionCode)),
      floorIndex: Math.max(0, Number(values.floorCount || 1) - 1),
      quantityRows: QUANTITIES.map(([code, label, unit]) => ({ code, label, unit, value: quantities[code] || '' })),
      configCells });
  },
  resolveLocal(event) {
    if (!this.current(this._seq) || this.data.busy || !this._conflictingLocal || !this.data.draft) return;
    const local = this._conflictingLocal;
    this._conflictingLocal = null;
    if (event.currentTarget.dataset.choice === 'local') {
      this.setData({ draft: { ...this.data.draft, state: local.state }, dirty: true, localConflict: false, notice: '已恢复本机修改，请核对后保存为账号草稿的新版本' });
    } else this.setData({ localConflict: false, notice: '继续使用账号最新内容' });
    this.render(); this.persist(); this.loadCatalog();
  },
  persist() {
    if (this._conflictingLocal) return false; // Do not overwrite the only copy of unsaved edits.
    try { const d = this.data.draft; wx.setStorageSync(this.cacheKey(d.draftId), { version: d.version, state: d.state, dirty: this.data.dirty }); this.setData({ storageError: '' }); return true; }
    catch (e) { this.setData({ storageError: '本机暂存失败，请先保存草稿；未发起收费测算' }); return false; }
  },
  edit(event) {
    if (!this.current(this._seq) || this.data.busy || this.data.localConflict || !this.data.draft) return;
    const field = event.currentTarget.dataset.field;
    if (!['footprintArea', 'roofArea', 'faceWidth', 'depth', 'buildingArea'].includes(field)) return;
    this.setOverride(field, event.detail.value || null);
  },
  setOverride(field, value) {
    const d = this.data.draft;
    const state = { ...d.state, inputOverrides: { ...d.state.inputOverrides, [field]: value } };
    if (field === 'regionCode') { state.optionIds = []; this._catalog = []; this.setData({ notice: '地区已改变，请重新选择预算配置', catalogReady: false }); }
    this.setData({ draft: { ...d, state }, dirty: true }); this.render(); this.persist();
    if (field === 'regionCode') this.loadCatalog();
  },
  region(event) {
    if (!this.current(this._seq) || this.data.busy || this.data.localConflict || !this.data.draft || this.data.regionsLoading) return;
    const region = this.data.regions[Number(event.detail.value)];
    if (region) this.setOverride('regionCode', region.code);
  },
  floor(event) { if (this.current(this._seq) && !this.data.busy && !this.data.localConflict && this.data.draft) this.setOverride('floorCount', Number(event.detail.value) + 1); },
  quantity(event) {
    if (!this.current(this._seq) || this.data.busy || this.data.localConflict || !this.data.draft) return;
    const code = event.currentTarget.dataset.code; if (!QUANTITIES.some(row => row[0] === code)) return;
    this.setOverride('quantities', { ...(this.data.draft.state.inputOverrides.quantities || {}), [code]: event.detail.value || null });
  },
  async loadCatalog() {
    if (!this.current(this._seq) || !this.data.draft) return;
    const region = this.data.values.regionCode;
    const request = this._catalogRequest = (this._catalogRequest || 0) + 1, seq = this._seq, id = this.data.draft.draftId;
    this.setData({ catalogReady: false, catalogLoading: false, catalogError: '' });
    if (!this.verifiedRegion(region)) return;
    this.setData({ catalogLoading: true });
    try {
      const raw = await api.getBudgetOptions(region);
      if (!this.current(seq) || request !== this._catalogRequest || !this.data.draft || id !== this.data.draft.draftId || region !== this.data.values.regionCode) return;
      this._catalog = selection.catalog(raw); this._catalogRegion = region;
      const before = this.data.draft.state.optionIds;
      const selected = selection.reconcile({ selections: before }, this._catalog).selections;
      this.setData({ draft: { ...this.data.draft, state: { ...this.data.draft.state, optionIds: selected } }, catalogLoading: false, catalogReady: true,
        dirty: this.data.dirty || selected.length !== before.length, ...(selected.length !== before.length ? { notice: '失效选项已移除，请核对后保存' } : {}) });
      this.render(); this.persist();
    } catch (e) { if (this.current(seq) && request === this._catalogRequest) this.setData({ catalogLoading: false, catalogError: view.errorText(e) }); }
  },
  choose(event) {
    if (!this.current(this._seq) || this.data.busy || this.data.localConflict || !this.data.catalogReady) return;
    const cell = (this.data.configCells || []).find(c => c.key === event.currentTarget.dataset.key);
    const d = this.data.draft;
    if (!cell || !d) return;
    const idx = Number(event.detail.value);
    const value = idx > 0 ? (cell.optionIds[idx - 1] || null) : null;
    const next = selection.choose({ selections: d.state.optionIds }, this._catalog, cell.itemId, cell.group, value);
    this.setData({ draft: { ...d, state: { ...d.state, optionIds: next.selections } }, dirty: true }); this.render(); this.persist();
  },
  renameDraft(event) {
    if (!this.current(this._seq) || this.data.busy || !this.data.draft) return;
    const name = String(event.detail.value || '').trim();
    const d = this.data.draft;
    if (!name || name === d.name) return;
    const seq = this._seq, id = d.draftId;
    this.setData({ busy: true, error: '' });
    api.renameBudgetDraft(id, name).then(updated => {
      if (!this.current(seq) || !this.data.draft || this.data.draft.draftId !== id) return;
      // 改名响应携带服务端存量 state，可能落后于本地未保存编辑；只合并名称，绝不整体替换草稿。
      if (!updated || updated.draftId !== id || updated.name !== name) throw Error('改名响应不匹配');
      this.setData({ draft: { ...this.data.draft, name: updated.name }, busy: false });
      this.applyRows(this.data.draftRows);
    }).catch(e => { if (this.current(seq)) this.setData({ busy: false, error: view.errorText(e) }); });
  },
  async saveCurrent() {
    const d = this.data.draft, seq = this._seq;
    if (!this.data.dirty) return d;
    const saved = await api.saveBudgetDraft(d.draftId, d.version, d.state);
    if (!this.current(seq)) throw { cancelled: true };
    if (saved.draftId !== d.draftId) throw Error('保存草稿响应不匹配');
    this.setData({ draft: saved, dirty: false }); this.render(); this.persist(); return saved;
  },
  async save() {
    if (!this.current(this._seq) || this.data.busy || this.data.localConflict || !this.data.draft) return;
    const seq = this._seq; this.setData({ busy: true, error: '' });
    try { await this.saveCurrent(); if (this.current(seq)) wx.showToast({ title: '草稿已保存', icon: 'success' }); }
    catch (e) { if (this.current(seq)) this.setData({ error: view.errorText(e) }); }
    finally { if (this.current(seq)) this.setData({ busy: false }); }
  },
  toggleImport() {
    if (!this.current(this._seq) || this.data.busy || this.data.localConflict) return;
    this.setData({ showImport: !this.data.showImport });
    if (this.data.showImport && !this.data.projectsLoaded) return this.loadProjects();
  },
  openPrices() {
    if (!this.current(this._seq) || this.data.busy || !this.verifiedRegion(this.data.values.regionCode)) return;
    wx.navigateTo({ url: '/design-migration/pages/budget/prices?regionCode=' + encodeURIComponent(this.data.values.regionCode) });
  },
  async loadProjects() {
    if (!this.current(this._seq) || this.data.busy || (this.data.projectsLoaded && !this.data.projectCursor)) return;
    const seq = this._seq; this.setData({ busy: true, error: '' });
    try { const page = await api.listProjects(this.data.projectsLoaded ? this.data.projectCursor : null, 20);
      if (this.current(seq)) { const projects = this.data.projects.concat(page.list); this.setData({ projects, projectNames: projects.map(p => p.name || '项目 ' + p.projectId), projectCursor: page.nextCursor, projectsLoaded: true }); }
    } catch (e) { if (this.current(seq)) this.setData({ error: view.errorText(e) }); }
    finally { if (this.current(seq)) this.setData({ busy: false }); }
  },
  importProject(event) {
    const project = this.data.projects[Number(event.detail.value)];
    if (!project || !this.current(this._seq) || this.data.busy || this.data.localConflict || !this.data.draft) return;
    const seq = this._seq, d = this.data.draft;
    this.setData({ busy: true, error: '' });
    wx.showModal({ title: '导入项目参数副本', content: '将替换本草稿的基础参数和配置。原项目、已生成预算及历史金额不受影响。',
      success: async result => {
        try { if (!this.current(seq) || !result.confirm) return;
          const imported = await api.importBudgetDraft(d.draftId, d.version, project.projectId, null);
          if (this.current(seq)) { if (imported.draftId !== d.draftId) throw Error('导入草稿响应不匹配'); this.acceptDraft(imported, false); this.persist(); }
        } catch (e) { if (this.current(seq)) this.setData({ error: view.errorText(e) }); }
        finally { if (this.current(seq)) this.setData({ busy: false }); }
      }, fail: () => { if (this.current(seq)) this.setData({ busy: false, error: '确认窗口未打开，草稿未替换' }); } });
  },
  history() { if (this.current(this._seq) && !this.data.busy) wx.navigateTo({ url: '/design-migration/pages/budget/history?independent=1' }); },
  async generate() {
    if (!this.current(this._seq) || this.data.busy || this.data.localConflict || !this.data.draft || !this.data.catalogReady
        || this._catalogRegion !== this.data.values.regionCode || !this.verifiedRegion(this.data.values.regionCode)) return;
    const seq = this._seq; let attemptKey; this.setData({ busy: true, error: '' });
    try {
      await assertFreeBudget(api); if (!this.current(seq)) return;
      const d = await this.saveCurrent(); if (!this.current(seq)) return;
      attemptKey = this.cacheKey(d.draftId + ':attempt');
      let attempt = wx.getStorageSync(attemptKey);
      if (!attempt || attempt.version !== d.version) {
        attempt = { version: d.version, key: key('ind-budget'), body: { expectedVersion: d.version } };
        wx.setStorageSync(attemptKey, attempt); // Keep the same body and key if the receipt is lost.
      }
      const response = await api.createIndependentBudget(d.draftId, attempt.body, attempt.key);
      if (!this.current(seq)) return;
      if (!response || !drafts.id(response.budgetId) || response.draftId !== d.draftId || response.projectId !== null) throw Error('预算响应不匹配，请重试读取同一笔测算');
      const customer = this._sourceScope === this._identity ? this._sourceCustomer : '';
      require('../../utils/customer-context').bind('budget', response.budgetId, customer);
      wx.navigateTo({ url: '/design-migration/pages/budget/result?budgetId=' + response.budgetId + require('../../utils/customer-context').suffix(customer),
        success: () => { if (this.current(seq)) wx.removeStorageSync(attemptKey); },
        fail: () => { if (this.current(seq)) this.setData({ error: '预算已生成，页面未打开；重试将读取同一预算' }); } });
    } catch (e) { if (this.current(seq) && !e.cancelled) {
      if (e.code === 'DESIGN_PRICE_CHANGED' && attemptKey) { wx.removeStorageSync(attemptKey); this.setData({ error: '原测算未被接受，请重新测算' }); }
      else this.setData({ error: view.errorText(e) });
    } }
    finally { if (this.current(seq)) this.setData({ busy: false }); }
  }
});
