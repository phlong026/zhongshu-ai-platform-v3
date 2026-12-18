const A = require('../../../utils/account');
const P = require('../../../utils/platform-performance'); // 阶段 3 API 态（任务机在线；无 token/失败一律错误态，不回落本地演示）
const http = require('../../../api/http');
const {sourceLine} = require('./cycle-version');

const monthEnd = period => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);
const validPeriod = period => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(period || ''));
const originalContext = row => JSON.stringify([row.id,row.period,row.assigneeId,row.assigneeDept,row.type,row.revision]);

function taskRows(rows, staff) {
  const names = Object.fromEntries(staff.map(person => [person.id, person.name]));
  const labels = Object.fromEntries(P.TYPES.map(type => [type.id, type]));
  return rows.map(task => ({
    ...task,
    assigneeName: task.assigneeName || names[task.assigneeId] || '历史人员',
    typeLabel: task.typeLabel || labels[task.type]?.label || task.type,
    unit: task.unit || labels[task.type]?.unit || '',
    targetText: task.targetText || (task.type === 'manual' ? '反馈完成情况' : task.target + (labels[task.type]?.unit || '')),
    collectedText: task.collectedText || (task.type === 'manual' ? (task.manualDone ? '已提交凭证' : '待提交凭证') : task.collected + (labels[task.type]?.unit || '')),
    // Historical numeric file IDs stay discoverable; never re-open old local paths or arbitrary URLs.
    historicalPhotoIds: (task.manualDone?.photos || []).map(String).filter(value=>/^\d+$/.test(value)).join('、'),
    historyText: (task.history || []).slice(-1).map(row => row.action === 'reassign' ? '改派 ' + (names[row.from] || row.from) + ' → ' + (names[row.to] || row.to) : row.action === 'manual-complete' ? '已提交手动完成凭证' : '已派发给 ' + (names[row.to] || row.to)).join('')
  }));
}

