const api = require('../../../api/franchise/content');
const http = require('../../../api/http');
const auth = require('../../../api/auth');
const studio = require('../../../utils/studio');
const P = require('../../../utils/platform-content');
const Draft = require('./profile-draft');
const DraftApi = require('./draft-api');
const FIELDS = [
  { key: 'name', label: '姓名', max: 64, required: true, example:'例如：张工' },
  { key: 'who', label: '身份', max: 200, example:'例如：泸州乡墅设计师' },
  { key: 'sell', label: '服务范围', max: 500, multiline: true, example:'例如：自建房设计、施工与预算规划' },
  { key: 'audience', label: '目标人群', max: 200, example:'例如：准备回乡建房的家庭' },
  { key: 'expressionStyle', label: '表达特点', max: 500, example:'例如：专业、通俗、不过度承诺' }
];
const EXTRA = [
  { key: 'audienceNeeds', label: '客户关注', max: 600, example:'例如：预算怎么分配、户型是否实用、施工如何避坑' },
  { key: 'factualBackground', label: '真实资料', max: 2000, example:'例如：已核实的本地项目、服务或资质（注明来源）' },
  { key: 'sampleScript', label: '代表口播', max: 2000, example:'例如：回乡建房，先把预算和家人的需求想清楚。' },
  { key: 'forbiddenClaims', label: '禁用表达', max: 600, example:'例如：不承诺最低价、不保证固定工期、不虚构案例' }
];
const LEGACY = ['cta', 'ipType', 'track', 'differentiator'];
const CLONE_TITLE_LIMIT = 20;
const CLONE_TITLE_ERROR = '资源名称须填写 1–20 个字符';
const TITLES = { home:'人物库', edit:'新增人物', supplement:'补充定位', detail:'人物详情', avatar:'口播分身', voice:'语音克隆', resources:'人物资源' };
const emptyForm = () => Object.assign({ enabled: true }, ...FIELDS.concat(EXTRA).map(f => ({ [f.key]: '' })));

