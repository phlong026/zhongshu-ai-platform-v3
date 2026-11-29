const api = require('./api');
const session = require('./session');
const http = require('../../api/http');

const choices = {
  signedStatus: [{id:'ALL',name:'全部签约状态'}, {id:'SIGNED',name:'已签约'}, {id:'UNSIGNED',name:'未签约'}],
  usageStatus: [{id:'ALL',name:'全部使用状态'}, {id:'USED',name:'有使用记录'}, {id:'NO_OBSERVED_USAGE',name:'暂无使用记录'}],
  sort: [{id:'NEW_CUSTOMERS',name:'新增客户排序'}, {id:'SIGNED_CONTRACTS',name:'签约单数排序'}, {id:'SIGNED_AMOUNT',name:'签约金额排序'}]
};
const tools = {AI_VIDEO:'AI视频', AI_COPY:'AI文案', INSPIRATION:'灵感库', QUICK_BUDGET:'快速预算'};
const pageSize = 20;
const allRegion = {code:'',name:'全部'};
const emptyList = {rows:[], pageNo:0, hasMore:false, summary:null};
const empty = () => ({...emptyList, brands:[], brandIndex:0, regionNames:[], regionIndices:[0,0,0],
  regionName:'全部区域', keyword:'', period:'', ready:false, loading:false, error:'', regionError:'', advanced:false});
const { latestPeriod, validPeriod } = require('./period');
const display = value => value == null ? '—' : String(value);

function initialQuery(options, brands) {
  const period = options.period || latestPeriod();
  if (!validPeriod(period, latestPeriod())) throw Error('查询月份无效');
  const brandId = options.brandId || '';
  if (!brands.some(b => b.id === brandId)) throw Error('当前品牌不在可查看范围');
  const query = {period, brandId, keyword:'', regionCode:''};
  for (const field of Object.keys(choices)) {
    query[field] = options[field] || choices[field][0].id;
    if (!choices[field].some(c => c.id === query[field])) throw Error('查询条件无效');
  }
  return query;
}
function amountText(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return '—';
  // API 金额是整数分字符串。保留小数部分，避免大额合同先转换成浮点数。
  const inWan = value.length > 6, digits = inWan ? 6 : 2;
  const padded = value.padStart(digits + 1, '0'), fraction = padded.slice(-digits).replace(/0+$/, '');
  return padded.slice(0, -digits) + (fraction ? '.' + fraction : '') + (inWan ? '万' : '元');
}
function storeCard({metrics, region}) {
  const growth = metrics.newCustomersMoM;
  const area = [region.provinceName,region.cityName,region.districtName].filter(Boolean).join(' · ');
  return {id:api.id(metrics.companyId), name:metrics.name, brand:metrics.brandName ||
    (metrics.brandState === 'AMBIGUOUS' ? '品牌归属待核对' : '未关联品牌'), region:area || '地区待核对',
    customers:display(metrics.newCustomers), growth:growth == null ? '—' : (growth > 0 ? '+' : '') + growth + '%',
    growthTone:growth > 0 ? 'positive' : growth < 0 ? 'negative' : '', contracts:display(metrics.signedContracts),
    amount:amountText(metrics.signedAmountCents), used:metrics.usageStatus === 'OBSERVED_USAGE',
    services:metrics.usedServices.map(code => tools[code] || code)};
}
// 直辖市可直接下辖区县，按后端实际父子关系生成列。
function regionColumns(catalog, indices) {
  let nodes = [allRegion, ...catalog.filter(r => r.level === 'province')];
  const columns = [], selected = [];
  for (let col = 0; col < 3; col++) {
    columns.push(nodes);
    const row = nodes[indices[col]] || allRegion;
    selected.push(row);
    nodes = row.code ? [allRegion, ...catalog.filter(r => r.parentCode === row.code)] : [allRegion];
  }
  return {columns, selected};
}

