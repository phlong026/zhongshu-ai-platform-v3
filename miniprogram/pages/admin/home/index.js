const base = require('../owner-page')('home');
const Dashboard = require('../dashboard');
const Home = require('../../../utils/home-metrics');
const scope = require('../../../utils/api-scope');
const http = require('../../../api/http');
const nav = require('../../../utils/page-navigation');
const sourceUrl = require('../../../utils/home-source-url');
const accounting = require('../accounting/model');
const Workspace = require('../owner-workspace');
const todos = require('../../../utils/platform-todos-page');
const denied = e => e?.postInvalid || [e?.code,e?.status,e?.statusCode].some(c => [401,403,1103000002].includes(Number(c)));
const emptyFinance = () => ({profitReview:null, moreBusy:false, moreError:'', finance:Dashboard.financeSummary(), cashError:'', projectError:'', contributions:[], overdueRows:[], cashLoading:false});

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
  data:{...base.data, ...emptyFinance(), board:Dashboard.metrics(), projectStatus:[], overviewError:'', expandedFunds:false,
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
    this.setData({ownerWorkspaceVisible:true,...(area==='home'?this.ownerHomeMonthPatch():{})},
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
        this.setData(this.ownerHomeMonthPatch(),()=>this.restoreOwnerWorkspaceScroll(restore));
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
    if (next==='home') Object.assign(patch,this.ownerHomeMonthPatch());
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
    const state=this.data.platformTodos;
    if (state?.status==='loading'||state?.refreshing) this.setData({platformTodos:{...state,
      status:state.status==='loading'?'idle':state.status,refreshing:false}});
  },
  ownerHomeMonthPatch() {
    const period=Dashboard.period(scope()), changed=this.platPeriod&&this.platPeriod!==period;
    this.platPeriod=period;
    const patch={periodText:Dashboard.monthLabel(period),latestPeriod:Home.currentPeriod()};
    if (changed) {
      this.cashRequest=null;this.reviewRequest=null;
      // 部门月选择共享，但快照不能跨月。切回首页和清理在同一帧提交。
      Object.assign(patch,emptyFinance(),{board:Dashboard.metrics(),overviewError:'',overviewLoading:false});
      if (this.data.desk) patch['desk.period']=period;
    }
    return patch;
  },
  showOwnerHome() {
    base.onShow.call(this);
    this.reloadFinance();
  },
  cancelOwnerReads() {
    this.cashRequest = null;
    base.cancelOwnerReads.call(this);
  },
  resetOwnerScope(key) {
    base.resetOwnerScope.call(this,key);
    this.platPeriod = Dashboard.period(key);
    this.setData({...emptyFinance(), board:Dashboard.metrics(), periodText:Dashboard.monthLabel(this.platPeriod),
      projectStatus:[], overviewError:'', expandedFunds:false});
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
  month(e) {
    const value = Dashboard.period(scope(), e.detail.value);
    if (value === this.platPeriod) return;
    this.cashRequest = null;
    this.setData({...emptyFinance(), board:Dashboard.metrics(), periodText:Dashboard.monthLabel(value), overviewError:''});
    base.month.call(this, {detail:{value}});
    this.reloadFinance();
  },
  overview(e) {
    const {month,result,clear,error,loading} = e.detail;
    if (this.__ownerHidden || month !== this.platPeriod || scope() !== this.ownerHomeScope) return;
    this.setData({overviewError:error, overviewLoading:loading, ...((clear || result) ? {board:Dashboard.metrics(result, month)} : {})});
  },
  retryHome() {
    base.retryHome.call(this);
    this.selectComponent?.('#role-overview')?.load();
    this.reloadFinance();
  },
  switchHomeFinanceTab(e) {
    if (e.currentTarget.dataset.tab === this.data.homeFinanceTab) return;
    base.switchHomeFinanceTab.call(this,e);
    if (this.data.homeFinanceTab === 'ledger') this.reloadFinance();
    else this.cashRequest = null;
  },
  async reloadFinance() {
    if (this.data.homeFinanceTab !== 'ledger' || !scope() || this.__ownerHidden) return;
    const period = this.platPeriod, request = this.cashRequest = {period, scope:scope()};
    const current = () => this.ownerReadCurrent('cashRequest',request);
    const handle = (error,patch) => {
      if (!current()) return;
      if (denied(error)) this.invalidateOwnerAccess(error);
      else this.setData(patch);
    };
    this.setData({profitReview:null,cashLoading:true, cashError:'', projectError:'',moreBusy:false,moreError:''});
    const cash = http.get(basePath+'/cash-overview',{period}).then(data => {
      if (!current()) return;
      if (data?.period !== period || !data.month) throw Error('收支月份不匹配');
      this.setData({finance:Dashboard.financeSummary(data)});
    }).catch(e => handle(e,{cashError:'月度收支加载失败',finance:Dashboard.financeSummary()}));
    const due = Home.overduePage(period,1,current,true).then(data => {
      if (!current() || !data) return;
      const today = require('../../../utils/account').localDate();
      const overdueRows = data.rows.map(row => ({
        key:row.source_type+'-'+row.id, title:row.title,
        days:Math.floor((Date.parse(today)-Date.parse(row.date))/86400000),
        url:sourceUrl(row,'owner','dueReceipt',period,this.data.desk.actor.role),
        ...Dashboard.amount(row.amount_cents ?? row.amount)
      }));
      this.setData({overdueRows});
    }).catch(e => handle(e,{overdueRows:[],cashError:'到期待收明细加载失败'}));
    const projects = Promise.resolve(this.__ownerHomeFlight?.projects).then(async () => {
      if (!current()) return;
      this.contributionSource = this.ownerProjects || [];
      this.contributionPage = 1;
      const contributions = await Promise.all(this.contributionSource.slice(0,3).map(readContribution));
      if (current()) this.setData({contributions,projectError:contributions.some(item => item.failed) ? '部分项目核算加载失败' : ''});
    }).catch(e => handle(e,{contributions:[],projectError:'项目核算加载失败'}));
    await Promise.all([cash,due,projects]);
    if (current()) this.setData({cashLoading:false});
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
    const {key} = e.currentTarget.dataset;
    if (this.ownerHomeScope !== scope()) return;
    if (key === 'profit') {
      if (this.data.finance.canReview) return this.reviewPage();
      return wx.showModal({title:'经营利润 · 管理口径',showCancel:false,
        content:this.data.periodText+'\n'+this.data.finance.explanation+'\n\n按结项确认月计入项目贡献利润，修订只计差额。扣除当月未计入项目的公司费用，按原应付业务日归月。'});
    }
    if (['net','received','paid'].includes(key)) return this.openLedger(e);
    nav.open(Home.detailUrl('owner',key,this.platPeriod)+(key === 'dueReceipt' ? '&overdue=1' : ''));
  },
  closeReview() {
    this.reviewRequest = null;
    this.setData({profitReview:null});
  },
  async reviewPage(e) {
    const cash = this.cashRequest, {canReview,reviewCount} = this.data.finance;
    if (!cash || !this.ownerReadCurrent('cashRequest',cash) || !canReview || this.data.profitReview?.busy) return;
    const pageSize = 5, pageNo = Number(e?.currentTarget?.dataset?.page ?? 1);
    if (!Number.isInteger(pageNo) || pageNo < 1 || (pageNo - 1) * pageSize >= reviewCount) return;
    const period = this.platPeriod, request = this.reviewRequest = {};
    const current = () => this.reviewRequest === request && this.ownerReadCurrent('cashRequest',cash) && period === this.platPeriod;
    this.setData({profitReview:{busy:true}});
    try {
      const result = await http.get(basePath+'/profit-review',{period,pageNo,pageSize});
      if (!current()) return;
      const remaining = reviewCount - (pageNo - 1) * pageSize;
      if (result?.period !== period || result.pageNo !== pageNo || result.pageSize !== pageSize ||
        String(result.total) !== String(reviewCount) || !Array.isArray(result.list) ||
        result.list.length !== Math.min(pageSize,remaining)) throw Error('待核清单已变化');
      this.setData({profitReview:{rows:result.list.map(reviewRow),pageNo,more:remaining > pageSize}});
    } catch (error) {
      if (!current()) return;
      if (denied(error)) return this.invalidateOwnerAccess(error);
      this.setData({profitReview:{error:'待核来源暂不可用或已变化，点此刷新财务概况'}});
    }
  },
  openBrief() {
    if (this.ownerHomeScope !== scope() || this.data.ownerArea !== 'home' || !this.platPeriod) return;
    nav.open('/pages/admin/brief/index?period='+encodeURIComponent(this.platPeriod));
  },
  openLedger(e) {
    if (this.ownerHomeScope !== scope()) return;
    const summary = e.currentTarget.dataset.view === 'summary';
    nav.open('/pages/admin/cash-ledger/index?period='+this.platPeriod+(summary ? '' : '&view=entries'));
  },
  showFunds() { this.setData({expandedFunds:!this.data.expandedFunds}); },
  department(e) { if (!this.data.ownerWorkspaceAccess&&this.data.ownerArea==='home') this.selectComponent?.('#owner-navigation')?.go(e); }
});
