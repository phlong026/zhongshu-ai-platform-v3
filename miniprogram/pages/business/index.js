const { createDashboard } = require('../../utils/dashboard');
const PTPage = require('../../utils/platform-todos-page');
const WRPage = require('../../utils/work-reports-page');
const http = require('../../api/http');
const CRM = require('../../utils/platform-crm');
const crmApi = require('../../api/franchise/crm');
const commissionApi = require('../../api/franchise/commission');
const contentApi = require('../../api/franchise/content');
const apiScope = require('../../utils/api-scope');
const { STATIC_ASSET_BASE } = require('../../config/env');

const count = value => {
  if ((typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)) &&
      Number.isSafeInteger(Number(value)) && Number(value) >= 0) return Number(value);
  throw Error('统计数据不完整');
};

function growthCard(growth) {
  const metrics = [['已发布', growth?.publishedCount], ['有效咨询', growth?.consultations],
    ['关联客户', growth?.linkedCustomers], ['关联客户已签约', growth?.signedCustomers],
    ['关联客户有净实收', growth?.netPaidCustomers]];
  const max = Math.max(1, ...metrics.map(([, value]) => Number(value) || 0));
  const funnel = metrics.map(([label, value]) => ({
    label, value: value ?? '—', width: Math.round(100 * (Number(value) || 0) / max)
  }));
  return { leads: funnel[1].value, converted: funnel[2].value, signed: funnel[3].value, funnel };
}

const followPlaceholder = { following: '—', due: '—', appointments: '—', staleCount: null };
const emptyBoss = () => ({ ...growthCard(), ...followPlaceholder, staleNames: '', commissionCount: '—' });
const emptyHome = { salesName: '', isSalesHome: false, isBossBiz: false, bossBiz: null,
  recentCustomer: null, recentCreation: null, customerPending: false, customerUnavailable: false, workPending: false,
  platformStatus: '', homeProblems: {} };

function dueRows(response, day) {
  if (!Array.isArray(response?.list)) throw Error('客户预览暂不可用');
  return response.list.map(row => CRM.customerRow(row, { today: day }));
}

const validWorkId = value => /^[1-9]\d*$/.test(String(value)) && (typeof value === 'string'||Number.isSafeInteger(value));
function recentWork(works) {
  if (!Array.isArray(works)) throw Error('作品预览暂不可用');
  const work = works[0]; // 老后端忽略 recent 时同样只取第一项。
  const id = work?.workId ?? work?.id;
  if (work && (!validWorkId(id) || work.trashed)) throw Error('作品预览暂不可用');
  return work ? { id: 'work:' + id, workId: String(id), taskId: work.taskId ?? '', title: String(work.title || '我的作品'),
    badge: '我的作品', image: STATIC_ASSET_BASE + '/business-video.jpg' } : null;
}

