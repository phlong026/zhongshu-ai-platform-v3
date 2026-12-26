const http = require('../../../api/http');
const auth = require('../../../api/auth');
const scope = require('../../../utils/api-scope');
const navigation = require('../../../utils/page-navigation');
const { commandKey } = require('../../../utils/platform-crm');
const api = require('./api');
const model = require('./model');
const signature = require('../../../utils/contract-signature');
const { day } = require('../../../utils/finance-date');
const clone = value => JSON.parse(JSON.stringify(value));
const errorText = error => String(error?.msg || error?.message || '操作未完成，请重试');
function formalAmount(response, customerId, companyId) {
  if (model.id(response?.customerId) !== customerId || model.id(response?.companyId) !== companyId)
    throw Error('签约资料与当前客户不匹配');
  const step = response.steps?.find(row => row.code === 'QUOTATION' && row.status === 'COMPLETED');
  const amount = step?.fields?.amountCents;
  return model.money(amount) && Number(amount) > 0 ? amount : null;
}
const lockedMessage = '施工合同已签署，付款计划已锁定';
const sourceChanged = '报价、付款草案或合同已有变化，请载入最新资料后核对分期。';
// 草案按客户保存，不能仅凭金额相同认定它属于某份报价。
function planSources({ contracts, quotes, draft, requirements }, quoteId, signing) {
  const activeRows = contracts.filter(row => row.contract?.status !== 'VOIDED');
  const quote = quoteId ? quotes.find(row => model.id(row.id) === quoteId) : null;
  const basis = signing && quote ? JSON.stringify([quoteId, quote.customerId, quote.companyId,
    quote.priceVersion, quote.budgetVersion, Number(quote.totalCents), draft?.customerId,
    draft?.revision, Number(draft?.totalCents), requirements[0]?.id]) : null;
  return { activeRows, quote, basis };
}
const revoked = error => error?.postInvalid || [401, 403, 404, 1110000000, 1110000001, 1113000004].includes(Number(error?.code));

