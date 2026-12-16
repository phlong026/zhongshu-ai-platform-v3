const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');

const sales = {postId:'sales',orgId:'store',orgType:'store',roleCode:'sales',orgName:'示例门店'};
const finance = {postId:'finance',orgId:'hq',orgType:'headquarters',roleCode:'finance',orgName:'示例总部'};
const closed = {postId:'closed',orgId:'hq',orgType:'headquarters',roleCode:'hq-operations',orgName:'示例总部'};
const design = {...closed,postId:'design',roleCode:'hq-design-admin'};
const unknown = {...closed,postId:'unknown',roleCode:'server-new-role'};
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(ok => { resolve = ok; }); return {promise,resolve}; };
const tapPost = post => ({currentTarget:{dataset:{postId:post.postId}}});
const credential = {accessToken:'synthetic-session',userId:'1',accountId:'fixture',loginName:'fixture'};

function fixture({posts=[sales,finance],initial='',token='',preferred,returnPath}={}) {
  const storage = new Map(), routes = [], reads = [], notices = [];
  let gen = 0, postId = initial, session = token, apiPosts = () => Promise.resolve(posts), credentialRequests = 0, pricingReads = 0, pricingWrites = 0;
  let account, profile, stack = [];
  const http = {
    token:()=>session, sessionGeneration:()=>gen, currentPostId:()=>postId, currentUserId:()=>'1', tenantId:()=>'1',
    sessionGuard(){ const start=gen; return () => start===gen; }, requestGuard(){return this.sessionGuard();},
    saveSession(next) { if ('token' in next) session=next.token; if ('postId' in next) postId=next.postId; gen++; },
    clearSession(){session='';postId='';gen++;},
    readStorage:k=>storage.get(k), writeStorage:(k,v)=>storage.set(k,v), removeStorage:k=>storage.delete(k),
    onUnauthorized(){}, onPostInvalid(){}, endPostInvalidRecovery(){}, notifySessionExpired(){notices.push('expired');},
    get(url) { reads.push(url); return url==='/platform/posts/mine' ? apiPosts() : Promise.resolve({count:0}); },
    post(){credentialRequests++;return Promise.resolve({...credential, preferredPostId:preferred});}
  };
  const route = api => options => routes.push({api,...options});
  const wx = { switchTab:route('switchTab'), reLaunch:route('reLaunch'), showToast:o=>notices.push(o.title),
    login:o=>o.success({code:'synthetic-code'}) };
  const make = (file,requires,Page) => {
    const mod={exports:{}};
    const source=readFileSync(path.join(__dirname,'../miniprogram',file),'utf8');
    new Function('require','module','Page','wx','getCurrentPages',source)(requires,mod,Page,wx,()=>stack);
    return mod.exports;
  };
  const libAccount = {load:()=>({session:{loggedIn:false},profile:{name:'示例昵称'}}),company:()=>null,access:{context:()=>({})}};
  const O=make('utils/organization.js',()=>{});
  const auth=make('api/auth.js',id=>id==='./http'?http:O);
  auth.savePosts(posts);
  const scope=make('utils/api-scope.js',id=>id.endsWith('/auth')?auth:http);
  const profileUtils=make('utils/platform-profile.js',()=>{});
  const map=make('utils/store-map-access.js',()=>{});
  const deps={
    http, auth, organization:O, 'api-scope':scope, account:libAccount,
    'platform-profile':profileUtils, 'store-map-access':map,
    'view-container':{routeValue:x=>x, makeFormHandlers:()=>({}), fail(text){this.setData({error:text});}},
    'account-login':{saveDefault(){}}, 'learning-catalog':{coursesFor:()=>[]},
    'platform-messages':{totalUnread:()=>0}, announcements:{page:()=>Promise.resolve({list:[]})}, training:{courses:()=>Promise.resolve([])},
    access:{isBoss:()=>false}, 'page-navigation':{open:url=>routes.push({url})}, model:{returnPath:()=>''}
  };
  const requires=id=>deps[id.split('/').pop()]||{};
  const init=def=>({...def,data:structuredClone(def.data),setData(patch){Object.assign(this.data,patch);}});
  make('pages/account/index.js',requires,def=>{account={...init(def),options:{return:returnPath},ensureLoginConsent:()=>true,refresh(){}};});
  Object.assign(account.data,{view:'login',form:{accountQuery:'fixture',password:'synthetic-password'}});
  const bar={data:{hidden:false},setData(patch){Object.assign(this.data,patch);},refresh(){}};
  profile={...init(make('pages/profile/profile-page.js',requires)(4)),route:'pages/profile/index',getTabBar:()=>bar};
  function pricingPage() {
    let page;
    const api={pricing:{async current(){pricingReads++;return {version:3,rateCents:2000};}},
      commissions:{async command(){pricingWrites++;}}};
    make('pages/workflow/commission/index.js', id =>
      id.endsWith('/commission')?api : id==='./external-entry'?()=>false : id==='./presentation'?{errorMessage:e=>e.message}:
      id.endsWith('/money')?make('utils/money.js',requires):requires(id),def=>{page=init(def);});
    page.onLoad({view:'pricing'});
    return page;
  }
  stack=[account];
  return {http,auth,O,account,profile,bar,routes,reads,notices,pricingPage,
    pricingCounts:()=>[pricingReads,pricingWrites], loginCalls:()=>credentialRequests,
    pageStack(...pages){stack=pages;}, readPosts:fn=>apiPosts=fn};
}