const definition=createDashboard(1, {
data: { staticBase: STATIC_ASSET_BASE, panel: null, keyword: '', customers: [], filteredCustomers: [],
...emptyHome, platformStatus: 'loading', platformTodos: null, bizReport: null,
salesShortcuts: [
  { title: '登记客户', icon: 'person-filled', action: 'customer' },
  { title: '视频创作', icon: 'video-filled', action: 'remix' },
  { title: '灵感检索', icon: 'home-design-icon', action: 'inspiration', url: '/design-migration/pages/library/index' },
  { title: '快速预算', icon: 'plan-file', action: 'quickBudget', url: '/design-migration/pages/budget/quick' }
],
creation: [{ title: '爆款二创', icon: 'fire', action: 'remix' }, { title: '数字人口播', icon: 'person-filled', action: 'digital' }, { title: 'AI视频', icon: 'video-filled', action: 'video' }]
},
onLoad() { PTPage.init(this); WRPage.init(this, 'bizReport', 'BIZ'); },
search(e) {
const keyword = e.detail.value.trim();
this.setData({keyword});this.filterCustomers();
}
});
function currentPost() {
  try { return http.token() ? require('../../api/auth').currentApiPost() : null; }
  catch { return null; }
}
const dashboardShow=definition.onShow;
definition.onShow=function(){const a=require('../../utils/access').context(),post=currentPost();dashboardShow.call(this);this.setData({active:a.active||!!post});this.loadPlatformHome();};
// 每个区块独立落屏；Promise.all 只结束本轮刷新，不阻塞首个可用区块。
definition.loadPlatformHome = function () {
  const post = currentPost();
  const isSalesHome = ['sales', 'sales-lead'].includes(post?.roleCode);
  const isBossBiz = ['boss', 'owner'].includes(post?.roleCode);
  if (!post || !isSalesHome && !isBossBiz) return this.guestHome();

  const day = CRM.today(), identity = apiScope(), generation = http.sessionGeneration();
  const scope = JSON.stringify([identity, day]);
  const previous = this.__homeFlight;
  if (previous?.scope === scope) {
    if (!previous.done) return previous.promise;
    if (previous.running.size) return Promise.all([...previous.running.values()]);
  }
  const flight = this.__homeFlight = { scope, running: new Map(), done: false };
  if (this.__homeScope !== scope) {
    this.__homeScope = scope;
    this.setData({ ...emptyHome, platformTodos: null, isSalesHome, isBossBiz, platformStatus: 'loading',
      customerPending: isSalesHome, workPending: isSalesHome,
      salesName: post.name || post.nickname || '同事', bossBiz: isBossBiz ? emptyBoss() : null });
  }
  PTPage.refresh(this, this.__resumeHome === true);
  if (isSalesHome) WRPage.load(this, { key: 'bizReport', line: 'BIZ', reportType: this.data.bizReport?.reportType });
  else WRPage.invalidate(this, 'bizReport', 'BIZ', 'DAILY', true);
  this.__resumeHome = false;

  const active = () => {
    if (this.__homeFlight !== flight) return false;
    if (generation !== http.sessionGeneration() || !currentPost() || identity !== apiScope()) {
      this.guestHome();
      return false;
    }
    if (day === CRM.today()) return true;
    this.loadPlatformHome();
    return false;
  };
  const patch = values => {
    const changed = {};
    for (const key of Object.keys(values)) {
      if (JSON.stringify(this.data[key]) !== JSON.stringify(values[key])) changed[key] = values[key];
    }
    if (Object.keys(changed).length) this.setData(changed);
  };
  const update = values => patch(isBossBiz ? { bossBiz: { ...this.data.bossBiz, ...values } } : values);
  const status = problems => Object.keys(problems).length ? 'degraded' : flight.done ? 'ready' : 'loading';
  const report = (key, problem) => {
    const problems = { ...this.data.homeProblems };
    if (problem) problems[key] = problem;
    else delete problems[key];
    patch({ homeProblems: problems, platformStatus: status(problems) });
  };
  const read = (key, label, fetch, map, clear) => {
    if (flight.running.has(key)) return flight.running.get(key);
    if (!active()) return;
    const problem = this.data.homeProblems[key];
    if (problem?.retryable) report(key, { ...problem, retrying: true });
    const result = (async () => {
      try {
        const response = await fetch();
        if (!active()) return;
        update(map(response));
        if (label && this.data.homeProblems[key]) report(key, null);
      } catch (err) {
        if (!active()) return;
        if (err?.postInvalid || [401,1103000002].includes(Number(err?.code)) || Number(err?.statusCode) === 401)
          return this.guestHome();
        const denied = Number(err?.code) === 403 || Number(err?.statusCode) === 403;
        // 同身份临时断网保留最后一次结果；拒绝访问和未核实的统计不沿用旧值。
        if (denied || isBossBiz) update(clear);
        else if (key === 'customer') patch({ customerPending: false, customerUnavailable: true });
        else if (key === 'work') patch({ workPending: false });
        if (label) report(key, { text: label + (denied ? '无权查看' : '更新失败'), retryable: !denied, retrying: false });
      }
    })().finally(() => flight.running.delete(key));
    flight.running.set(key, result);
    return result;
  };
  const due = size => crmApi.customers.page(1, size, undefined, 'DUE');
  flight.jobs = isSalesHome ? {
    // 概览、待办由各自组件加载。普通业务只展示一名客户和一件作品，不需要委托或获客漏斗。
    profile: () => read('profile', '', () => http.get('/platform/profile/mine'), row => row?.nickname ? { salesName: row.nickname } : {},
      { salesName: post.name || post.nickname || '同事' }),
    customer: () => read('customer', '客户', () => due(1), result => {
      const row = dueRows(result, day)[0];
      return { customerPending: false, customerUnavailable: false, recentCustomer: row ? { id: row.id, initial: row.initial, name: row.name, stage: row.stageName } : null };
    }, { recentCustomer: null, customerPending: false, customerUnavailable: true }),
    work: () => read('work', '作品', contentApi.drafts.recent, rows => ({ recentCreation: recentWork(rows), workPending: false }),
      { recentCreation: null, workPending: false })
  } : {
    follow: () => read('follow', '跟进统计', crmApi.customers.followSummary, result => ({
      following: count(result?.following), staleCount: count(result?.overdue),
      due: count(result?.due), appointments: count(result?.appointments)
    }), followPlaceholder),
    customer: () => read('customer', '客户', () => due(20), result => ({
      staleNames: dueRows(result, day).filter(row => row.appointment && row.appointment < day)
        .slice(0, 2).map(row => row.name).join('、')
    }), { staleNames: '' }),
    growth: () => read('growth', '获客', contentApi.growth.summary, growthCard, growthCard()),
    commission: () => read('commission', '委托统计', commissionApi.commissions.businessMonth, result => {
      if (result?.period !== day.slice(0, 7)) throw Error('委托月份不匹配');
      return { commissionCount: count(result.count) };
    }, { commissionCount: '—' })
  };
  flight.promise = Promise.all(Object.values(flight.jobs).map(job => job())).then(() => {
    flight.done = true;
    if (active()) patch({ platformStatus: status(this.data.homeProblems) });
  });
  return flight.promise;
};
definition.retryHomeSection = function (e) {
  const key = e.currentTarget.dataset.section;
  const job = this.__homeFlight?.jobs?.[key];
  if (typeof job === 'function' && this.data.homeProblems[key]?.retryable) return job();
};
// 同一可见期内复用请求。离页后可能已办理其他业务，返回时保留同身份画面但重新读一次。
definition.onHide = definition.onUnload = function () {
  this.__homeFlight = null;
  this.__resumeHome = true;
  PTPage.invalidate(this);
  WRPage.invalidate(this, 'bizReport', 'BIZ');
};
definition.guestHome = function () {
  this.__homeScope = '';
  this.__homeFlight = null;
  PTPage.invalidate(this, true);
  WRPage.invalidate(this, 'bizReport', 'BIZ', 'DAILY', true);
  this.setData({ ...emptyHome, canBusiness: false });
};
definition.filterRows=function(rows){const keyword=this.data.keyword||'';if(!keyword)return rows;return rows.filter(c=>((c.name||'')+(c.searchText||'')+(c.desc||'')).includes(keyword));};
definition.filterCustomers=function(){this.setData({filteredCustomers:this.filterRows(this.data.customers||[])});};
definition.openSalesShortcut=function(e){const url=e.currentTarget.dataset.url;if(url)return require('../../utils/page-navigation').open(url);this.openAction(e);};
definition.openSalesMetric=function(e){const focus=e.currentTarget.dataset.focus;if(focus==='commission')return require('../../utils/page-navigation').open('/pages/account/index?view=personal-performance');if(['all','due','appointments'].includes(focus))require('../../utils/page-navigation').open('/pages/customers/index?focus='+focus);};
definition.continueSalesCustomer=function(){if(this.data.recentCustomer)require('../../utils/page-navigation').open('/pages/workflow/index?view=customer&id='+encodeURIComponent(this.data.recentCustomer.id));};
definition.continueSalesCreation=async function(event){
  const work=this.data.recentCreation, flight=this.__homeFlight;
  if(!work||work.id!==event?.currentTarget?.dataset?.id||!flight||!this.data.isSalesHome||flight.openingWork)return;
  const current=()=>this.__homeFlight===flight&&currentPost()&&flight.scope===JSON.stringify([apiScope(),CRM.today()])
    &&this.data.recentCreation?.id===work.id;
  if(!current())return;
  flight.openingWork=true;
  try{
    // The summary carries taskId; the detail confirms this exact work is still accessible.
    const detail=await contentApi.drafts.work(work.workId);
    if(!current())return;
    if(String(detail?.workId)!==work.workId)throw Error('作品已变更');
    if(work.taskId&&String(work.taskId)!=='0'){
      if(!validWorkId(work.taskId))throw Error('任务号无效');
      return require('../../utils/page-navigation').open('/pages/studio/index?view=result&task='+encodeURIComponent(work.taskId));
    }
    wx.showModal({title:detail.title||work.title,content:detail.script||'该作品未保存正文',showCancel:false});
  }catch(_){
    if(current())wx.showToast({title:'原作品未能打开，请刷新后重试',icon:'none'});
  }finally{flight.openingWork=false;}
};
definition.openBossLink=function(e){const url=e.currentTarget.dataset.url;if(url)require('../../utils/page-navigation').open(url);};
definition.retryPlatformTodos=function(){PTPage.retry(this);};
definition.openPlatformTodo=function(e){PTPage.open(this,e);};
definition.switchBusinessReportType=function(e){WRPage.load(this,{key:'bizReport',line:'BIZ',reportType:e.detail?.type});};
definition.retryBusinessReport=function(){WRPage.load(this,{key:'bizReport',line:'BIZ',reportType:this.data.bizReport?.reportType});};
Page(definition);