Page({
  data: { loading: false, refreshing: false, ready: false, context: null, customerName: '', form: null, summary: null, planChoice: null,
    editing: false, creating: false, drafting: false, draftSource: 0, quoteSource: '', dirty: false, busy: false, uncertain: false, conflict: false, invalidField: '', error: '',
    signing: false, canSign: false, signatureDate: '', signatureAsset: '', signatureName: '', signatureDirty: false,
    uploading: false, uploadFailed: false, originalPreviewError: '', panel: 'signature', stageIndex: 0, triggers: model.TRIGGERS, today: '', showHistory: false, history: [], historyLoading: false, historyError: '', selectedVersion: null },
  onLoad(options = {}) {
    this.contractId = model.id(options.contractId); this.customerId = model.id(options.customerId);
    this.quoteId = model.id(options.quoteId);
    this.draftMode = options.draft === '1';
    this.routeCustomer = this.customerId;
    this.fromList = options.from === 'contractList';
    this.fromStep = ['CONTRACT', 'QUOTATION'].includes(options.fromStep) ? options.fromStep : '';
    this.fromHandover = model.id(options.fromHandover);
    this.setData({ signing: options.mode === 'sign' && !this.draftMode, panel: options.focus === 'paymentPlan' ? 'payment' : 'signature' });
    this._invalid = !!options.customerId && !this.customerId || !!options.contractId && !this.contractId || !!options.quoteId && !this.quoteId
      || this.quoteId && (this.draftMode || this.contractId) || this.draftMode && (!!options.contractId || !this.customerId);
    this._openHistory = options.history === '1'; this._rowNo = this.data.signing || this.draftMode ? 3 : 1;
    this.setData({ today: require('../../../utils/finance-date').day(Date.now()) });
  },
  onShow() {
    this._visible = true;
    this.setData({ today: day(Date.now()) });
    if (this._afterSave && this.alive()) return this.finishReturn();
    return this.load();
  },
  onHide() {
    this._visible = false; this._read = null; this._historyRead = null; this._originalPreview = null;
    this.setData({ historyLoading: false, ...(this.contractId && !this._picking && !this._signatureCommand && !this.data.uploading ? { ready: false } : {}) });
  },
  onUnload() {
    this._disposed = true; this.onHide(); this._pending = null; this._signatureCommand = null;
    this._file = null; this._acceptedOriginal = null; this._picking = null;
  },
  alive(savedScope = this._scope) {
    const post = auth.currentApiPost();
    return !this._disposed && !!http.token() && !!savedScope && savedScope === scope()
      && post && String(post.postId) === String(http.currentPostId());
  },
  clear(error = '') {
    this._quoteBasis = null;
    this._advance = null; this._signatureCommand = null; this._file = null; this._afterSave = null; this._keepEvidence = false; this._picking = false;
    this._acceptedOriginal = null; this._originalPreview = null;
    this._read = null; this._historyRead = null; this._pending = null;
    this.setData({ ready: false, loading: false, refreshing: false, context: null, customerName: '', form: null, summary: null, planChoice: null,
      editing: false, creating: false, drafting: false, draftSource: 0, quoteSource: '', dirty: false, busy: false, uncertain: false, conflict: false, invalidField: '', error,
      showHistory: false, chooseContract: false, history: [], historyLoading: false, historyError: '', selectedVersion: null,
      signatureDate: '', signatureAsset: '', signatureName: '', signatureDirty: false, canSign: false, uploading: false, uploadFailed: false, originalPreviewError: '' });
  },
  async load(options = {}) {
    if (!this._visible || this._disposed) return;
    const currentScope = scope(), post = auth.currentApiPost();
    if (!http.token() || !currentScope || !post || String(post.postId) !== String(http.currentPostId())) return this.clear('请先登录并选择工作身份');
    if (this._invalid || !this.contractId && !this.customerId) return this.clear('合同或客户链接无效，请从业务入口重新进入');
    if (this._scope !== currentScope) { this.clear(); this._scope = currentScope; }
    if (this._picking || this.data.busy || this._signatureCommand || this.data.uploading
      || this._quoteBasis && this._pending && this.data.uncertain) return;
    this._originalPreview = null;
    this.setData({ canSign: this.data.signing && signature.canWrite(post) });
    const request = this._read = { scope: currentScope, contractId: this.contractId };
    const current = () => this._visible && this._read === request && this.alive(request.scope);
    this.setData({ loading: !this.data.ready, refreshing: this.data.ready, planChoice: null, error: '', invalidField: '' });
    try {
      if (this.draftMode) {
        if (!['sales', 'sales-lead', 'boss'].includes(post.roleCode) || post.orgType !== 'store') return this.clear('当前岗位不能办理客户付款草案');
        const result = await api.draft(this.customerId);
        if (!current()) return;
        const context = model.draft(result, this.customerId);
        if (this.data.context && context.revision < this.data.context.revision) { this.setData({ loading: false, refreshing: false }); return; }
        const keep = !options.replace && this.data.dirty && context.canEdit;
        const form = keep ? this.data.form : clone(context.form);
        let quoteSource = keep ? this.data.quoteSource : '', customerName = this.data.customerName;
        if (!context.revision && !keep) {
          let response;
          try { response = await api.workflow(this.customerId); }
          catch (error) {
            if (revoked(error)) throw error;
            if (!current()) return;
            wx.showToast({ title: '正式报价读取失败，可手动填写', icon: 'none' });
          }
          if (!current()) return;
          if (response) {
            const amount = formalAmount(response, this.customerId, String(post.orgId));
            customerName = String(response.customerName || '');
            if (amount) {
              form.total = model.money(amount);
              quoteSource = '第 06 步正式报价 ¥' + form.total;
            }
          }
        }
        if (!keep) this._baseRevision = context.revision;
        this.setData({ ready: true, loading: false, refreshing: false, context, customerName, quoteSource, creating: false, drafting: true,
          editing: context.canEdit, form, summary: model.preview(form), dirty: keep, conflict: keep && this._baseRevision !== context.revision });
      } else if (this.contractId) {
        const result = await api.get(this.contractId);
        if (!current()) return;
        const context = model.detail(result, this.contractId, String(post.orgId));
        if (this.data.context && context.revision < this.data.context.revision) { this.setData({ loading: false, refreshing: false }); return; }
        if (this.routeCustomer && context.customerId !== this.routeCustomer) return this.clear('合同与当前客户不匹配');
        this.customerId = context.customerId;
        if (this.data.context?.status === 'SIGNED' && context.status === 'WAIT_SIGN') { this.setData({ loading: false, refreshing: false }); return; }
        const advance = this._advance;
        if (advance && context.customerId !== advance.customerId) return this.clear('合同与当前客户不匹配');
        this._advance = null;
        if (advance && context.canEdit && (context.revision !== advance.revision || !model.samePlan(this.data.form, context.form))) {
          this.displayContract(context, true);
          this.setData({ conflict: true, error: '保存后的付款计划与填写内容不一致，请核对最新合同。' }, this.scrollToNotice);
          return;
        }
        this.displayContract(context, !advance && !options.replace && (this.data.dirty || this.data.signatureDirty) && context.canEdit);
        if (advance && context.canEdit) this.openSignature();
      } else {
        if (!['sales', 'sales-lead', 'boss'].includes(post.roleCode) || post.orgType !== 'store') return this.clear('当前岗位不能创建合同');
        const result = await api.prepare(this.customerId);
        if (!current()) return;
        const { activeRows, quote, basis } = planSources(result, this.quoteId, this.data.signing);
        if (this.data.ready && this._quoteBasis && !options.replace && (activeRows.length || basis !== this._quoteBasis))
          return this.sourceConflict(activeRows);
        if (activeRows.length > 1) { this.setData({ chooseContract: true }); throw Error('请选择本次办理的合同'); }
        const active = activeRows[0];
        if (active) {
          if (!model.id(active.contract?.id) || model.id(active.contract.customerId) !== this.customerId) throw Error('客户合同响应不匹配');
          this.contractId = model.id(active.contract.id);
          this._baseRevision = null;
          return this.load(options);
        }
        const latest = result.requirements[0]; this.requirementId = latest ? model.id(latest.id) : '';
        if (this.quoteId && (!quote || !model.money(quote.totalCents) || Number(quote.totalCents) <= 0
          || (this.data.signing || quote.customerId != null) && model.id(quote.customerId) !== this.customerId
          || quote.companyId != null && model.id(quote.companyId) !== String(post.orgId))) {
          this.setData({ conflict: true });
          throw Error('所选报价已不可用，请返回客户页面重新选择或手动填写合同');
        }
        const keep = !options.replace && (this.data.dirty || !!basis && this.data.ready && basis === this._quoteBasis);
        const savedDraft = result.draft?.revision > 0 ? model.draft(result.draft, this.customerId) : null;
        let customerName = String(quote?.customerName || result.quotes
          .find(row => model.id(row.customerId) === this.customerId && row.customerName)?.customerName || this.data.customerName || '').trim();
        let quoteTotal = quote?.totalCents ?? null;
        if (this.data.signing && (!customerName || !quote && !savedDraft && !keep)) {
          let response;
          try {
            response = await api.workflow(this.customerId);
          } catch (error) {
            if (revoked(error)) throw error;
            if (!current()) return;
            if (!customerName) throw Error('客户姓名读取失败，请重新加载');
            wx.showToast({title:'正式报价读取失败，可手动填写',icon:'none'});
          }
          if (!current()) return;
          if (response) {
            const amount = formalAmount(response, this.customerId, String(post.orgId));
            customerName = String(response.customerName || customerName).trim();
            if (!quote && !savedDraft) quoteTotal = amount;
          }
          if (!customerName) throw Error('客户姓名读取失败，请重新加载');
        }
        const planChoice = !keep && basis && savedDraft ? { id: this.quoteId, version: quote.priceVersion || '',
          totalCents: quoteTotal, revision: savedDraft.revision, sameTotal: Number(quoteTotal) === Number(result.draft.totalCents) } : null;
        const form = keep ? this.data.form : savedDraft && (!quote || planChoice)
          ? { ...savedDraft.form, reason: '' } : model.initial(quoteTotal, this.data.signing);
        this._quoteBasis = basis;
        this.setData({ ready: !planChoice, planChoice, chooseContract: false, loading: false, refreshing: false, context: null, customerName,
          panel: this.data.signing && !this.data.ready && !this.data.signatureDirty ? 'payment' : this.data.panel,
          creating: true, drafting: false, draftSource: keep ? this.data.draftSource : quote ? 0 : savedDraft?.revision || 0,
          quoteSource: keep ? this.data.quoteSource : quoteTotal ? (quote ? '所选报价 ¥' : '第 06 步正式报价 ¥') + model.money(quoteTotal) : '',
          editing: !planChoice, form, summary: model.preview(form), dirty: keep && this.data.dirty, conflict: false });
      }
      if ((this._openHistory || this.data.showHistory) && this.contractId) { this._openHistory = false; this.setData({ showHistory: true }); this.loadHistory(); }
      return true;
    } catch (error) {
      if (!current()) return;
      if (revoked(error)) this.clear(errorText(error));
      else this.setData({ loading: false, refreshing: false, ...(this.contractId ? { ready: false } : {}), error: errorText(error) });
    }
  },
  sourceConflict(activeRows) {
    this._pending = null; this._signatureCommand = null;
    this.setData({ refreshing: false, uncertain: false, conflict: true, chooseContract: activeRows.length > 1,
      error: activeRows.length > 1 ? '请选择本次办理的合同' : sourceChanged }, this.scrollToNotice);
  },
  async verifyQuote() {
    const request = this._read = { scope: this._scope };
    const current = () => this._visible && this._read === request && this.alive(request.scope);
    this.setData({ busy: true });
    try {
      const result = await api.prepare(this.customerId);
      if (!current()) return;
      const { activeRows, basis } = planSources(result, this.quoteId, true);
      if (activeRows.length || basis !== this._quoteBasis) return this.sourceConflict(activeRows);
      return true;
    } catch (error) {
      if (!current()) return;
      if (revoked(error)) return this.clear(errorText(error));
      this.setData({ error: errorText(error) }, this.scrollToNotice);
    } finally {
      if (this.alive(request.scope)) this.setData({ busy: false });
    }
  },
  choosePlan(event) {
    const choice = this.data.planChoice, plan = event.currentTarget.dataset.plan;
    if (!choice || !this._visible || !this.alive() || !['draft', 'standard'].includes(plan)) return;
    const useDraft = plan === 'draft';
    if (useDraft && !choice.sameTotal) return;
    const form = useDraft ? this.data.form : model.initial(choice.totalCents, true);
    this.setData({ planChoice: null, ready: true, editing: true, draftSource: useDraft ? choice.revision : 0,
      form, summary: model.preview(form), stageIndex: 0, panel: 'payment' }, this.scrollToNotice);
  },
  displayContract(context, keep) {
    this._quoteBasis = null;
    if (!context.canEdit) this._pending = null;
    const form = keep ? this.data.form : clone(context.form);
    const keepEvidence = keep || this._keepEvidence && context.status === 'WAIT_SIGN';
    this._keepEvidence = false;
    if (!keepEvidence) { this._file = null; this._acceptedOriginal = null; }
    if (!keep) this._baseRevision = context.revision;
    this.setData({ ready: true, loading: false, refreshing: false, context, customerName: context.customerName, creating: false,
      editing: this.data.signing ? this.data.canSign && context.canEdit : keep && this.data.editing,
      signatureDate: keepEvidence ? this.data.signatureDate : context.form.signedDate,
      signatureAsset: keepEvidence ? this.data.signatureAsset : context.assetId,
      signatureName: keepEvidence ? this.data.signatureName : context.assetId ? '已签合同原件' : '',
      signatureDirty: keepEvidence && this.data.signatureDirty, uploadFailed: keepEvidence && this.data.uploadFailed, originalPreviewError: '',
      stageIndex: Math.min(this.data.stageIndex, Math.max(0, form.rows.length - 1)),
      form, summary: model.preview(form), dirty: keep && this.data.dirty, invalidField: '',
      uncertain: !!this._pending && this.data.uncertain, conflict: keep && this._baseRevision !== context.revision });
  },
  editable() { return this._visible && this.data.ready && this.alive() && this.data.editing && (this.data.creating || this.data.context?.canEdit)
    && !(this._quoteBasis && this.data.refreshing) && !this._picking && !this.data.busy && !this.data.uploading && !this.data.uncertain && !this.data.conflict; },
  setForm(form) { this.setData({ form, summary: model.preview(form), dirty: true, invalidField: '', stageIndex: Math.min(this.data.stageIndex, Math.max(0, form.rows.length - 1)), error: '' }); },
  startEdit() {
    if (!this._visible || !this.data.ready || !this.alive() || !this.data.context?.canEdit || this.data.busy || this.data.uncertain) return;
    this._baseRevision = this.data.context.revision;
    const form = clone(this.data.context.form);
    this.setData({ editing: true, showHistory: false, dirty: false, conflict: false, form, summary: model.preview(form), error: '' });
  },
  input(event) {
    if (!this.editable()) return;
    const key = event.currentTarget.dataset.key, value = String(event.detail.value ?? '');
    const form = clone(this.data.form), rowKey = event.currentTarget.dataset.row;
    if (rowKey) {
      const row = form.rows.find(r => r.key === rowKey);
      if (!row || !['label', 'amount', 'ratio', 'dueDate', 'nodeIndex'].includes(key)) return;
      row[key] = value;
    } else if (['total', 'signedDate', 'reason'].includes(key)) form[key] = value;
    else return;
    this.setForm(form);
  },
  clearDate(event) { this.input({ currentTarget: event.currentTarget, detail: { value: '' } }); },
  chooseMode(event) {
    if (!this.editable()) return;
    const mode = event.currentTarget.dataset.mode;
    if (!['AMOUNT', 'RATIO'].includes(mode) || this.data.form.mode === mode) return;
    const form = clone(this.data.form);
    if (mode === 'AMOUNT' && this.data.summary.valid) form.rows.forEach((row, i) => row.amount = this.data.summary.rows[i].amountText);
    form.mode = mode; this.setForm(form);
  },
  trigger(event) {
    if (!this.editable()) return;
    const selected = this.data.summary.rows.find(r => r.key === event.currentTarget.dataset.row)?.triggerChoices[Number(event.detail.value)], form = clone(this.data.form);
    const row = form.rows.find(r => r.key === event.currentTarget.dataset.row);
    if (!row || !selected) return;
    if (row.trigger !== selected.value || row.trigger === 'ON_FINISH' && row.afterDelivery !== (selected.afterDelivery !== false)) {
      row.label = selected.label;
      row.dueDate = '';
    }
    row.trigger = selected.value;
    if (row.trigger !== 'NODE_COMPLETED') row.nodeIndex = '';
    row.afterDelivery = row.trigger === 'ON_FINISH' ? selected.afterDelivery !== false : ['DATE', 'MANUAL'].includes(row.trigger) && row.afterDelivery === true;
    this.setForm(form);
  },
  toggleAfterDelivery(event) {
    if (!this.editable()) return;
    const form = clone(this.data.form);
    const row = form.rows.find(r => r.key === event.currentTarget.dataset.row);
    if (!row || !['DATE', 'MANUAL'].includes(row.trigger)) return;
    row.afterDelivery = event.detail.value === true;
    this.setForm(form);
  },
  addRow() {
    if (!this.editable() || this.data.form.rows.length >= 20) return;
    const form = clone(this.data.form), next = this.data.summary.next;
    const standard = this.data.signing || this.draftMode;
    if (!next && standard) return;
    const row = model.emptyRow('new-' + ++this._rowNo, next?.value);
    const rank = trigger => model.TRIGGERS.findIndex(item => item.value === trigger);
    const before = standard ? form.rows.findIndex(item => rank(item.trigger) > rank(row.trigger)) : -1;
    const index = before === -1 ? form.rows.length : before;
    form.rows.splice(index, 0, row);
    this.setForm(form);
    if (standard) this.focusField('value-' + index, '请填写' + row.label + (form.mode === 'RATIO' ? '比例，并调整其他期至合计100%' : '金额，并核对各期合计'));
  },
  removeRow(event) {
    if (!this.editable()) return;
    const key = event.currentTarget.dataset.row;
    if (!this.data.summary.rows.find(r => r.key === key)?.removable) return;
    const form = clone(this.data.form); form.rows = form.rows.filter(r => r.key !== key); this.setForm(form);
  },
  moveRow(event) {
    if (!this.editable()) return;
    const form = clone(this.data.form), index = form.rows.findIndex(r => r.key === event.currentTarget.dataset.row);
    const direction = Number(event.currentTarget.dataset.direction), target = index + direction;
    if (![-1, 1].includes(direction) || index < 0 || target < 0 || target >= form.rows.length) return;
    [form.rows[index], form.rows[target]] = [form.rows[target], form.rows[index]]; this.setForm(form);
  },
  switchPanel(e) {
    const panel = e.currentTarget.dataset.panel;
    if (panel === 'signature' && this.data.panel === 'payment' && this.editable()) {
      const issue = model.signedPlanIssue(this.data.form, !!this.contractId && !this.data.dirty);
      if (issue) return this.focusField(issue.field, issue.message);
    }
    if (['signature', 'payment'].includes(panel)) {
      if (panel !== this.data.panel) this._originalPreview = null;
      this.setData({ panel, showHistory: false });
    }
  },
  openStage(e) {
    const index = Number(e.currentTarget.dataset.stage);
    if (Number.isInteger(index) && index >= 0 && index < this.data.form.rows.length) {
      this._originalPreview = null;
      this.focusField('value-' + index);
    }
  },
  selectStage(e) {
    const index = Number(e.detail.value);
    if (Number.isInteger(index) && index >= 0 && index < this.data.form.rows.length) this.focusField('value-' + index);
  },
  scrollToNotice() { wx.pageScrollTo?.({ scrollTop: 0, duration: 180 }); },
  focusField(field, message = '') {
    const panel = ['signedDate', 'asset'].includes(field) ? 'signature' : 'payment';
    const index = Number(field.split('-')[1]);
    this.setData({ panel, showHistory: false, ...(Number.isInteger(index) ? { stageIndex: index } : {}),
      invalidField: message ? field : '', invalidRow: Number.isInteger(index) ? index : -1, error: message }, () => {
      wx.pageScrollTo?.({ selector: '#plan-' + field, offsetTop: -108, duration: 180 });
    });
  },
  openSignature() {
    this.setData({ panel: 'signature', invalidField: '', error: '', showHistory: false },
      this.scrollToNotice);
  },
  nextStep() {
    if (!this.editable() || !this.data.signing || !this.data.canSign) return;
    const original = !!this.contractId && !this.data.dirty;
    const issue = model.signedPlanIssue(this.data.form, original);
    if (issue) return this.focusField(issue.field, issue.message);
    if (original) return this.openSignature();
    return this.submit(true);
  },
  setSignatureDate(e) {
    const value = String(e.detail.value || '');
    if (value && this.editable() && this.data.canSign && day(value) === value)
      this.setData({ signatureDate: value, signatureDirty: true, invalidField: '', error: '' });
  },
  originalTarget() {
    return { scope: this._scope, customerId: this.customerId, contractId: this.contractId };
  },
  isOriginalTarget(target) {
    return !!target && this.alive(target.scope) && target.customerId === this.customerId && target.contractId === this.contractId;
  },
  chooseOriginal(e) {
    if (!this.editable() || !this.data.canSign || this.data.refreshing) return;
    const selection = this._picking = this.originalTarget();
    this._originalPreview = null;
    const selected = res => {
      if (this._picking !== selection) return;
      this._picking = null;
      const file = res.tempFiles?.[0];
      if (file && this.isOriginalTarget(selection) && !this.data.busy) {
        this._acceptedOriginal = null;
        this._file = { ...selection, file };
        this.setData({ signatureAsset: '', signatureName: '', signatureDirty: true, originalPreviewError: '' });
        return this.uploadOriginal();
      }
    };
    const fail = e => {
      if (this._picking !== selection) return;
      this._picking = null;
      if (this.isOriginalTarget(selection) && !/cancel/i.test(e?.errMsg || '')) this.setData({ error: '未能选取合同原件，请重试' });
    };
    if (e.currentTarget.dataset.source === 'photo') wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['album','camera'], success: selected, fail });
    else wx.chooseMessageFile({ count: 1, type: 'file', extension: ['pdf','jpg','jpeg','png'], success: selected, fail });
  },
  async uploadOriginal() {
    let pending = this._file;
    if (!this.isOriginalTarget(pending) || this.data.uploading || this.data.busy || this.data.uncertain || this.data.conflict) return;
    if (pending.restartRequired) pending = this._file = { ...this.originalTarget(), file: pending.file, bytes: pending.bytes, mimeType: pending.mimeType };
    const current = () => this._file === pending && this.isOriginalTarget(pending);
    this._read = null;
    this.setData({ uploading: true, uploadFailed: false, error: '' });
    try {
      const result = await require('../../../utils/contract-upload').run(pending, current);
      if (!current()) return;
      this._file = null;
      this._acceptedOriginal = { ...this.originalTarget(), assetId: result.assetId,
        path: pending.file.path || pending.file.tempFilePath, mimeType: result.mimeType };
      this.setData({ signatureAsset: result.assetId, signatureName: result.fileName, uploading: false, signatureDirty: true, invalidField: '', error: '' });
    } catch (error) {
      if (!current()) return;
      if (revoked(error)) return this.clear(errorText(error));
      this.setData({ uploading: false, uploadFailed: !pending.rejected, error: errorText(error) });
    }
  },
  async previewOriginal() {
    const canPreview = () => this.editable() && this.data.signing && this.data.canSign && this.data.panel === 'signature'
      && !this.data.showHistory && !this.data.refreshing && !this._file;
    const assetId = model.id(this.data.signatureAsset);
    if (!assetId || !canPreview()) return;
    const request = this._originalPreview = this.originalTarget();
    const alive = () => this._originalPreview === request && this.isOriginalTarget(request)
      && canPreview() && this.data.signatureAsset === assetId;
    const fail = message => { if (alive()) this.setData({ originalPreviewError: message }); };
    this.setData({ originalPreviewError: '' });
    try {
      const local = this._acceptedOriginal;
      let path, mimeType;
      if (local?.assetId === assetId && this.isOriginalTarget(local)) {
        path = local.path; mimeType = local.mimeType;
        await new Promise((resolve, reject) => wx.getFileSystemManager().access({ path, success: resolve, fail: reject }))
          .catch(() => { throw Error('本机原件已无法读取，请重新选择合同文件'); });
      } else if (request.contractId && this.data.context?.contractId === request.contractId
          && this.data.context.customerId === request.customerId && this.data.context.assetId === assetId) {
        const ticket = await api.downloadEvidence(request.contractId, assetId);
        if (!alive()) return;
        const file = await require('../../../utils/b-asset-download').downloadTicketFile({ http, downloadUrl: ticket.downloadUrl, alive, label: '合同文件' });
        path = file.tempFilePath; mimeType = file.contentType;
      } else {
        return fail('本机原件已无法读取，请重新选择合同文件');
      }
      if (!alive()) return;
      const openFailure = () => fail('合同原件无法打开，请重新选择或重试预览');
      if (/^image\//i.test(mimeType || '')) return wx.previewImage({ urls: [path], fail: openFailure });
      return wx.openDocument({ filePath: path, fileType: 'pdf', showMenu: true, fail: openFailure });
    } catch (error) {
      if (!alive()) return;
      if (revoked(error)) return this.clear(errorText(error));
      fail(Number(error?.code) === 1099000002 ? '原件凭据已失效，请重新选择合同文件' : errorText(error));
    }
  },
  chooseContract() {
    if (this.alive() && this.customerId) navigation.open('/pages/workflow/index?view=contract&id=' + encodeURIComponent(this.customerId));
  },
  openEvidence() {
    if (!this.alive() || !this.contractId || this.data.context?.status !== 'SIGNED') return;
    navigation.open('/pages/contract-documents/index?contractId=' + encodeURIComponent(this.contractId)
      + (this.fromHandover === this.customerId ? '&fromHandover=' + encodeURIComponent(this.customerId) : ''));
  },
  openHandover() {
    if (this._visible && this.alive() && this.customerId && this.data.context?.status === 'SIGNED')
      return require('../../../utils/customer-journey-return').returnToHandover(this.customerId);
  },
  finishReturn() {
    if (!this._visible || !this.alive() || !this._afterSave) return;
    const action = this._afterSave;
    this._afterSave = null;
    if (action === 'signed' || !this.fromStep && !this.fromList && this.fromHandover === this.customerId) {
      return require('../../../utils/customer-journey-return').returnToHandover(this.customerId);
    }
    if (action !== 'draft' || !this.fromStep && !this.fromList) return;
    const route = this.fromStep ? 'pages/customer-flow/index' : 'pages/workflow/index';
    const id = encodeURIComponent(this.customerId);
    const fallback = '/' + route + (this.fromStep ? '?customerId=' + id + '&step=' + this.fromStep : '?view=contract&id=' + id);
    const pages = getCurrentPages(), previous = pages[pages.length - 2], options = previous?.options || {};
    const source = this.fromStep ? String(previous?.customerId || options.customerId || '') === this.customerId
      && (previous?.selectedCode || options.step) === this.fromStep
      : String(previous?.id || options.id || '') === this.customerId && (previous?.data?.view || options.view) === 'contract';
    if (previous?.route === route && source) return navigation.back({ skipLocal: true, fallback });
    return navigation.open(fallback, { replace: true });
  },
  async submitSignature() {
    if (!this.editable() || !this.data.signing || !this.data.canSign || this._signatureCommand) return;
    try {
      const original = !!this.contractId && !this.data.dirty;
      const issue = model.signedPlanIssue(this.data.form, original);
      if (issue) return this.focusField(issue.field, issue.message);
      const body = original ? null : model.payload(this.data.form, { customerId: this.customerId,
        contractId: this.contractId, requirementId: this.requirementId, revision: this._baseRevision });
      const evidence = signature.payload({ signedDate: this.data.signatureDate, assetId: this.data.signatureAsset },
        { status: 'WAIT_SIGN', canWrite: signature.canWrite(auth.currentApiPost()), revision: this._baseRevision }, day(Date.now()));
      if (this._file) return this.focusField('asset', '请先完成合同原件上传');
      this._signatureCommand = { scope: this._scope, planBody: body, replacing: !!this.contractId, contractId: this.contractId,
        planVersion: !this.contractId ? 1 : this.data.context.planVersion + (body ? 1 : 0),
        planKey: commandKey('sign-plan'), signKey: commandKey('contract-sign'), evidence };
      return this.runSignature();
    } catch (error) {
      if (error.field) return this.focusField(error.field, errorText(error));
      this.setData({ error: errorText(error) });
    }
  },
  async runSignature() {
    const cmd = this._signatureCommand;
    if (!cmd || this.data.busy || !this._visible || !this.alive(cmd.scope)) return;
    const current = () => this._signatureCommand === cmd && this.alive(cmd.scope);
    if (this._quoteBasis && !cmd.contractId && !await this.verifyQuote()) {
      if (current() && !this.data.uncertain) this._signatureCommand = null;
      return;
    }
    this._read = null; this._originalPreview = null;
    this.setData({ busy: true, uncertain: false, error: '' });
    try {
      if (cmd.planBody) {
        const result = cmd.replacing ? await api.save(cmd.contractId, cmd.planBody, cmd.planKey) : await api.create(cmd.planBody, cmd.planKey);
        if (!current()) return;
        const id = model.id(result?.contract?.id || result?.contractId);
        if (!id || cmd.replacing && id !== cmd.contractId) throw Error('合同保存结果尚未确认');
        let latestRevision = result.contract?.revision ?? result.revision;
        let status = result.contract?.status || result.status;
        if (latestRevision == null) {
          const receipt = await api.get(id);
          if (!current()) return;
          const detail = model.detail(receipt, id, String(auth.currentApiPost().orgId));
          if (detail.customerId !== this.customerId) return this.clear('合同与当前客户不匹配');
          latestRevision = detail.revision;
          status = detail.status;
        }
        const expected = cmd.replacing ? cmd.planBody.revision + 1 : 1;
        const revision = result.confirmedRevision ?? expected;
        this.attachOriginalToContract(id);
        this.contractId = cmd.contractId = id;
        if (revision !== expected || latestRevision !== revision || status !== 'WAIT_SIGN')
          throw { code: 409, msg: '合同已更新，请重新核对金额与付款分期后签约' };
        cmd.evidence.revision = revision;
        cmd.planBody = null;
        cmd.planPersisted = true;
        this._baseRevision = revision;
      }
      cmd.sent = true;
      const result = await api.sign(cmd.contractId, cmd.evidence, cmd.signKey);
      if (!current()) return;
      if (model.id(result?.contractId) !== cmd.contractId || !Number.isSafeInteger(result.revision))
        throw Error('签约结果尚未确认');
      if (result.status !== 'SIGNED' || result.revision !== cmd.evidence.revision + 1
          || day(result.signedDate) !== cmd.evidence.signedDate || model.id(result.assetId) !== cmd.evidence.assetId)
        throw { code: 409, msg: '签约回执与提交内容不一致，请核对当前合同。' };
      return this.finishSignature();
    } catch (error) {
      if (!current()) return;
      if (revoked(error)) return this.clear(errorText(error));
      let code = Number(error?.code);
      let uncertain = !Number.isFinite(code) || code === -1 || code === 1099000000 || code >= 500 && code < 600;
      if (cmd.sent && (uncertain || code === 409 || code === 1099000001)) {
        // 签约可能已经落库。先只读核对相同合同，不用新版本或新幂等键重签。
        try {
          const receipt = await api.get(cmd.contractId);
          if (!current()) return;
          const detail = model.detail(receipt, cmd.contractId, String(auth.currentApiPost().orgId));
          if (detail.customerId !== this.customerId) return this.clear('合同与当前客户不匹配');
          const matches = detail.planVersion === cmd.planVersion && model.samePlan(this.data.form, detail.form);
          if (matches && detail.status === 'SIGNED' && detail.revision === cmd.evidence.revision + 1
              && detail.form.signedDate === cmd.evidence.signedDate && detail.assetId === cmd.evidence.assetId)
            return this.finishSignature();
          if (!matches || detail.status !== 'WAIT_SIGN' || detail.revision !== cmd.evidence.revision || !detail.canEdit) {
            uncertain = false;
            code = 409;
            error = Error(detail.status === 'SIGNED' ? '合同已签约，签约资料或付款约定与本次提交不一致，请核对。' : '合同或付款约定已有更新，请核对后继续。');
          }
        } catch (readError) {
          if (!current()) return;
          if (revoked(readError)) return this.clear(errorText(readError));
        }
      }
      if (!uncertain) this._signatureCommand = null;
      const conflict = code === 409 || code === 1099000001;
      this.setData({ busy: false, uncertain, conflict, invalidField: '', error: uncertain ? '签约结果待核对，请重试原请求' : errorText(error) }, this.scrollToNotice);
      if (!uncertain && code === 1099000002) {
        this._acceptedOriginal = null;
        this.setData({ signatureAsset: '', signatureName: '', signatureDirty: true, panel: 'signature' });
      }
      if (!uncertain && !conflict && cmd.planPersisted) {
        this._keepEvidence = true;
        await this.load({ replace: true });
        if (this.alive(cmd.scope) && this.data.ready) this.setData({ error: errorText(error) });
      }
    }
  },
  finishSignature() {
    this._signatureCommand = null;
    this._acceptedOriginal = null;
    this.setData({ busy: false, dirty: false, signatureDirty: false, ready: false, editing: false });
    wx.showToast({ title: '签约已登记', icon: 'none' });
    this._afterSave = 'signed';
    return this.finishReturn();
  },
  attachOriginalToContract(contractId) {
    if (this.contractId) return;
    const original = this._acceptedOriginal;
    if (this.isOriginalTarget(original) && original.assetId === this.data.signatureAsset)
      original.contractId = contractId;
    if (this.isOriginalTarget(this._file)) this._file.contractId = contractId;
  },
  async submit(advance) {
    if (!this.editable()) return;
    const issue = this.data.summary.firstIssue;
    if (issue) return this.focusField(issue.field, issue.message);
    try {
      const body = model.payload(this.data.form, { contractId: this.contractId, customerId: this.customerId,
        draft: this.draftMode, revision: this._baseRevision, requirementId: this.requirementId });
      this._pending = { scope: this._scope, contractId: this.contractId, customerId: this.customerId, draft: this.draftMode, advance: advance === true, body, key: commandKey('payment-plan') };
      return this.runPending();
    } catch (error) {
      if (error.field) return this.focusField(error.field, errorText(error));
      this.setData({ error: errorText(error) });
    }
  },
  async runPending() {
    if (this._signatureCommand) return this.runSignature();
    const command = this._pending;
    if (!command || this.data.busy || !this._visible || !this.alive(command.scope)) return;
    if (this._quoteBasis && !command.contractId && !await this.verifyQuote()) {
      if (this._pending === command && !this.data.uncertain) this._pending = null;
      return;
    }
    if (command.contractId && this.data.uncertain) {
      if (this.data.refreshing || !await this.load() || this._pending !== command || !this._visible
          || !this.alive(command.scope) || !this.data.context?.canEdit) return;
    }
    this._read = null; this._historyRead = null; this._originalPreview = null;
    this.setData({ busy: true, uncertain: false, error: '', refreshing: false, historyLoading: false });
    try {
      const result = command.draft ? await api.saveDraft(command.customerId, command.body, command.key) : command.contractId ? await api.save(command.contractId, command.body, command.key) : await api.create(command.body, command.key);
      if (!this.alive(command.scope) || this._pending !== command) return;
      if (command.draft) {
        const context = model.draft(result, command.customerId);
        if (context.revision <= command.body.revision) throw Error('草案保存结果尚未确认，请重试核对');
        this._pending = null; this._baseRevision = context.revision;
        this.setData({ busy: false, uncertain: false, dirty: false, conflict: false, context, form: context.form, summary: model.preview(context.form) });
        wx.showToast({ title: '付款草案已保存', icon: 'none' });
        if (this.fromList || this.fromStep || this.fromHandover === this.customerId) { this._afterSave = 'draft'; return this.finishReturn(); }
        return;
      }
      const contractId = model.id(result?.contract?.id || result?.contractId);
      if (!contractId || command.contractId && contractId !== command.contractId) throw Error('保存响应未确认，请重试核对');
      this.attachOriginalToContract(contractId);
      this.contractId = contractId; this._pending = null; this._keepEvidence = this.data.signing;
      if (command.advance) {
        this._advance = { customerId: command.customerId, revision: command.contractId ? command.body.revision + 1 : 1 };
        this.setData({ busy: false, uncertain: false, ready: false, creating: false, showHistory: false });
        return this.load({ replace: true });
      }
      this.setData({ busy: false, uncertain: false, dirty: false, editing: false, creating: false, form: null, summary: null,
        context: null, ready: false, conflict: false, showHistory: false });
      wx.showToast({ title: command.contractId ? '付款计划已保存' : '待签合同已创建', icon: 'none' });
      return this.load({ replace: true });
    } catch (error) {
      if (!this.alive(command.scope) || this._pending !== command) return;
      if (revoked(error)) return this.clear(errorText(error));
      const code = Number(error?.code), uncertain = !Number.isFinite(code) || code === -1 || code >= 500 && code < 600;
      if (!uncertain) this._pending = null;
      if (command.contractId && code === 409 && errorText(error) === lockedMessage && this.data.context) {
        this.setData({ busy: false });
        this.displayContract({ ...this.data.context, status: 'SIGNED', statusLabel: '已签订', canEdit: false }, false);
        return this.load({ replace: true });
      }
      this.setData({ busy: false, uncertain, conflict: code === 409 || code === 1099000001,
        invalidField: '', error: uncertain ? '保存结果尚未确认，请用原请求重试核对' : errorText(error) }, this.scrollToNotice);
    }
  },
  reloadLatest() {
    if (!this.data.conflict || this.data.busy || this.data.uploading || this.data.uncertain) return;
    const refresh = () => {
      this._keepEvidence = this.data.signing && this.data.signatureDirty;
      return this.load({ replace: true });
    };
    if (!this.data.dirty && !this.data.signatureDirty) return refresh();
    const savedScope = this._scope;
    wx.showModal({ title: '载入最新付款计划', content: '未保存的调整将被最新版本替换。', success: r => {
      if (r.confirm && this.alive(savedScope)) refresh();
    } });
  },
  toggleHistory() {
    if (!this.contractId || !this.alive() || this.data.busy) return;
    this._originalPreview = null;
    this.setData({ showHistory: !this.data.showHistory, selectedVersion: null });
    if (this.data.showHistory) return this.loadHistory();
  },
  async loadHistory() {
    if (!this.contractId || !this.alive()) return;
    const request = this._historyRead = { scope: this._scope };
    this.setData({ historyLoading: true, historyError: '', history: [], selectedVersion: null });
    try {
      const result = await api.versions(this.contractId);
      if (this._historyRead !== request || !this.alive(request.scope)) return;
      this.setData({ history: model.versions(result), historyLoading: false });
    } catch (error) {
      if (this._historyRead !== request || !this.alive(request.scope)) return;
      if (revoked(error)) return this.clear(errorText(error));
      this.setData({ historyLoading: false, historyError: errorText(error) });
    }
  },
  viewVersion(event) {
    if (!this.alive()) return;
    this.setData({ selectedVersion: this.data.history.find(v => String(v.version) === String(event.currentTarget.dataset.version)) || null });
  },
  closeVersion() { this.setData({ selectedVersion: null }); },
  noop() {},
  chooseIdentity() { navigation.open('/pages/account/index?view=' + (http.token() ? 'identity' : 'login')); },
  navigationBack() {
    if (this.data.selectedVersion) return this.closeVersion();
    if (this.data.busy || this.data.uploading || this.data.uncertain) return wx.showToast({ title: this.data.uncertain ? '请先核对保存结果' : '请等待保存完成', icon: 'none' });
    const post = auth.currentApiPost();
    const fallback = ['finance', 'finance-lead'].includes(post?.roleCode) ? '/pages/admin/finance-desk/index'
      : '/pages/workflow/index?view=contract&id=' + encodeURIComponent(this.customerId || '');
    const back = () => navigation.back({ skipLocal: true, fallback });
    if (!this.data.dirty && !this.data.signatureDirty) return back();
    wx.showModal({ title: '有未保存的调整', content: '离开将丢弃当前付款计划的修改。', confirmText: '离开', success: r => { if (r.confirm) back(); } });
  }
});
