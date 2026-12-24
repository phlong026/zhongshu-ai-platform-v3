const http = require('../../api/http');
const auth = require('../../api/auth');
const apiScope = require('../../utils/api-scope');
const navigation = require('../../utils/page-navigation');
const api = require('./api');
const documents = require('../../utils/business-document');
const model = require('./model');
const visitEntry = require('./visit-entry');
const commandKey = require('../../utils/platform-crm').commandKey;
const statusSheet = require('./status-sheet');
const today = () => require('../../utils/finance-date').day(Date.now());
const scope = () => http.token() ? JSON.stringify([apiScope(), auth.currentApiPost()?.brandId || '']) : '';
const clone = value => JSON.parse(JSON.stringify(value));
let customerFlowLoads = 0;
const SLOT_PICKER_FAILURES = {
  camera: ['拍照失败，请重试', '无法使用相机，请检查微信的相机权限后重试'],
  album: ['从相册选图片失败，请重试', '无法读取相册，请检查微信的相册权限后重试'],
  wechat: ['从微信选文件失败，请重试', '无法从微信选文件，请授权后重试']
};
function slotPickerError(source, error) {
  const message = String(error?.errMsg || '');
  if (/cancel/i.test(message)) return '';
  const [failed, denied] = SLOT_PICKER_FAILURES[source];
  return /auth(?:orize)?[ _-]*(?:deny|denied)|permission|privacy|access denied/i.test(message) ? denied : failed;
}
function quoteSourceChanged(previous, next) {
  if (previous.fields.quoteId || next.fields.quoteId) {
    return previous.fields.quoteId !== next.fields.quoteId || !!previous.fields.quoteFileAssetId && previous.fields.quoteFileAssetId !== next.fields.quoteFileAssetId;
  }
  const quotationChanged = ['versionLabel', 'amountCents', 'scope'].some(key => previous.fields[key] !== next.fields[key]);
  const oldFile = previous.fields.quoteFileAssetId, newFile = next.fields.quoteFileAssetId;
  if (oldFile || newFile) {
    const oldOriginal=oldFile || (previous.attachments.length===1 ? previous.attachments[0].assetId : '');
    return quotationChanged || !!(oldFile || previous.attachments.length) && oldOriginal !== newFile;
  }
  if (previous.quoteFileSlotUsed || next.quoteFileSlotUsed || next.clearQuoteFile) return quotationChanged;
  return quotationChanged
    || (previous.attachments.length > 0 && (previous.attachments.length !== next.attachments.length
      || previous.attachments.some((file, i) => file.assetId !== next.attachments[i].assetId)));
}
const accessRevoked = error => error.postInvalid || [401, 403, 404, 1110000000, 1110000001].includes(Number(error.code));
function pickerIndexes(code, form, quoteOptions = []) {
  const at = (options, value) => model.choiceState(options, value).index;
  const result = form.fields.result;
  const quote = quoteOptions.findIndex(option => option.id === form.fields.quoteId);
  return { note: at(model.choices(code,'note'),form.note), scope: at(model.QUOTE_CHOICES.scope,form.fields.scope),
    result: at(model.QUOTE_CHOICES.result,result), linkedResult: at(model.QUOTE_CHOICES.result.slice(0,-1),result), quote: Math.max(0,quote) };
}
function expandedFields(fields, noteChoices, note) {
  const expanded = Object.fromEntries(fields.filter(row => row.choiceCustom).map(row => [row.key,true]));
  if (model.choiceState(noteChoices,note).custom) expanded.note=true;
  return expanded;
}

