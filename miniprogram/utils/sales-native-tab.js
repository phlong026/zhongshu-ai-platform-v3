// Sales creation and customers reuse native Tab pages. Other roles retain
// their own workbenches; no subpackage is required for a Tab paint.
const navigation = require('./page-navigation');
const ROUTES = navigation.salesTabs;
function sales() {
  const http = require('../api/http');
  const post = http.token() && require('../api/auth').currentApiPost();
  return !!post && ['sales', 'sales-lead'].includes(post.roleCode);
}
function register(kind, legacy) {
  const make = kind === 'creation' ? require('./sales-creation-page') : require('./sales-customers-page');
  const salesPage = make();
  if(kind==='creation') {
    salesPage.login=legacy.login;
    salesPage.data.creationStatus='loading';
  }
  const definitions = { sales: salesPage, legacy };
  const active = page => !page?.__launchHome && sales() ? 'sales' : 'legacy';
  const initial = active();
  const definition = { data: { ...legacy.data, ...salesPage.data, salesNative: initial === 'sales' } };
  const lifecycle = new Set(['onLoad', 'onShow', 'onHide', 'onUnload']);
  for (const name of new Set([...Object.keys(legacy), ...Object.keys(salesPage)])) {
    if (name === 'data' || lifecycle.has(name)) continue;
    if (typeof legacy[name] === 'function' || typeof salesPage[name] === 'function') {
      // 同岗热切可保留画面与本地输入；复核未结束不能发任务、提交草稿或跳页，也不自动重放。
      const action=kind==='creation'&&['extract','extractOnline','saveDraft','editRecent','chooseMode',
        'paste','startVideo','openShortcut','allRecent','previewAsset'].includes(name);
      definition[name] = function(...args) {
        const mode=this.__nativeMode || active();
        if(mode==='sales'&&action&&(!this.__nativeReady||this.__nativeScope!==navigation.scope())){
          if(this.__nativeVisible)wx.showToast({title:'工作身份确认中，请稍后重试',icon:'none'});
          return;
        }
        return definitions[mode][name]?.apply(this, args);
      };
    }
  }
  function initialize(page, options) {
    const next = active(page);
    if (page.__nativeMode !== next) {
      if (page.__nativeMode) definitions[page.__nativeMode].onUnload?.call(page);
      // An identity change invalidates pending requests in the underlying page.
      page.__nativeMode = next;page.__unloaded=false;page.__catalogUnloaded=false;page.__closed=false;
      page.setData({ ...JSON.parse(JSON.stringify(definitions[next].data || {})), salesNative: next === 'sales' });
      definitions[next].onLoad?.call(page, options || {});
    }
  }
  definition.onLoad = function(options = {}) {
    this.__nativeOptions = options;
    const app = kind === 'creation' && typeof getApp === 'function' && getApp()?.globalData;
    if (app?.launchHome) {
      app.launchHome = false;
      this.__launchHome = sales() && !options.editor && !options.section && !options.intent && !options.focus;
    }
    initialize(this, options);
  };
  definition.onShow = function show(rechecked=false) {
    const scope=navigation.scope(), creation=kind==='creation'&&active(this)==='sales';
    // 只允许同一会话和岗位保留上一帧已复核的内容。诊断号仅是错误附注，不代表就绪。
    const warm=creation&&this.__nativeMode==='sales'&&this.__nativeScope===scope&&this.data.creationStatus==='ready';
    if(kind==='creation'&&!warm&&(this.data.creationStatus!=='loading'||this.data.resumeId||this.data.salesNative!==creation)){
      this.setData({salesNative:creation,creationStatus:'loading',resumeId:''});
    }
    this.__nativeVisible=true;this.__nativeReady=false;this.__nativeScope=scope;this.__nativeAuthorization=null;
    const render=()=>{
      if(!this.__nativeVisible)return;
      initialize(this,this.__nativeOptions);this.__closed=false;
      const entry=this.__nativeMode==='sales'?navigation.takeTabEntry(ROUTES[kind]):null;
      if(entry&&kind!=='creation')salesPage.applyEntryIntent?.call(this,entry);
      const result=definitions[this.__nativeMode].onShow?.call(this);
      // Creation refreshes the actor's draft in onShow before opening its editor.
      if(entry&&kind==='creation')salesPage.applyEntryIntent?.call(this,entry);
      this.__nativeScope=navigation.scope();this.__nativeReady=this.__nativeMode==='sales';
      if(this.__nativeMode==='sales'){const bar=this.getTabBar?.();bar?.refresh?.();bar?.setData({hidden:!!this.data.sheet});}
      return result;
    };
    // Home is also the cold-start entry: cached posts never substitute for server authorization.
    if(creation){
      const authorization=this.__nativeAuthorization={scope};
      const current=()=>this.__nativeVisible&&this.__nativeAuthorization===authorization;
      const fail=(resumeId='')=>{
        this.__nativeReady=false;
        this.setData({creationStatus:'failed',resumeId});
        if(this.data.sheet)this.getTabBar?.()?.setData({hidden:false});
      };
      return require('../api/auth').restoreSession().then(post=>{
        if(!current())return;
        // 后台可能恢复到另一个在职岗位，按新身份重新进入，旧回执不直接开屏。
        if(!post)return fail();
        if(scope!==navigation.scope())return rechecked===true?fail():show.call(this,true);
        const result=render();
        if(this.__nativeReady&&this.data.creationStatus!=='ready')this.setData({creationStatus:'ready'});
        return result;
      }).catch(error=>{
        if(!current())return;
        fail(!error.silent&&scope===navigation.scope()?error.resumeId||'':'');
      }).finally(()=>{if(this.__nativeAuthorization===authorization)this.__nativeAuthorization=null;});
    }
    return render();
  };
  definition.onHide = function() {
    if(this.data.resumeId)this.setData({resumeId:''});
    this.__nativeVisible=false;this.__nativeReady=false;this.__nativeAuthorization=null;navigation.clearTabEntry(ROUTES[kind],this.__nativeScope,this);
    const d = definitions[this.__nativeMode || active()]; d.onHide?.call(this);
    if (this.__nativeMode === 'sales' && kind === 'creation') {
      this.__closed = true; this.__parsePoll?.cancel?.();
      this.setData({ extracting: false });
    }
    this.cancelSearch?.();
  };
  definition.onUnload = function() { this.__nativeVisible=false;this.__nativeReady=false;this.__nativeAuthorization=null;navigation.clearTabEntry(ROUTES[kind],this.__nativeScope,this);return definitions[this.__nativeMode || active()].onUnload?.call(this); };
  definition.acceptNavigationEntry = function() {
    if(!this.__nativeVisible||this.__nativeMode!=='sales'||!sales())return false;
    if(this.__nativeScope!==navigation.scope())return false;
    if(!this.__nativeReady)return this.__nativeAuthorization?.scope===this.__nativeScope;
    const entry=navigation.takeTabEntry(ROUTES[kind]);
    if(entry)salesPage.applyEntryIntent?.call(this,entry,true);
    return true;
  };
  Page(definition);
  return definition;
}
function compatibility(kind, make) {
  const d = make(), original = d.onLoad;
  d.onLoad = function(options = {}) {
    if (!sales()) return original?.call(this, options);
    this.__compatRedirect = true;
    const query=Object.keys(options).filter(key=>['focus','intent','editor','section'].includes(key)).map(key=>key+'='+encodeURIComponent(options[key])).join('&');
    return navigation.open('/pages/'+kind+'/index'+(query?'?'+query:''),{replace:true});
  };
  const show = d.onShow;
  d.onShow = function() { if (!this.__compatRedirect) return show?.call(this); };
  Page(d);
}
module.exports = { register, compatibility, sales, ROUTES };