for (const [channel,returnPath] of [
  ['account',undefined],['wechat',undefined],['account','/pages/profile/index'],['account','/pages/wallet/company-recharge/index']
]) test(channel+' 任职已验证但路由失败，可原资格重试；不再次提交凭据：'+(returnPath||'工作台'),async()=>{
  const e=fixture({posts:[finance],returnPath});
  e.account.data.loginMode=channel;
  if (channel==='account') e.account.accountLogin(); else e.account.wechatLogin();
  await flush();
  assert.equal(e.loginCalls(),1);
  assert.equal(e.routes.length,1);
  assert.equal(e.http.currentPostId(),finance.postId);
  e.routes[0].fail?.({errMsg:'模拟分包打开失败'});
  assert.equal(e.account.data.loginBusy,false,'路由失败不能永久禁用登录');
  assert.ok(e.http.token(),'仍保留有效凭据');
  assert.equal(e.account.data.loginLandingRetry,true);
  e.account.retryLoginLanding();
  assert.equal(e.routes.length,2);
  assert.equal(e.routes[1].url,e.routes[0].url);
  assert.equal(e.loginCalls(),1);
  e.routes[1].success?.();
  assert.equal(e.account.data.loginBusy,false);
});

test('登录、冷恢复和撤岗都优先已开放的任职；保留真实有效任职列表',async()=>{
  const e=fixture({posts:[closed,finance],preferred:closed.postId});
  e.account.accountLogin(); await flush();
  assert.equal(e.http.currentPostId(),finance.postId);
  assert.equal(e.routes.at(-1).url,'/pages/headquarters/index?section=finance');
  const cold=fixture({posts:[closed,finance],initial:'former',token:'synthetic'});
  assert.equal((await cold.auth.restoreSession()).postId,finance.postId);
  const replacement=fixture({posts:[sales,closed,finance],initial:sales.postId,token:'synthetic'});
  assert.equal((await replacement.auth.recoverPostInvalid(sales.postId)).post.postId,finance.postId);
  assert.equal(replacement.auth.apiPosts().some(p=>p.postId===closed.postId),true);
});

