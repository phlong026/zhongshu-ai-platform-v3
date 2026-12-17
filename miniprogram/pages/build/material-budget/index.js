const { materials } = require('../../../api/franchise/engineering');
const auth = require('../../../api/auth');
const http = require('../../../api/http');
const Nav = require('../../../utils/page-navigation');
const Budget = require('./model');
const initial = { budget:null, error:'', quoteNotice:'', rows:[], totalText:'—', editing:false, reason:'',
  editable:false, review:false, loading:false, busy:false, panel:'', uncertain:false };
// Hold the original idempotency key only in this active appointment's memory.
let pending = { identity:'', projects:new Map() };
const actions = { SAVE:'保存草稿', CONFIRM:'确认预算', REQUEST:'申请预算变更', APPROVE:'确认变更', REJECT:'退回变更' };
const scope = () => {
  const post = auth.currentApiPost() || {};
  return JSON.stringify([http.sessionGeneration(),http.tenantId(),http.currentPostId(),post.userId,
    post.orgId,post.tenantId,post.postId,post.roleCode,post.permissions]);
};

Page({
  data: { ...initial },
  onLoad(options) {
    this.project = /^[1-9]\d{0,18}$/.test(options.id) ? options.id : '';
    this.nextKey = 0;
  },
  onShow() { this.active = true; return this.load(); },
  onHide() {
    this.active = false;
    if (this.data.editing && !this.data.busy) {
      this.draft = { rows:this.data.rows, reason:this.data.reason, revision:this.data.budget.revision, identity:this.identity };
    }
    this.setData({ ...initial });
  },
  onUnload() { this.active = false; this.draft = null; this.ticket = null; },
  valid() { return this.active && this.identity === scope(); },
  async load() {
    const identity = this.identity = scope();
    const token = this.read = (this.read || 0) + 1;
    const alive = () => this.valid() && this.read === token;
    if (pending.identity !== identity) pending={identity,projects:new Map()};
    this.ticket=pending.projects.get(this.project);
    this.setData({ ...initial, loading:true });
    try {
      const post = auth.currentApiPost() || {};
      if (!this.project || !post.postId || String(post.postId) !== String(http.currentPostId())
          || post.orgType !== 'store') throw Error('请从本公司工程项目打开');
      const source = await materials.budget(this.project);
      if (!alive()) return;
      const budget = Budget.detail(source,this.project);
      const editable = source.canEdit === true && ['engineer','project-manager'].includes(post.roleCode)
        && post.permissions?.includes('franchise:engineering:write') && !['ARCHIVED','DELIVERED'].includes(source.projectStatus);
      const review=!!(editable && source.canReview);
      // Any different revision supersedes the retry, but is not proof our previous write won.
      if (this.ticket && (!editable || (budget.request && !review)
          || this.ticket.body.revision !== budget.revision)) this.clearTicket();
      const retry=this.ticket?.body;
      const local=this.draft?.identity === identity && this.draft.revision === budget.revision ? this.draft : null;
      const restore=editable && !budget.request && (retry || local);
      const lines=restore ? (restore.lines || restore.rows) : (source.draft || []).map(Budget.line);
      this.nextKey = Math.max(this.nextKey,lines.length);
      this.setData({ budget, editable, review, loading:false,
        editing:!!(editable && (['EMPTY','DRAFT'].includes(budget.state) || restore)),
        reason:retry?.reason || restore?.reason || '', ...Budget.editor(lines),
        uncertain:!!retry, error:retry ? '上次提交结果待核对，请重试原提交或刷新预算' : '' });
      this.draft = null;
    } catch (e) {
      if (alive()) this.setData({ ...initial, error:e.msg || e.message || '读取预算失败，请重试' });
    }
  },
  clearTicket() {
    if (pending.identity===this.identity && pending.projects.get(this.project)===this.ticket)
      pending.projects.delete(this.project);
    this.ticket=null;
  },
  canEdit() { return this.valid() && this.data.editing && this.data.editable && !this.data.busy && !this.ticket; },
  apply(lines) { this.setData({ ...Budget.editor(lines), error:'' }); },
  add() {
    if (!this.canEdit()) return;
    if (this.data.rows.length >= 100) return this.setData({error:'最多填写 100 项材料'});
    this.apply([...this.data.rows,{...Budget.line(),key:this.nextKey++}]);
  },
  remove(e) {
    if (!this.canEdit()) return;
    this.apply(this.data.rows.filter(row => row.key !== Number(e.currentTarget.dataset.key)));
  },
  input(e) {
    if (!this.canEdit()) return;
    const {key,field} = e.currentTarget.dataset;
    if (!Budget.fields.includes(field)) return;
    this.apply(this.data.rows.map(row => row.key === Number(key) ? {...row,[field]:e.detail.value} : row));
  },
  note(e) {
    if (this.valid() && !this.data.busy && !this.ticket) this.setData({reason:e.detail.value});
  },
  async quote() {
    if (!this.canEdit()) return;
    const token=this.read;
    this.setData({busy:true,error:'',quoteNotice:''});
    try {
      const rows=await materials.budgetQuote(this.project);
      if (!this.valid() || this.read !== token) return;
      const {added,notice}=Budget.importQuote(rows,this.data.rows);
      if (!added.length) throw Error(notice || '未找到可核实的公司采购材料明细，请手动新增');
      if (added.length+this.data.rows.length>100) throw Error('合计超过 100 项，请手动补充');
      this.apply([...this.data.rows,...added.map(item=>({...item,key:this.nextKey++}))]);
      this.setData({quoteNotice:notice});
    } catch (e) {
      if (this.valid() && this.read===token) this.setData({error:e.msg || e.message || '读取原报价失败，请重试'});
    } finally {
      if (this.valid() && this.read===token) this.setData({busy:false});
    }
  },
  change() {
    if (!this.valid() || !this.data.editable || this.data.budget?.state!=='CONFIRMED' || this.data.busy) return;
    this.nextKey=this.data.budget.current.lines.length;
    this.setData({editing:true,panel:'',reason:'',...Budget.editor(this.data.budget.current.lines)});
  },
  cancelEdit() { if (this.canEdit()) this.setData({editing:false,reason:'',error:''}); },
  toggle(e) {
    if (!this.valid() || this.data.busy) return;
    const panel=e.currentTarget.dataset.panel;
    this.setData({panel:panel===this.data.panel?'':panel});
  },
  original(e) {
    if (!this.valid()) return;
    const row=this.data.budget?.costs?.[Number(e.currentTarget.dataset.index)];
    if (row?.url) Nav.open(row.url);
  },
  async submit(e) {
    const { budget, editable, review, editing, rows, reason, busy }=this.data;
    if (!this.valid() || !editable || !budget || busy || this.ticket) return;
    const action=e.currentTarget.dataset.action;
    const allowed=budget.request ? (review ? ['APPROVE','REJECT'] : [])
      : editing ? (budget.current ? ['REQUEST'] : ['SAVE','CONFIRM']) : [];
    if (!allowed.includes(action)) return;
    const lines=budget.request ? [] : rows.map(Budget.line);
    const issue=budget.request ? '' : Budget.validate(lines,action==='SAVE');
    if (issue) return this.setData({error:issue});
    if (['REQUEST','REJECT'].includes(action) && !reason.trim()) return this.setData({error:'请填写变更或退回原因'});
    const body={revision:budget.revision,action,lines,reason:reason.trim()};
    const token=this.read;
    if (action!=='SAVE') {
      this.setData({busy:true});
      const content = action==='CONFIRM' ? '确认后原预算锁定，调整需通过预算变更。'
        : action==='APPROVE' ? '确认本次申请，现行总预算将调整为 '+budget.request.formatted+'。'
          : action==='REQUEST' ? '提交给项目负责人确认，确认前仍按原预算执行。' : '退回本次申请，现行预算不变。';
      const yes=await new Promise(resolve=>wx.showModal({title:actions[action],content,confirmText:'确定',
        success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
      if (!this.valid() || this.read!==token) return;
      if (!yes) return this.setData({busy:false});
    }
    this.ticket = { body, key:'material-budget-'+Date.now()+'-'+Math.floor(Math.random()*1e8) };
    pending.projects.set(this.project,this.ticket);
    return this.send();
  },
  retry() {
    if (this.valid() && this.data.editable && this.data.uncertain && !this.data.busy && this.ticket)
      return this.send();
  },
  async send() {
    const ticket=this.ticket, token=this.read;
    const alive=()=>this.valid() && this.ticket===ticket && this.read===token;
    this.setData({busy:true,error:'',uncertain:false});
    try {
      const revision=await materials.saveBudget(this.project,ticket.body,ticket.key);
      if (!alive()) return;
      if (Number(revision)!==Number(ticket.body.revision)+1) throw Error('需核对原预算');
      this.clearTicket();
      this.draft=null;
      wx.showToast({title:ticket.body.action==='SAVE'?'草稿已保存':'已提交',icon:'success'});
      return this.load();
    } catch (e) {
      if (!alive()) return;
      if (e.code && Number(e.code)>=400 && Number(e.code)!==500 && Number(e.statusCode||0)<500) {
        this.clearTicket();
        const error=e.msg || e.message || '预算已更新，请核对后再提交';
        if (e.postInvalid || [401,403,1115000000].includes(Number(e.code))) this.setData({...initial,error});
        else this.setData({busy:false,error});
      } else this.setData({busy:false,uncertain:true,error:'结果待核对，请重试原提交或刷新预算'});
    }
  }
});
