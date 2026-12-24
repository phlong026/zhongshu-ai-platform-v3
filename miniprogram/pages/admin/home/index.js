const base = require('../owner-page')('home');
const Dashboard = require('../dashboard');
const Home = require('../../../utils/home-metrics');
const OwnerPeriod = require('../../../utils/owner-home-period');
const scope = require('../../../utils/api-scope');
const http = require('../../../api/http');
const nav = require('../../../utils/page-navigation');
const sourceUrl = require('../../../utils/home-source-url');
const accounting = require('../accounting/model');
const Workspace = require('../owner-workspace');
const todos = require('../../../utils/platform-todos-page');
const WRPage = require('../../../utils/work-reports-page');
const denied = e => e?.postInvalid || [e?.code,e?.status,e?.statusCode].some(c => [401,403,1103000002].includes(Number(c)));
const emptyFinance = () => ({profitReview:null, moreBusy:false, moreError:'', finance:Dashboard.financeSummary(), financeWindow:null, cashError:'', projectError:'', contributions:[], overdueRows:[], cashLoading:false});

const basePath = '/franchise/finance/workbench';
async function readContribution(row) {
  const id = accounting.id(row.id);
  const item = {id,title:row.title,owner:row.owner || '待分配',url:'/pages/admin/accounting/index?projectId='+id};
  if (!id) return {...item,value:'待核对',url:''};
  try {
    const result = await http.get(basePath+'/projects/'+id+'/accounting');
    accounting.view(result,id);
    const profit = Dashboard.amount(result.projectContributionProfitCents,true);
    return {...item,...(accounting.id(result.contractId) && profit.known ? profit : {value:'查看核算'})};
  } catch (error) {
    if (denied(error)) throw error;
    return {...item,value:'暂不可用',failed:true};
  }
}

// 只展示本岗位可见的来源；工资待核仅指向项目或提示财务核对，不带出工资单信息。
function reviewRow(item) {
  const project = accounting.id(item?.projectId);
  const {sourceType,reason} = item || {};
  const titles = {CONTRIBUTION:'本版或上版项目贡献利润缺失',OVER_ALLOCATED:'项目分摊超过原应付',
    BUSINESS_DATE:'应付缺少业务日期',ATTRIBUTION:'费用归属待确认',WAGE_REFERENCE:'工资来源待核对',
    COMMISSION_LINK:'工资和项目提成未能对应'};
  const title = titles[reason];
  if (!title || typeof title !== 'string') throw Error('待核原因不完整');
  if (sourceType === 'PAYABLE' && accounting.id(item.id)) {
    return {title,source:'应付原单 ' + accounting.id(item.id)};
  }
  if (sourceType === 'PROJECT_SNAPSHOT' && project && accounting.id(item.id) && accounting.id(item.version)) {
    return {title,source:'项目核算原单 ' + accounting.id(item.id) + ' · V' + accounting.id(item.version),
      url:'/pages/admin/accounting/index?projectId=' + project};
  }
  if (sourceType === 'PAYROLL_MATCH' && project) {
    return {title,source:'项目 ' + project + ' · 请财务核工资原单',url:'/pages/admin/accounting/index?projectId=' + project};
  }
  if (['PROJECT_SNAPSHOT','PAYROLL','PAYROLL_MATCH'].includes(sourceType)) return {title,source:'请财务核对原单'};
  throw Error('待核来源不完整');
}