test('仅未开放任职不会进入业务工作台，资料中性且可以换身份',async()=>{
  const e=fixture({posts:[closed],preferred:closed.postId});
  e.account.accountLogin(); await flush();
  assert.equal(e.http.currentPostId(),closed.postId);
  assert.equal(e.routes.at(-1).url,'/pages/profile/index');
  e.pageStack(e.profile);
  await e.profile.onShow();
  assert.equal(e.profile.data.loggedIn,true);
  assert.equal(e.profile.data.workbenchUnavailable,true);
  assert.equal(e.reads.includes('/platform/profile/mine'),true);
  e.profile.open({currentTarget:{dataset:{action:'identity'}}});
  assert.equal(e.routes.at(-1).url,'/pages/account/index?view=identity');
  const routes=e.routes.length;
  e.profile.open({currentTarget:{dataset:{action:'performance'}}});
  assert.equal(e.routes.length,routes);

});

test('设计行政可继续从我的打开历史计价查询，不新增工作台/绩效入口',async()=>{
  const e=fixture({posts:[design],initial:design.postId,token:'synthetic'});
  e.pageStack(e.profile);
  await e.profile.onShow();
  assert.equal(e.profile.data.workbenchUnavailable,true);
  assert.deepEqual(e.O.navigation(e.O.apiContext(design)).tabs.map(t=>t.key),['profile']);
  assert.ok(e.profile.data.entries.some(p=>p.text==='历史设计计价规则'&&p.url==='/pages/workflow/commission/index?view=pricing'));
  const pricing=e.pricingPage();
  await pricing.onShow();
  assert.equal(pricing.data.platformStatus,'ready');
  assert.ok(pricing.data.rows.some(row=>row.label==='规则版本'&&row.value==='V3'));
  assert.equal(pricing.data.primary,'');
  await pricing.submit();
  assert.match(pricing.data.error,/没有可提交/);
  assert.deepEqual(e.pricingCounts(),[1,0]);
  e.profile.open({currentTarget:{dataset:{action:'performance'}}});
  assert.equal(e.routes.length,0);
  const denied=fixture({initial:sales.postId,token:'synthetic'});
  const otherPricing=denied.pricingPage();
  await otherPricing.onShow();
  assert.match(otherPricing.data.error,/无权查看/);
  assert.deepEqual(denied.pricingCounts(),[0,0]);
});

test('未知任职只显示切换身份，不复用历史菜单或访问工作资源',async()=>{
  const e=fixture({posts:[unknown],initial:unknown.postId,token:'synthetic'});
  e.pageStack(e.profile); await e.profile.onShow();
  assert.equal(e.profile.data.loggedIn,null);
  assert.equal(e.profile.data.showStoreServices,false);
  assert.deepEqual(e.profile.data.entries,[]);
  assert.deepEqual(e.reads,[]);
  e.profile.open({currentTarget:{dataset:{action:'retryProfileWorkspace'}}});
  assert.equal(e.routes.at(-1).url,'/pages/account/index?view=identity');
});

test('两次快速切岗只下发一个路由；失败重选不被旧回执覆盖',()=>{
  const e=fixture({initial:sales.postId,token:'synthetic'});
  e.account.data.view='identity';
  e.account.selectApiPost(tapPost(finance));
  e.account.selectApiPost(tapPost(sales));
  assert.equal(e.routes.length,1);
  assert.equal(e.http.currentPostId(),finance.postId);
  assert.equal(e.notices.some(t=>t.startsWith('已切换')),false);
  e.routes[0].fail?.();
  assert.equal(e.account.data.identitySwitching,false);
  e.account.selectApiPost(tapPost(sales));
  assert.equal(e.routes.length,2);
  assert.equal(e.routes[1].url,'/pages/business/index');
  e.routes[0].fail?.();
  assert.equal(e.account.data.identitySwitching,true);
  e.routes[1].success?.();
  assert.equal(e.account.data.identitySwitching,true,'微信 success 可能早于已切页，不立即释放');
  e.account.selectApiPost(tapPost(finance));
  assert.equal(e.routes.length,2);
  e.account.onHide();
  assert.equal(e.account.data.identitySwitching,false);
  assert.equal(e.http.currentPostId(),sales.postId);
});

