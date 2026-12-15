const { createDashboard } = require('../../utils/dashboard');
const PTPage = require('../../utils/platform-todos-page');
const http = require('../../api/http');
const CRM = require('../../utils/platform-crm');
const crmApi = require('../../api/franchise/crm');
const commissionApi = require('../../api/franchise/commission');
const contentApi = require('../../api/franchise/content');
const apiScope = require('../../utils/api-scope');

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
  platformStatus: '', platformError: '' };

function dueRows(response, day) {
  if (!Array.isArray(response?.list)) throw Error('客户预览暂不可用');
  return response.list.map(row => CRM.customerRow(row, { today: day }));
}

function recentWork(works) {
  if (!Array.isArray(works)) throw Error('作品预览暂不可用');
  const work = works[0]; // 老后端忽略 recent 时同样只取第一项。
  return work ? { id: 'work:' + (work.workId ?? work.id), title: String(work.title || '我的作品'),
    badge: '我的作品', image: '/assets/business-video.jpg' } : null;
}

const definition=createDashboard(1, {
data: { panel: null, keyword: '', customers: [], filteredCustomers: [],
...emptyHome, platformStatus: 'loading', platformTodos: null,
salesShortcuts: [{ title: '登记客户', icon: 'person-filled', action: 'customer' }, { title: '灵感检索', icon: 'home-design-icon', action: 'inspiration', url: '/design-migration/pages/library/index' }, { title: '快速预算', icon: 'plan-file', action: 'quickBudget', url: '/pages/workflow/explore/index?view=budget' }, { title: '设计与报价', icon: 'contract', action: 'documents', url: '/pages/customers/index?intent=documents' }],
creation: [{ title: '爆款二创', icon: 'fire', action: 'remix' }, { title: '数字人口播', icon: 'person-filled', action: 'digital' }, { title: 'AI视频', icon: 'video-filled', action: 'video' }]
},
onLoad() { PTPage.init(this); },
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
  if (this.__homeRequest?.scope === scope) return this.__homeRequest.promise;
  const flight = { scope };
  this.__homeRequest = flight;
  if (this.__homeScope !== scope) {
    this.__homeScope = scope;
    this.setData({ ...emptyHome, platformTodos: null, isSalesHome, isBossBiz, platformStatus: 'loading',
      customerPending: isSalesHome, workPending: isSalesHome,
      salesName: post.name || post.nickname || '同事', bossBiz: isBossBiz ? emptyBoss() : null });
  }
  PTPage.refresh(this, this.__resumeHome === true);
  this.__resumeHome = false;

  const active = () => {
    if (this.__homeRequest !== flight) return false;
    if (generation !== http.sessionGeneration() || !currentPost() || identity !== apiScope()) {
      this.guestHome();
      return false;
    }
    if (day === CRM.today()) return true;
    this.loadPlatformHome();
    return false;
  };
  const errors = [];
  const patch = values => {
    const changed = {};
    for (const key of Object.keys(values)) {
      if (JSON.stringify(this.data[key]) !== JSON.stringify(values[key])) changed[key] = values[key];
    }
    if (Object.keys(changed).length) this.setData(changed);
  };
  const update = values => patch(isBossBiz ? { bossBiz: { ...this.data.bossBiz, ...values } } : values);
  const read = async (label, fetch, map, clear) => {
    try {
      const result = await fetch();
      if (active()) update(map(result));
    } catch (err) {
      if (!active()) return;
      if (err?.postInvalid || [401,1103000002].includes(Number(err?.code))) return this.guestHome();
      const denied = Number(err?.code) === 403 || Number(err?.statusCode) === 403;
      // 同身份短暂断网不清空最近办理；拒绝访问或统计无效时不能保留旧值当本次结果。
      if (denied || isBossBiz) update(clear);
      else if (clear.customerPending === false) patch({ customerPending: false, customerUnavailable: true });
      else if (clear.workPending === false) patch({ workPending: false });
      if (label) errors.push(label + (denied ? '无权查看' : '更新失败'));
    }
  };
  const due = size => crmApi.customers.page(1, size, undefined, 'DUE');
  const jobs = isSalesHome ? [
    // 概览、待办由各自组件加载。普通业务只展示一名客户和一件作品，不需要委托或获客漏斗。
    read('', () => http.get('/platform/profile/mine'), row => row?.nickname ? { salesName: row.nickname } : {},
      { salesName: post.name || post.nickname || '同事' }),
    read('客户', () => due(1), result => {
      const row = dueRows(result, day)[0];
      return { customerPending: false, customerUnavailable: false, recentCustomer: row ? { id: row.id, initial: row.initial, name: row.name, stage: row.stageName } : null };
    }, { recentCustomer: null, customerPending: false, customerUnavailable: true }),
    read('作品', contentApi.drafts.recent, rows => ({ recentCreation: recentWork(rows), workPending: false }),
      { recentCreation: null, workPending: false })
  ] : [
    read('跟进统计', crmApi.customers.followSummary, result => ({
      following: count(result?.following), staleCount: count(result?.overdue),
      due: count(result?.due), appointments: count(result?.appointments)
    }), followPlaceholder),
    read('客户', () => due(20), result => ({
      staleNames: dueRows(result, day).filter(row => row.appointment && row.appointment < day)
        .slice(0, 2).map(row => row.name).join('、')
    }), { staleNames: '' }),
    read('获客', contentApi.growth.summary, growthCard, growthCard()),
    read('委托统计', commissionApi.commissions.businessMonth, result => {
      if (result?.period !== day.slice(0, 7)) throw Error('委托月份不匹配');
      return { commissionCount: count(result.count) };
    }, { commissionCount: '—' })
  ];
  flight.promise = Promise.all(jobs).then(() => {
    if (active()) patch({ platformStatus: errors.length ? 'degraded' : 'ready', platformError: errors.join('、') });
  }).finally(() => { if (this.__homeRequest === flight) this.__homeRequest = null; });
  return flight.promise;
};
// 同一可见期内复用请求。离页后可能已办理其他业务，返回时保留同身份画面但重新读一次。
definition.onHide = definition.onUnload = function () {
  this.__homeRequest = null;
  this.__resumeHome = true;
  PTPage.invalidate(this);
};
definition.guestHome = function () {
  this.__homeScope = '';
  this.__homeRequest = null;
  PTPage.invalidate(this, true);
  this.setData({ ...emptyHome, canBusiness: false });
};
definition.filterRows=function(rows){const keyword=this.data.keyword||'';if(!keyword)return rows;return rows.filter(c=>((c.name||'')+(c.searchText||'')+(c.desc||'')).includes(keyword));};
definition.filterCustomers=function(){this.setData({filteredCustomers:this.filterRows(this.data.customers||[])});};
// Inspiration is a secondary tool. Existing budget behavior stays unchanged pending its scope decision.
definition.openSalesShortcut=function(e){const url=e.currentTarget.dataset.url;if(url)return require('../../utils/page-navigation').open(url);this.openAction(e);};
definition.openSalesMetric=function(e){const focus=e.currentTarget.dataset.focus;if(focus==='commission')return require('../../utils/page-navigation').open('/pages/account/index?view=personal-performance');if(['all','due','appointments'].includes(focus))require('../../utils/page-navigation').open('/pages/customers/index?focus='+focus);};
definition.continueSalesCustomer=function(){if(this.data.recentCustomer)require('../../utils/page-navigation').open('/pages/workflow/index?view=customer&id='+encodeURIComponent(this.data.recentCustomer.id));};
definition.continueSalesCreation=function(){require('../../utils/page-navigation').open('/pages/creation/index');};
definition.openBossLink=function(e){const url=e.currentTarget.dataset.url;if(url)require('../../utils/page-navigation').open(url);};
definition.retryPlatformTodos=function(){PTPage.retry(this);};
definition.openPlatformTodo=function(e){PTPage.open(this,e);};
Page(definition);