Page({
  ...base,
  data:{...base.data, ...emptyFinance(), board:Dashboard.homeMetrics(), projectStatus:[], overviewError:'', expandedFunds:false, ownerReport:null,
    ownerRange:'month', ownerRangeLoading:false, ownerRangeError:'', ownerWindow:null,
    heroPreview:null,
    ownerArea:'home', ownerHomeMounted:false, ownerPanels:[], ownerWorkspaceVisible:false, ownerWorkspaceAccess:'', navigationIndex:10},
  onLoad(options={}) {
    base.onLoad.call(this, options);
    const key=Workspace.scope();
    this.resetOwnerWorkspace(key,key?Workspace.areaOf(options.area):'home');
  },
  onShow() {
    const key=Workspace.scope();
    if (this.data.ownerWorkspaceAccess) {
      if (String(http.currentPostId())===this.__ownerInvalidPost)return;
      if (!key) {this.setData({ownerWorkspaceAccess:'switch'});return;}
      this.__ownerInvalidPost=null;
      this.setData({ownerWorkspaceAccess:''});
    }
    if (!key&&this.__ownerWorkspaceScope&&!Workspace.hasOwnerPost()) {
      this.clearOwnerWorkspaceForPost('switch');
      return;
    }
    const changed=key!==this.__ownerWorkspaceScope;
    if (changed) {
      this.resetOwnerScope(scope());
      this.resetOwnerWorkspace(key,'home');
    }
    const area=this.data.ownerArea, top=key&&!changed&&this.__ownerWorkspacePaused&&this.__ownerWorkspaceScroll[area];
    this.__ownerWorkspacePaused=false;
    const restore=(key&&changed)||top?{area,scope:key,top:top||0}:null;
    if (restore) this.__ownerWorkspaceRestore=restore;
    this.setData({ownerWorkspaceVisible:true,...(area==='home'?this.ownerHomePeriodPatch():{})},
      restore?()=>this.restoreOwnerWorkspaceScroll(restore):undefined);
    if (area==='home') this.showOwnerHome();
  },
  onHide() {
    this.__ownerWorkspacePaused=true;
    this.cancelOwnerWorkspaceScroll();
    this.setData({ownerWorkspaceVisible:false});
    this.pauseOwnerHome();
  },
  onUnload() {
    this.cancelOwnerWorkspaceScroll();
    todos.invalidate(this);
    WRPage.invalidate(this, 'ownerReport', 'BIZ');
    base.onUnload.call(this);
  },
  ownerWorkspacePostRecovery({phase,status,invalidPostId,visible}) {
    const id=String(invalidPostId||'');
    if (phase==='begin') {
      if (!id||(!this.__ownerWorkspaceScope&&this.__ownerInvalidPost!==id))return;
      this.__ownerInvalidPost=id;
      this.clearOwnerWorkspaceForPost('recovering');
      return;
    }
    if (phase!=='end'||this.__ownerInvalidPost!==id)return;
    if (visible&&Workspace.scope()&&String(http.currentPostId())!==id) this.onShow();
    else this.setData({ownerWorkspaceAccess:status==='retry'?'retry':'switch'});
  },
  clearOwnerWorkspaceForPost(access) {
    this.pauseOwnerHome();
    this.cancelOwnerWorkspaceScroll();
    this.resetOwnerScope('');
    this.__ownerWorkspaceScope='';
    this.__ownerWorkspaceEpoch=(this.__ownerWorkspaceEpoch||0)+1;
    this.__ownerWorkspaceScroll={};this.__navigationScrollTop=0;
    delete this.options.area;
    this.setData({ownerWorkspaceAccess:access,ownerWorkspaceVisible:false,ownerHomeMounted:false,ownerPanels:[],ownerArea:'home',navigationIndex:10});
  },
  retryOwnerWorkspacePost() {
    if (this.data.ownerWorkspaceAccess==='retry'&&String(http.currentPostId())===this.__ownerInvalidPost)
      require('../../../api/auth').recoverPostInvalid(this.__ownerInvalidPost).catch(()=>{});
  },
  openRecoveredWorkbench(){if(this.data.ownerWorkspaceAccess==='switch')nav.home();},
  resetOwnerWorkspace(key,area) {
    this.cancelOwnerWorkspaceScroll();
    this.__ownerWorkspaceScope=key;
    this.__ownerWorkspaceEpoch=(this.__ownerWorkspaceEpoch||0)+1;
    this.__ownerWorkspaceScroll={};
    this.__navigationScrollTop=0;
    this.setData({...this.ownerWorkspacePatch(area,[],false),ownerOverviewKey:[this.__ownerWorkspaceEpoch]});
  },
  ownerWorkspacePatch(area,panels,homeMounted) {
    if (area!=='home'&&!panels.some(p=>p.area===area)) panels=panels.concat({area,id:this.__ownerWorkspaceEpoch+':'+area});
    // 深层详情触发的路由回退从当前面板恢复，外部旧入口仍可独立访问。
    if (this.__ownerWorkspaceScope) {
      if (area==='home') delete this.options.area;
      else this.options.area=area;
    }
    return {ownerArea:area,ownerPanels:panels,ownerHomeMounted:homeMounted||area==='home',navigationIndex:Workspace.tabIndexes[area]};
  },
  hasWorkspaceSubpage() {
    const key=Workspace.scope();
    // 由后台恢复到其他有效任职时，即使点回正在看的标签也要重新绑定数据。
    return !!key&&key!==this.__ownerWorkspaceScope;
  },
  switchWorkspaceTab(tab) {
    if (this.data.ownerWorkspaceAccess) return true;
    if (!tab.key.startsWith('owner-')) return false;
    const next=tab.key.slice(6), key=Workspace.scope();
    if (!key||!Object.hasOwn(Workspace.tabIndexes,next)) return false;
    const changed=key!==this.__ownerWorkspaceScope;
    if (changed) {
      this.pauseOwnerHome();
      this.resetOwnerScope(scope());
      this.resetOwnerWorkspace(key,'home');
    }
    const {ownerArea:current,ownerPanels,ownerHomeMounted}=this.data;
    if (next===current) {
      if (changed&&next==='home') {
        const restore=this.__ownerWorkspaceRestore={area:next,scope:key,top:0};
        this.setData(this.ownerHomePeriodPatch(),()=>this.restoreOwnerWorkspaceScroll(restore));
        this.showOwnerHome();
      }
      return true;
    }
    if (current==='home') this.pauseOwnerHome();
    this.cancelOwnerWorkspaceScroll();
    const restore={area:next,scope:key,top:this.__ownerWorkspaceScroll[next]||0};
    this.__ownerWorkspaceRestore=restore;
    this.__navigationScrollTop=restore.top;
    const patch=this.ownerWorkspacePatch(next,ownerPanels,ownerHomeMounted);
    if (next==='home') Object.assign(patch,this.ownerHomePeriodPatch());
    this.setData(patch,()=>this.restoreOwnerWorkspaceScroll(restore));
    if (next==='home') this.showOwnerHome();
    return true;
  },
  onPageScroll(e) {
    if (this.__ownerWorkspaceRestore||!this.data.ownerWorkspaceVisible||!Number.isFinite(e.scrollTop))return;
    const top=Math.max(0,e.scrollTop);
    this.__navigationScrollTop=top;
    if (this.__ownerWorkspaceScope===Workspace.scope()) this.__ownerWorkspaceScroll[this.data.ownerArea]=top;
  },
  ownerWorkspaceTouch(e){if(e?.currentTarget?.dataset?.pane===this.data.ownerArea)this.cancelOwnerWorkspaceScroll();},
  cancelOwnerWorkspaceScroll() {
    const restore=this.__ownerWorkspaceRestore;
    if (restore?.timer) clearTimeout(restore.timer);
    this.__ownerWorkspaceRestore=null;
  },
  restoreOwnerWorkspaceScroll(restore) {
    if (this.__ownerWorkspaceRestore!==restore||this.data.ownerArea!==restore.area
        ||!this.data.ownerWorkspaceVisible||Workspace.scope()!==restore.scope)return;
    const done=()=>{if(this.__ownerWorkspaceRestore===restore)this.cancelOwnerWorkspaceScroll();};
    if (typeof wx.pageScrollTo!=='function')return done();
    restore.timer=setTimeout(done,300);
    // complete 可先于桥上的滚动事件；短暂忽略换栏前产生的旧事件。
    // 正在看本栏的人一开始触摸，就恢复记录，不拦截任何手势。
    const complete=()=>{
      if(this.__ownerWorkspaceRestore!==restore)return;
      clearTimeout(restore.timer);
      restore.timer=setTimeout(done,90);
    };
    try {wx.pageScrollTo({scrollTop:restore.top,duration:0,complete});}
    catch (_) {done();}
  },
  pauseOwnerHome() {
    base.onHide.call(this);
    todos.invalidate(this);
    WRPage.invalidate(this, 'ownerReport', 'BIZ');
    const state=this.data.platformTodos;
    if (state?.status==='loading'||state?.refreshing) this.setData({platformTodos:{...state,
      status:state.status==='loading'?'idle':state.status,refreshing:false}});
  },
  ownerHomePeriodPatch() {
    const period=Home.currentPeriod(), day=OwnerPeriod.request(this.data.ownerRange).asOf;
    if(this.__ownerDay===day&&this.platPeriod===period)return {};
    this.__ownerDay=day;
    this.platPeriod=period;
    this.__ownerToday=this.__ownerResult=this.__ownerDue=null;
    this.financeCurrentReady=false;
    this.cashRequest=this.reviewRequest=this.ownerRangeRequest=null;
    return {...emptyFinance(), board:Dashboard.homeMetrics(), ownerWindow:null,overviewError:'',
      ownerRangeLoading:false,heroPreview:null,ownerRangeError:'',...(this.data.desk?{'desk.period':period}:{})};
  },
  showOwnerHome() {
    base.onShow.call(this);
    if(this.data.homeFinanceTab==='ledger')this.reloadFinance();
    else {
      this.loadOwnerPeriod();
      this.retryOwnerReport();
    }
  },
  switchOwnerReportType(e) {
    WRPage.load(this, { key: 'ownerReport', line: 'BIZ', mode: 'overview', reportType: e.detail?.type });
  },
  retryOwnerReport() {
    WRPage.load(this, { key: 'ownerReport', line: 'BIZ', mode: 'overview', reportType: this.data.ownerReport?.reportType });
  },
  cancelOwnerReads() {
    this.cashRequest=this.reviewRequest=this.ownerRangeRequest=null;
    base.cancelOwnerReads.call(this);
  },
  resetOwnerScope(key) {
    base.resetOwnerScope.call(this,key);
    WRPage.invalidate(this, 'ownerReport', 'BIZ', 'DAILY', true);
    this.__ownerToday=this.__ownerResult=this.__ownerDue=null;
    this.financeCurrentReady=false;
    this.platPeriod=Home.currentPeriod();this.__ownerDay=OwnerPeriod.request('month').asOf;
    this.setData({...emptyFinance(), board:Dashboard.homeMetrics(), ownerRange:'month',ownerWindow:null,ownerRangeLoading:false,
      ownerRangeError:'',heroPreview:null,overviewLoading:false,projectStatus:[], overviewError:'', expandedFunds:false});
  },
  refreshPlatView() {
    base.refreshPlatView.call(this);
    if (this.displayedProjects === this.ownerProjects) return;
    this.displayedProjects = this.ownerProjects;
    const rows = this.ownerProjects, key = this.ownerHomeScope;
    const statuses = list => list.map(row => Dashboard.status(row.attention_reason,row.note));
    const preview = (rows || []).slice(0,3);
    this.setData({projectStatus:statuses(preview)});
    if (!preview.some(row => row.attention_reason == null)) return;
    const current = () => !this.__ownerHidden && this.ownerProjects === rows && scope() === key;
    Dashboard.focusStatus('engineering',preview,Home.currentPeriod(),Home.details).then(list => {
      if (current()) this.setData({projectStatus:statuses(list)});
    }).catch(error => { if (current() && denied(error)) this.invalidateOwnerAccess(error); });
  },
  changeOwnerRange(e) {
    const range=e.detail?.value??e.currentTarget.dataset.range,key=Workspace.scope();
    if (!OwnerPeriod.validRange(range)||range===this.data.ownerRange||this.data.ownerArea!=='home'||
        this.__ownerHidden||!key||this.ownerHomeScope!==key) return;
    const today=this.ownerHomePeriodPatch(), ledger=this.data.homeFinanceTab==='ledger';
    const shown=ledger?this.data.financeWindow:this.data.ownerWindow;
    const values=ledger?this.data.finance:this.data.board;
    // Display only: the underlying metric/detail state is still cleared before the request.
    const names={day:'今日',week:'本周',month:'本月',year:'本年'};
    const heroPreview=today.board?null:shown?.range===this.data.ownerRange&&shown.asOf===this.__ownerDay
      ?{label:'仍显示'+names[shown.range]+'数据',large:values.large,counts:values.counts}:this.data.heroPreview;

    this.__ownerResult=null;
    this.ownerRangeRequest=this.cashRequest=this.reviewRequest=null;
    this.setData({...today,ownerRange:range,ownerWindow:null,financeWindow:null,profitReview:null,
      board:Dashboard.homeMetrics(this.__ownerToday,null,this.__ownerDue),finance:Dashboard.financeSummary(),
      heroPreview,ownerRangeLoading:!ledger,cashLoading:ledger,ownerRangeError:'',cashError:'',moreBusy:false,moreError:''});
    return this.data.homeFinanceTab==='ledger'?this.reloadFinance(true):this.loadOwnerPeriod(false);
  },
  overview(e) {
    const {month,result,clear,error,loading}=e.detail;
    if (this.__ownerHidden||month!==this.platPeriod||scope()!==this.ownerHomeScope) return;
    if(clear&&!result) this.__ownerToday=null;
    if(result) this.__ownerToday=result;
    this.setData({overviewError:error,overviewLoading:loading,
      board:Dashboard.homeMetrics(this.__ownerToday,this.__ownerResult,this.__ownerDue)});
  },
  async loadOwnerPeriod(refreshCurrent=true) {
    const key=Workspace.scope();
    if (!key||key!==this.ownerHomeScope||this.__ownerHidden||this.data.ownerArea!=='home')return;
    this.setData(this.ownerHomePeriodPatch());
    const selected=OwnerPeriod.request(this.data.ownerRange), includeCurrent=refreshCurrent||this.__ownerDue?.asOf!==selected.asOf;
    const selection=JSON.stringify([key,selected.range,selected.asOf,includeCurrent]);
    if(this.ownerRangeRequest?.selection===selection)return this.ownerRangeRequest.promise;
    const request=this.ownerRangeRequest={scope:key,selection};
    const current=()=>this.ownerReadCurrent('ownerRangeRequest',request)&&this.data.homeFinanceTab==='operating'&&
      this.data.ownerRange===selected.range;
    this.setData({ownerRangeLoading:true,ownerRangeError:''});
    request.promise=OwnerPeriod.home(http,selected,includeCurrent).then(data=>{
      if(!current())return;
      this.__ownerResult=OwnerPeriod.readOverview(data,selected);
      if(includeCurrent){
        const metric=data.metrics.projectDueAmount, verified=this.__ownerResult.verified;
        const view=OwnerPeriod.metric('projectDueAmount',metric,verified);
        this.__ownerDue=view.known||view.reviewCount?{asOf:selected.asOf,metric,verified}:null;
      }
      this.setData({ownerWindow:this.__ownerResult.window,ownerRangeLoading:false,
        heroPreview:null,
        board:Dashboard.homeMetrics(this.__ownerToday,this.__ownerResult,this.__ownerDue)});
    }).catch(error=>{
      if(!current())return;
      if(OwnerPeriod.denied(error))return this.invalidateOwnerAccess(error);
      this.__ownerResult=null;
      if(includeCurrent)this.__ownerDue=null;
      this.setData({ownerWindow:null,ownerRangeLoading:false,
        board:Dashboard.homeMetrics(this.__ownerToday,null,this.__ownerDue),
        heroPreview:null,
        ownerRangeError:OwnerPeriod.unavailable(error)?'当前服务暂不支持日周月年统计':'期间统计暂不可用'});
    }).finally(()=>{if(this.ownerRangeRequest===request)this.ownerRangeRequest=null;});
    return request.promise;
  },
  retryHome() {
    base.retryHome.call(this);
    this.selectComponent?.('#role-overview')?.load();
    if(this.data.homeFinanceTab==='ledger')return this.reloadFinance();
    return this.loadOwnerPeriod();
  },
  switchHomeFinanceTab(e) {
    const tab=e.currentTarget.dataset.tab;
    const key=Workspace.scope();
    if (tab===this.data.homeFinanceTab||!['operating','ledger'].includes(tab)||!key||
        key!==this.ownerHomeScope||this.data.ownerArea!=='home'||this.__ownerHidden)return;
    const day=this.ownerHomePeriodPatch(), ledger=tab==='ledger';
    // Change label and first-frame state together: separate bridge updates can show a dash in between.
    this.setData({...day,homeFinanceTab:tab,heroPreview:null,cashLoading:ledger,
      ownerRangeLoading:!ledger&&!this.__ownerResult,ownerRangeError:'',cashError:'',projectError:''});
    if (ledger) {
      WRPage.invalidate(this, 'ownerReport', 'BIZ');
      this.ownerRangeRequest=null;
      return this.reloadFinance();
    }
    this.cashRequest=this.reviewRequest=null;
    this.retryOwnerReport();
    if (!this.__ownerResult)return this.loadOwnerPeriod();
  },
  async reloadFinance(rangeOnly=false) {
    const key=Workspace.scope();
    if (this.data.homeFinanceTab!=='ledger'||!key||key!==this.ownerHomeScope||this.__ownerHidden) return;
    this.setData(this.ownerHomePeriodPatch());
    const period=this.platPeriod, selected=OwnerPeriod.request(this.data.ownerRange);
    const request=this.cashRequest={period,scope:key};
    const current=()=>this.ownerReadCurrent('cashRequest',request)&&this.data.ownerRange===selected.range;
    const handle=(error,patch)=>{
      if(!current())return;
      if(denied(error))this.invalidateOwnerAccess(error);
      else this.setData(patch);
    };
    const shown=this.data.financeWindow;
    const samePeriod=shown?.asOf===selected.asOf&&shown?.range===selected.range;
    this.setData({profitReview:null,cashLoading:true,cashError:'',projectError:'',moreBusy:false,moreError:'',
      ...(samePeriod?{}:{financeWindow:null,finance:Dashboard.financeSummary()})});
    const cash=http.get(basePath+'/cash-overview',OwnerPeriod.financeParams(selected)).then(data=>{
      if(!current())return;
      const financeWindow=OwnerPeriod.financeWindow(data,selected);
      if(!data.month)throw Error('收支数据不完整');
      this.setData({finance:Dashboard.financeSummary(data),financeWindow,heroPreview:null});
    }).catch(e=>handle(e,{cashError:'期间财务数据暂不可用',financeWindow:null,finance:Dashboard.financeSummary(),heroPreview:null}));
    // Finance pressure and project accounting stay on the present snapshot, independent of the pivot.
    const loads=[cash];
    if(rangeOnly!==true||!this.financeCurrentReady){
      const due=Home.overduePage(period,1,current,true).then(data=>{
        if (!current()||!data) return;
        const today=require('../../../utils/account').localDate();
        const overdueRows=data.rows.map(row=>({
          key:row.source_type+'-'+row.id,title:row.title,
          days:Math.floor((Date.parse(today)-Date.parse(row.date))/86400000),
          url:sourceUrl(row,'owner','dueReceipt',period,this.data.desk.actor.role),
          ...Dashboard.amount(row.amount_cents??row.amount)
        }));
        this.setData({overdueRows});
      }).catch(e=>handle(e,{overdueRows:[],projectError:'到期待收明细加载失败'}));
      const projects=Promise.resolve(this.__ownerHomeFlight?.projects).then(async()=>{
        if(!current())return;
        this.contributionSource=this.ownerProjects||[];
        this.contributionPage=1;
        const contributions=await Promise.all(this.contributionSource.slice(0,3).map(readContribution));
        if(current()&&contributions.some(item=>item.failed))this.setData({projectError:'部分项目核算加载失败'});
        if(current())this.setData({contributions});
      }).catch(e=>handle(e,{contributions:[],projectError:'项目核算加载失败'}));
      loads.push(Promise.all([due,projects]).then(()=>{if(current())this.financeCurrentReady=!this.data.projectError;}));
    }
    await Promise.all(loads);
    if(current())this.setData({cashLoading:false});
  },
  async moreContributions() {
    const request = this.cashRequest;
    const current = () => request && this.ownerReadCurrent('cashRequest',request);
    if (!current() || this.data.moreBusy || this.data.cashLoading) return;
    this.setData({moreBusy:true,moreError:''});
    try {
      const start = this.data.contributions.length;
      if (start >= this.contributionSource.length) {
        const next = await Home.teamFocus('engineering',Home.currentPeriod(),this.contributionPage+1);
        if (!current()) return;
        const seen = new Set(this.contributionSource.map(row => String(row.id)));
        if (!next.rows?.length || next.rows.some(row => seen.has(String(row.id)))) throw Error('项目列表已变化');
        this.contributionSource = this.contributionSource.concat(next.rows);
        this.contributionPage++;
      }
      const rows = await Promise.all(this.contributionSource.slice(start,start+3).map(readContribution));
      if (current()) this.setData({contributions:this.data.contributions.concat(rows),
        ...(rows.some(item => item.failed) ? {projectError:'部分项目核算加载失败'} : {})});
    } catch (error) {
      if (!current()) return;
      if (denied(error)) this.invalidateOwnerAccess(error);
      else this.setData({moreError:'项目列表有变化或加载失败，重新读取'});
    } finally {
      if (current()) this.setData({moreBusy:false});
    }
  },
  metric(e) {
    const {key,heroRange,heroTab}=e.currentTarget.dataset;
    if(heroRange&&(this.data.heroPreview||heroRange!==this.data.ownerRange||heroTab!==this.data.homeFinanceTab))return;
    const actor=Workspace.scope();
    if(!actor||this.ownerHomeScope!==actor||this.__ownerHidden||this.data.ownerArea!=='home')return;
    if(key==='profit'){
      if(this.data.finance.canReview)return this.reviewPage();
      return wx.showModal({title:'经营利润 · 管理口径',showCancel:false,
        content:(this.data.financeWindow?.label||'期间金额未核实')+'\n'+this.data.finance.explanation+
          '\n\n项目贡献利润按结项确认日期计入，修订只计差额；公司费用按原应付业务日计入。'});
    }
    if(['net','received','paid'].includes(key))return this.openLedger(e);
    if(OwnerPeriod.canReadKey(key)){
      const window=key==='projectDueAmount'?this.__ownerDue&&OwnerPeriod.request(this.data.ownerRange,this.__ownerDue.asOf):this.data.ownerWindow;
      const item=[...this.data.board.large,...this.data.board.business,...this.data.board.engineering].find(item=>item.key===key);
      if(window&&item?.known)nav.open(OwnerPeriod.detailUrl(key,window));
      return;
    }
    if(key==='materialDifference')return;
    nav.open(Home.detailUrl('owner',key,this.platPeriod)+(key==='dueReceipt'?'&overdue=1':''));
  },
  closeReview() {
    this.reviewRequest = null;
    this.setData({profitReview:null});
  },
  async reviewPage(e) {
    const cash = this.cashRequest, {canReview,reviewCount} = this.data.finance, window=this.data.financeWindow;
    if (!cash || !window || !this.ownerReadCurrent('cashRequest',cash) || !canReview || this.data.profitReview?.busy) return;
    const pageSize = 5, pageNo = Number(e?.currentTarget?.dataset?.page ?? 1);
    if (!Number.isInteger(pageNo) || pageNo < 1 || (pageNo - 1) * pageSize >= reviewCount) return;
    const request = this.reviewRequest = {};
    const current = () => this.reviewRequest===request&&this.ownerReadCurrent('cashRequest',cash)&&this.data.financeWindow?.asOf===window.asOf&&this.data.financeWindow?.range===window.range;
    this.setData({profitReview:{busy:true}});
    try {
      const result = await http.get(basePath+'/profit-review',{...OwnerPeriod.financeParams(window),pageNo,pageSize});
      if (!current()) return;
      OwnerPeriod.financeWindow(result,window);
      const remaining = reviewCount - (pageNo - 1) * pageSize;
      if (result.pageNo !== pageNo || result.pageSize !== pageSize ||
        String(result.total) !== String(reviewCount) || !Array.isArray(result.list) ||
        result.list.length !== Math.min(pageSize,remaining)) throw Error('待核清单已变化');
      this.setData({profitReview:{rows:result.list.map(reviewRow),pageNo,more:remaining > pageSize}});
    } catch (error) {
      if (!current()) return;
      if (denied(error)) return this.invalidateOwnerAccess(error);
      this.setData({profitReview:{error:'待核来源暂不可用或已变化，点此刷新财务概况'}});
    }
  },
  openLedger(e) {
    const key=Workspace.scope();
    if (!key||this.ownerHomeScope!==key||this.data.homeFinanceTab!=='ledger'||!this.data.financeWindow) return;
    nav.open(OwnerPeriod.ledgerUrl(e.currentTarget.dataset.view==='summary'?'summary':'entries',this.data.financeWindow));
  },
  showFunds() { this.setData({expandedFunds:!this.data.expandedFunds}); },
  department(e) { if (!this.data.ownerWorkspaceAccess&&this.data.ownerArea==='home') this.selectComponent?.('#owner-navigation')?.go(e); }
});