Page({
  data: {
    ready: false, error: '', view: 'mine', createOpen: false, title: '绩效任务', myName: '', memberStaffId:'', period: '', periodEnd: '', tabs: [], rows: [], taskCount: 0, staff: [], types: P.TYPES, catalog: [], candidateStaff: [], originalTask: null,
    form: {}, assigneeIndex: 0, assigneeNeedsReselect: false, typeIndex: 0, previous: null, reassignTask: null, evidenceTask: null,
    evidence: { note: '' }, archive: null, archiveIndex: 0, archiveLabels: [], archiveVersion: null,
    canManage: false, submitting: false, taskOptionsOpen: false, taskOptions: [], taskOptionCount: 0, taskOptionsHeight: 0, taskQuery: '',
    reusableTasks: [], reuseBusy: false, reuseError: '', reusePeriod: '', reuseLoaded: false, membersFailed: false
  },
  onLoad(options) {
    this.messageTaskId=/^\d+$/.test(String(options.messageTask||''))?String(options.messageTask):'';
    this.requestedView = options.view || '';
    this.initialMemberStaffId = options.view === 'member' ? String(options.person || '') : '';
    this.requestedMemberStaffId = this.initialMemberStaffId;
    this.initialPeriod = validPeriod(options.period) ? options.period : '';
    this.requestedPeriod = this.initialPeriod;
    this.resetTaskForm();
    this.refresh();
  },
  onShow() { if (this.data.ready) this.refresh();
  },
  onUnload() {
    this.reuseGeneration = (this.reuseGeneration || 0) + 1;
    http.requestGuard('performance-tasks');
    http.requestGuard('performance-task-originals');
  },
  resetTaskForm() {
    const period = this.requestedPeriod || this.data.period || A.localDate().slice(0, 7);
    if (this.commandKeys) delete this.commandKeys.create;
    this.setData({
      form: { title: '', assigneeId: '', due: monthEnd(period), type: 'manual', target: '', presetId: 'custom' },
      assigneeIndex: 0, assigneeNeedsReselect: false, typeIndex: 0, sourceIndex: 0, previous: null, taskOptionsOpen: false, taskQuery: ''
    });
  },
  commandKey(action, payload) {
    const fingerprint = JSON.stringify([http.tenantId(), http.currentPostId(), http.sessionGeneration(),
      action, String(payload.id || ''), P.taskPayload(action, payload)]);
    const keys = this.commandKeys || (this.commandKeys = {});
    if (!keys[action] || keys[action].fingerprint !== fingerprint) {
      this.commandSequence = (this.commandSequence || 0) + 1;
      keys[action] = { fingerprint, key: 'performance-task-' + action + ':' + Date.now() + ':' + Math.random().toString(16).slice(2) + ':' + this.commandSequence };
    }
    return keys[action].key;
  },
  refresh() {
    const scope = JSON.stringify([http.tenantId(), http.currentPostId(), http.sessionGeneration()]);
    if (this.formScope && this.formScope !== scope) {
      this.reuseGeneration = (this.reuseGeneration || 0) + 1;
      this.setData({ reusableTasks: [], reuseBusy: false, reuseError: '', reuseLoaded: false, taskOptions: [] });
      this.resetTaskForm();
      this.setData({ready:false, createOpen:false, rows:[], archive:null, archiveVersion:null, originalTask:null, reassignTask:null, evidenceTask:null});
    }
    this.formScope = scope;
    if (P.online()) return this.refreshOnline();
    this.closeOriginals();
    this.setData({ ready: true, refreshing:false, error: '请先登录后端账号', rows: [], taskCount: 0, tabs: [], staff: [] });
  },
  openCycle() {
    const view = this.data.view;
    if (!P.online() || !['mine','team'].includes(view)) return;
    if (view === 'team' && !['boss','owner'].includes(P.apiPost()?.roleCode)) return;
    wx.navigateTo({url:'/pages/admin/tasks/cycle?scope=' + view + '&period=' + encodeURIComponent(this.data.period)});
  },
  writable() { if (this.data.view === 'member') { this.fail('成员绩效仅供查看'); return false; } return true; },
  manageTasks() { const post=P.apiPost();if(!post||!['boss','owner'].includes(post.roleCode)){this.fail('当前岗位无任务派发权限');return false;}return this.writable(); },
  displayArchive(summary, staff, index = 0) {
    const version = summary.archives[index];
    if (!version) return null;
    const lines = taskRows(P.safeParse(version.tasks, []).map(P.taskView), staff);
    return {...version, lines, completedCount: lines.filter(row => row.status === '已完成').length};
  },
  selectArchive(event) {
    const archiveIndex = Number(event.detail.value);
    if (!this.data.archive?.archives[archiveIndex]) return;
    this.setData({archiveIndex, archiveVersion:this.displayArchive(this.data.archive, this.data.staff, archiveIndex)});
  },
  openCreate() {
    if (this.manageTasks() && !this.data.frozen) this.setData({createOpen:true});
  },
  closeCreate() {
    if (this.busy) return;
    this.setData({createOpen:false});
    this.resetTaskForm();
    this.refreshAssignees();
  },
  refreshAssignees() {
    const {form, staff, catalog, membersFailed} = this.data;
    const department = catalog.find(row => row.id === form.type)?.department;
    const unique = new Map();
    staff.forEach(row => {
      if ((department ? row.dept === department : P.ROLE_DEPT[row.roleCode]) && !unique.has(row.id)) unique.set(row.id, row);
    });
    const candidateStaff = [...unique.values()];
    const match = candidateStaff.findIndex(row => String(row.id) === String(form.assigneeId || ''));
    const assigneeNeedsReselect = Boolean(form.assigneeId && match < 0 && !membersFailed) || this.data.assigneeNeedsReselect;
    const autoSelect = this.data.view === 'team' && !form.assigneeId && !assigneeNeedsReselect && candidateStaff.length === 1;
    this.setData({candidateStaff, assigneeChoices:[{name:'请选择责任人'},...candidateStaff.map(row => ({
      ...row, name:row.name + ' · ' + row.deptLabel
    }))], assigneeIndex:Math.max(0,match), assigneeNeedsReselect,
    'form.assigneeId':match >= 0 ? candidateStaff[match].id : autoSelect ? candidateStaff[0].id : membersFailed ? form.assigneeId : ''});
  },
  async refreshOnline() { // API 态：范围列表/归档在线渲染；成员=org 真源（Codex P1-3）
    const period = this.requestedPeriod || this.data.period || A.localDate().slice(0, 7);
    const requested = this.requestedView || this.data.view;
    const alive=http.requestGuard('performance-tasks');
    const post=P.apiPost(),canManage=!!post&&['boss','owner'].includes(post.roleCode);
    this.setData({canManage,refreshing:true});
    try {
      // 团队范围仅管理者可见可查——sales 等岗位点「团队任务」会被后端 1_116_000_000 拒绝，改落本人视角
      const view = requested === 'archive' ? 'archive' : requested === 'team' && canManage ? 'team' : requested === 'member' ? 'member' : 'mine';
      const [raw, roster, catalog] = await Promise.all([
        P.loadTasks(period, view === 'archive' && canManage ? 'team' : view, this.requestedMemberStaffId || undefined),
        canManage ? P.loadMembers().then(staff=>({staff,failed:false})).catch(()=>({staff:[],failed:true}))
          : Promise.resolve({staff:[],failed:false}),
        canManage && view === 'team' ? P.api.tasks.options().then(rows => Array.isArray(rows) ? rows.filter(row => row && row.id && row.department) : []).catch(() => []) : []
      ]);
      if(!alive())return;
      const staff=roster.staff;
      const displayStaff=staff.length?staff:raw.map(r=>({id:r.assigneeUserId,name:r.assigneeName,dept:r.assigneeDept}));
      this.apiStaff = staff;
      const archive = view === 'archive' ? P.archiveView(await P.api.tasks.archives(period)) : null;
      if(!alive())return;
      const rows = taskRows(raw, displayStaff);
      if (this.data.originalTask && !rows.some(row=>originalContext(row)===this.data.originalTask.context)) this.closeOriginals();
      if(this.messageTaskId)rows.sort((a,b)=>Number(String(b.id)===this.messageTaskId)-Number(String(a.id)===this.messageTaskId));
      const myName = this.data.myName || '当前成员';
      const title = view === 'mine' ? myName + ' · 我的绩效' : view === 'member' ? myName + ' · 绩效目标'
        : view === 'archive' ? '绩效任务归档' : '团队绩效任务';
      this.requestedView = '';
      const tabs = canManage ? [
        { id: 'team', label: '团队任务' },
        { id: 'mine', label: '我的任务' },
        { id: 'archive', label: '任务归档' }
      ] : [
        { id: 'mine', label: '我的任务' },
        { id: 'archive', label: '任务归档' }
      ];
      this.setData({
        ready: true, refreshing:false, error: '', view, title, myName, memberStaffId: this.requestedMemberStaffId || '',
        period, periodEnd: monthEnd(period), tabs: view === 'member' ? [] : tabs, rows, taskCount: rows.length,
        types: [P.TYPES[0], ...catalog],
        typeIndex: [P.TYPES[0], ...catalog].findIndex(row => row.id === this.data.form.type),
        catalog, sourceIndex: catalog.findIndex(row => row.id === this.data.form.type) + 1, sourceFailed: canManage && view === 'team' && !catalog.length,
        sourceChoices: [{ label: '本人反馈' }, ...catalog],
        frozen: raw.some(row=>row.frozen),
        staff, archive, archiveIndex: 0,
        archiveLabels: archive ? archive.archives.map((version,index)=>'版本 '+version.archiveNo+(index?'（历史）':'（最新）')) : [],
        archiveVersion: archive ? this.displayArchive(archive, displayStaff) : null,
        messageTaskId:this.messageTaskId||'',platPerf: true, membersFailed: roster.failed
      });
      this.refreshAssignees();
      this.updatePrevious();
      wx.setNavigationBarTitle({ title });
    } catch (error) {
      if(!alive())return;
      const msg = P.errorText(error);
      this.closeOriginals();
      this.setData({ error: msg, ready: true, refreshing:false, rows: [], taskCount:0, archive:null, archiveVersion:null, staff:[], candidateStaff:[] });
      wx.showToast({ title: msg, icon: 'none' });
    }
  },
  fail(message) { this.setData({ error: message }); wx.showToast({ title: message, icon: 'none' }); },
  tab(event) {
    if (this.busy) return;
    this.beginViewChange();
    this.requestedView = event.currentTarget.dataset.view;
    this.refresh();
  },
  month(event) {
    if (this.busy) return;
    this.reuseGeneration=(this.reuseGeneration||0)+1;
    this.requestedPeriod = event.detail.value;
    this.setData({ reusableTasks: [], reuseBusy: false, reuseError: '', reusePeriod: '', reuseLoaded: false, taskOptions: [] });
    this.resetTaskForm();
    this.beginViewChange();
    this.refresh();
  },
  beginViewChange() {
    this.originalScope = null;
    this.setData({ready:false,error:'',rows:[],taskCount:0,archive:null,archiveVersion:null,
      taskOptionsOpen:false,createOpen:false,originalTask:null,reassignTask:null,evidenceTask:null});
  },
  field(event) { this.setData({ ['form.' + event.currentTarget.dataset.key]: event.detail.value, error: '' }); },
  updateTaskOptions(query = this.data.taskQuery) {
    const keyword = String(query || '').trim();
    const reusable = this.data.reusableTasks.map(task => ({ id: 'reuse:' + task.id, kind: 'reuse', taskId: task.id,
      label: task.title, detail: '上月任务' + (task.assigneeName ? ' · ' + task.assigneeName : '') }));
    const metrics = this.data.types.filter(type => !type.manual).map(type => ({ id: 'type:' + type.id, kind: 'metric',
      type: type.id, label: type.label, detail: '业务指标 · ' + type.unit }));
    const options = reusable.concat(metrics).filter(option => !keyword || option.label.includes(keyword));
    this.setData({ taskQuery: keyword, taskOptions: options, taskOptionCount: options.length, taskOptionsHeight: Math.min(400, options.length * 112) });
  },
  async openTaskOptions() {
    if (!this.manageTasks() || this.data.submitting) return;
    this.setData({ taskOptionsOpen: true });
    this.updateTaskOptions('');
    await this.loadReusableTasks();
  },
  toggleTaskOptions() {
    if (this.data.taskOptionsOpen) this.setData({ taskOptionsOpen: false });
    else return this.openTaskOptions();
  },
  closeTaskOptions() { this.setData({ taskOptionsOpen: false }); },
  inputTask(event) {
    if (this.data.submitting || this.data.form.presetId !== 'custom') return;
    this.setData({ 'form.title': event.detail.value, error: '' });
  },
  retrySources() { return this.refreshOnline(); },
  selectSource(event) {
    if (!this.manageTasks() || this.data.submitting || this.data.form.presetId !== 'custom') return;
    const index = Number(event.detail.value);
    if (!Number.isInteger(index) || index < 0 || index > this.data.catalog.length) return;
    const source = this.data.catalog[index - 1];
    const type = source?.id || 'manual';
    if (type === this.data.form.type) return;
    this.setData({ sourceIndex: index, 'form.type': type, 'form.target': '', typeIndex: this.data.types.findIndex(row => row.id === type), error: '' });
    this.refreshAssignees();
    this.updatePrevious();
  },
  selectTaskOption(event) {
    if (!this.manageTasks() || this.data.submitting) return;
    const id = event.currentTarget.dataset.id;
    if (id === 'manual') {
      this.setData({ 'form.type': 'manual', 'form.presetId':'custom',
        'form.title':this.data.form.presetId === 'custom' ? this.data.form.title : '', 'form.target': '',
        typeIndex: 0, sourceIndex: 0, previous: null, taskOptionsOpen: false, error: '' });
      this.refreshAssignees();
      return;
    }
    const option = this.data.taskOptions.find(row => row.id === id);
    if (!option) return;
    if (option.kind === 'reuse') return this.useReusableTask({ currentTarget: { dataset: { id: option.taskId } } });
    const index = this.data.types.findIndex(type => type.id === option.type);
    this.setData({ typeIndex: index, sourceIndex: this.data.catalog.findIndex(row => row.id === option.type) + 1, 'form.type': option.type, 'form.title': option.label, 'form.presetId': option.type, 'form.target': '', taskOptionsOpen: false, error: '' });
    this.refreshAssignees();
    this.updatePrevious();
  },
  async loadReusableTasks() {
    if(!this.manageTasks()||this.data.reuseBusy)return;
    const period=P.previousPeriod(this.data.period);
    if (this.data.reuseLoaded && this.data.reusePeriod === period) return;
    const generation=this.reuseGeneration=(this.reuseGeneration||0)+1;
    const alive=http.sessionGuard();
    this.setData({reuseBusy:true,reuseError:'',reusePeriod:period,reusableTasks:[]});
    this.updateTaskOptions();
    try {
      const rows=await P.loadTasks(period,'team');
      if(!alive()||generation!==this.reuseGeneration)return;
      this.setData({reusableTasks:rows.filter(row=>row.type==='manual'||row.sourceLabel||this.data.catalog.some(source=>source.id===row.type)),reuseLoaded:true});
      this.updateTaskOptions();
    } catch(error) {if(alive()&&generation===this.reuseGeneration)this.setData({reuseError:P.errorText(error)});}
    finally {if(alive()&&generation===this.reuseGeneration)this.setData({reuseBusy:false});}
  },
  useReusableTask(event) {
    if(!this.manageTasks())return;
    const task=this.data.reusableTasks.find(row=>String(row.id)===String(event.currentTarget.dataset.id));
    if(!task)return;
    const index=this.data.staff.findIndex(person=>String(person.id)===String(task.assigneeId));
    const last=Number(monthEnd(this.data.period).slice(-2)),day=Math.min(Number(String(task.due||'').slice(-2))||last,last);
    this.setData({typeIndex:this.data.types.findIndex(row=>row.id===task.type),sourceIndex:this.data.catalog.findIndex(row=>row.id===task.type)+1,assigneeIndex:Math.max(0,index),assigneeNeedsReselect:index<0,previous:null,
      form:{presetId:'custom',title:task.title,assigneeId:index>=0?this.data.staff[index].id:'',type:task.type,target:task.type==='manual'?'':task.targetValue,due:this.data.period+'-'+String(day).padStart(2,'0')},
      error:index<0?'请选择本月责任人':'',taskOptionsOpen:false});
    this.refreshAssignees();
    wx.showToast({title:'已填入，请确认后派发',icon:'none'});
  },
  selectAssignee(event) {
    const index = Number(event.detail.value) - 1, person = this.data.candidateStaff[index];
    if (!person) return;
    this.setData({ assigneeIndex: index, assigneeNeedsReselect: false, 'form.assigneeId': person.id, taskOptionsOpen: false });
    this.updatePrevious();
  },
  updatePrevious() { // 在线态：上月参考取任务行自带 suggestion（API 真源），不再查本地账簿
    const form = this.data.form;
    if (!form.assigneeId || !form.type || this.data.membersFailed) return this.setData({ previous: null });
    const row = this.data.rows.find(item => item.assigneeId === form.assigneeId && item.type === form.type && item.suggestion);
    this.setData({ previous: row ? { period: row.suggestion.period, value: P.valueText(form.type, row.suggestion.value), unit: P.typeMeta(form.type).unit } : null });
  },
  async submitTask(event) {
    if (!this.manageTasks() || this.busy || this.data.frozen) return;
    if (P.online()) {
      this.busy = true;
      this.setData({ submitting: true, taskOptionsOpen: false });
      const alive = http.sessionGuard();
      try {
        const form = { ...this.data.form, ...(event&&event.detail&&event.detail.value||{}), period: this.data.period };
        if(!String(form.title||'').trim()||String(form.title).trim().length>60)throw {message:'请输入1–60字的任务内容'};
        form.title = String(form.title).trim();
        if(this.data.membersFailed)throw {message:'成员列表未加载成功，请重试'};
        if(!form.assigneeId)throw {message:this.data.assigneeNeedsReselect?'原责任人已不在名单，请重新选择':this.data.staff.length?'请选择责任人':'组织暂无成员，请先添加员工'};
        if(!/^\d{4}-\d{2}-\d{2}$/.test(form.due||'')||form.due<this.data.period+'-01'||form.due>monthEnd(this.data.period))throw {message:'截止日期须在任务月份内'};
        const person = this.data.candidateStaff.find(x => String(x.id) === String(form.assigneeId));
        if (!person) throw { message: '请选择有效责任人' };
        if (form.type !== 'manual') {
          const source = this.data.catalog.find(row => row.id === form.type);
          if (!source) throw { message: '指标未加载，请重试后派发' };
          if (form.presetId !== 'custom' && (form.presetId !== source.id || form.title !== source.label)) {
            throw { message: '标准指标不能修改名称或统计来源' };
          }
          if (source.department !== person.dept) throw { message: '此指标不适用于所选责任人的岗位' };
          if (P.toTargetCents(form.type, form.target) === null) throw {
            message: source.unit === '元' ? '请输入大于0的目标值，最多两位小数' : '目标值须为正整数'
          };
        }
        const payload = { ...form, assigneeName: person.name, assigneeDept: person.dept || 'business' };
        await P.perform('create', { ...payload, idem: this.commandKey('create', payload) });
        if (!alive()) return;
        this.setData({createOpen:false});
        this.resetTaskForm();
        this.refresh();
        wx.showToast({ title: '任务已派发', icon: 'success' });
      } catch (error) { if (alive()) this.fail(P.errorText(error)); }
      finally { this.busy = false; this.setData({ submitting: false }); }
      return;
    }
    this.fail('请先登录后端账号');
  },
  beginReassign(event) {
    if (this.data.view !== 'team' || !this.manageTasks()) return;
    const task = this.data.rows.find(row => row.id === event.currentTarget.dataset.id);
    if (!task || task.frozen) return;
    const reassignStaff = this.data.staff.filter(person => person.dept === task.assigneeDept && person.id !== task.assigneeId);
    if (!reassignStaff.length) return this.fail('没有其他可接手的在岗成员');
    this.setData({reassignTask:task, reassignStaff, reassignIndex:0});
  },
  selectReassign(event) { this.setData({reassignIndex:Number(event.detail.value)}); },
  cancelReassign() { this.setData({ reassignTask: null }); },
  async submitReassign(event) {
    if (!this.writable() || this.busy) return;
    if (P.online()) {
      this.busy = true;
      try {
        const person = this.data.reassignStaff[Number(this.data.reassignIndex)];
        if (!person) throw {message:'请选择新的责任人'};
        const payload = { id: this.data.reassignTask.id, assigneeUserId: person.id, assigneeName: person.name };
        await P.perform('reassign', { ...payload, idem: this.commandKey('reassign', payload) });
        delete this.commandKeys.reassign;
        this.setData({ reassignTask: null });
        this.refresh();
        wx.showToast({ title: '改派已留痕', icon: 'success' });
      } catch (error) { this.fail(P.errorText(error)); }
      finally { this.busy = false; }
      return;
    }
    this.fail('请先登录后端账号');
  },
  beginManual(event) {
    if (this.data.view !== 'mine') return;
    const task = this.data.rows.find(row => row.id === event.currentTarget.dataset.id);
    if (!task || task.type !== 'manual' || task.frozen) return;
    this.setData({evidenceTask:task, evidence:{note:task.manualDone?.note || ''}});
  },
  cancelManual() { this.setData({evidenceTask:null, evidence:{note:''}}); },
  evidenceNote(event) { this.setData({'evidence.note':event.detail.value,error:''}); },
  async openOriginals(event) {
    if (!this.data.ready || this.data.refreshing || this.data.error || (this.requestedView && this.requestedView !== this.data.view)
        || (this.requestedPeriod && this.requestedPeriod !== this.data.period)) return;
    const task = this.data.rows.find(row => row.id === event.currentTarget.dataset.id);
    if (!task || task.type === 'manual') return;
    const alive = http.requestGuard('performance-task-originals'), period = this.data.period, view = this.data.view;
    const context = originalContext(task);
    const current = () => alive() && this.data.period === period && this.data.view === view
      && this.data.originalTask?.context === context && this.data.rows.some(row=>originalContext(row)===context);
    this.originalScope = current;
    this.setData({originalTask:{context,id:task.id,title:task.title,loading:true}});
    try {
      const result = await P.api.tasks.originals(task.id);
      if (!current()) return;
      if (!result || originalContext(result) !== context || !Array.isArray(result.rows)) {
        this.closeOriginals();
        this.fail('任务已更新，请刷新后查看原单');
        return;
      }
      this.setData({originalTask:{context,id:task.id,title:task.title,
        rows:result.rows.map(row => sourceLine(row, P.apiPost()?.roleCode, task.unit))}});
    } catch (error) {
      if (current()) this.setData({'originalTask.loading':false,'originalTask.error':P.errorText(error)});
    }
  },
  closeOriginals() { this.originalScope = null; this.setData({originalTask:null}); },
  openSource(event) {
    if (!this.data.ready || this.data.refreshing || this.data.error || !this.originalScope?.()) return;
    const key = event.currentTarget.dataset.key;
    const url = this.data.originalTask?.rows?.find(row=>row.key===key)?.url;
    if (url) wx.navigateTo({ url, fail: () => this.fail('原单暂无法打开，请稍后重试') });
  },
  async completeManual(event) {
    if (this.data.view !== 'mine' || !this.data.evidenceTask || this.busy) return;
    if (P.online()) {
      this.busy = true;
      try {
        const note = String(event.detail.value.note || '').trim();
        if (!note) throw { message:'请填写一句完成说明' };
        const payload = { id: this.data.evidenceTask.id, note, keepPhotos:true };
        await P.perform('manual', { ...payload, idem: this.commandKey('manual', payload) });
        delete this.commandKeys.manual;
        this.cancelManual();
        this.refresh();
        wx.showToast({ title: '完成凭证已保存', icon: 'success' });
      } catch (error) { this.fail(P.errorText(error)); }
      finally { this.busy = false; }
      return;
    }
    this.fail('请先登录后端账号');
  },
  archive() { return this.saveArchive(false); },
  revise() { return this.saveArchive(true); },
  async saveArchive(revise) {
    if (this.busy || !this.manageTasks() || this.data.view !== 'archive' || !this.data.archive) return;
    if (revise ? !this.data.archive.needsRevision : this.data.archive.latest || !this.data.taskCount) return;
    this.busy = true;
    const alive = http.sessionGuard(), period = this.data.period;
    try {
      const confirm = await new Promise(resolve=>wx.showModal({
        title:revise?'生成修订版':'归档本月任务',
        content:revise?'保存最新业务结果，旧版不会被覆盖。':'保存当月结果，未完成不会变为已完成；归档后不能补填或改派。',
        confirmText:revise?'生成修订':'确认归档',success:answer=>resolve(answer.confirm),fail:()=>resolve(false)
      }));
      if (!confirm || !alive()) return;
      const action = revise?'revise':'archive', payload = {period};
      await P.perform(action,{...payload,idem:this.commandKey(action,payload)});
      if (!alive()) return;
      delete this.commandKeys[action];
      await this.refresh();
      wx.showToast({title:revise?'修订版已归档':'本月任务已归档',icon:'success'});
    } catch(error) { if (alive()) this.fail(P.errorText(error)); }
    finally { this.busy = false; }
  }
});