Page({
  data:{...empty(), choices, maxPeriod:latestPeriod()},
  onLoad(options = {}) { this.entry = options; this.sequence = 0; },
  onShow() { return this.reload(); },
  onHide() { session.hide(this); },
  onUnload() { this.onHide(); },
  clearPrivate() {
    clearTimeout(this.searchTimer);
    this.sequence++;
    this.regions = [];
    this.setData(empty());
  },
  async reload() {
    this.clearPrivate();
    const ticket = session.start(this), post = session.current();
    if (!post || post.roleCode !== 'hq-admin') return this.setData({error:'请切换到总部管理员身份'});
    if (this.queryScope !== ticket.scope) this.query = null;
    this.queryScope = ticket.scope;
    this.setData({loading:true, maxPeriod:latestPeriod()});
    try {
      const context = await api.context();
      if (!session.context(this,ticket,context)) return;
      const brands = [{id:'',name:'全部品牌'}, ...context.brands.map(b => ({id:api.id(b.id),name:b.name}))];
      const filters = this.query || this.entry;
      this.query = {...initialQuery(filters,brands), keyword:this.query?.keyword || '', regionCode:this.query?.regionCode || ''};
      this.setData({brands, brandIndex:brands.findIndex(b => b.id === this.query.brandId), ready:true,
        keyword:this.query.keyword, period:this.query.period});
      this.syncOptions();
      await Promise.all([this.loadRegions(), this.loadList()]);
    } catch (error) { session.fail(this,ticket,error); }
  },
  async loadRegions() {
    const ticket = session.ticket(this);
    if (!this._hqContext || !session.alive(this,ticket)) return;
    try {
      const catalog = await http.get('/franchise/store-map/regions');
      if (!session.alive(this,ticket)) return;
      if (!Array.isArray(catalog)) throw Error('地区目录格式异常');
      this.regions = catalog;
      this.setData({regionError:''});
      this.resetRegionPicker();
    } catch (error) {
      if (error?.postInvalid || [401,403].includes(Number(error?.code))) session.fail(this,ticket,error);
      else if (session.alive(this,ticket)) this.setData({regionError:'地区加载失败，点此重试'});
    }
  },
  resetRegionPicker() {
    const indices = [0,0,0], entry = this.regions.find(r => r.code === this.query.regionCode);
    const region = entry || allRegion;
    let row = region;
    const codes = [];
    while (row?.code && codes.length < 3) {
      codes.unshift(row.code);
      row = this.regions.find(r => r.code === row.parentCode);
    }
    for (let i = 0; i < codes.length; i++) {
      indices[i] = regionColumns(this.regions,indices).columns[i].findIndex(r => r.code === codes[i]);
    }
    this.setRegionColumns(indices);
    this.setData({regionName:entry?.name || (this.query.regionCode ? '已选地区' : '全部区域')});
  },
  setRegionColumns(indices) {
    const {columns} = regionColumns(this.regions,indices);
    this.setData({regionIndices:indices, regionNames:columns.map(c => c.map(r => r.name))});
  },
  changeRegionColumn(e) {
    const {column, value} = e.detail;
    this.setRegionColumns(this.data.regionIndices.map((n,i) => i === column ? value : i > column ? 0 : n));
  },
  selectRegion(e) {
    if (!this.active()) return;
    const {selected} = regionColumns(this.regions, e.detail.value);
    const row = selected.filter(r => r.code).pop() || allRegion;
    this.query.regionCode = row.code; this.resetRegionPicker();
    return this.loadList();
  },
  active() { return this._hqContext && session.alive(this,session.ticket(this)); },
  syncOptions() {
    const indices = {};
    for (const key of Object.keys(choices)) indices[key] = choices[key].findIndex(r => r.id === this.query[key]);
    this.setData({indices});
  },
  selectOption(e) {
    if (!this.active()) return;
    const field = e.currentTarget.dataset.field, option = choices[field]?.[Number(e.detail.value)];
    if (!option) return;
    this.query[field] = option.id;
    this.syncOptions(); return this.loadList();
  },
  quickFilter(e) {
    if (!this.active()) return;
    const field = e.currentTarget.dataset.field;
    if (!['signedStatus','usageStatus'].includes(field)) return;
    this.query[field] = choices[field][this.data.indices[field] === 1 ? 0 : 1].id;
    this.syncOptions(); return this.loadList();
  },
  toggleAdvanced() { this.setData({advanced:!this.data.advanced}); },
  selectBrand(e) {
    if (!this.active()) return;
    const index = Number(e.detail.value), brand = this.data.brands[index];
    if (!brand) return;
    this.setData({brandIndex:index}); this.query.brandId = brand.id; return this.loadList();
  },
  selectPeriod(e) {
    const period = e.detail.value;
    if (!this.active() || !validPeriod(period, this.data.maxPeriod) || period === this.query.period) return;
    this.query.period = period; this.setData({period}); return this.loadList();
  },
  search(e) {
    if (!this.active()) return;
    const keyword = e.detail?.value || '';
    this.setData({...emptyList, keyword, error:'', loading:true});
    this.query.keyword = keyword.trim(); ++this.sequence;
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.loadList(),250);
  },
  async loadList(more = false) {
    if (!this.active() || (more && (!this.data.hasMore || this.data.loading))) return;
    clearTimeout(this.searchTimer);
    const ticket = session.ticket(this), sequence = ++this.sequence;
    const pageNo = more ? this.data.pageNo + 1 : 1;
    const params = {...this.query, pageNo, pageSize};
    for (const k of Object.keys(params)) if (params[k] === '') delete params[k];
    this.setData({...(more ? {} : emptyList), loading:true, error:''});
    try {
      const page = await http.get(api.PREFIX+'/franchises',params);
      if (!session.alive(this,ticket) || sequence !== this.sequence) return;
      if (!page || page.readOnly !== true || page.pageNo !== pageNo || !Array.isArray(page.list) ||
          !page.summary || !Number.isSafeInteger(page.total) || page.total < 0 || page.scope?.period !== params.period ||
          (page.scope.brandId || '') !== (params.brandId || '')) throw Error('加盟商经营数据不完整，请重试');
      const incoming = page.list.map(storeCard);
      const rows = more ? Array.from(new Map(this.data.rows.concat(incoming).map(row => [row.id,row])).values()) : incoming;
      const s = page.summary;
      this.setData({rows,pageNo,hasMore:pageNo*pageSize < page.total,loading:false,
        summary:{count:display(s.franchiseCount),signed:display(s.signedFranchiseCount),used:display(s.usedFranchiseCount)}});
    } catch (error) {
      if (sequence === this.sequence || error?.postInvalid || [401,403].includes(Number(error?.code))) {
        session.fail(this,ticket,error);
      }
    }
  },
  more() { return this.loadList(true); },
  retry() { return this.data.ready ? this.loadList(this.data.pageNo > 0) : this.reload(); },
  identity() { require('../../utils/page-navigation').open('/pages/account/index?view=identity'); },
  openDetail(e) {
    if (!this.active()) return;
    const id = e.currentTarget.dataset.id;
    if (!this.data.rows.some(r => r.id === id)) return;
    const {period, brandId} = this.query;
    wx.navigateTo({url:'/pages/headquarters/franchise-detail?companyId='+encodeURIComponent(id)+'&period='+encodeURIComponent(period)
      +(brandId ? '&brandId='+encodeURIComponent(brandId) : '')});
  }
});