test('原生我的可见时撤岗立即停止展示旧岗位，再进入已确认的新工作台',async()=>{
  const e=fixture({initial:sales.postId,token:'synthetic'});
  e.pageStack(e.profile);
  await e.profile.onShow();
  assert.equal(e.profile.data.identityRole,'业务员');
  const posts=deferred(); e.readPosts(()=>posts.promise);
  const recovery=e.auth.recoverPostInvalid(sales.postId);
  assert.equal(e.profile.data.loggedIn,null);
  assert.equal(e.profile.data.showStoreServices,false);
  assert.equal(e.bar.data.hidden,true);
  posts.resolve([closed,finance]); await recovery;
  assert.equal(e.routes.at(-1).url,'/pages/headquarters/index?section=finance');
  assert.equal(e.http.currentPostId(),finance.postId);
});

test('撤岗在途先去了详情，不在详情上抢导航；返回 Profile 后才进入新工作台',async()=>{
  const e=fixture({initial:sales.postId,token:'synthetic'});
  e.pageStack(e.profile);
  await e.profile.onShow();
  const posts=deferred();e.readPosts(()=>posts.promise);
  const recovery=e.auth.recoverPostInvalid(sales.postId);
  e.profile.onHide();e.pageStack(e.profile,{route:'pages/account/index'});
  posts.resolve([finance]);await recovery;
  assert.equal(e.routes.length,0);
  e.pageStack(e.profile);await e.profile.onShow();
  assert.equal(e.routes.at(-1).url,'/pages/headquarters/index?section=finance');
});

test('我的撤岗恢复路由失败后可重试，不放出旧工作台',async()=>{
  const e=fixture({initial:sales.postId,token:'synthetic'});
  e.pageStack(e.profile);await e.profile.onShow();
  await e.auth.recoverPostInvalid(sales.postId);
  e.routes[0].fail();
  assert.equal(e.profile.data.loggedIn,null);
  assert.equal(e.profile.data.profileLoading,false);
  assert.match(e.profile.data.profileError,/重|失败/);
  e.profile.open({currentTarget:{dataset:{action:'retryProfileWorkspace'}}});
  assert.equal(e.routes.length,2);
  assert.equal(e.routes[1].url,e.routes[0].url);
});

test('在详情期间自动恢复 B 后又手动换到 A，返回时不重放过期自动导航',async()=>{
  const other={...sales,postId:'other-sales'};
  const e=fixture({initial:sales.postId,token:'synthetic',posts:[sales,finance,other]});
  e.pageStack(e.profile);await e.profile.onShow();
  const pending=deferred();e.readPosts(()=>pending.promise);
  const recovery=e.auth.recoverPostInvalid(sales.postId);
  e.profile.onHide();e.pageStack(e.profile,{route:'pages/account/index'});
  pending.resolve([finance,other]);await recovery;
  assert.equal(e.http.currentPostId(),finance.postId);
  e.auth.switchPost(other.postId);
  e.pageStack(e.profile);await e.profile.onShow();
  assert.equal(e.routes.length,0);
  assert.equal(e.profile.data.identityRole,'业务员');
});

test('旧任职复核协议异常可在我的重试；真实临时断网仍保留原退出策略',async()=>{
  const e=fixture({initial:sales.postId,token:'synthetic'});
  e.pageStack(e.profile);await e.profile.onShow();
  e.readPosts(()=>Promise.resolve({unexpected:true}));
  await assert.rejects(e.auth.recoverPostInvalid(sales.postId));
  assert.ok(e.http.token());
  assert.equal(e.profile.data.loggedIn,null);
  assert.match(e.profile.data.profileError,/重试/);
  e.readPosts(()=>Promise.reject({code:-1,message:'模拟离线'}));
  await e.profile.open({currentTarget:{dataset:{action:'retryProfileWorkspace'}}});
  assert.equal(e.http.token(),'');
  assert.deepEqual(e.notices,['expired']);
  assert.equal(e.routes.length,0);
});