const textResize = require('../../../utils/creation-text-resize');
Page({
...textResize.handlers,
  data: { view:'home',pageTitle:'人物库',rows: [], filtered: [], keyword: '', loading: false, saving: false, error: '', editing: false, editId: '', form: {}, fields: FIELDS, extraFields:EXTRA, canCreate:false, canManage: false,canUseDigital:false,cloneFileName:'',cloneUploadStatus:'',draftStatus:'',draftConfirming:false,
    digitalPersona: null, digitalPeople: [], digitalPersonIndex: 0, cloneEntryKind: '', cloneRows: [], cloneLoading: false, cloneBusy: false, cloneError: '', cloneKind: 'AVATAR', cloneTitle: '', cloneUploadId: '', cloneConsented: false, cloneQuote: null, cloneRetry: false,expressionTags:[],profileExpanded:false,
    cloneSelecting:false,cloneUploading:false,cloneReceiptPending:false,cloneUploadElapsed:0,cloneUploadPhase:0,cloneVideoPath:'',cloneVideoPoster:'',cloneAudioPath:'',cloneFileMeta:'',clonePreviewError:'',clonePreviewOpen:false,clonePreviewTop:24,cloneUploadSteps:['读取素材','上传素材','格式处理','确认上传'],
    previewAudioId:'',previewAudioPlaying:false,previewAudioLoading:false,previewAudioProgress:0,previewAudioPosition:'00:00',previewAudioDuration:'00:00',previewAudioError:'',resourceFilter:'ALL',visibleCloneRows:[],avatarCloneRows:[],cloneListError:'',cloneRefreshing:false,cloneRefreshError:'',avatarCount:0,voiceCount:0,cloneCreatedNotice:'',
    cloneStatus: { SUBMITTING:'提交确认中', RUNNING:'制作中', READY:'已就绪', FAILED:'制作失败', UNKNOWN:'结果待核实' } },
  onLoad() { if (!studio.guard()) return; this.__closed=false;this.__scope = studio.scope();this.__generation=http.sessionGeneration();this.__draftNetwork=e=>{if(e.isConnected&&this.__draft&&this.alive())this.__draft.flush().catch(()=>{});};if(wx.onNetworkStatusChange)wx.onNetworkStatusChange(this.__draftNetwork); },
  onShow() {
    if (!studio.guard()) return;
    const post = auth.currentApiPost();
    this.__hidden=false;
    if(this.__scope!==studio.scope()||this.__generation!==http.sessionGeneration()) {this.__cloneManagement=null;this.__pendingReceipt=null;this.__cloneFile=null;this.__clonePreview=null;this.resetAudioPreview();this.stopUploadClock();this.cancelCloneRefresh();this.__cloneAttempt=null;this.__pendingCloneKind=null;if(this.__audio)this.__audio.destroy();this.setData({view:'home',pageTitle:'人物库',rows:[],filtered:[],editing:false,form:{},editId:'',digitalPersona:null,digitalPeople:[],cloneEntryKind:'',cloneRows:[],visibleCloneRows:[],avatarCloneRows:[],cloneListError:'',avatarCount:0,voiceCount:0,canUseDigital:false,cloneLoading:false,cloneBusy:false,cloneError:'',cloneRetry:false,cloneSelecting:false,cloneUploading:false,clonePreviewOpen:false,cloneAudioPath:'',cloneVideoPath:'',cloneVideoPoster:'',cloneUploadId:'',canReplayUpload:false,cloneReceiptPending:false,cloneFileName:'',cloneFileMeta:'',clonePreviewError:'',cloneConsented:false});}
    this.__scope = studio.scope();
    this.__generation=http.sessionGeneration();
    if (this.__uploadTick) this.__uploadTick();
    this.setData({ canCreate: !!post && ['sales','sales-lead','boss','owner'].includes(post.roleCode), canManage: this.canEditPersona(this.data.digitalPersona) });
    if(this.__draft&&!this.data.editing){this.__draft.stop();this.__draft=null;}
    if(this.__draft&&this.data.editing)this.__draft.flush().catch(()=>{});
    // 素材选择会触发 onShow，不能清空尚未保存的定位或制作表单。
    if(!this.data.editing&&!this.data.cloneBusy)this.load();
    if(this.data.digitalPersona){if(this.data.cloneBusy)this.scheduleRefresh();else this.loadClones();}
  },
  onUnload() {this.resetAudioPreview();this.flushDraft(true);this.__closed = true;this.stopUploadClock();this.cancelCloneRefresh();if(wx.offNetworkStatusChange&&this.__draftNetwork)wx.offNetworkStatusChange(this.__draftNetwork); if(this.__audio)this.__audio.destroy(); },
  onHide() {this.pauseAudioPreview();if(this.data.clonePreviewOpen&&wx.createVideoContext)wx.createVideoContext('clone-preview-player',this).pause();this.flushDraft();this.__hidden=true;this.cancelCloneRefresh();
    if(this.__cloneManagement?.confirming){this.__cloneManagement=null;this.setData({cloneBusy:false});}
    if(this.__audio)this.__audio.stop(); },
  alive() { return !this.__closed && !!http.token() && this.__scope === studio.scope()&&this.__generation===http.sessionGeneration(); },
  showView(view) {this.pauseAudioPreview();this.cancelCloneRefresh();this.setData({cloneRefreshError:'',view,pageTitle:view==='edit'&&this.data.editId?'编辑定位':TITLES[view],error:''});if(wx.pageScrollTo)wx.pageScrollTo({scrollTop:0,duration:0});},
  back() {if(this.data.clonePreviewOpen)return this.closeClonePreview();if(this.data.saving||this.data.cloneBusy)return;if(this.data.view==='supplement')return this.showView('edit');if(this.data.view==='edit')return this.close();this.__cloneAttempt=null;this.__cloneFile=null;this.setData({cloneRetry:false,cloneConsented:false});this.showView(this.data.view==='detail'?'home':this.data.digitalPersona?'detail':'home');},
  detail(e) {const row=this.data.rows.find(r=>r.id===String(e.currentTarget.dataset.id));if(row&&this.alive()){this.setData({digitalPersona:row,canManage:this.canEditPersona(row),profileExpanded:false});this.showView('detail');}},
  toggleProfile() {this.setData({profileExpanded:!this.data.profileExpanded});},
  supplement() {if(this.data.editing&&!this.data.saving)this.showView('supplement');},
  resources() {
    const person = this.data.digitalPersona;
    if (!person || !this.alive() || this.data.cloneBusy) return;
    if (this.data.view === 'detail') return this.openDigital({ currentTarget: { dataset: { id: person.id } } }, true);
    if (this.data.cloneRetry) return;
    this.showView('resources');
    return this.loadClones();
  },
  async load() {
    if (!http.token()) { this.setData({ rows: [], filtered: [], loading: false, error: '请先登录后使用人物库' }); return; }
    const guard = http.requestGuard('character-library');
    this.setData({ loading: true, error: '' });
    try {
      const response = await api.personas.page();
      if (!guard() || !this.alive()) return;
      const rows = P.rowsOf(response).filter(r => r && r.id != null && r.mock!==true && r.demo!==true).map(r => Object.assign({}, r, { id: String(r.id), expressionStyle:String(r.expressionStyle==null?r.differentiator||'':r.expressionStyle),enabled: r.enabled !== false }));
      this.setData({ rows, digitalPeople: rows.filter(row => row.enabled), loading: false }); this.filter();
      if(this.data.digitalPersona){const selected=rows.find(r=>r.id===this.data.digitalPersona.id);if(selected)this.setData({digitalPersona:selected,canManage:this.canEditPersona(selected),canUseDigital:selected.enabled&&this.readyPair()});else {this.setData({digitalPersona:null,cloneRows:[],visibleCloneRows:[],avatarCloneRows:[],cloneListError:'',avatarCount:0,voiceCount:0,canUseDigital:false});this.showView('home');}}
      return rows;
    } catch (e) { if (guard() && this.alive()) this.setData({ rows: [], filtered: [], digitalPeople:[],loading: false, error: P.degradeMessage(e) }); }
  },
  search(e) { this.setData({ keyword: e.detail.value }); this.filter(); },
  filter() { const word = String(this.data.keyword || '').trim(); this.setData({ filtered: this.data.rows.filter(r => !word || [r.name, r.who, r.track].some(v => String(v || '').includes(word))) }); },
  canEditPersona(row) {
    const post=auth.currentApiPost();
    return !!row && !!post && (row.canManage===true || row.canManage!==false && ['sales-lead','boss','owner'].includes(post.roleCode));
  },
  edit(e) {
    if (!this.alive()||this.data.saving) return;
    const id = String(e.currentTarget.dataset.id || '');
    const row = id && this.data.rows.find(r => r.id === id);
    if (id ? !this.canEditPersona(row) : !this.data.canCreate) return;
    const form = emptyForm();
    if (row) { FIELDS.concat(EXTRA).forEach(f => { form[f.key] = String(row[f.key] || ''); });LEGACY.forEach(k=>{form[k]=String(row[k]||'');}); form.enabled = row.enabled; }
    this.setData({ editing: true, editId: id, form, error: '' });
    this.styleTags(form.expressionStyle);
    this.showView('edit');
    this.openDraft(id,form);
  },
  openDraft(id,form) {
    if(this.__draft)this.__draft.stop();
    const post=auth.currentApiPost(),scope=studio.scope(),generation=http.sessionGeneration();
    const key=id||'new',storageKey=studio.scopedKey('zs-persona-draft:'+String(http.tenantId())+':'+post.orgId+':'+post.userId+':'+key);
    const valid=()=>!!http.token()&&scope===studio.scope()&&generation===http.sessionGeneration();
    let draft;
    draft=Draft.create({api:DraftApi(http),storage:wx,storageKey,key,form,valid,basePersonaVersion:(this.data.rows.find(row=>row.id===id)||{}).version,
      onForm:value=>{if(this.__draft===draft&&this.data.editing&&!this.__closed){this.setData({form:value});this.styleTags(value.expressionStyle);}},
      onStatus:text=>{if(this.__draft===draft&&!this.__closed)this.setData({draftStatus:text});},
      onLock:value=>{if(this.__draft===draft&&!this.__closed)this.setData({draftConfirming:value});}});
    this.__draft=draft;this.setData({draftStatus:'',draftConfirming:false});draft.start().catch(()=>{});
  },
  changedDraft() {if(this.__draft)this.__draft.change(this.data.form);},
  flushDraft(stop) {if(this.__draft){const draft=this.__draft;draft.flush().catch(()=>{});if(stop)draft.stop();}},
  async retryDraft() {
    const draft=this.__draft;if(!draft||this.data.saving||this.data.draftConfirming)return;
    if(draft.conflicted())return wx.showActionSheet({itemList:['保留当前填写','使用云端草稿'],success:result=>{
      if(this.__draft===draft&&this.alive())draft.resolve(result.tapIndex===0).catch(e=>this.setData({error:P.degradeMessage(e)}));}});
    try {await draft.flush();}catch(e){if(this.alive())this.setData({error:P.degradeMessage(e)});}
  },
  input(e) {
    if(this.data.saving||this.data.draftConfirming)return;
    const key = e.currentTarget.dataset.key;
    if (FIELDS.concat(EXTRA).some(f => f.key === key)) this.setData({ ['form.' + key]: e.detail.value,error:'' });
    if(key==='expressionStyle')this.styleTags(e.detail.value);
    this.changedDraft();
  },
  styleTags(value) {const values=String(value||'').split(/[、，,；;\s]+/).filter(Boolean);this.setData({expressionTags:['专业','通俗','不过度承诺'].map(label=>({label,selected:values.includes(label)}))});},
  toggleStyle(e) {if(this.data.saving||this.data.draftConfirming)return;const value=e.currentTarget.dataset.value;if(!['专业','通俗','不过度承诺'].includes(value))return;const values=String(this.data.form.expressionStyle||'').split(/[、，,；;\s]+/).filter(Boolean);const next=values.includes(value)?values.filter(v=>v!==value):values.concat(value);const text=next.join('、');if(text.length<=500){this.setData({'form.expressionStyle':text});this.styleTags(text);this.changedDraft();}},
  enabled(e) {if(this.data.saving||this.data.draftConfirming)return;this.setData({ 'form.enabled': !!e.detail.value });this.changedDraft();},
  close() { if (!this.data.saving) {this.flushDraft(true);this.__draft=null;this.__pendingCloneKind=null;this.setData({ editing: false, form: {}, editId: '', error: '',draftStatus:'',draftConfirming:false });this.showView(this.data.digitalPersona?'detail':'home'); } },
  async save() {
    if (!this.alive() || this.data.saving || (this.data.editId ? !this.canEditPersona(this.data.rows.find(row=>row.id===this.data.editId)) : !this.data.canCreate)) return;
    const body = { enabled: !!this.data.form.enabled };
    for (const field of FIELDS.concat(EXTRA)) {
      const value = String(this.data.form[field.key] || '').trim();
      if ((field.required && !value) || value.length > field.max) { this.setData({ error: field.required && !value ? '请填写姓名' : field.label + '最多' + field.max + '字' }); return; }
      body[field.key] = value;
    }
    LEGACY.forEach(k=>{if(Object.prototype.hasOwnProperty.call(this.data.form,k))body[k]=this.data.form[k];});
    const guard = http.requestGuard('character-save');
    this.setData({ saving: true, error: '' });
    try {
      if(!this.__draft)throw Error('请重新打开定位编辑页');
      if(!this.data.draftConfirming)this.__draft.change(body);
      const saved = await this.__draft.publish();
      if (!guard() || !this.alive()) return;
      if(!saved||saved.id==null)throw Error('保存结果待确认，请刷新人物库');
      this.__draft=null;
      this.setData({ saving: false, editing: false, form: {}, editId: '',digitalPersona:{...saved,id:String(saved.id),enabled:saved.enabled!==false},canManage:this.canEditPersona(saved) });
      this.showView('detail');
      const rows=await this.load();
      if(!guard()||!this.alive())return;
      if(this.__pendingCloneKind&&saved&&rows&&rows.some(row=>row.id===String(saved.id)&&row.enabled)) {
        const kind=this.__pendingCloneKind;this.__pendingCloneKind=null;
        this.openDigital({currentTarget:{dataset:{id:String(saved.id),kind}}});
      }
    } catch (e) { if (guard() && this.alive()) this.setData({ saving: false, error: P.degradeMessage(e) }); }
  },
  use(e) {
    if (!this.alive()) return;
    const id=e&&e.currentTarget.dataset.id||this.data.digitalPersona&&this.data.digitalPersona.id;
    const row = this.data.rows.find(r => r.id === String(id));
    if (row && row.enabled) wx.navigateTo({ url: '/pages/studio/index?view=remix&persona=' + encodeURIComponent(row.id) });
  },
  openCloneEntry(e) {
    if(!this.alive()||this.data.cloneBusy||this.data.cloneRetry||this.data.loading||this.data.saving)return;
    const kind=e.currentTarget.dataset.kind;if(!['AVATAR','VOICE'].includes(kind))return;
    this.setData({cloneEntryKind:kind,keyword:''});this.filter();
    const people=this.data.rows.filter(row=>row.enabled&&this.canEditPersona(row));
    if(people.length) {
      const selected=people.find(row=>this.data.digitalPersona&&row.id===this.data.digitalPersona.id)||people[0];
      this.openDigital({currentTarget:{dataset:{id:selected.id,kind}}});
    } else if(this.data.canCreate&&!this.data.error) {
      this.__pendingCloneKind=kind;
      this.edit({currentTarget:{dataset:{}}});
    }else wx.showToast({title:'请联系管理员新增人物',icon:'none'});
  },
  addClone(e) {if(this.data.canManage&&this.data.digitalPersona&&this.data.digitalPersona.enabled)this.openDigital(e);else this.openCloneEntry(e);},
  chooseDigitalPerson(e) {
    if(this.data.cloneBusy||this.data.cloneRetry)return;
    const resources=this.data.view==='resources';
    const person=this.data.digitalPeople[Number(e.detail.value)];
    if (person) return this.openDigital({ currentTarget: { dataset: { id: person.id, kind: this.data.cloneKind } } }, resources);
  },
  openDigital(e, resourcesOnly = false) {
    if(!this.alive()||this.data.cloneBusy||(!resourcesOnly&&this.data.cloneRetry))return;
    const id=e.currentTarget.dataset.id||this.data.digitalPersona&&this.data.digitalPersona.id;
    const row=this.data.rows.find(r=>r.id===String(id));if(!row)return;
    const kind=['AVATAR','VOICE'].includes(e.currentTarget.dataset.kind)?e.currentTarget.dataset.kind:'AVATAR';
    this.__cloneFile=null;this.__clonePreview=null;this.resetAudioPreview();this.__cloneTitleAuto=true;
    this.setData({digitalPersona:row,canManage:this.canEditPersona(row),digitalPersonIndex:Math.max(0,this.data.digitalPeople.findIndex(person=>person.id===row.id)),cloneEntryKind:kind,cloneRows:[],visibleCloneRows:[],avatarCloneRows:[],cloneListError:'',avatarCount:0,voiceCount:0,canUseDigital:false,cloneKind:kind,cloneTitle:(row.name.slice(0,9)+' · '+(kind==='AVATAR'?'视频分身':'克隆声音')+' 1'),cloneUploadId:'',canReplayUpload:false,cloneReceiptPending:false,cloneConsented:false,cloneQuote:null,cloneRetry:false,cloneError:'',cloneFileName:'',cloneUploadStatus:'',cloneSelecting:false,cloneUploading:false,clonePreviewOpen:false,cloneAudioPath:'',cloneVideoPath:'',cloneVideoPoster:'',cloneFileMeta:'',clonePreviewError:'',cloneCreatedNotice:''});
    this.__cloneAttempt = null;
    if (resourcesOnly) {
      this.setData({ resourceFilter: 'ALL' });
      this.showView('resources');
      return this.loadClones();
    }
    const receipt = this.pendingReceipt(this.receiptKey(row.id,kind));
    if (receipt) this.setData({cloneReceiptPending:true,cloneFileName:receipt.name,cloneError:'文件已传完，可重试确认。'});
    const attempt=wx.getStorageSync(studio.scopedKey('zs-clone-attempt:'+row.id));
    this.__cloneAttempt=attempt&&attempt.key&&attempt.body?attempt:null;
    if(this.__cloneAttempt){const body=attempt.body;this.setData({cloneKind:body.kind,cloneTitle:body.title,cloneUploadId:body.sourceUploadId||'',cloneConsented:true,cloneRetry:true});}
    this.showView(this.data.cloneKind==='AVATAR'?'avatar':this.data.canManage&&row.enabled?'voice':'resources');
    this.loadClones();if(this.data.canManage&&row.enabled)this.loadQuote();
  },
  async loadClones(accept) {
    const valid=()=>typeof accept!=='function'||accept();
    const person=this.data.digitalPersona;if(!person)return;
    const guard=http.requestGuard('character-clones');this.setData({cloneLoading:true,cloneListError:''});
    try{const rows=await api.clones.list(person.id);if(valid()&&guard()&&this.alive()&&this.data.digitalPersona&&this.data.digitalPersona.id===person.id){this.setData({cloneRows:P.rowsOf(rows).filter(r=>r&&r.id!=null&&r.mock!==true&&r.demo!==true).map(r=>({...r,id:String(r.id)})),cloneLoading:false});this.filterClones();if(this.__cloneTitleAuto&&!this.data.cloneRetry&&['avatar','voice'].includes(this.data.view))this.suggestCloneTitle();this.scheduleRefresh();}}
    catch(e){if(valid()&&guard()&&this.alive()&&this.data.digitalPersona&&this.data.digitalPersona.id===person.id)this.setData({cloneLoading:false,cloneListError:P.degradeMessage(e)});}
  },
  async loadQuote() {
    const kind=this.data.cloneKind,guard=http.requestGuard('clone-quote');this.setData({cloneQuote:null});
    try{const quote=await api.clones.quote(kind);if(guard()&&this.alive()&&kind===this.data.cloneKind)this.setData({cloneQuote:quote});}
    catch(e){if(guard()&&this.alive())this.setData({cloneQuote:{available:false,message:P.degradeMessage(e)}});}
  },
  chooseKind(e) {this.openDigital(e);},
  readyPair() {return this.data.cloneRows.some(r=>r.ready&&r.kind==='AVATAR')&&this.data.cloneRows.some(r=>r.ready&&r.kind==='VOICE');},
  canDefaultClone(row) {
    if (!row.ready || row.isDefault) return false;
    if (row.canSetDefault !== undefined) return row.canSetDefault === true;
    // Older servers exposed the default route to management roles only.
    return this.data.canManage && this.data.digitalPersona?.enabled === true
      && ['sales-lead', 'boss', 'owner'].includes(auth.currentApiPost()?.roleCode);
  },
  setDefaultClone(e) { return this.manageClone(e, 'default'); },
  renameClone(e) { return this.manageClone(e, 'rename'); },
  deleteClone(e) { return this.manageClone(e, 'delete'); },
  async manageClone(e, action) {
    const view = this.data.view;
    if (view !== 'resources' && !(view === 'avatar' && action === 'default')) return;
    if (!this.alive() || this.__hidden || this.data.cloneBusy || this.data.cloneLoading
        || this.data.cloneRetry || this.data.cloneRefreshing) return;
    const personId = this.data.digitalPersona?.id;
    const id = String(e.currentTarget.dataset.id || '');
    const findRow = () => this.data.cloneRows.find(row => String(row.id) === id);
    const allowed = row => row && (action === 'default' ? this.canDefaultClone(row)
      : action === 'rename' ? row.canRename === true : row.canDelete === true);
    const row = findRow();
    if (!personId || !allowed(row)) return;
    const operation = { confirming: action !== 'default' };
    this.__cloneManagement = operation;
    const ownsLock = () => this.__cloneManagement === operation && this.alive();
    const samePerson = () => ownsLock() && this.data.digitalPersona?.id === personId;
    this.setData({ cloneBusy: true, cloneError: '' });
    try {
      let title;
      if (operation.confirming) {
        const options = action === 'rename'
          ? { title: '修改资源名称', editable: true, content: row.title, placeholderText: '输入资源名称', confirmText: '保存' }
          : { title: '删除资源', content: '删除后，此资源将从人物资源和新任务选项中移除，历史任务和已生成的作品会保留。', confirmText: '删除', confirmColor: '#a33b2b' };
        const reply = await new Promise((resolve, reject) => wx.showModal({ ...options, success: resolve, fail: reject }));
        operation.confirming = false;
        if (!reply.confirm || !samePerson() || this.__hidden || this.data.view !== 'resources' || !allowed(findRow())) return;
        if (action === 'rename') {
          title = String(reply.content || '').trim();
          if (!title || title.length > CLONE_TITLE_LIMIT) return this.setData({ cloneError: CLONE_TITLE_ERROR });
          if (title === findRow()?.title) return;
        }
      }
      let updated;
      if (action === 'default') await api.clones.setDefault(id);
      else if (action === 'delete') {
        if (await api.clones.remove(id) !== true) throw Error('删除结果待确认，请刷新后重试');
      } else {
        updated = await api.clones.rename(id, title);
        if (String(updated?.id ?? '') !== id) throw Error('改名结果待确认，请刷新后重试');
      }
      if (!samePerson()) return;
      const rows = this.data.cloneRows;
      if (action === 'delete') {
        if (this.data.previewAudioId === 'clone-' + id) this.resetAudioPreview();
        this.setData({ cloneRows: rows.filter(item => String(item.id) !== id) });
      } else if (action === 'default') {
        this.setData({ cloneRows: rows.map(item => item.kind === row.kind
          ? { ...item, isDefault: String(item.id) === id } : item) });
      } else {
        this.setData({ cloneRows: rows.map(item => String(item.id) === id ? { ...item, ...updated, id } : item) });
      }
      this.filterClones();
      if (!this.__hidden) await this.loadClones();
    } catch (error) {
      if (samePerson()) this.setData({ cloneError: P.degradeMessage(error) });
    } finally {
      if (ownsLock()) {
        this.__cloneManagement = null;
        this.setData({ cloneBusy: false });
      }
    }
  },
  stopRefresh() {if(this.__refreshTimer)clearTimeout(this.__refreshTimer);this.__refreshTimer=null;},
  cancelCloneRefresh() {
    this.stopRefresh();
    const operation=this.__cloneRefresh;
    this.__cloneRefresh=null;
    if(!this.__closed&&this.data.cloneRefreshing)this.setData({cloneRefreshing:false,...(operation?.reading?{cloneLoading:false}:{})});
  },
  refreshingRows() {return this.data.view==='avatar'?this.data.avatarCloneRows:this.data.cloneRows;},
  scheduleRefresh() {
    this.stopRefresh();
    if(this.__hidden||!this.alive()||this.__cloneRefresh||!['avatar','resources'].includes(this.data.view)
      ||!this.refreshingRows().some(r=>['SUBMITTING','RUNNING'].includes(r.status)||(r.status==='READY'&&!r.ready)))return;
    this.__refreshTimer=setTimeout(()=>this.refreshAll(),8000);
  },
  refreshAll() {return this.refreshCloneStatuses();},
  async refreshCloneStatuses(id) {
    const person=this.data.digitalPersona?.id,view=this.data.view;
    if(this.__hidden||!this.alive()||!person||!['avatar','resources'].includes(view)||this.__cloneRefresh)return;
    if(this.data.cloneBusy||this.data.cloneRetry)return this.scheduleRefresh();
    const rows=this.refreshingRows().filter(r=>r.status!=='FAILED'&&!(r.status==='READY'&&r.ready)&&(id==null||String(r.id)===id));
    const operation=this.__cloneRefresh={};
    const valid=()=>this.__cloneRefresh===operation&&!this.__hidden&&this.alive()
      &&this.data.digitalPersona?.id===person&&this.data.view===view;
    this.setData({cloneRefreshing:true});
    let failures=0;
    try {
      for(const row of rows) {
        if(!valid())return;
        try{await api.clones.refresh(row.id);}catch(_){failures++;}
      }
      if(!valid())return;
      this.setData({cloneRefreshError:failures?'部分制作状态暂未查到，请稍后再试':''});
      operation.reading=true;
      await this.loadClones(valid);
    } finally {
      if(this.__cloneRefresh===operation){
        const active=valid();
        this.__cloneRefresh=null;
        if(active){this.setData({cloneRefreshing:false});this.scheduleRefresh();}
      }
    }
  },
  cloneTitle(e) {if(!this.data.cloneRetry){this.__cloneTitleAuto=false;this.setData({cloneTitle:e.detail.value});}},
  consent(e) {
    if(this.data.cloneBusy||this.data.cloneRetry||(!this.__cloneFile&&!this.data.cloneUploadId))return;
    this.setData({cloneConsented:e.detail.value.includes('authorized'),cloneError:''});
  },
  receiptKey(person,kind) {
    const post = auth.currentApiPost();
    if (!post?.userId || !post.orgId || !post.postId) return '';
    return 'zs-clone-receipt:'+JSON.stringify([http.tenantId(),post.orgId,post.userId,post.postId,person,kind].map(String));
  },
  pendingReceipt(key) {
    if (!key) return null;
    const cached = this.__pendingReceipt?.key === key ? this.__pendingReceipt : null;
    if (cached && !cached.stored) return cached.source;
    try { return wx.getStorageSync(key) || null; } catch { return cached?.source || null; }
  },
  rememberReceipt(key,source) {
    this.__pendingReceipt = {key,source,stored:false};
    try { wx.setStorageSync(key,source); this.__pendingReceipt.stored = true; } catch {}
  },
  forgetReceipt(key,source) {
    if (!source) return;
    const same = other => other && (source.assetId ? other.assetId === source.assetId : other.uploadId === source.uploadId);
    if (this.__pendingReceipt?.key === key && same(this.__pendingReceipt.source)) this.__pendingReceipt = null;
    if (key) {
      try { if (same(wx.getStorageSync(key))) wx.removeStorageSync(key); } catch {}
    }
  },
  replaceCloneFile() { return this.uploadClone(true); },
  async uploadClone(replace) {
    const {digitalPersona,cloneKind:kind} = this.data;
    if(!this.alive()||!this.data.canManage||this.data.cloneBusy||this.data.cloneRetry||!digitalPersona||digitalPersona.enabled===false)return;
    const person = digitalPersona.id;
    const key = this.receiptKey(person,kind);
    if (!key) return this.setData({cloneError:'请重新选择当前岗位再上传素材'});
    const pending = this.pendingReceipt(key);
    if (pending && replace !== true) return this.submitCloneFile();
    const guard = http.requestGuard('clone-picker');
    const alive = () => guard() && this.alive() && this.receiptKey(this.data.digitalPersona?.id,this.data.cloneKind) === key;
    this.setData({cloneBusy:true,cloneSelecting:true,cloneError:''});
    try {
      const file = await require('./clone-upload').choose(kind,alive);
      if (!alive() || !this.data.canManage || this.data.digitalPersona.enabled === false) return;
      this.forgetReceipt(key,pending);
      this.resetAudioPreview();
      this.__cloneFile = {file,key};
      this.__clonePreview = null;
      this.setData({
        cloneUploadId:'',canReplayUpload:false,cloneConsented:false,cloneReceiptPending:false,
        cloneFileName:file.name,cloneFileMeta:(file.sizeBytes/1024/1024).toFixed(1)+' MiB',
        cloneVideoPath:kind==='AVATAR'?file.path:'',cloneAudioPath:kind==='VOICE'?file.path:'',
        cloneVideoPoster:'',clonePreviewError:'',cloneUploadStatus:'',cloneUploadElapsed:0,cloneUploadPhase:0
      });
    } catch (error) {
      if (alive() && !error.cancelled) this.setData({cloneError:P.degradeMessage(error)});
    } finally {
      if (alive()) { this.setData({cloneBusy:false,cloneSelecting:false}); this.scheduleRefresh(); }
    }
  },
  async submitCloneFile() {
    const {digitalPersona,cloneKind:kind} = this.data;
    if(!this.alive()||!this.data.canManage||this.data.cloneBusy||this.data.cloneRetry||!digitalPersona||digitalPersona.enabled===false)return;
    const person = digitalPersona.id;
    const key = this.receiptKey(person,kind);
    let pending = this.pendingReceipt(key);
    const selection = this.__cloneFile;
    if (!key || (!pending && (!this.data.cloneConsented || !this.data.cloneQuote?.available || selection?.key !== key))) return;
    const guard = http.requestGuard('clone-upload');
    const active = () => guard() && this.alive() && this.receiptKey(this.data.digitalPersona?.id,this.data.cloneKind) === key;
    const alive = () => active() && this.data.canManage && this.data.digitalPersona.enabled !== false &&
      (!selection || (this.__cloneFile === selection && this.data.cloneConsented));
    this.resetAudioPreview();
    this.setData({cloneBusy:true,cloneError:'',cloneUploadId:'',canReplayUpload:false,
      cloneReceiptPending:!!pending,cloneUploadElapsed:0,cloneUploadPhase:pending?3:0,cloneUploadStatus:''});
    let tick;
    const progress = (phase, status, state = {}) => {
      if (!alive()) return;
      if (state.selected || phase >= 3) {
        if (!tick) tick = this.startUploadClock(alive);
        tick();
        this.setData({cloneSelecting:false,cloneUploading:true});
      }
      this.setData({cloneUploadPhase:phase,cloneUploadStatus:status});
    };
    try {
      const upload = require('./clone-upload');
      const uploaded = pending ? await upload.confirmReceipt(pending,alive,progress) :
        await upload(selection.file,kind,person,alive,progress,source => {
          if (alive()) { pending = source; this.rememberReceipt(key,source); }
        });
      if(alive()) {
        this.forgetReceipt(key,pending);
        this.__cloneFile = null;
        this.__clonePreview = uploaded.preview;
        this.setData({cloneReceiptPending:false,cloneConsented:!!selection&&this.data.cloneConsented,cloneUploadId:uploaded.id,cloneFileName:uploaded.name,canReplayUpload:!!uploaded.preview,
          cloneFileMeta:(uploaded.size/1024/1024).toFixed(1)+' MiB',cloneUploadStatus:'素材已上传'});
        if (!this.data.cloneQuote?.available) this.loadQuote();
      }
    } catch (error) {
      if(alive()) {
        const code = Number(error.code);
        const transient = code === -1 || code === 408 || code === 429 || code === 1114000012 || (code >= 500 && code < 600);
        const rejected = pending && code > 0 && !transient;
        if (rejected) { this.forgetReceipt(key,pending); pending = null; }
        const reason = error.cancelled ? '' : P.degradeMessage(error);
        const message = pending && code === -1 ? '文件已传完，网络恢复后可重试确认。' : reason;
        if (pending || rejected || code === 403) this.__cloneFile = null;
        this.setData({cloneReceiptPending:!!pending,cloneFileName:pending?.name||this.__cloneFile?.file.name||'',
          cloneConsented:!!this.__cloneFile&&this.data.cloneConsented,cloneError:message,cloneUploadStatus:'',
          ...(!pending&&!this.__cloneFile?{cloneVideoPath:'',cloneAudioPath:'',cloneFileMeta:''}:{})});
      }
    } finally {
      if (tick && this.__uploadTick === tick) this.stopUploadClock();
      if(active()){this.setData({cloneBusy:false,cloneUploading:false});this.scheduleRefresh();}
    }
  },
  async replayUpload() {
    const source = this.__clonePreview;
    if (!source || !this.alive() || this.data.cloneBusy || this.__clonePreviewLoading || source.uploadId !== this.data.cloneUploadId) return;
    const session = http.sessionGuard();
    if (source.assetId) {
      const valid = () => session() && this.alive() && this.__clonePreview === source && source.uploadId === this.data.cloneUploadId;
      this.__clonePreviewLoading = true;
      try {
        const path = await require('./clone-upload').previewSource(source,valid);
        if (!valid()) return;
        if (source.kind === 'AVATAR') { this.setData({cloneVideoPath:path,clonePreviewError:''});this.previewCloneVideo(); }
        else { this.setData({cloneAudioPath:path});this.playAudioPreview('upload',path); }
      } catch (error) { if (valid()) this.setData({cloneError:P.degradeMessage(error)}); }
      finally { this.__clonePreviewLoading = false; }
      return;
    }
    wx.navigateTo({url:'/pages/studio/characters/transfer?mode=replay',
      success:r => { if (session() && this.__clonePreview === source) r.eventChannel.emit('preview',source); },
      fail:() => { if (session()) this.setData({cloneError:'回放页未能打开，请重试'}); }});
  },
  startUploadClock(alive) {
    this.stopUploadClock();
    const start = Date.now();
    const tick = () => {
      if (this.__uploadTick !== tick) return;
      if (!alive()) return this.stopUploadClock();
      const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
      if (!this.__hidden && seconds !== this.data.cloneUploadElapsed) this.setData({cloneUploadElapsed:seconds});
    };
    this.__uploadTick = tick;
    this.__uploadTimer = setInterval(tick, 1000);
    return tick;
  },
  stopUploadClock() {
    if (this.__uploadTimer != null) clearInterval(this.__uploadTimer);
    this.__uploadTimer = null;
    this.__uploadTick = null;
  },
  previewCloneVideo() {
    if(!this.alive()||!this.data.cloneVideoPath)return;
    this.pauseAudioPreview();
    let top=24;try{top=(wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync()).statusBarHeight||24;}catch(_){}
    if(wx.createVideoContext)wx.createVideoContext('clone-source-video',this).pause();
    this.setData({clonePreviewOpen:true,clonePreviewTop:top,clonePreviewError:''});
  },
  closeClonePreview() {
    if(wx.createVideoContext)wx.createVideoContext('clone-preview-player',this).stop();
    this.setData({clonePreviewOpen:false});
  },
  preventPreviewScroll() {},
  cloneVideoError() {if(this.alive())this.setData({clonePreviewError:'素材暂时无法播放，请重新打开预览'});},
  async createClone() {
    if(!this.data.canManage||!this.alive()||this.data.cloneBusy||!this.data.digitalPersona||this.data.digitalPersona.enabled===false)return;
    const person=this.data.digitalPersona.id,quote=this.data.cloneQuote;
    if(!this.__cloneAttempt){
      const title = String(this.data.cloneTitle || '').trim();
      if(!title || title.length > CLONE_TITLE_LIMIT)return this.setData({cloneError:CLONE_TITLE_ERROR});
      if(!this.data.cloneConsented||(!this.data.cloneUploadId&&!this.__cloneFile))return this.setData({cloneError:'请选择素材并确认授权'});
      if(!quote||!quote.available)return this.setData({cloneError:quote&&quote.message||'请先获取制作价格'});
      if (!this.data.cloneUploadId) {
        await this.submitCloneFile();
        if (!this.alive() || !this.data.canManage || this.data.digitalPersona?.id !== person ||
          this.data.digitalPersona.enabled === false || !this.data.cloneUploadId || !this.data.cloneConsented ||
          this.data.cloneQuote !== quote || this.data.cloneTitle.trim() !== title) return;
      }
      this.__cloneAttempt={key:'clone-'+Date.now()+'-'+Math.floor(Math.random()*1e8),body:{kind:this.data.cloneKind,title,sourceUploadId:this.data.cloneUploadId,consentVersion:quote.consentVersion,confirmedCredits:quote.credits}};
      wx.setStorageSync(studio.scopedKey('zs-clone-attempt:'+person),this.__cloneAttempt);
    }
    const attempt=this.__cloneAttempt,guard=http.requestGuard('clone-create');this.setData({cloneBusy:true,cloneError:'',cloneRetry:true});
    try{
      const created=await api.clones.create(person,attempt.body,attempt.key);
      if(!guard()||!this.alive())return;
      wx.removeStorageSync(studio.scopedKey('zs-clone-attempt:'+person));this.__cloneAttempt=null;
      this.__clonePreview=null;
      this.pauseAudioPreview();
      this.__cloneTitleAuto=true;
      const stayingOnAvatar=attempt.body.kind==='AVATAR'&&this.data.view==='avatar';
      this.setData({cloneUploadId:'',canReplayUpload:false,cloneReceiptPending:false,cloneFileName:'',cloneFileMeta:'',cloneConsented:false,cloneRetry:false,cloneBusy:false,cloneVideoPath:'',cloneVideoPoster:'',cloneAudioPath:'',cloneUploadStatus:'',clonePreviewError:'',clonePreviewOpen:false,
        resourceFilter:attempt.body.kind,cloneCreatedNotice:created&&created.status==='FAILED'?'制作未成功，请查看下方状态':'已提交“'+attempt.body.title+'”，可继续新增'});
      if(!stayingOnAvatar)this.showView('resources');
      this.loadClones();
    }catch(e){if(guard()&&this.alive()){
      // 明确的本地拒绝尚未外呼，可修改后重提；网络未知保留完整原请求以安全回读。
      if([1072000010,1072000011,1072000013,1072000015,1072000016,1114000001,403].includes(Number(e.code))){wx.removeStorageSync(studio.scopedKey('zs-clone-attempt:'+person));this.__cloneAttempt=null;this.setData({cloneRetry:false});this.loadQuote();}
      this.setData({cloneBusy:false,cloneError:P.degradeMessage(e)});
    }}
  },
  refreshClone(e) {return this.refreshCloneStatuses(String(e.currentTarget.dataset.id));},
  useDigital() {
    const person=this.data.digitalPersona;
    if(this.alive()&&person&&person.enabled&&this.readyPair())wx.navigateTo({url:'/pages/studio/index?view=digital&persona='+encodeURIComponent(person.id)});
    else this.setData({cloneError:'请先准备同一人物名下已就绪的数字分身和克隆声音'});
  },
  filterClones() {
    const rows=this.data.cloneRows,kind=this.data.resourceFilter;
    const displayRows = rows.map(row => ({
      ...row, canRename: row.canRename === true, canDelete: row.canDelete === true, canSetDefault: this.canDefaultClone(row)
    }));
    const visibleCloneRows = displayRows.filter(row => kind === 'ALL' || row.kind === kind);
    const avatarCloneRows = displayRows.filter(row => row.kind === 'AVATAR');
    this.setData({ visibleCloneRows, avatarCloneRows, avatarCount: avatarCloneRows.length,
      voiceCount: rows.filter(row => row.kind === 'VOICE').length, canUseDigital: !!this.data.digitalPersona?.enabled && this.readyPair() });
  },
  changeResourceFilter(e) {const kind=e.currentTarget.dataset.kind;if(['ALL','AVATAR','VOICE'].includes(kind)){this.setData({resourceFilter:kind});this.filterClones();}},
  suggestCloneTitle() {
    const kind=this.data.cloneKind,prefix=this.data.digitalPersona.name.slice(0,9)+' · '+(kind==='AVATAR'?'视频分身':'克隆声音')+' ';
    const titles=this.data.cloneRows.filter(row=>row.kind===kind).map(row=>row.title);let n=titles.length+1;
    while(titles.includes(prefix+n))n++;this.setData({cloneTitle:prefix+n});
  },
  playAudioPreview(key,url) {
    if(!this.alive()||!url)return;
    if(wx.createVideoContext)wx.createVideoContext('clone-source-video',this).pause();
    if(!this.__previewAudio)this.__previewAudio=require('./audio-preview').create({createAudio:()=>wx.createInnerAudioContext(),valid:()=>this.alive(),onChange:patch=>this.setData(patch)});
    this.__previewAudio.toggle(key,url);
  },
  toggleSourceAudio() {this.playAudioPreview('upload',this.data.cloneAudioPath);},
  seekAudioPreview(e) {if(this.__previewAudio)this.__previewAudio.seek(e.currentTarget.dataset.id,e.detail.value);},
  pauseAudioPreview() {if(this.__previewAudio)this.__previewAudio.pause();},
  resetAudioPreview() {if(this.__previewAudio)this.__previewAudio.destroy();this.__previewAudio=null;this.setData({previewAudioId:'',previewAudioPlaying:false,previewAudioLoading:false,previewAudioProgress:0,previewAudioPosition:'00:00',previewAudioDuration:'00:00',previewAudioError:''});},
  audition(e) {
    const row=this.data.cloneRows.find(r=>String(r.id)===String(e.currentTarget.dataset.id));if(!this.alive()||!row||!row.ready||!row.demoUrl)return;
    this.playAudioPreview('clone-'+row.id,row.demoUrl);
  }
});
