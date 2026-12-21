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
const lockedMessage = '施工合同已签署，付款计划已锁定';
const revoked = error => error?.postInvalid || [401, 403, 404, 1110000000, 1110000001, 1113000004].includes(Number(error?.code));

Page({
  data: { loading: false, refreshing: false, ready: false, context: null, customerName: '', form: null, summary: null,
    editing: false, creating: false, drafting: false, draftSource: 0, quoteSource: '', dirty: false, busy: false, uncertain: false, conflict: false, error: '',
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
    this._openHistory = options.history === '1'; this._rowNo = 1;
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
    this._signatureCommand = null; this._file = null; this._afterSave = null; this._keepEvidence = false; this._picking = false;
    this._acceptedOriginal = null; this._originalPreview = null;
    this._read = null; this._historyRead = null; this._pending = null;
    this.setData({ ready: false, loading: false, refreshing: false, context: null, customerName: '', form: null, summary: null,
      editing: false, creating: false, drafting: false, draftSource: 0, quoteSource: '', dirty: false, busy: false, uncertain: false, conflict: false, error,
      showHistory: false, chooseContract: false, history: [], historyLoading: false, historyError: '', selectedVersion: null,
      signatureDate: '', signatureAsset: '', signatureName: '', signatureDirty: false, canSign: false, uploading: false, uploadFailed: false, originalPreviewError: '' });
  },
  async load(options = {}) {
    if (!this._visible || this._disposed) return;
    const currentScope = scope(), post = auth.currentApiPost();
    if (!http.token() || !currentScope || !post || String(post.postId) !== String(http.currentPostId())) return this.clear('请先登录并选择工作身份');
    if (this._invalid || !this.contractId && !this.customerId) return this.clear('合同或客户链接无效，请从业务入口重新进入');
    if (this._scope !== currentScope) { this.clear(); this._scope = currentScope; }
    if (this._picking || this.data.busy || this._signatureCommand || this.data.uploading) return;
    this._originalPreview = null;
    this.setData({ canSign: this.data.signing && signature.canWrite(post) });
    const request = this._read = { scope: currentScope, contractId: this.contractId };
    const current = () => this._visible && this._read === request && this.alive(request.scope);
    this.setData({ loading: !this.data.ready, refreshing: this.data.ready, error: '' });
    try {
      if (this.draftMode) {
        if (!['sales', 'sales-lead', 'boss'].includes(post.roleCode) || post.orgType !== 'store') return this.clear('当前岗位不能办理客户付款草案');
        const result = await api.draft(this.customerId);
        if (!current()) return;
        const context = model.draft(result, this.customerId);
        if (this.data.context && context.revision < this.data.context.revision) { this.setData({ loading: false, refreshing: false }); return; }
        const keep = !options.replace && this.data.dirty && context.canEdit;
        const form = keep ? this.data.form : clone(context.form);
        if (!keep) this._baseRevision = context.revision;
        this.setData({ ready: true, loading: false, refreshing: false, context, customerName: '', creating: false, drafting: true,
          editing: context.canEdit, form, summary: model.preview(form), dirty: keep, conflict: keep && this._baseRevision !== context.revision });
      } else if (this.contractId) {
        const result = await api.get(this.contractId);
        if (!current()) return;
        const context = model.detail(result, this.contractId, String(post.orgId));
        if (this.data.context && context.revision < this.data.context.revision) { this.setData({ loading: false, refreshing: false }); return; }
        if (this.routeCustomer && context.customerId !== this.routeCustomer) return this.clear('合同与当前客户不匹配');
        this.customerId = context.customerId;
        if (this.data.context?.status === 'SIGNED' && context.status === 'WAIT_SIGN') { this.setData({ loading: false, refreshing: false }); return; }
        this.displayContract(context, !options.replace && (this.data.dirty || this.data.signatureDirty) && context.canEdit);
      } else {
        if (!['sales', 'sales-lead', 'boss'].includes(post.roleCode) || post.orgType !== 'store') return this.clear('当前岗位不能创建合同');
        const result = await api.prepare(this.customerId);
        if (!current()) return;
        const activeRows = result.contracts.filter(row => row.contract?.status !== 'VOIDED');
        if (activeRows.length > 1) { this.setData({ chooseContract: true }); throw Error('请选择本次办理的合同'); }
        const active = activeRows[0];
        if (active) {
          if (!model.id(active.contract?.id) || model.id(active.contract.customerId) !== this.customerId) throw Error('客户合同响应不匹配');
          this.contractId = model.id(active.contract.id); return this.load({ replace: true });
        }
        const latest = result.requirements[0]; this.requirementId = latest ? model.id(latest.id) : '';
        const quote = this.quoteId ? result.quotes.find(row => model.id(row.id) === this.quoteId) : null;
        if (this.quoteId && (!quote || !model.money(quote.totalCents) || Number(quote.totalCents) <= 0
          || quote.customerId != null && model.id(quote.customerId) !== this.customerId)) {
          this.setData({ conflict: true });
          throw Error('所选报价已不可用，请返回客户页面重新选择或手动填写合同');
        }
        const keep = !options.replace && this.data.dirty;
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
            if (model.id(response.customerId) !== this.customerId || model.id(response.companyId) !== String(post.orgId))
              throw Error('签约资料与当前客户不匹配');
            customerName = String(response.customerName || customerName).trim();
            const formalQuote = response.steps?.find(step => step.code === 'QUOTATION' && step.status === 'COMPLETED');
            const amount = formalQuote?.fields?.amountCents;
            if (!quote && !savedDraft && model.money(amount) && Number(amount) > 0) quoteTotal = amount;
          }
          if (!customerName) throw Error('客户姓名读取失败，请重新加载');
        }
        const form = keep ? this.data.form : !quote && savedDraft ? { ...clone(savedDraft.form), reason: '' } : model.initial(quoteTotal);
        this.setData({ ready: true, loading: false, refreshing: false, context: null, customerName,
          creating: true, drafting: false, draftSource: keep ? this.data.draftSource : quote ? 0 : savedDraft?.revision || 0,
          quoteSource: keep ? this.data.quoteSource : quoteTotal ? (quote ? '所选报价 ¥' : '第 06 步正式报价 ¥') + model.money(quoteTotal) : '',
          editing: true, form, summary: model.preview(form), dirty: keep, conflict: false });
      }
      if ((this._openHistory || this.data.showHistory) && this.contractId) { this._openHistory = false; this.setData({ showHistory: true }); this.loadHistory(); }
      return true;
    } catch (error) {
      if (!current()) return;
      if (revoked(error)) this.clear(errorText(error));
      else this.setData({ loading: false, refreshing: false, ...(this.contractId ? { ready: false } : {}), error: errorText(error) });
    }
  },
  displayContract(context, keep) {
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
      form, summary: model.preview(form), dirty: keep && this.data.dirty,
      uncertain: !!this._pending && this.data.uncertain, conflict: keep && this._baseRevision !== context.revision });
  },
  editable() { return this._visible && this.data.ready && this.alive() && this.data.editing && (this.data.creating || this.data.context?.canEdit)
    && !this._picking && !this.data.busy && !this.data.uploading && !this.data.uncertain && !this.data.conflict; },
  setForm(form) { this.setData({ form, summary: model.preview(form), dirty: true, stageIndex: Math.min(this.data.stageIndex, Math.max(0, form.rows.length - 1)), error: '' }); },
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
    row.trigger = selected.value;
    if (row.trigger !== 'NODE_COMPLETED') row.nodeIndex = '';
    row.afterDelivery = row.trigger === 'ON_FINISH' || (['DATE', 'MANUAL'].includes(row.trigger) && row.afterDelivery === true);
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
    const form = clone(this.data.form); form.rows.push({ ...model.emptyRow('new-' + ++this._rowNo), label: '第' + (form.rows.length + 1) + '期' }); this.setForm(form); if (this.data.signing) this.setData({ stageIndex: form.rows.length - 1 });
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
    if (['signature', 'payment'].includes(panel)) {
      if (panel !== this.data.panel) this._originalPreview = null;
      this.setData({ panel, showHistory: false });
    }
  },
  openStage(e) {
    const index = Number(e.currentTarget.dataset.stage);
    if (Number.isInteger(index) && index >= 0 && index < this.data.form.rows.length) {
      this._originalPreview = null;
      this.setData({ panel: 'payment', stageIndex: index });
    }
  },
  selectStage(e) {
    const index = Number(e.detail.value);
    if (Number.isInteger(index) && index >= 0 && index < this.data.form.rows.length) this.setData({ stageIndex: index });
  },
  setSignatureDate(e) {
    const value = String(e.detail.value || '');
    if (value && this.editable() && this.data.canSign && day(value) === value)
      this.setData({ signatureDate: value, signatureDirty: true, error: '' });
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
      this.setData({ signatureAsset: result.assetId, signatureName: result.fileName, uploading: false, signatureDirty: true });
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
      if (this._file) throw Error('请先完成合同原件上传');
      const issue = model.signedPlanIssue(this.data.form, !!this.contractId && !this.data.dirty);
      if (issue) {
        this.setData({ panel: 'payment', stageIndex: issue.index || 0 });
        throw Error(issue.message);
      }
      if (!this.data.signatureDate || !this.data.signatureAsset) this.setData({ panel: 'signature' });
      const evidence = signature.payload({ signedDate: this.data.signatureDate, assetId: this.data.signatureAsset },
        { status: 'WAIT_SIGN', canWrite: signature.canWrite(auth.currentApiPost()), revision: this._baseRevision }, day(Date.now()));
      if (this.contractId && this.data.dirty && !this.data.form.reason.trim()) this.setData({ panel: 'payment' });
      const body = !this.contractId || this.data.dirty ? model.payload(this.data.form, { customerId: this.customerId,
        contractId: this.contractId, requirementId: this.requirementId, revision: this._baseRevision }) : null;
      this._signatureCommand = { scope: this._scope, planBody: body, replacing: !!this.contractId, contractId: this.contractId,
        planKey: commandKey('sign-plan'), signKey: commandKey('contract-sign'), evidence };
      return this.runSignature();
    } catch (error) { this.setData({ error: errorText(error) }); }
  },
  async runSignature() {
    const cmd = this._signatureCommand;
    if (!cmd || this.data.busy || !this._visible || !this.alive(cmd.scope)) return;
    const current = () => this._signatureCommand === cmd && this.alive(cmd.scope);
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
      const result = await api.sign(cmd.contractId, cmd.evidence, cmd.signKey);
      if (!current()) return;
      if (model.id(result?.contractId) !== cmd.contractId || !Number.isSafeInteger(result.revision) || result.revision <= cmd.evidence.revision)
        throw Error('签约结果尚未确认');
      if (result.status !== 'SIGNED' || result.signedDate !== cmd.evidence.signedDate || model.id(result.assetId) !== cmd.evidence.assetId)
        throw { code: 409, msg: '合同状态或凭证已变化，请核对当前合同' };
      this._signatureCommand = null;
      this._acceptedOriginal = null;
      this.setData({ busy: false, dirty: false, signatureDirty: false, ready: false, editing: false });
      wx.showToast({ title: '签约已登记', icon: 'none' });
      this._afterSave = 'signed';
      return this.finishReturn();
    } catch (error) {
      if (!current()) return;
      if (revoked(error)) return this.clear(errorText(error));
      const code = Number(error?.code), uncertain = !Number.isFinite(code) || code === -1 || code === 1099000000 || code >= 500 && code < 600;
      if (!uncertain) this._signatureCommand = null;
      const conflict = code === 409 || code === 1099000001;
      this.setData({ busy: false, uncertain, conflict, error: uncertain ? '签约结果待核对，请重试原请求' : errorText(error) });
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
  attachOriginalToContract(contractId) {
    if (this.contractId) return;
    const original = this._acceptedOriginal;
    if (this.isOriginalTarget(original) && original.assetId === this.data.signatureAsset)
      original.contractId = contractId;
    if (this.isOriginalTarget(this._file)) this._file.contractId = contractId;
  },
  async submit() {
    if (!this.editable()) return;
    try {
      const body = model.payload(this.data.form, { contractId: this.contractId, customerId: this.customerId,
        draft: this.draftMode, revision: this._baseRevision, requirementId: this.requirementId });
      this._pending = { scope: this._scope, contractId: this.contractId, customerId: this.customerId, draft: this.draftMode, body, key: commandKey('payment-plan') };
      return this.runPending();
    } catch (error) { this.setData({ error: errorText(error) }); }
  },
  async runPending() {
    if (this._signatureCommand) return this.runSignature();
    const command = this._pending;
    if (!command || this.data.busy || !this._visible || !this.alive(command.scope)) return;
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
        error: uncertain ? '保存结果尚未确认，请用原请求重试核对' : errorText(error) });
    }
  },
  reloadLatest() {
    if (this.data.busy || this.data.uploading || this.data.uncertain) return;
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