Page({
  ...visitEntry.actions,
  ...require('./quote-originals').actions,
  ...statusSheet.actions,
  data: { missingTarget:'', noteChoices:[], completionIssues:[], quoteDialog:'', linkedQuoteResults:model.QUOTE_CHOICES.result.slice(0,-1), quoteChoices:model.QUOTE_CHOICES, fullValue:'', workflow: null, step: null, form: null, fields: [], facts: [], invitation: null, handoverCard: null, handoverLoading: false, handoverError: '', loading: false, refreshing: false,
    fileHint: model.UPLOAD_HINT, uploadName: '', correcting: false, correctionReason: '', correctionLoading: false, legacySkipped: false, journeyOpen: false, showHistory: false, records: [], historyLoading: false, historyError: '', historyMore: false, activeRecord: null,
    quoteOptions: [], quotesLoading: false, quotesError: '', pickerIndexes: {note:0,scope:0,result:0,linkedResult:0,quote:0}, expanded: {}, skipMode: false, skipReason: '', skipReasonIndex:0,
    skipReasons: ['客户暂不需要带看', '客户已自行参观', '暂无法安排', '其他'], statusSheet: null, lostReasons: statusSheet.LOST_REASONS, todayStr: '' },
  onLoad(options = {}) {
    customerFlowLoads += 1;
    this.customerId = model.id(options.customerId); this.selectedCode = model.definition(options.step)?.code || '';
    if (this.customerId && ['HOUSE_SELECTION','MEASUREMENT','QUOTATION'].includes(this.selectedCode)) {
      const target = options.fromHandover === this.customerId ? 'handover'
        : options.fromCustomer === this.customerId ? 'customer' : '';
      if (target) this._returnEntry = {target, code:this.selectedCode, scope:scope()};
      if (this.selectedCode === 'QUOTATION' && ['designFile','quoteFile'].includes(options.fileSlot)) {
        this.setData({fileTarget:'flow-field-' + options.fileSlot});
      }
    }
    this._keyboardListener = event => this.setData({keyboardVisible:event.height > 0});
    wx.onKeyboardHeightChange?.(this._keyboardListener);
    // 小程序内路由开始时废弃选件，原生选择器临时隐藏页面时可继续等待结果。
    if (typeof wx.onBeforeAppRoute === 'function' && typeof wx.offBeforeAppRoute === 'function') {
      this._slotPickerRoute = () => { this._slotPicker = null; };
      wx.onBeforeAppRoute(this._slotPickerRoute);
    }
    // 从客户工作区的“暂缓 / 标记流失 / 恢复”进入：流程读回来后自动打开对应弹层。
    this.__entryStatus = ['lost', 'paused', 'resume'].includes(options.status) ? options.status : ''; this._drafts = {}; this._localFiles = {}; },
  onShow() {
    this._visible = true;
    const picker = this._slotPicker;
    const request = this.load();
    if (!picker?.waitForReturn) return request;
    if (this.slotPickerMoved(picker)) { this._slotPicker = null; return request; }
    const resume = picker.resume = {};
    return request.then(fresh => {
      if (this._slotPicker !== picker || picker.resume !== resume || !this._visible) return;
      if (!fresh) {
        this._slotPicker = null;
        if (!this.data.error) this.setData({ error: '未能核对当前步骤，请刷新后重新选择文件' });
        return;
      }
      picker.waitForReturn = false;
      return this.finishSlotPicker(picker);
    });
  },
  onHide() {
    this._visible = false;
    const picker = this._slotPicker;
    if (picker) {
      picker.waitForReturn = true;
      picker.resume = null;
      if (!this._slotPickerRoute) {
        picker.confirmOnReturn = true;
        // 等页面栈更新后再看去向，客户跟进实例的加载代次另行覆盖快速往返。
        Promise.resolve().then(() => {
          if (this._slotPicker === picker && this.slotPickerMoved(picker)) this._slotPicker = null;
        });
      }
    }
    this._previewRequest = null; this._correctionRead = null; this._handoverRequest = null;
    this._request = null; this._historyRequest = null; this._quoteRequest = null;
  },
  onUnload() {
    wx.offKeyboardHeightChange?.(this._keyboardListener);
    if (this._slotPickerRoute) wx.offBeforeAppRoute?.(this._slotPickerRoute);
    this.__statusCommand = null; this._disposed = true; this._slotPicker = null;
    this.onHide(); this._drafts = {}; this._pendingFile = null; this._localFiles = {};
  },
  clear(error = '') {
    this._measurementAddressCleared = false;
    this._correctionRead = null; this._visitEntry = null; this._handoverRequest = null; this._initialHandoverLanding = false;
    this.__statusCommand = null;
    this._request = null; this._historyRequest = null; this._quoteRequest = null; this._previewRequest = null; this._slotPicker = null; this._pending = null; this._pendingFile = null; this._drafts = {}; this._localFiles = {};
    this.setData({ quoteDialog:'',designSources:[],quoteMaterials:null, fullValue:'', workflow: null, step: null, form: null, fields: [], facts: [], invitation: null, handoverCard: null, handoverLoading: false, handoverError: '', loading: false, refreshing: false,
      visitSites: [], visitTimes: [], visitFeedback: [], visitSiteMore: false, visitSiteLoading: false, visitSiteError: '',
      busy: false, dirty: false, conflict: false, uncertain: false, uploading: false, uploadFailed: false, uploadRetryable: true, uploadRestartAllowed: false, uploadName: '',
      correcting: false, correctionReason: '', correctionLoading: false, legacySkipped: false, journeyOpen: false, showHistory: false, records: [], historyLoading: false, historyError: '', historyMore: false, activeRecord: null,
      quoteOptions: [], quotesLoading: false, quotesError: '', expanded: {}, skipMode: false, skipReason: '', skipReasonIndex:0, skipOther: '', statusSheet: null, error });
  },
  validPost() {
    const post = auth.currentApiPost();
    return !!(http.token() && post && http.currentPostId() && String(post.postId) === String(http.currentPostId()));
  },
  alive(savedScope = this._scope) { return !this._disposed && !!savedScope && savedScope === scope() && this.validPost(); },
  current(request) { return this._visible && this._request === request && this.alive(request.scope); },
  async load(options = {}) {
    if (!this._visible || this._disposed) return;
    const currentScope = scope();
    if (!this.validPost()) { this._scope = ''; this.clear(http.token() ? '请先选择有效工作身份' : '请先登录后查看客户'); return; }
    if (!this.customerId) { this.clear('客户链接无效，请返回客户列表'); return; }
    if (this._scope !== currentScope) { this.clear(); this._scope = currentScope; }
    if (this.data.busy) return;
    const request = this._request = { scope: currentScope };
    this.setData({ loading: !this.data.workflow, refreshing: !!this.data.workflow, error: '' });
    try {
      const result = await api.get(this.customerId);
      if (!this.current(request)) return;
      if (this.data.workflow && result.revision < this.data.workflow.revision) { this.setData({ loading: false, refreshing: false }); return; }
      const showHistory = this.data.showHistory;
      this.applyWorkflow(result, { replace: options.replace === true });
      if (this.__entryStatus) { const kind = this.__entryStatus; this.__entryStatus = ''; this.openStatus({ currentTarget: { dataset: { kind } } }); }
      if (showHistory) { this.setData({ showHistory: true }); this.loadHistory(true); }
      return true;
    } catch (error) {
      if (!this.current(request)) return;
      if (accessRevoked(error)) this.clear(model.errorText(error));
      else this.setData({ loading: false, refreshing: false, error: model.errorText(error) });
    }
  },
  applyWorkflow(response, options = {}) {
    const workflow = model.workflow(response, this.customerId);
    const code = (!options.advance && model.definition(this.selectedCode)?.code) || workflow.currentStepCode || (workflow.completedCount === 8 ? 'START' : 'INVITATION');
    if (!this.selectedCode && code === 'START' && !options.advance && workflow.steps.find(item => item.code === 'CONTRACT')?.finished) {
      this._initialHandoverLanding = true;
    }
    if (options.replace) delete this._drafts[code];
    this.setData({ workflow, loading: false, refreshing: false, error: '', todayStr: today() });
    this.select(code, options.replace);
  },
  select(code, replace = false) {
    const savedStep = this.data.workflow?.steps.find(s => s.code === code);
    if (!savedStep) return;
    this._correctionRead = null;
    const draft = replace ? null : this._drafts[code];
    const correcting = draft?.correctionReason != null;
    const legacySkipped = correcting && savedStep.skipped && this.data.workflow.supportsAtomicCorrection !== true;
    const step = correcting ? { ...savedStep, canReopen: false, skipped: false, statusLabel: '重新填写',
      canWrite: savedStep.canReopen && !draft.needsOriginal && !legacySkipped } : savedStep;
    const switched = this.selectedCode !== code;
    this.selectedCode = code;
    if (switched || replace || !this.data.step) this.setData({ skipMode:false, skipReason:'', skipReasonIndex:0, skipOther:'' });
    this._quoteRequest = null; this._handoverRequest = null;
    const pending = this.data.workflow.steps.find(item => item.code !== code && !item.finished);
    const destination = code === 'QUOTATION' ? (this.data.workflow.steps[6].finished ? '完成并去工程移交' : '完成并去签约') : pending ? '完成并去' + ({INVITATION:'邀约',INTRODUCTION:'讲解',HOUSE_SELECTION:'选型',SITE_VISIT:'带看',
      MEASUREMENT:'测量',QUOTATION:'报价',CONTRACT:'签约',START:'开工'}[pending.code]) : '完成本步';
    const form = draft ? clone(draft.form) : model.form(step, this.data.workflow.nextFollowOn);
    if (!draft) visitEntry.defaultDate(step, form);
    const noteChoices=model.choices(code,'note')||[], fields=model.fieldRows(code,form);
    this._formRevision = draft ? draft.revision : this.data.workflow.revision;
    this._expectedFollowOn = draft && draft.expectedFollowOn !== undefined ? draft.expectedFollowOn
      : this.data.workflow.nextFollowOn === undefined ? undefined : model.date(this.data.workflow.nextFollowOn);
    // 过期日期不能回填到只允许今天及以后的选择器，保留原约供主动清除或改约。
    if (step.canWrite && !form.clearNextFollowOn && !form.nextFollowOn && this._expectedFollowOn && this._expectedFollowOn < today()) {
      form.overdueFollowOn = this._expectedFollowOn;
    }
    if (switched || replace || this.data.correcting !== correcting) {
      this._slotPicker = null;
      this._previewRequest = null;
      this.setData({quoteDialog:''});
    }
    this.setData({ missingTarget:'', completionIssues:model.completionIssues(code,form,this.data.workflow), noteChoices, pickerIndexes:pickerIndexes(code,form), expanded:expandedFields(fields,noteChoices,form.note), correcting, correctionReason: draft?.correctionReason || '', correctionLoading: !!draft?.needsOriginal, legacySkipped,
      step: { ...step, completeLabel: destination, canReadEngineering: this.canReadEngineering() }, form, fields, readyToFinish: model.readyToFinish(code, form, this.data.workflow), facts: model.facts(step, this.data.workflow), dirty: !!draft,
      invitation: code === 'INVITATION' ? model.invitationView(step, this.data.workflow, Date.now(), step.canWrite ? form : null) : null,
      fullValue:'', conflict: !!draft && draft.revision !== this.data.workflow.revision, showHistory: false, activeRecord: null,
      quoteOptions: [], quotesLoading: false, quotesError: '', error: '', validationError:false });
    if (this._quoteOriginalRequest) {
      this.clearQuoteOriginals();
      if (this.data.quoteDialog === 'originals') this.loadQuoteOriginals();
    }
    if (code === 'QUOTATION' && step.canWrite) this.loadQuotes();
    this.setData({quoteMaterials: code==='QUOTATION'?model.quotationMaterials(form,this.data.workflow):null, designSources: code === 'QUOTATION' ? model.reusableDesign(this.data.workflow) : []});
    if (['CONTRACT', 'START'].includes(code)) this.loadHandover();
    else this.setData({ handoverCard: null, handoverLoading: false, handoverError: '' });
    visitEntry.prepare(this, step, draft, auth.currentApiPost(), http.currentUserId?.(), api);

    if (draft?.needsOriginal && savedStep.canReopen && !this.data.conflict) this.loadCorrectionForm();
  },
  showQuoteDialog(event) {
    const key = event.currentTarget.dataset.dialog;
    if (this.selectedCode === 'QUOTATION' && !this.journeyLocked() && ['files','systemQuote','evidence'].includes(key)) this.setData({quoteDialog:key});
  },
  closeQuoteDialog() { this.setData({quoteDialog:''}); },
  pickQuoteResult(event) {
    const result=this.data.linkedQuoteResults[Number(event.detail.value)];
    if (result) this.quoteCommunicated({currentTarget:{dataset:{result}}});
  },
  openValue(event) {
    const {value,label}=event.currentTarget.dataset;
    if (this.alive() && value) this.setData({valueTitle:label || '查看全文',fullValue:String(value)});
  },
  closeValue() { this.setData({fullValue:''}); },
  journeyLocked() { return this.data.busy || this.data.uploading || this.data.uploadFailed || this.data.uncertain; },
  showJourney() {
    if (this.journeyLocked()) return;
    if (!this.alive()) return this.load();
    this.setData({ journeyOpen: true });
  },
  hideJourney() { this.setData({ journeyOpen: false }); },
  /** 流程状态（跟进中 / 已暂停 / 已流失）可点：进行中可暂缓或标记流失，其余可恢复。 */
  journeyState() {
    const workflow = this.data.workflow;
    if (!workflow || !workflow.canChangeStatus || this.journeyLocked()) return;
    const active = workflow.status === 'ACTIVE';
    this.hideJourney();
    wx.showActionSheet({ itemList: active ? ['暂缓跟进', '标记流失'] : ['恢复跟进'], success: choice => this.openStatus({
      currentTarget: { dataset: { kind: active ? (choice.tapIndex === 0 ? 'paused' : 'lost') : 'resume' } } }) });
  },
  // 状态弹层（./status-sheet）需要的两个页面钩子。
  statusContext() {
    const workflow = this.data.workflow;
    if (!this.alive() || !workflow || !workflow.canChangeStatus) return null;
    return { customerId: this.customerId, scope: this._scope, api };
  },
  statusDone() { return this.load({ replace: true }); },
  selectStep(event) {
    if (this.journeyLocked()) return;
    if (!this.alive()) return this.load();
    this._initialHandoverLanding = false;
    this.select(event.currentTarget.dataset.code);
    this.hideJourney();
  },
  editable() { return this.alive() && this.data.step?.canWrite && !this.data.busy && !this.data.uploading && !this.data.uncertain && !this.data.conflict; },
  change(form, confirmedChoice = false) {
    const previous = this.data.form;
    if (this.selectedCode === 'QUOTATION' && (previous.fields.communicated || previous.fields.result)
        && quoteSourceChanged(previous, form)) {
      form.fields.communicated = false;
      form.fields.result = '';
      form.occurredOn = '';
    }
    if (this.selectedCode === 'HOUSE_SELECTION') {
      if (previous.fields.selectionMode !== form.fields.selectionMode) this._referenceRequest = null;
      model.houseSelection.update(previous, form);
      if (confirmedChoice && !model.houseSelection.isCustom(form)) {
        form.fields.confirmed = true;
        form.fields.selectionResult = '客户已确认方案';
        if (!form.occurredOn) form.occurredOn=today();
      }
    }
    if (this.selectedCode === 'MEASUREMENT' && previous.fields.checked
        && (['address','width','depth','area','floors','orientation','siteElevationNote'].some(key => previous.fields[key] !== form.fields[key])
          || JSON.stringify(previous.attachments) !== JSON.stringify(form.attachments))) {
      form.fields.checked = false;
    }
    const invitation = this.selectedCode === 'INVITATION'
      ? model.invitationView(this.data.step, this.data.workflow, Date.now(), form) : null;
    const dirty = !invitation?.saved || this.data.correcting;
    if (dirty) this._drafts[this.selectedCode] = { ...this._drafts[this.selectedCode], form: clone(form), revision: this._formRevision, expectedFollowOn: this._expectedFollowOn };
    else delete this._drafts[this.selectedCode];
    this.setData({ form, completionIssues:model.completionIssues(this.selectedCode,form,this.data.workflow), quoteMaterials:this.selectedCode==='QUOTATION'?model.quotationMaterials(form,this.data.workflow):null,
      invitation, fields: model.fieldRows(this.selectedCode, form), pickerIndexes:pickerIndexes(this.selectedCode,form,this.data.quoteOptions), readyToFinish: model.readyToFinish(this.selectedCode, form, this.data.workflow), dirty, error: '', validationError:false });
  },
  input(event) {
    if (!this.editable()) return;
    const key = event.currentTarget.dataset.key;
    const value = String(event.detail.value == null ? '' : event.detail.value);
    const form = clone(this.data.form);
    if (['occurredOn', 'nextFollowOn', 'note', 'appointmentDate', 'appointmentTime'].includes(key)) form[key] = value;
    else if (model.definition(this.selectedCode).fields.some(f => f.key === key && !['hidden', 'reference', 'boolean'].includes(f.type))) form.fields[key] = value;
    else return;
    if (key === 'nextFollowOn' && value) {
      delete form.overdueFollowOn;
      delete form.clearNextFollowOn;
    }
    if (key==='versionLabel') form.manualVersion=!!value.trim();
    if (this.selectedCode === 'MEASUREMENT' && key === 'address') this._measurementAddressCleared = !value.trim();
    this.change(form);
  },
  clearFollowUp() {
    if (!this.editable() || !(this.data.form.nextFollowOn || this.data.form.overdueFollowOn)) return;
    const form = clone(this.data.form);
    form.nextFollowOn = '';
    delete form.overdueFollowOn;
    form.clearNextFollowOn = !!this._expectedFollowOn;
    this.change(form);
  },
  pickSuggestion(event) {
    if (!this.editable()) return;
    const key = event.currentTarget.dataset.key;
    const options=model.choices(this.selectedCode,key);
    const choiceIndex=Number(event.detail.value), choice=options?.[choiceIndex];
    if (!choice) return;
    const patch={expanded:{...this.data.expanded,[key]:choice===model.customChoice}};
    if (choice===model.customChoice) {
      patch.fields=this.data.fields.map(row=>row.key===key?{...row,choiceIndex,choiceCustom:true}:row);
      if (Object.hasOwn(this.data.pickerIndexes,key)) patch.pickerIndexes={...this.data.pickerIndexes,[key]:choiceIndex};
    }
    this.setData(patch);
    if (choice===model.customChoice) return;
    const form=clone(this.data.form);
    if (key==='note') form.note=choice;
    else form.fields[key]=choice;
    this.change(form,this.selectedCode==='HOUSE_SELECTION' && key==='selectionResult' && choice==='客户已确认方案');
  },
  locateMissing(event) {
    if (!this.editable()) return;
    const key=event.currentTarget.dataset.key;
    const issue=this.data.completionIssues.find(item=>item.key===key);
    if (issue) this.focusMissing(key,'请补充'+issue.label);
  },
  focusMissing(key,message) {
    this.setData({missingTarget:'',error:message,validationError:true},()=>this.setData({missingTarget:'flow-field-'+key}));
    wx.showToast({title:message,icon:'none'});
  },
  pickFeedback(event) {
    if (!this.editable()) return;
    const choiceIndex=Number(event.detail.value), choice=this.data.feedbackChoices?.[choiceIndex];
    if (!choice) return;
    if (choice === model.customChoice) {
      this.setData({expanded:{...this.data.expanded,feedback:true},
        fields:this.data.fields.map(row=>row.key==='feedback'?{...row,choiceIndex,choiceCustom:true}:row)});
      return;
    }
    this.setData({expanded:{...this.data.expanded,feedback:false}});
    const form = clone(this.data.form);
    form.fields.feedback = choice;
    this.change(form);
  },
  pick(event) {
    if (!this.editable()) return;
    const field = model.definition(this.selectedCode).fields.find(f => f.key === event.currentTarget.dataset.key);
    const selected = field?.options?.[Number(event.detail.value)];
    if (selected) { const form = clone(this.data.form);
      form.fields[field.key] = selected.value;
      if (field.key === 'invitationResult' && selected.value !== 'CONFIRMED') {
        form.appointmentDate = ''; form.appointmentTime = '';
      }
      this.change(form); }
  },
  toggle(event) {
    if (!this.editable()) return;
    const key = event.currentTarget.dataset.key;
    if (!model.definition(this.selectedCode).fields.some(f => f.key === key && f.type === 'boolean')) return;
    const form = clone(this.data.form); form.fields[key] = event.detail.value === true; this.change(form);
  },
  async loadQuotes() {
    if (!this._visible || !this.alive() || this.selectedCode !== 'QUOTATION' || !this.data.step?.canWrite) return;
    const request = this._quoteRequest = { scope: this._scope, companyId: model.id(this.data.workflow.companyId) };
    const current = () => this._visible && this._quoteRequest === request && this.alive(request.scope);
    this.setData({ quotesLoading: true, quotesError: '', quoteOptions: [] });
    try {
      const rows = await api.listQuotes(this.customerId);
      if (!current()) return;
      const quoteOptions=model.quoteOptions(rows,this.customerId,request.companyId);
      this.setData({ quotesLoading:false, quoteOptions, pickerIndexes:pickerIndexes(this.selectedCode,this.data.form,quoteOptions) });
    } catch (error) {
      if (!current()) return;
      if (accessRevoked(error)) this.clear(model.errorText(error));
      else this.setData({ quotesLoading: false, quotesError: model.errorText(error) });
    }
  },
  /** 签约和开工共用工程回执。旧包继续由其版本所属的移交记录提供。 */
  async loadHandover() {
    if (!this._visible || !this.alive() || !['CONTRACT', 'START'].includes(this.selectedCode)) return;
    const request = this._handoverRequest = { scope: this._scope };
    const current = () => this._visible && this._handoverRequest === request && this.alive(request.scope)
      && ['CONTRACT', 'START'].includes(this.selectedCode);
    this.setData({ handoverCard: null, handoverLoading: true, handoverError: '' });
    try {
      const factsCommission = this.selectedCode === 'START' && model.id(this.data.step?.fields?.commissionId);
      let response;
      if (factsCommission) {
        const detail = await api.handover(factsCommission);
        if (!current()) return;
        if (model.id(detail?.customerId) !== this.customerId || model.id(detail?.commissionId) !== factsCommission) throw Error('移交回执与工程记录不匹配');
        response = detail;
      } else if (this.data.workflow.supportsDirectEngineeringHandover === true) {
        response = await api.engineeringHandover(this.customerId);
      } else response = await api.entrust(this.customerId);
      if (!current()) return;
      if (response?.legacyCommissionId && model.id(response.customerId) === this.customerId) {
        const legacyId = model.id(response.legacyCommissionId);
        response = await api.handover(legacyId);
        if (!current()) return;
        if (model.id(response?.commissionId) !== legacyId) throw Error('历史移交编号不匹配');
      }
      if (response?.customerId != null && model.id(response.customerId) !== this.customerId) throw Error('工程移交的客户不匹配');
      const card = model.handoverChecklist(this.data.workflow, response);
      const factsId = model.id(this.data.step?.fields?.commissionId);
      if (this.selectedCode === 'START' && factsId && card.commissionId && card.commissionId !== factsId) throw Error('移交与工程记录不匹配');
      if (this._initialHandoverLanding && this.selectedCode === 'START') {
        this._initialHandoverLanding = false;
        if (!card.accepted && !this.data.step.finished && !this.data.step.fields?.projectId) {
          this.select('CONTRACT');
          return;
        }
      }
      this.setData({ handoverLoading: false, handoverCard: card });
        if (!card.submitted || (!card.commissionId && !response?.currentPacket)) return;
      const detail = factsCommission || response.currentPacket ? response : await api.handover(card.commissionId);
      if (!current()) return;
      if (model.id(detail?.customerId) !== this.customerId || model.id(detail?.commissionId) !== card.commissionId) throw Error('移交回执与当前客户不匹配');
      const packet = detail.currentPacket;
      if (!packet) return;
      const receipt = [
        ['移交版本', packet.version ? 'V' + packet.version : ''], ['提交时间', model.dateTime(packet.createdAt || packet.submittedOn)],
        ['客户确认日期', model.date(packet.confirmationDate)], ['工程接收人', packet.managerName],
        ['接收日期', packet.status === 'ACCEPTED' ? model.dateTime(packet.decidedAt || packet.receivedOn) : ''],
        ['退回原因', packet.status === 'RETURNED' ? packet.decisionNote : '']
      ].filter(([, value]) => value).map(([label, value]) => ({label, value}));
      this.setData({ handoverCard: { ...card, receipt } });
      } catch (error) {
      if (!current()) return;
      if (error.postInvalid || Number(error.code) === 401) return this.clear(model.errorText(error));
      this.setData({ handoverLoading: false, handoverError: model.errorText(error) });
    }
  },
  retryHandover() { if (!this.data.handoverLoading) return this.loadHandover(); },
  openHandoverCard() {
    const card = this.data.handoverCard;
    if (this.journeyLocked()) return;
    if (card?.submitted && card.commissionId) return this.openRelated('/pages/external-handover/index?commissionId=' + encodeURIComponent(card.commissionId));
    return this.openRelated('/pages/external-handover/index?customerId=' + encodeURIComponent(this.customerId));
  },
  chooseQuote(event) {
    if (!this.editable() || this.journeyLocked() || this.selectedCode !== 'QUOTATION') return;
    const quote = this.data.quoteOptions[Number(event.detail.value)];
    const {fields, attachments, clearQuoteFile, quoteFileSlotUsed, occurredOn} = this.data.form;
    if (!quote || quote.id === fields.quoteId) return;
    const apply = () => {
      const form = clone(this.data.form);
      if (fields.quoteFileAssetId) form.clearQuoteFile = true;
      form.occurredOn = '';
      Object.assign(form.fields, { quoteFileAssetId:'', quoteFileName:'', quoteId: quote.id, amountCents: quote.amount, versionLabel: quote.version,
        scope: '', communicated: false, result: '' });
      this.change(form);
    };
    const changes = [];
    if (fields.quoteFileAssetId) changes.push('移除本步当前的报价文件');
    else if (!fields.quoteId && !clearQuoteFile && !quoteFileSlotUsed && attachments.length) {
      changes.push('旧版报价附件将作为沟通凭据保留');
    }
    if (fields.scope) changes.push('清空已填写的报价范围');
    if (fields.communicated || fields.result) changes.push('重置沟通日期、结果和已说明状态');
    else if (occurredOn) changes.push('清空已填写的沟通日期');
    if (!fields.quoteId && !fields.amountCents && !fields.versionLabel && !changes.length) return apply();
    const title = fields.quoteId ? '更换正式报价' : '关联本客户正式报价';
    const price = fields.amountCents || fields.versionLabel ? '本步的金额和版本将更新为' : '将带入';
    const content = price + `「${quote.version}，¥${quote.amount}」。` + (changes.length ? changes.join('，') + '。' : '');
    this.confirmQuoteChange({title, content, confirmText: fields.quoteId ? '确认更换' : '确认关联'}, apply);
  },
  removeQuote() {
    if (!this.editable() || this.journeyLocked() || this.selectedCode !== 'QUOTATION' || !this.data.form.fields.quoteId) return;
    const {fields, attachments, occurredOn} = this.data.form;
    const changes = ['解除原单关联并清空金额和版本'];
    if (fields.quoteFileAssetId) changes.push('移除本步当前的报价文件');
    if (attachments.length) changes.push('移除本步当前的沟通凭据');
    if (fields.scope) changes.push('清空报价范围');
    if (fields.communicated || fields.result) changes.push('重置沟通日期、结果和已说明状态');
    else if (occurredOn) changes.push('清空已填写的沟通日期');
    this.confirmQuoteChange({
      title: '改用外部报价', content: changes.join('，') + '。', confirmText: '确认改用'
    }, () => {
      const form = clone(this.data.form);
      if (fields.quoteFileAssetId) form.clearQuoteFile = true;
      form.occurredOn = '';
      Object.assign(form.fields, { quoteFileAssetId:'', quoteFileName:'', quoteId: '', amountCents: '', versionLabel: '', scope: '', communicated: false, result: '' });
      form.attachments = [];
      this.change(form);
    });
  },
  confirmQuoteChange(options, apply) {
    const { form, quoteDialog } = this.data;
    const savedScope = this._scope;
    wx.showModal({ ...options, success: ({confirm}) => {
      if (!confirm || !this._visible || !this.alive(savedScope) || this.selectedCode !== 'QUOTATION'
        || this.data.form !== form || this.data.quoteDialog !== quoteDialog || this.data.showHistory
        || !this.editable() || this.journeyLocked()) return;
      apply();
    } });
  },
  quoteCommunicated(event) {
    if (!this.editable() || this.selectedCode !== 'QUOTATION' || !this.data.form.fields.quoteId) return;
    const result = event.currentTarget.dataset.result;
    if (!this.data.linkedQuoteResults.includes(result)) return;
    const form = clone(this.data.form);
    form.fields.communicated = true;
    form.fields.result = result;
    if (!form.occurredOn) form.occurredOn = require('../../utils/finance-date').day(Date.now());
    this.change(form);
  },
  async submit(event) {
    if (!this.editable() || this.data.uploadFailed) return;
    const action = event?.currentTarget?.dataset?.action === 'complete' ? 'complete' : 'save';
    const invitation = this.data.invitation;
    if (this.data.correcting && (!this.data.correctionReason.trim() || this.data.correctionReason.trim().length>1000)) {
      return this.focusMissing('correctionReason','请填写 1 至 1000 字的更正原因');
    }
    if (this.selectedCode === 'INVITATION') {
      if (action === 'save' && invitation.partialAppointment) return this.focusMissing('appointmentAt',invitation.hint);
      if (action === 'save' && !this.data.correcting && !invitation.canSave) return;
    }
    if (action === 'complete' && this.selectedCode === 'QUOTATION' && this.data.workflow.supportsDirectEngineeringHandover === true) {
      const materials=model.quotationMaterials(this.data.form,this.data.workflow);
      if (!materials.hasDesign || !materials.hasQuote) {
        const missing=[!materials.hasDesign && '设计文件', !materials.hasQuote && '报价文件'].filter(Boolean).join('和');
        return this.focusMissing(!materials.hasDesign?'designFile':'quoteFile', materials.duplicated ? '设计文件与报价文件须分别上传' : '请先上传'+missing);
      }
    }
    if (action === 'complete') {
      const issue=model.completionIssues(this.selectedCode,this.data.form,this.data.workflow)[0];
      if (issue) return this.focusMissing(issue.key,issue.key==='nextFollowOn'?'下次跟进日期不能早于今天':invitation?.hint||'请补充'+issue.label);
    }
    if (this.data.form.nextFollowOn && this.data.form.nextFollowOn < today()) return this.focusMissing('nextFollowOn','下次跟进日期不能早于今天');
    try {
      const save = model.payload(this.selectedCode, this.data.form, this._formRevision, this.data.workflow);
      // 客户跟进可独立改约或显式清空而不改变八步 revision，比较初次显示的日期，不覆盖其他人的改约。
      if (this._expectedFollowOn !== undefined) {
        if (save.nextFollowOn) save.expectedNextFollowOn = this._expectedFollowOn;
        else if (this._expectedFollowOn && this.data.form.clearNextFollowOn) {
          save.expectedNextFollowOn = this._expectedFollowOn;
          save.clearNextFollowOn = true;
        }
      }
      const command = { scope: this._scope, code: this.selectedCode, action };
      if (this.data.correcting) {
        const reason = this.data.correctionReason.trim();
        if (this.data.workflow.supportsAtomicCorrection === true) {
          this._pending = { ...command, stage: 'correct', body: { reason, save, complete: action === 'complete' }, key: commandKey('workflow-correct') };
        } else {
          this._pending = { ...command, stage: 'legacyCorrection', save, body: { reason, revision: this._formRevision }, key: commandKey('workflow-reopen') };
        }
      } else if (action === 'complete' && invitation?.saved && model.date(this.data.step.nextFollowOn) === (save.nextFollowOn || '')) {
        this._pending = { ...command, stage: 'complete', body: {revision:this._formRevision}, key: commandKey('workflow-complete') };
      } else this._pending = { ...command, stage: 'save', body: save, key: commandKey('workflow-save') };
      return this.runPending();
    } catch (error) { this.setData({ error: model.errorText(error) }); }
  },
  async runPending() {
    const pending = this._pending;
    if (!pending || this.data.busy || !this.alive(pending.scope)) return;
    this._request = null; this._historyRequest = null;
    this.setData({ busy: true, uncertain: false, refreshing: false, historyLoading: false, error: '',validationError:false });
    try {
      let result;
      if (pending.stage === 'legacyCorrection' || pending.stage === 'restoreSkipped') {
        result = await api.reopen(this.customerId, pending.code, pending.body, pending.key);
        if (!this.alive(pending.scope) || this._pending !== pending) return;
        const reopened = model.workflow(result, this.customerId);
        const step = reopened.steps.find(item => item.code === pending.code);
        if (!step.canWrite || reopened.revision !== pending.body.revision + 1) {
          this.applyWorkflow(result);
          throw { code: 409, message: '本步已被更新，请重新核对后保存' };
        }
        if (pending.stage === 'legacyCorrection') {
          this._drafts[pending.code] = { form: clone(this.data.form), revision: reopened.revision, expectedFollowOn: this._expectedFollowOn };
          this.applyWorkflow(result);
          pending.stage = 'save'; pending.body = { ...pending.save, revision: reopened.revision }; pending.key = commandKey('workflow-save');
        }
      }
      if (pending.stage === 'correct') result = await api.correct(this.customerId, pending.code, pending.body, pending.key);
      if (pending.stage === 'save') {
        result = await api.save(this.customerId, pending.code, pending.body, pending.key);
        if (!this.alive(pending.scope) || this._pending !== pending) return;
        const saved = model.workflow(result, this.customerId);
        delete this._drafts[pending.code];
        this.applyWorkflow(result, { replace: true });
        if (pending.action === 'complete') {
          pending.stage = 'complete'; pending.body = { revision: saved.revision }; pending.key = commandKey('workflow-complete');
        }
      }
      if (pending.stage === 'complete') result = await api.complete(this.customerId, pending.code, pending.body, pending.key);
      if (pending.stage === 'skip') result = await api.skipVisit(this.customerId, pending.body, pending.key);
      if (!this.alive(pending.scope) || this._pending !== pending) return;
      // Keep the immutable command available if the response was cut off after commit.
      if (pending.stage === 'correct') {
        const view = model.workflow(result, this.customerId);
        if (view.revision <= pending.body.save.revision) throw Error('更正回执尚未确认');
      }
      this._pending = null;
      delete this._drafts[pending.code];
      const advance = pending.stage === 'complete' || pending.stage === 'skip' || pending.stage === 'correct' && pending.body.complete;
      const returnAfterSave = this._returnEntry?.code === pending.code && this._returnEntry.scope === pending.scope
        && !Object.keys(this._drafts).length && ['save','complete','correct'].includes(pending.stage);
      if (returnAfterSave) this.applyWorkflow(result, {replace:true});
      else if (advance && pending.code === 'QUOTATION') {
        this.selectedCode = 'CONTRACT';
        this.applyWorkflow(result, { replace:true });
      } else this.applyWorkflow(result, { replace: !advance, advance });
      this.setData({ busy: false, uncertain: false });
      wx.showToast({ title: pending.stage === 'skip' ? '已跳过带看' : pending.stage === 'complete' ? '本步已完成' : pending.stage === 'restoreSkipped' ? '已恢复原草稿' : pending.stage === 'correct' ? '更正已保存' : '记录已保存', icon: 'none' });
      if (returnAfterSave) this.returnToEntry();
    } catch (error) {
      if (!this.alive(pending.scope) || this._pending !== pending) return;
      const code = Number(error.code), uncertain = !Number.isFinite(code) || code === -1 || code >= 500 && code < 600;
      if (accessRevoked(error)) return this.clear(model.errorText(error));
      if (!uncertain) this._pending = null;
      this.setData({ busy: false, uncertain, conflict: code === 409 || code === 1099000001,
        error: uncertain ? '保存结果尚未确认，请重试核对' : model.errorText(error) });
    }
  },

  setVisitMode(event) {
    if (this.selectedCode !== 'SITE_VISIT' || !this.editable() || this.journeyLocked()) return;
    if (this.data.dirty && event.currentTarget.dataset.mode === 'skip')
      return this.setData({ error: '请先保存已填写的带看记录，再办理跳过' });
    this.setData({ skipMode: event.currentTarget.dataset.mode === 'skip', error: '' });
  },
  pickSkipReason(event) {
    if (this.editable() && this.data.skipMode) {
      const skipReasonIndex=Number(event.detail.value);
      this.setData({skipReasonIndex,skipReason:this.data.skipReasons[skipReasonIndex]||'',error:'',validationError:false});
    }
  },
  inputSkipOther(event) {
    if (this.editable() && this.data.skipMode) this.setData({ skipOther: String(event.detail.value || ''),error:'',validationError:false });
  },
  skipVisit() {
    if (this.selectedCode !== 'SITE_VISIT' || !this.editable() || this.journeyLocked()) return;
    if (this.data.dirty) return this.setData({error: '请先保存已填写的带看记录，再办理跳过'});
    const savedScope = this._scope, revision = this.data.workflow.revision;
    if (this.data.skipMode) {
      const reason = (this.data.skipReason === '其他' ? this.data.skipOther : this.data.skipReason || '').trim();
      if (!reason || reason.length > 1000) return this.focusMissing(this.data.skipReason==='其他'?'skipOther':'skipReason','请选择或填写跳过原因');
      this._pending = { scope: savedScope, code: 'SITE_VISIT', stage: 'skip', body: { revision, reason }, key: commandKey('workflow-visit-skip') };
      return this.runPending();
    }
    wx.showModal({ title: '免带看', editable: true, placeholderText: '填写跳过带看的原因', confirmText: '跳过带看',
      success: choice => {
        if (!choice.confirm || this.selectedCode !== 'SITE_VISIT' || !this.alive(savedScope) || !this._visible
            || !this.editable() || this.journeyLocked() || revision !== this.data.workflow.revision) return;
        const reason = String(choice.content || '').trim();
        if (!reason || reason.length > 1000) return this.setData({ error: '请填写 1 至 1000 字的跳过原因' });
        this._pending = { scope: savedScope, code: 'SITE_VISIT', stage: 'skip', body: {revision, reason}, key: commandKey('workflow-visit-skip') };
        return this.runPending();
      } });
  },
  reopen() {
    const step = this.data.step;
    if (!this.alive() || !step?.canReopen || this.journeyLocked() || this.data.correcting) return;
    const needsOriginal = step.skipped && this.data.workflow.supportsAtomicCorrection === true;
    const form = model.form({...step,canWrite:true}, this.data.workflow.nextFollowOn);
    this._drafts[step.code] = { revision: this.data.workflow.revision, form, expectedFollowOn: this._expectedFollowOn, correctionReason: '', needsOriginal };
    this.select(step.code);
  },
  async loadCorrectionForm() {
    const code = this.selectedCode, draft = this._drafts[code];
    if (!this.alive() || !draft?.needsOriginal || this._correctionRead) return;
    const request = this._correctionRead = { scope: this._scope };
    const active = () => this._visible && this.alive(request.scope) && this._correctionRead === request && this._drafts[code] === draft;
    this.setData({ correctionLoading: true, error: '' });
    try {
      const source = await api.correctionForm(this.customerId, code);
      if (!active()) return;
      if (source?.revision !== draft.revision) throw { code: 409, message: '原记录已更新，请载入最新记录' };
      draft.form = model.form({ ...source, code, canWrite:true }, this.data.workflow.nextFollowOn);
      draft.needsOriginal = false;
      this.select(code);
    } catch (error) {
      if (!active()) return;
      this._correctionRead = null;
      if (accessRevoked(error)) return this.clear(model.errorText(error));
      this.setData({ correctionLoading: false, error: model.errorText(error), conflict: Number(error.code) === 409 });
    }
  },
  inputCorrectionReason(event) {
    if (!this.alive() || !this.data.correcting || this.journeyLocked() || this.data.conflict) return;
    const draft = this._drafts[this.selectedCode];
    if (!draft) return;
    draft.correctionReason = String(event.detail.value || '');
    this.setData({ correctionReason: draft.correctionReason, error: '',validationError:false });
  },
  cancelCorrection() {
    if (!this.alive() || !this.data.correcting || this.journeyLocked()) return;
    delete this._drafts[this.selectedCode];
    this.select(this.selectedCode, true);
  },
  restoreSkipped() {
    if (!this.alive() || !this.data.legacySkipped || this.journeyLocked() || this.data.conflict) return;
    const reason = this.data.correctionReason.trim();
    if (!reason || reason.length > 1000) return this.focusMissing('correctionReason','请填写 1 至 1000 字的更正原因');
    this._pending = {scope:this._scope, code:this.selectedCode, stage:'restoreSkipped', body:{revision:this._formRevision,reason}, key:commandKey('workflow-reopen')};
    return this.runPending();
  },
  reloadLatest() {
    if (this.data.busy || this.data.uncertain) return;
    const savedScope = this._scope;
    if (!this.data.dirty) return this.load({ replace: true });
    wx.showModal({ title: '载入最新记录', content: '当前未保存的填写将被最新记录替换。', success: r => {
      if (r.confirm && this.alive(savedScope)) this.load({ replace: true });
    } });
  },
  chooseEvidence() {
    if (!this.editable() || this._pendingFile || this.data.form.attachments.length >= 10) return;
    const code = this.selectedCode, editScope = this._scope;
    wx.showActionSheet({ itemList: ['选择文件', '拍照／相册'], success: ({tapIndex}) => {
      if (!this._visible || !this.alive(editScope) || this.selectedCode !== code || !this.editable()) return;
      if (tapIndex === 0) this.chooseFile();
      else if (tapIndex === 1) this.choosePhoto();
    } });
  },
  chooseFile() {
    if (!this.editable() || this.data.form.attachments.length >= 10) return;
    const savedScope = this._scope, code = this.selectedCode;
    wx.chooseMessageFile({ count: 1, type: 'file', extension: documents.EXTENSIONS,
      success: response => { if (this.alive(savedScope) && code === this.selectedCode && response.tempFiles?.[0]) this.startUpload(response.tempFiles[0]); },
      fail: error => { if (this.alive(savedScope) && !/cancel/i.test(error.errMsg || '')) this.setData({ error: '文件选择失败，请重试' }); } });
  },
  choosePhoto() {
    if (!this.editable() || this.data.form.attachments.length >= 10) return;
    const savedScope = this._scope, code = this.selectedCode;
    wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['album', 'camera'],
      success: response => { if (this.alive(savedScope) && code === this.selectedCode && response.tempFiles?.[0]) this.startUpload(response.tempFiles[0]); },
      fail: error => { if (this.alive(savedScope) && !/cancel/i.test(error.errMsg || '')) this.setData({ error: '照片选择失败，请重试' }); } });
  },
  openQuoteUpload(event) {
    const key = event.currentTarget.dataset.slot, slot = model.SLOTS[key];
    if (slot?.code !== 'QUOTATION' || !this.canPickSlot(slot)) return;
    this._slotPicker = null;
    this.setData({ quoteDialog: 'upload', quoteUploadSlot: key, quotePickerError: '', error: '' });
  },
  canPickSlot(slot) {
    return slot && slot.code === this.selectedCode && this._visible && !this.data.showHistory
      && this.editable() && !this.journeyLocked() && !this._pendingFile && !this.data.form.fields[slot.asset];
  },
  chooseSlotFile(event) { return this.pickSlotFile(event, 'wechat'); },
  chooseSlotPhoto(event) { return this.pickSlotFile(event, 'album'); },
  chooseSlotCamera(event) { return this.pickSlotFile(event, 'camera'); },
  pickSlotFile(event, source) {
    const slotKey = event.currentTarget.dataset.slot, slot = model.SLOTS[slotKey];
    if (!this.canPickSlot(slot)) return;
    const fromUploadSheet = this.data.quoteDialog === 'upload';
    if (fromUploadSheet) this.closeQuoteDialog();
    const picker = this._slotPicker = {
      scope:this._scope, customerId:this.customerId, revision:this._formRevision, slot, slotKey, fromUploadSheet,
      page:this.slotPickerPage(), legacyLoad:this._slotPickerRoute ? undefined : customerFlowLoads
    };
    const receive = result => {
      if (this._slotPicker !== picker || picker.result) return;
      if (this.slotPickerMoved(picker) || !this.alive(picker.scope) || this.customerId !== picker.customerId || this.selectedCode !== slot.code) {
        this._slotPicker = null;
        return;
      }
      if (!result.file && !result.error) { this._slotPicker = null; return; }
      picker.result = result;
      return this.finishSlotPicker(picker);
    };
    const options = { count: 1,
      success: response => receive({ file: response.tempFiles?.[0] }),
      fail: error => receive({ error: slotPickerError(source, error) }) };
    if (source !== 'wechat') return wx.chooseMedia({ ...options, mediaType: ['image'], sourceType: [source] });
    return wx.chooseMessageFile({ ...options, type: 'file', extension: documents.EXTENSIONS });
  },
  slotPickerPage() { return typeof getCurrentPages === 'function' ? getCurrentPages().slice(-1)[0] : null; },
  slotPickerMoved(picker) {
    const page = this.slotPickerPage();
    return (picker.legacyLoad !== undefined && picker.legacyLoad !== customerFlowLoads)
      || (picker.page && page && page !== picker.page);
  },
  finishSlotPicker(picker, confirmed = false) {
    if (this._slotPicker !== picker || !picker.result || !this._visible || picker.waitForReturn) return;
    if (this.slotPickerMoved(picker) || !this.alive(picker.scope) || this.customerId !== picker.customerId || this.selectedCode !== picker.slot.code) {
      this._slotPicker = null;
      return;
    }
    if (!this.canPickSlot(picker.slot) || this._formRevision !== picker.revision || this.data.workflow.revision !== picker.revision) {
      this._slotPicker = null;
      if (!this.data.error) this.setData({ error: '当前步骤已变化，请核对后重新选择文件' });
      return;
    }
    if (picker.result.file && picker.confirmOnReturn && !confirmed) return this.confirmSlotPicker(picker);
    this._slotPicker = null;
    if (picker.result.file) return this.startUpload(picker.result.file, picker.slot);
    if (picker.fromUploadSheet && !this.data.quoteDialog) {
      this.setData({ quoteDialog: 'upload', quoteUploadSlot: picker.slotKey, quotePickerError: picker.result.error });
    } else this.setData({ error: picker.result.error });
  },
  confirmSlotPicker(picker) {
    if (picker.confirming) return;
    picker.confirming = true;
    const customer = this.data.workflow.customerName || `客户 ${picker.customerId}`;
    const file = picker.result.file.name || '所选文件';
    wx.showModal({ title:'确认上传文件', content:`将「${file}」上传到「${customer}」的${picker.slot.fallback}？`, confirmText:'确认上传',
      success: choice => {
        if (this._slotPicker !== picker) return;
        if (choice.confirm && this._visible && !picker.waitForReturn) return this.finishSlotPicker(picker,true);
        this._slotPicker = null;
      },
      fail: () => {
        if (this._slotPicker !== picker) return;
        this._slotPicker = null;
        if (this._visible) this.setData({ error:'无法确认文件，请重新选择' });
      } });
  },
  startUpload(file, slot = null) {
    if (!this.editable() || this._pendingFile) return;
    this._pendingFile = { file, scope: this._scope, code: this.selectedCode, slot };
    return this.retryUpload();
  },
  async retryUpload() {
    const pending = this._pendingFile;
    if (!pending || pending.rejected || pending.restartRequired || !this.alive(pending.scope) || pending.code !== this.selectedCode || this.data.uploading) return;
    this.setData({ uploading: true, uploadFailed: false, uploadRestartAllowed: false, uploadName: pending.file.name || pending.slot?.fallback || '现场照片', error: '' });
    const alive = () => this.alive(pending.scope) && this._pendingFile === pending && this.selectedCode === pending.code;
    try {
      const file = await require('./upload').run(pending, alive);
      if (!alive()) return;
      this._localFiles[file.assetId] = { path: pending.file.path || pending.file.tempFilePath, mimeType: file.mimeType };
      const form = clone(this.data.form);
      if (pending.slot) {
        form.fields[pending.slot.asset] = file.assetId;
        form.fields[pending.slot.name] = String(file.title || pending.slot.fallback).slice(0, 200);
        if (pending.slot === model.SLOTS.quoteFile) form.clearQuoteFile = false;
      } else if (!form.attachments.some(item => item.assetId === file.assetId)) form.attachments.push(file);
      this._pendingFile = null;
      this.setData({ uploading: false, uploadFailed: false, uploadRetryable: true, uploadRestartAllowed: false, uploadName: '' });
      this.change(form);
    } catch (error) { if (alive()) this.setData({ uploading: false, uploadFailed: true, uploadRetryable: !pending.rejected && !pending.restartRequired, uploadRestartAllowed: !!pending.restartRequired, error: model.errorText(error) }); }
  },
  restartUpload() {
    const pending = this._pendingFile;
    if (!this.editable() || !pending?.restartRequired || !this.alive(pending.scope) || pending.code !== this.selectedCode) return;
    this._pendingFile = { file: pending.file, bytes: pending.bytes, mimeType: pending.mimeType, scope: pending.scope, code: pending.code, slot: pending.slot };
    return this.retryUpload();
  },
  discardUpload() { if (!this.data.uploading) { this._slotPicker = null; this._pendingFile = null; this.setData({ uploadFailed: false, uploadRestartAllowed: false, uploadName: '', error: '' }); } },
  removeFile(event) {
    if (!this.editable()) return;
    const form = clone(this.data.form), target = event.currentTarget.dataset;
    if (this.selectedCode === 'INVITATION' && !model.id(target.id)) {
      const index = Number(target.index);
      if (!Number.isInteger(index) || !form.attachments[index] || model.id(form.attachments[index].assetId)) return;
      form.attachments.splice(index, 1);
    } else form.attachments = form.attachments.filter(f => f.assetId !== String(target.id));
    this.change(form);
  },
  removeSlotFile(event) {
    const slot = model.SLOTS[event.currentTarget.dataset.slot];
    if (!slot || slot.code !== this.selectedCode || !this.editable()) return;
    const form = clone(this.data.form);
    if (slot === model.SLOTS.quoteFile) form.clearQuoteFile = true;
    form.fields[slot.asset] = ''; form.fields[slot.name] = '';
    this.change(form);
  },
  previewReusedDesign(event) {
    const source = this.data.designSources[Number(event.detail.value)];
    if (source) return this.previewFile({currentTarget:{dataset:{id:source.assetId,source:'HOUSE_SELECTION'}}});
  },
  async previewFile(event) {
    if (!this.alive()) return;
    const assetId = String(event.currentTarget.dataset.id), record = this.data.activeRecord;
    const reused = event.currentTarget.dataset.source === 'HOUSE_SELECTION' && this.selectedCode === 'QUOTATION' && !record;
    const stepCode = record?.stepCode || (reused ? 'HOUSE_SELECTION' : this.selectedCode);
    const files = () => record ? record.attachments : reused ? model.reusableDesign(this.data.workflow)
      : (this.data.form?.attachments || []).concat(model.slotFiles(this.data.form));
    const attachment = files().find(f => f.assetId === assetId);
    if (!attachment) return;
    const preview = this._previewRequest = { scope: this._scope, customer: this.customerId, history: this.data.showHistory };
    const alive = () => this._visible && this.alive(preview.scope) && this._previewRequest === preview
      && this.customerId === preview.customer && this.data.activeRecord === record && this.data.showHistory === preview.history
      && files().some(f => f.assetId === assetId);
    try {
      const local = this._localFiles[assetId];
      let localPath = local?.path, contentType = local?.mimeType || attachment.mimeType;
      if (!localPath) {
        const ticket = await api.download(this.customerId, stepCode, assetId);
        if (!alive()) return;
        const file = await require('../../utils/b-asset-download').downloadTicketFile({ http, downloadUrl: ticket.downloadUrl, alive, label: '节点资料', timeout:120000 });
        if (!alive()) return;
        localPath = file.tempFilePath; contentType = file.contentType || contentType;
      }
      documents.openFile(wx, {filePath:localPath, title:attachment.title, contentType, alive, failed:error => this.setData({error})});
    } catch (error) {
      if (!alive()) return;
      if (accessRevoked(error)) return this.clear(model.errorText(error));
      this.setData({ error: model.errorText(error) });
    }
  },
  chooseReference() {
    if (!this.editable() || this.selectedCode !== 'HOUSE_SELECTION' || model.houseSelection.isCustom(this.data.form)) return;
    const savedScope = this._scope, request = this._referenceRequest = {};
    wx.navigateTo({ url: '/design-migration/pages/library/index?pick=workflow&customerId=' + encodeURIComponent(this.customerId),
      events: { workflowReference: value => {
        if (this._referenceRequest !== request || !this.alive(savedScope) || !this.editable()
            || this.selectedCode !== 'HOUSE_SELECTION' || model.houseSelection.isCustom(this.data.form) || !model.id(value?.caseId)) return;
        const form = clone(this.data.form); form.fields.referenceCaseId = model.id(value.caseId); form.fields.referenceCaseName = String(value.title || '参考户型').slice(0, 200); this.change(form);
      } }, fail: () => { if (this.alive(savedScope)) this.setData({ error: '灵感库打开失败，请重试' }); } });
  },
  clearReference() {
    if (!this.editable()) return;
    const form = clone(this.data.form); form.fields.referenceCaseId = ''; form.fields.referenceCaseName = ''; this.change(form);
  },
  openBudget() { if (this.selectedCode==='QUOTATION') this.openRelated('/design-migration/pages/budget/quick?customerId=' + encodeURIComponent(this.customerId)); },
  openSalesQuote() { if (this.selectedCode==='QUOTATION') this.openRelated('/pages/workflow/index?view=budget&id=' + encodeURIComponent(this.customerId)); },
  openLinkedQuote() {
    const record = this.data.activeRecord;
    const code = record ? record.stepCode : this.selectedCode;
    const quoteId = model.id(record ? record.fields?.quoteId : this.data.form?.fields?.quoteId);
    if (!this.alive()) return this.load();
    if (code === 'QUOTATION' && quoteId) {
      navigation.open('/pages/workflow/quote-export/index?quote-id=' + encodeURIComponent(quoteId) + '&source=customer-flow&customerId=' + encodeURIComponent(this.customerId));
    }
  },
  openPaymentDraft() {
    if (this.selectedCode === 'CONTRACT' && this.data.step?.finished) {
      const contract = model.id(this.data.step.fields.contractId);
      return contract ? this.openRelated('/pages/workflow/payment-plan/index?contractId=' + encodeURIComponent(contract)) : this.openSource();
    }
    if (this.selectedCode==='CONTRACT') this.openRelated('/pages/workflow/payment-plan/index?customerId=' + encodeURIComponent(this.customerId) + '&draft=1&fromStep=CONTRACT');
  },
  openRelated(url) {
    if (!this.alive() || this.data.busy || this.data.uploading || this.data.uncertain) return;
    const savedScope = this._scope, go = () => {
      if (this.alive(savedScope) && !this.data.busy && !this.data.uploading && !this.data.uncertain) navigation.open(url);
    };
    if (!Object.keys(this._drafts || {}).length && !this._pendingFile) return go();
    wx.showModal({ title: '本步尚未保存', content: '继续办理不会保存或完成本步，请核对未保存的填写。', confirmText: '继续办理', success: result => { if (result.confirm && this.alive(savedScope)) go(); } });
  },
  openCustomer() { if (this.alive()) navigation.open('/pages/workflow/index?view=customer&id=' + encodeURIComponent(this.customerId)); },
  canReadEngineering() {
    const post = auth.currentApiPost();
    return post?.orgType === 'store' && ['engineer', 'project-manager', 'boss', 'owner', 'finance', 'finance-lead'].includes(post.roleCode)
      && (!Array.isArray(post.permissions) || post.permissions.includes('franchise:engineering:query'));
  },
  openSource() {
    if (!this.alive() || this.data.busy || this.data.uploading || this.data.uncertain) return;
    if (this.selectedCode === 'CONTRACT') {
      const contractId = model.id(this.data.step?.fields?.contractId);
      if (this.data.step?.finished) return this.openRelated(contractId
        ? '/pages/contract-documents/index?contractId=' + contractId
        : '/pages/workflow/index?view=contract&id=' + encodeURIComponent(this.customerId));
      return this.openRelated('/pages/workflow/payment-plan/index?customerId=' + encodeURIComponent(this.customerId)
        + '&mode=sign' + (contractId ? '&contractId=' + contractId : ''));
    }
    const projectId = model.id(this.data.step?.fields?.projectId);
    const nodeId = model.id(this.data.step?.fields?.startNodeId);
    if (projectId && nodeId && this.data.step?.finished && this.canReadEngineering()) {
      return navigation.open('/pages/build/record/index?view=node&id=' + encodeURIComponent(projectId) + '&nodeId=' + encodeURIComponent(nodeId));
    }
    if (projectId && this.canReadEngineering()) navigation.open('/pages/build/record/index?view=overview&id=' + encodeURIComponent(projectId));
    else if (this.data.step?.fields?.commissionId && model.id(this.data.step.fields.commissionId)) {
      this.openRelated('/pages/external-handover/index?commissionId=' + encodeURIComponent(this.data.step.fields.commissionId));
    }
    else this.openHandoverCard();
  },
  toggleHistory() { if (!this.alive() || this.data.busy) return; this.setData({ showHistory: !this.data.showHistory, activeRecord: null }); if (this.data.showHistory) return this.loadHistory(true); },
  async loadHistory(reset = false) {
    if (!this.alive() || this.data.historyLoading && !reset) return;
    const request = this._historyRequest = { scope: this._scope }, pageNo = reset ? 1 : (this._historyPage || 0) + 1;
    this.setData({ historyLoading: true, historyError: '', ...(reset ? { records: [] } : {}) });
    try {
      const response = await api.records(this.customerId, pageNo);
      if (this._historyRequest !== request || !this.alive(request.scope)) return;
      const rows = model.records(response.list), merged = reset ? rows : this.data.records.concat(rows);
      const records = [...new Map(merged.map(row => [row.id, row])).values()];
      this._historyPage = pageNo;
      this.setData({ records, historyLoading: false, historyMore: records.length < Number(response.total || 0) && rows.length > 0 });
    } catch (error) {
      if (this._historyRequest !== request || !this.alive(request.scope)) return;
      if (accessRevoked(error)) return this.clear(model.errorText(error));
      this.setData({ historyLoading: false, historyError: model.errorText(error) });
    }
  },
  moreHistory() { if (this.data.historyMore) return this.loadHistory(false); },
  retryHistory() { return this.loadHistory(!this.data.records.length); },
  viewRecord(event) {
    const record = this.data.records.find(r => r.id === String(event.currentTarget.dataset.id));
    if (!record || !this.alive()) return;
    if (record.type === 'SKIP') return this.openRecord({ ...record, details: [] });
    const value = model.form({ ...record, code: record.stepCode });
    const details = model.fieldRows(record.stepCode, value).map(f => ({ label: f.label,
      value: f.type === 'reference' ? value.fields.referenceCaseName || '未关联' : f.type === 'boolean' ? (f.value ? '是' : '否')
        : f.type === 'pick' ? f.optionLabel : String(f.value || '—') }));
    if (record.stepCode === 'QUOTATION' && value.fields.quoteId) {
      details.unshift({ label: '报价原单编号', value: value.fields.quoteId },
        { label: '正式报价金额', value: '¥ ' + value.fields.amountCents },
        { label: '报价版本', value: value.fields.versionLabel }, { label: '沟通结果', value: value.fields.result || '—' });
    }
    // 专用槽位资料：设计合同（05）、设计文件（06）存放在 fields 里，补进详情和附件列表以便回看。
    if (record.stepCode === 'MEASUREMENT' && value.fields.designContractAssetId) details.push({ label: '设计合同', value: value.fields.designContractName || '已上传' });
    if (record.stepCode === 'QUOTATION' && value.fields.designFileAssetId) details.push({ label: '设计文件', value: value.fields.designFileName || '已上传' });
    this.openRecord({ ...record, details, attachments: (record.attachments || []).concat(model.slotFiles(record)) });
  },
  openRecord(record) {
    const rows = [{label:'经办人',value:record.actorName || '经办人'},{label:'记录时间',value:record.createdText}];
    if (record.occurredText) rows.push({label:record.dateLabel,value:record.occurredText + (record.backdated?' · 补录':'')});
    rows.push(...record.details);
    if(record.note) rows.push({label:'办理说明',value:record.note});
    rows.push(...(record.attachments||[]).map(file=>({label:'附件',value:file.title,assetId:file.assetId})));
    this.setData({activeRecord:{...record,rows}});
  },
  closeRecord() { this.setData({activeRecord:null}); },
  noop() {},
  chooseIdentity() { navigation.open('/pages/account/index?view=' + (http.token() ? 'identity' : 'login')); },
  returnToEntry() {
    const entry = this._returnEntry;
    if (!entry || !this.alive(entry.scope)) return false;
    const journey = require('../../utils/customer-journey-return');
    if (entry.target === 'handover') journey.returnToHandover(this.customerId);
    else journey.returnToCustomer(this.customerId);
    return true;
  },
  navigationBack() {
    if (this.data.fullValue) return this.closeValue();
    if (this.data.activeRecord) return this.closeRecord();
    if (this.data.quoteDialog) return this.closeQuoteDialog();
    if (this.data.journeyOpen) return this.hideJourney();
    if (this.data.showHistory && !this.data.busy) return this.toggleHistory();
    if (this.data.busy || this.data.uploading || this.data.uncertain) return wx.showToast({ title: this.data.uncertain ? '请先核对保存结果' : '请等待当前操作完成', icon: 'none' });
    const back = () => this.returnToEntry() || navigation.back({ skipLocal: true, fallback: '/pages/workflow/index?view=customer&id=' + encodeURIComponent(this.customerId || '') });
    if (!Object.keys(this._drafts).length && !this._pendingFile) return back();
    wx.showModal({ title: '有未保存的记录', content: '离开后将丢弃本页未保存的填写。', confirmText: '离开', success: r => { if (r.confirm) back(); } });
  }
});
