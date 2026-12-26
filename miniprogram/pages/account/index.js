const {routeValue,fail}=require('../../utils/view-container');
const auth=require('../../api/auth');
const AccountLogin=require('../../utils/account-login');
const http=require('../../api/http');
const orgApi=require('../../api/org');
const STAFF_MOBILE_AMBIGUOUS=1101000023;
const RESERVED_MEMBER_REASON='老板与门店负责人由总部维护，操作请联系总部';
const isReservedMemberRole=(post,role)=>!!post&&post.orgType==='store'&&['boss','owner'].includes(role);
const isOrgManager=post=>!!http.token()&&!!post&&['boss','owner'].includes(post.roleCode);
const O=require('../../utils/organization');
const emptyRoster=()=>({apiStaffRows:[],apiLeavers:[],apiReceivers:[],apiTeamOptions:[],apiTeamChoices:[],
 apiRoleOptionsForAdd:[],handoverLeaverIndex:0,memberPeopleCount:0,memberPostCount:0});
const emptyPreview=()=>({handoverItems:[],handoverRequirements:[],handoverReceivers:{},handoverPreviewBusy:false,handoverPreviewReady:false,handoverPreviewError:''});
const emptySearch=()=>({handoverSearchQuery:'',handoverSearchRows:[],handoverSearchPage:0,handoverSearchHasMore:false,handoverSearchBusy:false,handoverSearchError:''});
// A role change or replacement of a post in place need not rotate the login session.
function memberScope(post){
 if(!isOrgManager(post))return '';
 return JSON.stringify([http.currentUserId?.(),http.tenantId?.(),post.tenantId,post.userId,post.orgId,
  post.postId,post.roleCode,post.orgType,post.teamId,post.lead,post.permissions]);
}
function memberGuard(post=auth.currentApiPost()){
 const alive=http.sessionGuard(),key=memberScope(post);
 return ()=>!!key&&alive()&&key===memberScope(auth.currentApiPost());
}
function activeRoster(rows){
 const people=new Map(), posts=new Set();
 for(const row of rows){
  if(row.active===false||!row.userId)continue;
  const id=String(row.userId);
  posts.add(row.postId!=null?String(row.postId):id+':'+row.roleCode);
  if(!people.has(id))people.set(id,{userId:row.userId,name:row.name,roleName:row.roleName,roleCodes:[],removalBlockedReason:row.suspendBlockedReason});
  people.get(id).roleCodes.push(row.roleCode);
 }
 return {leavers:[...people.values()],postCount:posts.size};
}
function eligibleReceivers(people,domain){
 const roles=domain==='franchise-crm'?['sales','sales-lead']:['franchise-engineering','franchise-commission'].includes(domain)?['engineer','project-manager']:[];
 return people.filter(person=>(person.roleCodes||[]).some(role=>roles.includes(role)));
}
function pendingRows(pending,names={}){
 return pending.map(r=>({...r,fromName:names[String(r.fromUserId)]||('用户'+r.fromUserId),inFlightText:r.inFlight<0?'数量待核':'在途 '+r.inFlight+' 项'}));
}
// [2026-12-01 安全整改，审计 raw/05 C-10] 成员列表/交接检索的手机号展示统一走 maskPhone，
// 与本人资料页同一遮罩口径（前三后四）；初始密码不再与账号一起进剪贴板，单独复制。
const PFProfile=require('../../utils/platform-profile');
const trainingRoot = '/pages/account/training/index';
const storeMap = '/pages/account/store-map/index';
const servicePreview = { services:'services', service:'services', selection:'selection', product:'selection' };
function openDestination(target, callbacks) {
 const options={url:target.url,...callbacks};
 try { return target.native?wx.switchTab(options):wx.reLaunch(options); }
 catch (error) { callbacks.fail(error); }
}
const homeDestination=post=>O.navigation(O.apiContext(post)).tabs[0];
function stayInPost(post){
 const gen=http.sessionGuard();
 const fields=['postId','orgId','orgType','tenantId','roleCode'];
 return ()=>{const current=auth.currentApiPost();return gen()&&current&&fields.every(key=>String(current[key])===String(post[key]));};
}
const Files=require('../../utils/sample-files');
const displayPurchase=p=>p?{...p,quote:p.quote?{...p.quote,file:Files.displayFile(p.quote.file)}:p.quote}:p;
const Q=require('./procurement');
const A=require('../../utils/account');
const M=require('../../utils/platform-messages');
const validPeriod=value=>/^\d{4}-(0[1-9]|1[0-2])$/.test(String(value||''));
const titles={selection:'众墅甄选',product:'商品详情',procure:'采购需求',purchases:'我的采购单',purchase:'采购单详情',profile:'个人资料',learning:'学习中心',course:'课程详情',messages:'消息中心',help:'帮助与反馈',privacy:'账号与隐私',services:'加盟商服务',service:'门店形象服务',request:'提交服务需求',orders:'我的服务订单',order:'服务订单详情',plan:'方案确认',delivery:'成果接收',cancel:'取消处理',login:'登录',identity:'公司与工作身份',access:'访问提示',resource:'资料预览',policy:'隐私政策',agreement:'用户协议',binding:'账号绑定',devices:'登录设备',permissions:'隐私授权管理','personal-performance':'我的绩效',feedback:'反馈详情','api-members':'成员与权限'};
const Learning=require('../../utils/learning-catalog');
const courses=Learning.courses,resources=Learning.resources;
Page({
 data:{view:'learning',title:'学习中心',tab:'课程',category:'全部',categories:['全部','自媒体运营','招商','业务销售','设计','工程','财务绩效','AI应用'],messageTab:'全部',messageTabs:['全部','业务','学习','系统'],messageStatus:'',messageError:'',profileLoading:false,profileError:'',messageHasMore:false,messageBusy:false,messageMode:'ALL',messagePending:0,messageModule:'',messageModuleIndex:0,messageModules:[],messageKeyword:'',messageKeywordDraft:'',messageDetail:null,messagePartial:'',orderTab:'全部',orderTabs:['全部','待沟通','待确认','进行中','已完成'],feedbackTab:'提交反馈',feedbackType:'使用问题',keyword:'',form:{},error:'',checked:false,expanded:false,courseTab:'课程目录',modal:null,paymentReceipt:null,busy:false,loginMode:'account',loginPolicy:null,consentOpen:false,consentChecked:false,consentDocument:'',passwordVisible:false,newPasswordVisible:false,confirmPasswordVisible:false,loginBusy:false,loginLandingRetry:false,identitySwitching:false,defaultAccount:null,rememberDefault:true,passwordChangeRequired:false,pendingAccountLogin:null,wechatPhoneRequired:false,wechatPhoneGeneration:null,staffAccountDelivery:null,services:A.services,chapters:A.chapters,apiLeavers:[],handoverLeaverIndex:0,apiReceivers:[],apiPendingRows:[],handoverPendingError:false,handoverSource:null,handoverItems:[],handoverRequirements:[],handoverReceivers:{},handoverPreviewBusy:false,handoverPreviewReady:false,handoverPreviewError:'',handoverBusy:false,handoverResult:null,reassignHint:'',handoverSearchQuery:'',handoverSearchRows:[],handoverSearchPage:0,handoverSearchHasMore:false,handoverSearchBusy:false,handoverSearchError:''},
 onLoad(options){
  const preview = Object.hasOwn(servicePreview,options.view) && servicePreview[options.view];
  if (preview && !http.token()) {
   wx.redirectTo({url:'/pages/account/index?view=login&return='+encodeURIComponent('/pages/account/index?view='+preview)});
   return;
  }
  if(http.token()&&['learning','course','resource'].includes(options.view)){const params=options.view==='course'&&options.id?'?id='+encodeURIComponent(options.id):options.tab==='资料'||options.view==='resource'?'?tab='+encodeURIComponent('资料'):'';wx.redirectTo({url:trainingRoot+(options.entry==='academy'&&!params?'?entry=academy':params)});return;}this.options=options||{};// 展陈设计与众墅甄选目前只做展示：下单、订单、采购单类链接统一回到展示页
  const showcase={request:'services',orders:'services',order:'services',plan:'services',delivery:'services',cancel:'services',procure:'selection',purchases:'selection',purchase:'selection'};const view=titles[showcase[options.view]||options.view]?showcase[options.view]||options.view:'learning';this.id=routeValue(options.id)||'';this.serviceId=routeValue(options.service)||'store';const preferred=view==='login'?AccountLogin.defaultAccount():null;this.setData({view,title:titles[view],tab:routeValue(options.tab||'课程'),category:routeValue(options.category||'全部'),statusHeight:(getApp().globalData.windowInfo||wx.getSystemInfoSync()).statusBarHeight||20,defaultAccount:preferred,form:preferred?{accountQuery:preferred.loginName}:this.data.form});this.refresh(true);if(view==='login')this.loadLoginPolicy();},
 onPageScroll(e){this.__navigationScrollTop=e.scrollTop;},
 onShow(){this.memberPageHidden=false;this.restoreHandoverOutcome();if(this.options)this.refresh(false);if(this.data.view==='login'&&http.token()&&!this.data.loginBusy)this.resumeLogin();},
 resumeLogin(){
  const generation=this.cancelLoginFlow({clearSensitive:true,keepSession:true});
  this.setData({loginBusy:true,error:''});
  return auth.restoreSession().then(post=>{if(this.loginFlowCurrent(generation)&&post)this.goAfterLogin(generation);})
   .catch(error=>{if(this.loginFlowCurrent(generation)&&!error.silent&&error.code!==401)this.setData({error:'自动登录暂未完成，请检查网络后重试'});})
   .finally(()=>{if(this.loginFlowCurrent(generation)&&!this.__loginLanding)this.setData({loginBusy:false});});
 },
 refresh(reset=false){const s=A.load(),c=A.company(s),a=A.access.context(s),v=this.data.view,apiPost=(()=>{try{return http.token()?auth.currentApiPost():null;}catch(e){return null;}})(),apiLoggedIn=!!apiPost,loggedIn=s.session.loggedIn||apiLoggedIn;const profileKey=http.token()?'api:'+(http.currentUserId()||('session-'+http.sessionGeneration())):'local',profileChanged=this.__profileKey!==profileKey;this.__profileKey=profileKey;if(profileChanged&&(v==='profile'||v==='identity'))this.setData({profile:s.profile,'form.name':s.profile.name,profileLoading:false,profileError:'',busy:false});this.learningRole=apiLoggedIn?apiPost.roleCode:(a.active?a.role:'');const visibleCourses=Learning.coursesFor(this.learningRole),visibleResources=Learning.resourcesFor(this.learningRole);const key=apiLoggedIn?['api',apiPost.orgId,apiPost.postId,...(v==='messages'||v==='profile'?[apiPost.userId,http.sessionGeneration()]:[])].join(':'):[a.companyId,a.staffId,a.role].join(':');if(this.paymentActorKey&&this.paymentActorKey!==key)this.setData({paymentReceipt:null});if(this.paymentActorKey!==key){if(v==='privacy')this.resetClosure();require('./platform-messages-page').invalidateAction(this);this.__messagesGen=(this.__messagesGen||0)+1;this.__messagesFlight=null;this.__messagesCursor='';this.__messagesSnapshot=null;this.__messageRetryAppend=false;this.apiMessages=[];this.apiUnread=0;this.setData({messageStatus:'',messageError:'',messageHasMore:false,messageBusy:false,messageDetail:null,messagePending:0,messagePartial:''});}this.paymentActorKey=key;const guarded=['learning','course','resource','api-members','profile','messages','request','orders','order','plan','delivery','cancel','personal-performance','devices','permissions','binding','feedback','procure','purchases','purchase'],apiViews=['learning','course','resource','profile','messages','identity','devices','permissions','binding','personal-performance'],performancePeriod=v==='personal-performance'&&validPeriod(this.options.period)?this.options.period:'',localAllowed=v==='api-members'?false:v==='identity'?s.session.loggedIn:A.permitted(s,'account'),apiAllowed=apiLoggedIn&&(apiViews.includes(v)||v==='api-members'&&isOrgManager(apiPost));if((guarded.includes(v)||v==='identity')&&!localAllowed&&!apiAllowed){if(v==='api-members')this.resetMemberScope();wx.redirectTo({url:'/pages/account/index?view='+(loggedIn?'access':'login')+'&return='+encodeURIComponent('/pages/account/index?view='+v+(this.id?'&id='+encodeURIComponent(this.id):'')+(performancePeriod?'&period='+performancePeriod:''))});return;}
 if((v==='course'&&!visibleCourses.some(course=>course.id===this.id))||(v==='resource'&&!visibleResources.some(resource=>resource.id===this.id))){this.setData({learningDenied:true,missing:false,currentCourse:null,resource:null,chapters:[],filteredCourses:[],filteredResources:[],error:''});return;}
 if(v==='personal-performance'){if(this.performanceRedirecting)return;const period=validPeriod(this.options.period)?this.options.period:validPeriod(this.id)?this.id:'';this.performanceRedirecting=true;wx.redirectTo({url:'/pages/admin/tasks/index?view=mine'+(period?'&period='+period:''),fail:()=>{this.performanceRedirecting=false;this.fail('绩效页面打开失败，请重试');}});return;}
 const service=A.services.find(x=>x.id===this.serviceId)||A.services[0],o=A.order(s,this.id),currentCourse=visibleCourses.find(x=>x.id===this.id)||visibleCourses[0]||{},progress=this.courseProgressView(currentCourse.id);const form=reset?(v==='profile'?{name:s.profile.name}:v==='request'?Object.assign({service:this.serviceId,token:'request-'+Date.now(),address:'',contact:s.profile.name,phone:'',note:'',photos:[],sizePhotos:[]},s.drafts[A.draftKey(s,this.serviceId)]||{}):v==='login'?this.data.form:{}):this.data.form;
 const resource=visibleResources.find(x=>x.id===this.id);this.setData({learningDenied:false,displayCompany:apiPost?apiPost.orgName||'':c?c.name:'',categories:['全部',...new Set(visibleCourses.map(course=>course.category))],resumeCourse:visibleCourses[0]||null,resourceName:(resources.find(row=>row.id===currentCourse.resourceId)||{}).name||'',state:A.visible(s),canPurchaseQuote:require('../../utils/organization').has(a.role,'engineer')||['boss','owner'].includes(a.role),canPurchaseEngineering:require('../../utils/organization').has(a.role,'engineer'),canConfirmService:!!o&&['boss','owner'].includes(s.session.role)&&o.companyId===s.session.companyId,loggedIn,profile:s.profile,company:c,title:v==='learning'&&this.options.entry==='academy'?'商学院':v==='service'&&service.id!=='store'?service.name:titles[v],role:this.displayRole(apiPost,s.session.role),accessLabel:routeValue(this.options.content)||((this.options.return||'').match(/view=([a-z-]+)/)||[])[1]||'企业业务',form,service,order:A.displayOrder(o),progress,currentCourse,chapters:Learning.chapters[currentCourse.id]||[],courseImage:currentCourse.image||'',resource:resource||null,resourceFavorite:A.permitted(s,'account')&&s.favorites.includes(this.id),unread:http.token()?(this.apiUnread||0):M.totalUnread(A.scoped(s,s.messages).filter(m=>!m.read).length,0),selectedRole:this.data.selectedRole||s.session.role,roleOptions:(c?c.roles:[]).map(id=>({id,name:A.roles[id],description:require('../../utils/organization').navigation({...a,role:id}).homeTitle+' · 按该岗位授权范围办理'})),apiLoggedIn,apiRoleOptions:this.apiPostOptions(),apiCurrentName:apiPost?(O.roles[apiPost.roleCode]||apiPost.roleCode)+'（'+(apiPost.orgType==='headquarters'?'总部':'门店')+'）':'',apiCanManage:!!apiPost&&['boss','owner'].includes(apiPost.roleCode),maskedPhone:s.profile.phone?PFProfile.maskPhone(s.profile.phone):'未绑定',feedbacks:A.scoped(s,s.feedback),missing:['order','plan','delivery','cancel'].includes(v)&&!o||['service','request'].includes(v)&&!A.services.some(x=>x.id===this.serviceId)});if(reset&&o&&o.plan)this.setData({planVersion:o.plan.version});this.refreshProcurement(reset);if(!reset&&(v==='messages'||v==='profile'))this.syncApiMessages();if((v==='profile'||v==='identity')&&(reset||profileChanged||this.__profileNeedsRefresh))this.syncApiProfile();if(v==='learning'||v==='course')this.syncCourseProgress();this.filter();if(v==='api-members')this.loadApiMembers();},
 displayRole(apiPost,legacyRole){return apiPost?(O.roles[apiPost.roleCode]||apiPost.roleCode):(A.roles[legacyRole]||'');},
 apiPostOptions(){try{const cur=auth.currentApiPost();return O.sortPostsForDisplay(auth.apiPosts()).map(p=>({postId:p.postId,name:O.roles[p.roleCode]||p.roleCode,orgName:p.orgName||'',enabled:O.enabled(p.orgType,p.roleCode),orgType:p.orgType==='headquarters'?'总部':'门店',lead:p.lead?'· 负责人':'',selected:!!cur&&String(p.postId)===String(cur.postId)}));}catch(e){return[];}},
 courseProgressView(courseId){ // 学习进度 API 视图（无 token/未加载=零进度，不回落本地——切生产口径）
  const rows=Learning.chapters[courseId]||[],total=rows.length;
  const done=((this.apiCourseDone||{})[courseId]||[]).filter(i=>Number.isInteger(i)&&i>=0&&i<total).sort((x,y)=>x-y);
  const completed=done.length,current=Math.min(completed,total-1);
  return {completed,total,current,percent:total?completed/total*100:0,chapter:rows[Math.min(current,Math.max(total-1,0))],done};
 },
 syncCourseProgress(){ // 后端课程进度（/franchise/content/course-progress 全量拉取→当前课程视图重建）
  // Codex R1 P2-2/R2 P2/R3 P2：代次守卫在 token 检查前递增（退出/换会话也失效旧响应）；
  // 缓存绑定 token 指纹——换账号即失效（退出后立即渲染零进度，换 B 拉取失败不残留 A 的进度）
  this.__courseGen=(this.__courseGen||0)+1;const gen=this.__courseGen;
  const tk=http.token(),currentCourse=Learning.coursesFor(this.studyRole()).find(x=>x.id===this.id)||Learning.coursesFor(this.studyRole())[0]||{};
  if(this.__courseToken!==tk){ // Codex R4 P2：换账号立即清缓存并同步渲染零进度（防后续拉取失败时页面残留旧账号进度）
    this.__courseToken=tk;this.apiCourseDone=null;
    if(['learning','course'].includes(this.data.view))this.setData({progress:this.courseProgressView(this.data.view==='course'?currentCourse.id:(this.data.resumeCourse||{}).id)});
  }
  if(!tk){this.apiCourseDone=null;
    if(['learning','course'].includes(this.data.view))this.setData({progress:this.courseProgressView(this.data.view==='course'?currentCourse.id:(this.data.resumeCourse||{}).id)});
    return Promise.resolve();}
  return require('../../api/franchise/content').drafts.courseProgress().then(rows=>{
    if(gen!==this.__courseGen)return;
    const map={};(rows||[]).filter(r=>Learning.canStudy(this.studyRole(),r.courseId)).forEach(r=>{(map[r.courseId]=map[r.courseId]||[]).push(Number(r.chapterIndex));});
    this.apiCourseDone=map;
    if(['learning','course'].includes(this.data.view))this.setData({progress:this.courseProgressView(this.data.view==='course'?currentCourse.id:(this.data.resumeCourse||{}).id)});
  }).catch(()=>{}); // 静默：进度区维持零进度，完成章节时再报错
 },
 refreshProcurement(reset){const s=this.data.state,v=this.data.view,product=Q.products.find(x=>x.id===(this.id||'tile-gray')),purchase=displayPurchase(Q.get(s,this.id||'purchase-zhang'));const currentProduct=v==='purchase'&&purchase?Q.products.find(x=>x.id===purchase.productId):product,projects=Q.visibleProjects(s);this.setData({products:Q.products,product:currentProduct||null,projects,purchase:purchase||null,purchaseProject:purchase&&projects.find(x=>x.id===purchase.projectId)||null,purchases:Q.list(s).map(x=>Object.assign(displayPurchase(x),{product:Q.products.find(p=>p.id===x.productId),project:projects.find(p=>p.id===x.projectId)}))});if(['procure','product'].includes(v)&&!product)this.setData({missing:true});if(v==='procure'&&reset&&product){const selected=projects.find(p=>p.id===this.options.projectId)||(!this.options.projectId?projects[0]:null),selectedProjectIndex=Math.max(0,projects.findIndex(p=>p.id===selected?.id));this.setData({selectedProjectIndex,selectedProjectName:selected?.name||'',form:{productId:product.id,projectId:selected?.id||'',quantity:'',date:A.localDate(),address:selected?.address||'',contact:selected?.manager||'',token:'procure-'+Date.now(),note:''}});}},
 pickProject(e){const index=Number(e.detail.value),p=this.data.projects[index];if(!p)return;this.setData({selectedProjectIndex:index,selectedProjectName:p.name,'form.projectId':p.id,'form.address':p.address,'form.contact':p.manager});},openPurchaseProject(){const p=this.data.purchaseProject;if(p?.engineeringId)require('../../utils/page-navigation').open('/pages/build/materials/index?id='+encodeURIComponent(p.engineeringId)+'&purchaseId='+encodeURIComponent(this.data.purchase.id));},
 submitProcure(){try{const id=A.mutate(s=>Q.submit(s,this.data.form));this.navigate('purchase',id);}catch(e){this.fail(e.message);}},
 confirmPurchase(){if(!this.data.checked)return this.fail('请核对当前报价、数量与配送安排');try{A.mutate(s=>Q.confirm(s,this.data.purchase.id,this.data.purchase.quote.version));this.refresh();}catch(e){this.fail(e.message);}},
 filter(){const s=this.data.state,kw=this.data.keyword||'',cat=this.data.category;this.setData({unread:http.token()?(this.apiUnread||0):this.data.view==='messages'?0:A.scoped(s,s.messages).filter(m=>!m.read).length,filteredProducts:Q.products.filter(x=>(cat==='全部'||x.category===cat)&&(x.name+x.spec).includes(kw)),filteredPurchases:(this.data.purchases||[]).filter(x=>(this.data.orderTab==='全部'||this.data.orderTab==='供货中'&&['供货中','待安排供货'].includes(x.status)||this.data.orderTab===x.status)&&(((x.project&&x.project.name||'关联项目')+(x.product&&x.product.name||'材料')).includes(kw))),filteredCourses:Learning.coursesFor(this.studyRole()).filter(x=>(cat==='全部'||x.category===cat)&&(x.name+x.category).includes(kw)),filteredResources:Learning.resourcesFor(this.studyRole()).filter(x=>(cat==='全部'||x.category===cat)&&(x.name+x.category).includes(kw)&&(!this.data.favoritesOnly||s.favorites.includes(x.id))),messages:this.data.view==='messages'?require('./message-center').rows(this,A.scoped(s,s.messages)):[],orders:A.visibleOrders(s).filter(x=>(this.data.orderTab==='全部'||x.status===this.data.orderTab)&&x.name.includes(kw)).map(x=>Object.assign({},x,{image:(A.services.find(y=>y.id===x.service)||A.services[0]).image})),filteredServices:A.services.filter(x=>x.name.includes(kw))});},
 go(e){const d=e.currentTarget.dataset;if(d.view==='procurement')return this.navigate('selection');this.navigate(d.view,d.id,d.service);},
 navigate(view,id='',service=''){if(!titles[view])return;const url='/pages/account/index?view='+view+(id?'&id='+encodeURIComponent(id):'')+(service?'&service='+encodeURIComponent(service):'')+(this.options.projectId?'&projectId='+encodeURIComponent(this.options.projectId):'');require('../../utils/page-navigation').open(url);},
  input(e){const key=e.currentTarget.dataset.key,value=e.detail.value;const patch={['form.'+key]:value,error:''};if(key==='accountQuery')this.cancelLoginFlow({clearSensitive:true});this.setData(patch);if(this.data.view==='request')this.draft();},search(e){this.setData({keyword:e.detail.value.trim()});this.filter();},tab(e){this.setData({[e.currentTarget.dataset.key||'tab']:e.currentTarget.dataset.value,keyword:''});this.filter();},toggle(){this.setData({checked:!this.data.checked,error:''});},expand(){this.setData({expanded:!this.data.expanded});},fail,
 draft(){try{A.mutate(s=>{s.drafts[A.draftKey(s,this.serviceId)]=this.data.form;});}catch(e){this.fail('暂存失败，当前输入仍保留，请重试');}},
 // 微信官方头像填写能力（open-type=chooseAvatar）：已登录走上传+PUT 落库；未登录仅本机保存
 async onChooseAvatar(e){if(this.data.busy)return;const temp=e.detail&&e.detail.avatarUrl;if(!temp)return;
  if(!http.token())return this.saveAvatarLocal(temp);
  const check=require('../../utils/platform-profile').normalizeNickname(this.data.form.name||A.load().profile.name);
  if(!check.ok)return this.fail(check.error);
  const name=check.value,sessionAlive=http.requestGuard('avatar-upload'),generation=this.__profileGeneration||0;
  const alive=()=>sessionAlive()&&generation===(this.__profileGeneration||0);
  this.setData({busy:true,error:''});
  try{
   const url=await http.upload('/infra/file/upload',temp,{directory:'profile/avatar'});
   if(!alive())return;
   if(!/^https?:\/\//.test(String(url||''))||String(url).length>512)throw {message:'头像地址无效，请重新选择'};
   const remote=await http.put('/platform/profile/mine',{nickname:name,avatar:url});
   if(!alive())return;
   http.sequenceGuard('profile');
   const profile=require('../../utils/platform-profile').mergeProfile(A.load().profile,remote,http.currentUserId());
   A.mutate(s=>{s.profile=profile;});
   this.setData({profile,'form.name':profile.name,profileLoading:false,profileError:'',error:''});
   wx.showToast({title:'头像已保存',icon:'success'});
  }catch(err){if(alive()&&!(err&&err.silent))this.fail((err&&err.message)||'头像保存失败，请重试');}
  finally{if(alive())this.setData({busy:false});}
 },
 saveAvatarLocal(temp){
  const sessionAlive=http.sessionGuard(),generation=this.__profileGeneration||0,alive=()=>sessionAlive()&&generation===(this.__profileGeneration||0);
  wx.saveFile({tempFilePath:temp,success:f=>{if(!alive())return;try{A.mutate(s=>{s.profile.avatar=f.savedFilePath;});this.refresh();wx.showToast({title:'头像已保存到本机（登录后可同步到账号）',icon:'none'});}catch(e){this.fail('头像保存失败，请重试');}},fail:()=>{if(alive())this.fail('头像保存失败，请重新选择');}});
 },
 photo(e){
  const key=e.currentTarget.dataset.key||'photos',limit=key==='screenshots'?3:6;
  const count=limit-(this.data.form[key]||[]).length;
  if(count<=0)return this.fail('已达到图片数量上限');
  const view=this.data.view,actor=this.paymentActorKey,valid=http.sessionGuard();
  const selections=this.__photoSelections||(this.__photoSelections={});
  const selection=selections[key]={};
  const current=()=>valid()&&this.__photoSelections===selections&&selections[key]===selection
    &&view===this.data.view&&actor===this.paymentActorKey;
  wx.chooseMedia({count,mediaType:['image'],success:async result=>{
   if(!current()||!result.tempFiles?.length)return;
   try{
    const paths=await Promise.all(result.tempFiles.map(file=>new Promise((resolve,reject)=>{
     wx.saveFile({tempFilePath:file.tempFilePath,success:res=>resolve(res.savedFilePath),fail:reject});
    })));
    if(!current())return;
    this.setData({['form.'+key]:(this.data.form[key]||[]).concat(paths).slice(0,limit),error:''});
    if(view==='request')this.draft();
   }catch(error){if(current())this.fail('图片保存失败，请重新选择');}
  },fail:error=>{
   if(current()&&!/cancel/i.test(error?.errMsg||''))this.fail('照片选择失败，请检查相册或相机权限后重试');
  }});
 },
 removePhoto(e){const {key,index}=e.currentTarget.dataset;this.setData({['form.'+key]:this.data.form[key].filter((x,i)=>i!==Number(index))});if(this.data.view==='request')this.draft();},
 async saveProfile(){if(this.data.busy)return;const check=require('../../utils/platform-profile').normalizeNickname(this.data.form.name);if(!check.ok)return this.fail(check.error);
  const sessionAlive=http.sessionGuard(),generation=this.__profileGeneration||0,alive=()=>sessionAlive()&&generation===(this.__profileGeneration||0);
  this.setData({busy:true,error:''});
  try{
   if(http.token()){
    const remote=await http.put('/platform/profile/mine',{nickname:check.value});if(!alive())return;
    http.sequenceGuard('profile');
    const profile=require('../../utils/platform-profile').mergeProfile(A.load().profile,remote,http.currentUserId());
    A.mutate(s=>{s.profile=profile;});this.setData({profile,'form.name':profile.name,profileLoading:false,profileError:''});
   }else{if(!alive())return;A.mutate(s=>{s.profile.name=check.value;});this.setData({'profile.name':check.value,'form.name':check.value});}
   wx.showToast({title:'已保存',icon:'success'});
  }
  catch(error){if(alive()&&!(error&&error.silent))this.fail(error.message||'保存失败，请重试');}
  finally{if(alive())this.setData({busy:false});}
 },
 studyRole(){const post=http.token()?auth.currentApiPost():null;return post?post.roleCode:'';},
 lesson(){if(!Learning.canStudy(this.studyRole(),(this.data.currentCourse||{}).id))return this.fail('当前岗位无此课程权限');this.setData({modal:{type:'notice',title:'课程暂未开放',text:'教学视频尚未上线，上线后可播放并记录学习进度。'}});},continueCourse(){this.lesson({currentTarget:{dataset:{index:this.data.progress.current}}});},
 completeLesson(){ // API 化：章节完成走后端（幂等键重试复用；本地 A.completeChapter 不再用）
  if(!http.token())return this.fail('请先登录后端账号，学习进度将保存到你的岗位');
  const courseId=(this.data.currentCourse||{}).id;if(!Learning.canStudy(this.studyRole(),courseId))return this.fail('当前岗位无此课程权限');const index=Number(this.data.form.chapter);
  if(!Number.isInteger(index))return this.fail('章节无效，请重新选择');
  if(!this.__chapterKeys)this.__chapterKeys={};
  const k='chapter-'+courseId+'-'+index;
  if(!this.__chapterKeys[k])this.__chapterKeys[k]=k+'-'+Date.now();
  this.setData({busy:true});
  require('../../api/franchise/content').drafts.completeChapter(courseId,index,this.__chapterKeys[k]).then(()=>{
    delete this.__chapterKeys[k];
    this.closeModal();
    return this.syncCourseProgress();
  }).catch(e=>this.fail((e&&e.msg)||'章节完成保存失败，请重试')).finally(()=>this.setData({busy:false}));
 },openCourse(e){const id=e.currentTarget.dataset.id;if(!Learning.canStudy(this.studyRole(),id))return this.fail('当前岗位无此课程权限');if(!Learning.chapters[id])return this.setData({modal:{type:'notice',title:'课程内容',text:'该课程暂未配置教学内容，请联系培训管理员。'}});this.navigate('course',id);},previewResource(e){const id=e.currentTarget.dataset.id;if(!Learning.resourcesFor(this.studyRole()).some(row=>row.id===id))return this.fail('当前岗位无此资料权限');this.navigate('resource',id);},
 favorite(){if(!A.permitted(A.load(),'account'))return this.navigate('login');try{A.mutate(s=>{s.favorites=s.favorites.includes(this.id)?s.favorites.filter(x=>x!==this.id):s.favorites.concat(this.id);});this.refresh();}catch(e){this.fail('收藏保存失败，请重试');}},favorites(){this.setData({favoritesOnly:!this.data.favoritesOnly,tab:'资料'});this.filter();},
 read(e){const s=A.load(),id=e.currentTarget.dataset.id,m=M.mergeSources(A.scoped(s,s.messages),[],this.apiMessages||[]).find(x=>x.id===id);if(!m)return this.fail('消息不存在');if(M.isApiMessage(m))return this.readApi(m);let designTarget='';if(m.route==='design-dispatch'||m.route==='design-progress'){const B=require('../../utils/business'),SF=require('../../utils/commission-history'),c=B.customer(m.objectId);if(!c)return this.fail('关联委托不存在或当前岗位无权访问');const next=SF.next(c);designTarget=m.route==='design-dispatch'&&next.view==='dispatch'&&next.actionable?'dispatch':'progress';}try{A.mutate(state=>A.markMessageRead(state,id));}catch(e){return this.fail('消息状态保存失败');}if(m.payment){this.refresh(false);this.setData({paymentReceipt:m.payment});return;}if(designTarget)return require('../../utils/page-navigation').open(require('../../utils/commission-history').url(m.objectId,designTarget));if(m.route==='customer'){const B=require('../../utils/business');if(!B.customer(m.objectId))return this.fail('关联客户不存在或当前账号无权访问');return require('../../utils/page-navigation').open('/pages/workflow/index?view=customer&id='+encodeURIComponent(m.objectId));}this.navigate(m.route,m.objectId);},closePaymentReceipt(){this.setData({paymentReceipt:null});},
 readApi(m){return require('./platform-messages-page').read.call(this,m);},
 messageChange(e){const d=e.currentTarget.dataset;return require('./platform-messages-page').change.call(this,{[d.key]:d.value});},
 messageModuleChange(e){const i=Number(e.detail.value),m=this.data.messageModules[i];if(m)return require('./platform-messages-page').change.call(this,{messageModule:m.id,messageModuleIndex:i});},
 messageSearchInput(e){this.setData({messageKeywordDraft:e.detail.value});},
 messageSearch(){return require('./platform-messages-page').change.call(this,{messageKeyword:(this.data.messageKeywordDraft||'').trim()});},
 messageDetails(e){return require('./platform-messages-page').details.call(this,e);},
 messageAction(e){return require('./platform-messages-page').action.call(this,e);},
 closeMessageDetail(){this.setData({messageDetail:null});},
 syncApiMessages(append=false){return require('./platform-messages-page').sync.call(this,append);},
 retryMessages(){return this.syncApiMessages(!!this.__messageRetryAppend);},
 moreMessages(){return this.syncApiMessages(true);},
 syncApiProfile(){
  if(!http.token())return;this.__profileNeedsRefresh=false;
  const sessionAlive=http.requestGuard('profile'),generation=this.__profileGeneration||0,userId=http.currentUserId();
  const alive=()=>sessionAlive()&&generation===(this.__profileGeneration||0);
  this.setData({profileLoading:true,profileError:''});
  return http.get('/platform/profile/mine').then(remote=>{
   if(!alive())return;
   const PP=require('../../utils/platform-profile'),profile=PP.mergeProfile(A.load().profile,remote,userId);
   A.mutate(s=>{s.profile=profile;});
   this.setData({profile,profileLoading:false,profileError:'',maskedPhone:profile.phone?PP.maskPhone(profile.phone):'未绑定','form.name':profile.name});
  }).catch(error=>{if(alive()&&!(error&&error.silent))this.setData({profileLoading:false,profileError:'资料暂未加载，请重试'});});
 },
 readAll(){return require('./platform-messages-page').readAll.call(this);},
 submitFeedback(){if(http.token())return this.fail('反馈服务暂未开通，请联系门店管理员');const f=this.data.form;if(!(f.feedback||'').trim())return this.fail('请描述遇到的问题');if(f.feedback.length>300)return this.fail('问题描述最多300字');if(f.contact&&!/^1\d{10}$/.test(f.contact))return this.fail('请输入正确的联系方式');try{A.mutate(s=>{if(!s.session.loggedIn)throw Error('请先登录再提交反馈');s.feedback.unshift({id:'feedback-'+Date.now(),companyId:s.session.companyId,userId:s.session.userId,type:this.data.feedbackType,text:f.feedback,photos:f.screenshots||[],contact:f.contact||s.profile.phone,status:'已保存待同步',date:new Date().toISOString()});});this.setData({form:{},feedbackTab:'我的反馈'});this.refresh();wx.showToast({title:'已保存到本地',icon:'none'});}catch(e){this.fail(e.message);}},
 submitRequest(){if(this.data.busy)return;this.setData({busy:true});try{const id=A.mutate(s=>A.submitRequest(s,this.data.form));this.setData({busy:false});wx.redirectTo({url:'/pages/account/index?view=order&id='+encodeURIComponent(id)});}catch(e){this.fail(e.message);}},
 orderAction(e){const action=e.currentTarget.dataset.action;if(action==='cancel-resolve')return this.setData({modal:{type:'cancel-resolution',title:'核实取消申请',action}});if(['demo-plan','demo-delivery','demo-redelivery'].includes(action))return this.setData({modal:{type:'demo',title:'记录服务进度',action,text:'仅更新当前设备中的订单进度，不会通知服务方。'}});if(action==='cancel')return this.setData({modal:{type:'cancel',title:'申请取消服务',action}});this.perform(action);},
 perform(action){try{A.mutate(s=>A.transition(s,this.id,action,{designerId:this.data.form.designerId,version:this.data.planVersion,checked:this.data.checked,note:this.data.form.note||'',result:this.data.form.cancelResult,file:this.data.form.cancelProof?.length?{name:'取消核对依据',paths:this.data.form.cancelProof}:null}));this.closeModal();this.setData({checked:false});this.refresh();wx.showToast({title:'已保存本地记录',icon:'none'});}catch(e){this.fail(e.message);}},
 previewPlan(){if(!this.data.order||!this.data.order.plan)return this.fail('方案尚未提交');const p=this.data.order.plan;this.setData({modal:{type:'preview',title:p.name,image:p.image,text:'当前订单 '+this.data.order.id+' · 方案 V'+p.version}});},
 previewDelivery(e){const file=(this.data.order&&this.data.order.delivery&&this.data.order.delivery.files||[])[Number(e.currentTarget.dataset.index)];if(!file)return this.fail('交付文件不存在');if(file.path)return wx.openDocument({filePath:file.path,showMenu:true,fail:()=>this.fail('文件无法读取，请联系服务方补传')});this.setData({modal:{type:'notice',title:file.name,text:'该文件暂不可下载。'}});},pickCancel(e){this.setData({'form.cancelResult':['核实未收款，取消','退回取消申请','款项待核实'][Number(e.detail.value)]});},selectRole(e){this.setData({selectedRole:e.currentTarget.dataset.role});},
 selectApiPost(e){
  if(this.__identityLanding)return;
  const postId=e.currentTarget.dataset.postId,post=auth.apiPosts().find(p=>String(p.postId)===String(postId));
  if(!post)return this.fail('岗位不存在或已失效，请重新登录');
  if(!O.enabled(post.orgType,post.roleCode))return this.fail('该岗位工作台暂未开放，请选择其他身份');
  if(String(http.currentPostId())!==String(postId))auth.switchPost(postId);
  const attempt=this.__identityLanding={},sameSession=stayInPost(post);
  this.setData({identitySwitching:true,staffAccountDelivery:null,error:''});
  // success 可能早于目标页上栈。成功由原页 onHide 解锁，失败才原地释放。
  return openDestination(homeDestination(post),{fail:()=>{
   if(this.__identityLanding!==attempt)return;
   this.stopIdentityLanding();
   if(sameSession()){this.refresh();this.fail('工作身份已选，工作台打开失败，点该岗位重试');}
  }});
 },
 stopIdentityLanding(){if(this.__identityLanding){this.__identityLanding=null;this.setData({identitySwitching:false});}},
 logoutApi(){try{auth.logout();this.setData({checked:false,staffAccountDelivery:null});this.refresh();wx.showToast({title:'已退出后端账号',icon:'none'});}catch(e){this.fail('退出失败，请重试');}},
 resetMemberScope(patch={}){
  this.handoverCtx=null;this.memberScopeAlive=null;this.handoverDeferredOutcome=null;
  this.teamCreatePending=null;this.teamCreateRetry=null;
  for(const key of ['teamCreateGeneration','memberLoadSeq','memberAccountGeneration','handoverActionSeq','handoverSearchSeq','handoverPreviewSeq'])this[key]=(this[key]||0)+1;
  this.setData({...emptyRoster(),...emptyPreview(),...emptySearch(),apiPendingRows:[],handoverPendingError:false,
   'form.memberName':'','form.memberMobile':'','form.memberTeamId':'','form.teamIndex':0,'form.roleIndex':0,
   handoverSource:null,handoverResult:null,reassignHint:'',handoverBusy:false,staffAccountDelivery:null,
   memberRosterStatus:'',apiMembersBusy:false,error:'',...patch});
 },
 loadApiMembers(){
  const post=auth.currentApiPost();
  if(this.memberPageHidden||!isOrgManager(post)){this.resetMemberScope();return Promise.resolve();}
  const alive=memberGuard(post);
  // Keep the identity guard across transient read failures, independently of the validated action context.
  const ctxChanged=!this.memberScopeAlive||!this.memberScopeAlive();
  const loading={apiMembersBusy:true,memberRosterStatus:'loading'};
  if(ctxChanged)this.resetMemberScope(loading);else this.setData(loading);
  this.memberScopeAlive=alive;
  const seq=this.memberLoadSeq=(this.memberLoadSeq||0)+1;
  // R3 P1：返回完整 Promise 链（交接链 return this.loadApiMembers() 须等刷新完成才释放 busy）
  // 各请求只写回本轮结果。名单失败时仍可查看紧急撤权待交接，不使用旧人选。
  const read=request=>request.catch(error=>{if(error&&(error.postInvalid||[401,403].includes(Number(error.statusCode||error.status||error.code))))throw {postInvalid:true};return null;});
  return Promise.all([read(orgApi.orgTeams(post.orgId)),read(orgApi.orgStaff(post.orgId)),read(orgApi.handoverPending(post.orgId))]).then(([teams,staff,rawPending])=>{
  if(seq!==this.memberLoadSeq)return; // 较新的请求拥有名单，旧响应不得覆盖或清空。
  if(!alive())throw {postInvalid:true};
  const pendingFailed=!Array.isArray(rawPending),pending=pendingFailed?[]:rawPending;
  if(!Array.isArray(staff)||!Array.isArray(teams)){
   this.handoverCtx=null;this.resetHandoverPreview();this.resetHandoverSearch();
   this.setData({...emptyRoster(),apiMembersBusy:false,memberRosterStatus:'error',handoverSource:null,apiPendingRows:pendingRows(pending),handoverPendingError:pendingFailed});
   return;
  }
  const roles=(O.templates[post.orgType]||[]).filter(r=>O.enabled(post.orgType,r)&&(post.orgType!=='store'||!['boss','owner'].includes(r)));const reservedUsers=new Set(staff.filter(r=>isReservedMemberRole(post,r.roleCode)).map(r=>String(r.userId)));const rows=staff.map(r=>({...r,roleName:O.roles[r.roleCode]||r.roleCode,displayMobile:PFProfile.maskPhone(r.mobile),revokeBlockedReason:isReservedMemberRole(post,r.roleCode)?RESERVED_MEMBER_REASON:'',suspendBlockedReason:reservedUsers.has(String(r.userId))?RESERVED_MEMBER_REASON:''}));const names=Object.fromEntries(rows.map(r=>[String(r.userId),r.name]));const {leavers,postCount}=activeRoster(rows);
  // M01-T04 R1：交接来源与在岗列表分离——handoverSource 独立保留（补交接的已撤权人不在在岗列表，按 userId 对回真实条目；
  // 接收人恒从真实在岗成员生成（合成条目不进接收人）；接收人索引随刷新钳制
  let source=this.data.handoverSource;
  if(source){const real=leavers.find(l=>String(l.userId)===String(source.userId));
    // R6 P2：合成「已撤权」条目仅在该来源仍有待分配行时保留；交接完成/无待办后清空（结果清单继续显示，不影响重复提交）
    if(real)source={...real};
    else{const stillPending=(pending||[]).some(pl=>String(pl.fromUserId)===String(source.userId));source=stillPending?{userId:source.userId,name:source.name,roleName:'已撤权'}:(source.fromHistory?source:null);}}
  const receivers=leavers.filter(l=>!source||String(l.userId)!==String(source.userId));
  const teamId=ctxChanged?'':(this.data.form.memberTeamId||'');
  const teamOptions=Array.isArray(teams)?teams:[];
  const missing=!!teamId&&!teamOptions.some(team=>String(team.deptId)===teamId);
  const teamChoices=[...(missing?[{name:'原分组已变更，请重选',missing:true}]:[]),{deptId:null,name:'全店（不分组）'},...teamOptions];
  const teamIndex=missing?0:teamChoices.findIndex(team=>String(team.deptId??'')===teamId);
  const handoverLeaverIndex=Math.max(0,leavers.findIndex(person=>source&&String(person.userId)===String(source.userId)));
  this.setData({apiMembersBusy:false,apiTeamOptions:teamOptions,apiTeamChoices:teamChoices,apiStaffRows:rows,memberPeopleCount:leavers.length,memberPostCount:postCount,memberRosterStatus:'ready',apiRoleOptionsForAdd:roles.map(r=>({id:r,name:O.roles[r]})),apiLeavers:leavers,handoverLeaverIndex,handoverSource:source,apiReceivers:receivers,handoverPendingError:pendingFailed,apiPendingRows:pendingRows(pending,names),'form.teamIndex':teamIndex,'form.memberTeamId':teamId,'form.roleIndex':this.data.form.roleIndex||0});
  this.handoverCtx={orgId:post.orgId,postId:String(post.postId),alive};
  this.syncHandoverReceivers();
  if(source)return this.loadHandoverPreview();
  this.resetHandoverPreview();
  }).catch(e=>{
   if(seq!==this.memberLoadSeq)return;
   if(!alive()||e&&e.postInvalid){this.resetMemberScope({memberRosterStatus:'error'});return;}
   this.handoverCtx=null;this.resetHandoverPreview();this.resetHandoverSearch();
   this.setData({...emptyRoster(),apiPendingRows:[],handoverPendingError:true,handoverSource:null,apiMembersBusy:false,memberRosterStatus:'error'});
   this.fail(e&&e.message||'成员名单加载失败，请重试');
  });
 },
 resetHandoverSearch(){this.handoverSearchSeq=(this.handoverSearchSeq||0)+1;this.setData(emptySearch());},
 inputHandoverSearch(e){this.handoverSearchSeq=(this.handoverSearchSeq||0)+1;this.setData({handoverSearchQuery:e.detail.value,handoverSearchRows:[],handoverSearchPage:0,handoverSearchHasMore:false,handoverSearchBusy:false,handoverSearchError:''});},
 searchHandoverHistory(e){if(this.data.handoverSearchBusy)return;const post=this.assertManage();if(!post)return;const keyword=(this.data.handoverSearchQuery||'').trim();if(!keyword)return this.fail('请输入原员工姓名、手机号或编号');const more=!!(e&&e.currentTarget&&e.currentTarget.dataset.more),pageNo=more?this.data.handoverSearchPage+1:1,seq=this.handoverSearchSeq=(this.handoverSearchSeq||0)+1,alive=memberGuard();this.setData({handoverSearchBusy:true,handoverSearchError:''});return orgApi.handoverSources(post.orgId,keyword,pageNo).then(result=>{if(seq!==this.handoverSearchSeq||!alive())return;const rows=(result&&result.items||[]).map(item=>({...item,displayMobile:PFProfile.maskPhone(item.mobile)}));this.setData({handoverSearchRows:more?this.data.handoverSearchRows.concat(rows):rows,handoverSearchPage:pageNo,handoverSearchHasMore:!!(result&&result.hasMore),handoverSearchBusy:false});}).catch(error=>{if(seq!==this.handoverSearchSeq||!alive()||error&&error.silent)return;this.setData({handoverSearchBusy:false,handoverSearchError:error.message||'查找失败，请重试'});});},
 selectHandoverHistory(e){const person=this.data.handoverSearchRows.find(row=>String(row.userId)===String(e.currentTarget.dataset.userId));if(!person||!this.assertManage())return;const pending=this.setHandoverSource({userId:person.userId,name:person.name,roleName:'历史任职',fromHistory:true});this.setData({handoverResult:null,reassignHint:'历史员工补交接：核实本组织在办事项后，按类别选择接收人。'});return pending;},
 pickHandoverLeaver(e){const source=this.data.apiLeavers[Number(e.detail.value)];if(source)return this.setHandoverSource(source);},
 resetHandoverPreview(){this.handoverPreviewSeq=(this.handoverPreviewSeq||0)+1;this.setData(emptyPreview());},
 syncHandoverReceivers(){
  const choices={},people=this.data.apiReceivers||[],previous=this.data.handoverReceivers||{};
  const requirements=(this.data.handoverItems||[]).filter(item=>item.inFlight>0).map(item=>{
   const candidates=eligibleReceivers(people,item.domain);
   const targetIndex=candidates.findIndex(person=>String(person.userId)===String(previous[item.domain]));
   const target=targetIndex>=0?candidates[targetIndex]:null;if(target)choices[item.domain]=target.userId;
   const hint=item.domain==='franchise-crm'?'请选择销售或销售负责人':['franchise-commission','franchise-engineering'].includes(item.domain)?'请选择工长或工程经理':'请选择接收人';
   return {...item,candidates,targetIndex,targetName:target?target.name:candidates.length?hint:'暂无符合岗位的在岗接收人'};
  });
  this.setData({handoverReceivers:choices,handoverRequirements:requirements});
 },
 setHandoverSource(source){
  if(this.data.handoverBusy||!this.assertManage())return;
  this.resetHandoverPreview();
  source={...source,removalBlockedReason:this.memberRemovalReason(source.userId)};
  this.setData({handoverSource:source,handoverLeaverIndex:Math.max(0,this.data.apiLeavers.findIndex(person=>String(person.userId)===String(source.userId))),apiReceivers:this.data.apiLeavers.filter(person=>String(person.userId)!==String(source.userId)),reassignHint:''});
  return this.loadHandoverPreview();
 },
 loadHandoverPreview(){
  if(this.memberPageHidden)return Promise.resolve();
  const post=this.assertManage(),source=this.data.handoverSource;if(!post||!source)return Promise.resolve();
  const seq=this.handoverPreviewSeq=(this.handoverPreviewSeq||0)+1,alive=memberGuard();
  const current=()=>seq===this.handoverPreviewSeq&&!this.memberPageHidden&&alive()&&this.data.view==='api-members'&&this.data.handoverSource&&String(this.data.handoverSource.userId)===String(source.userId)&&String((auth.currentApiPost()||{}).orgId)===String(post.orgId)&&String((auth.currentApiPost()||{}).postId)===String(post.postId);
  this.setData({handoverPreviewBusy:true,handoverPreviewReady:false,handoverPreviewError:''});
  return orgApi.handoverPreview(post.orgId,source.userId).then(items=>{
   if(!current())return;
   if(!Array.isArray(items)||items.some(item=>item.inFlight<0||['SCAN_FAILED','NOT_INTEGRATED'].includes(item.status)))throw Error('事项尚未核实');
   this.setData({handoverItems:items,handoverPreviewBusy:false,handoverPreviewReady:true});this.syncHandoverReceivers();
  }).catch(error=>{if(current())this.setData({handoverPreviewBusy:false,handoverPreviewReady:false,handoverPreviewError:'在办事项暂时没加载，请重试读取后再交接。'});});
 },
 pickHandoverTarget(e){
  if(this.data.handoverBusy||this.data.apiMembersBusy||!this.assertManage())return;
  const domain=e.currentTarget.dataset.domain,group=this.data.handoverRequirements.find(item=>item.domain===domain);
  if(!group)return;
  const target=group.candidates[Number(e.detail.value)];
  const choices={...this.data.handoverReceivers};if(target)choices[domain]=target.userId;else delete choices[domain];
  this.setData({handoverReceivers:choices});this.syncHandoverReceivers();
 },
 assertManage(){
  const post=http.token()?auth.currentApiPost():null,ctx=this.handoverCtx;
  if(!isOrgManager(post)){this.resetMemberScope();this.fail(post?'成员与权限由老板或门店负责人办理':'请先登录后端账号');return null;}
  if(this.memberPageHidden||this.data.memberRosterStatus==='loading'||this.data.memberRosterStatus==='error')return null;
  if(!ctx||ctx.postId!==String(post.postId)||String(ctx.orgId)!==String(post.orgId)||(ctx.alive&&!ctx.alive())){
   this.resetMemberScope({memberRosterStatus:'error'});this.fail('岗位或组织已切换，请重新选择交接人员');return null;
  }
  return post;
 },
 // 隐藏时只缓存本会话结果；卸载或切会话后，旧提交不能再操作页面或占用新会话的忙碌状态。
 restoreHandoverOutcome(){
  const outcome=this.handoverDeferredOutcome;this.handoverDeferredOutcome=null;
  if(!outcome||this.memberPageClosed||!outcome.alive()||outcome.seq!==this.handoverActionSeq)return;
  const patch={};if(outcome.result)patch.handoverResult=outcome.result;if(outcome.done)patch.handoverBusy=false;
  if(outcome.error){patch.handoverPreviewReady=false;patch.handoverPreviewError='办理结果尚未确认，请重新读取在办事项后再办理。';}
  this.setData(patch);if(outcome.error)this.fail(outcome.error);
 },
 runHandoverAction(request,source,emergency){
  const alive=memberGuard(),seq=this.handoverActionSeq=(this.handoverActionSeq||0)+1;
  const current=()=>alive()&&seq===this.handoverActionSeq&&!this.memberPageClosed;
  const cache=patch=>{this.handoverDeferredOutcome={...this.handoverDeferredOutcome,...patch,seq,alive};};
  this.handoverDeferredOutcome=null;this.setData({handoverBusy:true,handoverResult:null});
  return request().then(res=>{
   if(!current())return;
   const result=this.handoverResultView(res,source.name,'');
   if(this.memberPageHidden){cache({result});return;}
   this.setData({handoverResult:result});wx.showToast({title:emergency?'已撤权，请核对交接清单':'交接完成',icon:emergency?'none':'success'});
   return this.loadApiMembers();
  }).then(()=>{
   if(!current())return;
   if(this.memberPageHidden){cache({done:true});return;}
   this.setData({handoverBusy:false});
  }).catch(error=>{
   if(!current())return;
   const message=error&&error.silent?'':error&&error.message||(emergency?'撤权失败，请重试':'交接失败，请重试');
   if(this.memberPageHidden){cache({done:true,error:message});return;}
   this.setData({handoverBusy:false});
   if(message){this.setData({handoverPreviewReady:false,handoverPreviewError:'办理结果尚未确认，请重新读取在办事项后再办理。'});this.fail(message);}
  });
 },
 // 接收人按类别和员工ID保存；全部选齐且预览成功才提交，服务端在事务内再次检查。
 confirmHandover(){
  if(this.data.handoverBusy||this.data.apiMembersBusy||this.memberPageHidden)return;
  const post=this.assertManage();if(!post)return;const source=this.data.handoverSource;if(!source)return this.fail('请选择离职成员');
  const blocked=this.memberRemovalReason(source.userId);if(blocked)return this.fail(blocked);
  if(!this.data.handoverPreviewReady||this.data.handoverPreviewBusy||this.data.handoverPreviewError)return this.fail('请先重试读取在办事项');
  this.syncHandoverReceivers();
  if(this.data.handoverRequirements.some(item=>!this.data.handoverReceivers[item.domain]))return this.fail('请为每类在办事项选择接收人');
  const receivers={...this.data.handoverReceivers};
  return this.runHandoverAction(()=>orgApi.staffHandover({orgId:post.orgId,fromUserId:source.userId,receivers}),source,false);
 },
 confirmEmergency(){if(this.data.handoverBusy||this.data.apiMembersBusy||this.memberPageHidden||this.memberPageClosed)return;const post=this.assertManage();if(!post)return;const source=this.data.handoverSource;if(!source)return this.fail('请选择要撤权的成员');const blocked=this.memberRemovalReason(source.userId);if(blocked)return this.fail(blocked);const confirmedScope=memberGuard(post);wx.showModal({title:'紧急撤权',content:'立即撤销 '+source.name+' 在本组织的任职与钱包会话，不等待交接；个人负责的在途事项转入待分配，组织共享账款由财务岗继续处理。确认执行？',confirmText:'立即撤权',confirmColor:'#ad4a4a',success:r=>{if(!confirmedScope()||this.memberPageHidden)return;if(!r.confirm||this.data.handoverBusy||this.data.apiMembersBusy||this.memberPageHidden||this.memberPageClosed)return;
  // R8 P2-2：确认时核对捕获的岗位/组织与来源仍有效（弹窗打开期间可能切岗或刷新清源）
  const cur=this.assertManage();if(!cur)return;
  const srcNow=this.data.handoverSource;
  if(!srcNow||String(srcNow.userId)!==String(source.userId)||String(cur.orgId)!==String(post.orgId)||String(cur.postId)!==String(post.postId))return this.fail('交接选择已变化，请重新选择后再撤权');
  const nowBlocked=this.memberRemovalReason(source.userId);if(nowBlocked)return this.fail(nowBlocked);
  return this.runHandoverAction(()=>orgApi.staffEmergencyRevoke({orgId:post.orgId,userId:source.userId}),source,true);
 }});},
 reassignRow(e){if(this.data.apiMembersBusy||!this.assertManage())return;const fromUserId=e.currentTarget.dataset.userId,name=e.currentTarget.dataset.name;const real=this.data.apiLeavers.find(l=>String(l.userId)===String(fromUserId));const pending=this.setHandoverSource(real?{...real}:{userId:fromUserId,name:name||('用户'+fromUserId),roleName:'已撤权'});wx.pageScrollTo({scrollTop:0,duration:0});this.setData({handoverResult:null,reassignHint:'待分配补交接：'+(name||'该成员')+'的在办事项，请按类别选择接收人后发起交接'});return pending;},
 pickMemberField(e){if(this.data.apiMembersBusy||!this.assertManage())return;const key=e.currentTarget.dataset.key,index=Number(e.detail.value);
  if(key!=='teamIndex')return this.setData({['form.'+key]:index});
  const choice=(this.data.apiTeamChoices||[])[index];if(!choice||choice.missing)return;
  this.setData({'form.teamIndex':index,'form.memberTeamId':String(choice.deptId??'')});
 },
 selectedMemberTeam(){
  const id=this.data.form.memberTeamId||'';
  if(!id)return null;
  return (this.data.apiTeamOptions||[]).find(team=>String(team.deptId)===id);
 },
 createGroup(){
  if(this.data.apiMembersBusy||this.teamCreatePending||this.memberPageHidden||this.memberPageClosed)return;
  const post=this.assertManage();if(!post)return;
  // 同一登录内任职可能原地改变；切走再回来也不是原弹窗的办理范围。
  const sameMember=memberGuard(post),scope=this.teamCreateGeneration;
  const alive=()=>sameMember()&&scope===this.teamCreateGeneration;
  const here=()=>alive()&&!this.memberPageHidden&&!this.memberPageClosed&&this.data.view==='api-members';
  wx.showModal({title:'新建分组',editable:true,placeholderText:'输入分组名称',confirmText:'创建',success:res=>{
   if(!res.confirm||!here()||this.teamCreatePending||this.data.apiMembersBusy)return;
   const current=this.assertManage();
   if(!current||String(current.orgId)!==String(post.orgId)||String(current.postId)!==String(post.postId))return;
   const name=String(res.content||'').trim();
   if(!name||name.length>20)return this.fail('请输入1-20字的分组名');
   const old=this.teamCreateRetry;
   const retry=old&&old.alive()&&old.scope===scope&&old.name===name?old:
    {scope,name,alive,key:'org-team-'+Date.now()+'-'+Math.random().toString(36).slice(2)};
   this.teamCreateRetry=this.teamCreatePending=retry;
   return orgApi.createTeam({orgId:post.orgId,name},retry.key).then(()=>{
    if(this.teamCreateRetry===retry)this.teamCreateRetry=null;
    if(!here())return;
    wx.showToast({title:'分组已创建',icon:'none'});
    return this.loadApiMembers();
   }).catch(e=>{if(here()&&!e?.silent)this.fail(e?.message||'创建失败，请重试');})
     .finally(()=>{if(this.teamCreatePending===retry)this.teamCreatePending=null;});
  }});
 },
 // Shared finance work remains with the organization's finance roles; it is neither an empty transfer nor a pending reassignment.
 handoverResultView(res,fromName,toName){
  const STATUS={HANDED_OVER:'已交接',NONE:'无在途事项',PENDING_UNASSIGNED:'转待分配',NOT_INTEGRATED:'域未接入',SCAN_FAILED:'扫描失败（待核）',ORGANIZATION_SHARED:'组织共享'};
  const items=(res&&res.items||[]).map(row=>{
   const shared=row.status==='ORGANIZATION_SHARED',targetId=res.receivers&&res.receivers[row.domain];
   const target=(this.data.apiLeavers||[]).find(person=>String(person.userId)===String(targetId));
   return {label:row.label||row.domain,receiverName:target?target.name:targetId?String(targetId):'',inFlight:row.inFlight||0,inFlightText:shared?'组织共享事项，需财务岗继续处理':row.inFlight<0?'数量待核':'在途 '+(row.inFlight||0)+' 项',transferred:row.transferred||0,transferredText:shared?'':'已转移 '+(row.transferred||0)+' 项',statusText:STATUS[row.status]||row.status||'—',rawStatus:row.status||''};
  });
  return {title:res&&res.mode==='EMERGENCY'?fromName+' 紧急撤权清单':fromName+(toName?' → '+toName:'')+' 交接清单',items,openCount:items.filter(row=>row.rawStatus==='PENDING_UNASSIGNED').length};
 },
 memberCandidates(mobile){const byUser=new Map();(this.data.apiStaffRows||[]).filter(row=>String(row.mobile||'').trim()===mobile).forEach(row=>{const key=String(row.userId||'');if(!key)return;let candidate=byUser.get(key);if(!candidate){candidate={userId:row.userId,name:row.name||'未命名员工',roles:[]};byUser.set(key,candidate);}const role=row.roleName||O.roles[row.roleCode]||row.roleCode||'未标注岗位';if(!candidate.roles.includes(role))candidate.roles.push(role);});return [...byUser.values()].map(candidate=>({...candidate,label:candidate.name+' · '+candidate.roles.join('/')+' · 编号 '+candidate.userId}));},
 memberAddContext(post,name,mobile,role,team){return {alive:memberGuard(),accountGeneration:this.memberAccountGeneration||0,postId:String(post.postId),orgId:String(post.orgId),orgType:post.orgType,name,mobile,roleCode:role.id,teamId:team?team.deptId:null,roleName:role.name};},
 sameMemberAddContext(ctx){let post=null;try{post=http.token()?auth.currentApiPost():null;}catch(e){return false;}const role=(this.data.apiRoleOptionsForAdd||[])[Number(this.data.form.roleIndex||0)],team=this.selectedMemberTeam();return team!==undefined&&!!post&&isOrgManager(post)&&String(post.postId)===ctx.postId&&String(post.orgId)===ctx.orgId&&(this.data.form.memberName||'').trim()===ctx.name&&(this.data.form.memberMobile||'').trim()===ctx.mobile&&!!role&&role.id===ctx.roleCode&&String(team?team.deptId:'')===String(ctx.teamId||'');},
 submitMember(ctx,userId){const payload={orgId:ctx.orgId,name:ctx.name,mobile:ctx.mobile,roleCode:ctx.roleCode,teamId:ctx.teamId};if(userId!==undefined&&userId!==null)payload.userId=userId;const request=ctx.orgType==='store'?orgApi.openStaffAccount(payload):orgApi.addStaff(payload);request.then(result=>{if(!ctx.alive()||ctx.accountGeneration!==(this.memberAccountGeneration||0))return;if(!this.sameMemberAddContext(ctx)){this.setData({apiMembersBusy:false});return this.fail('添加信息或工作身份已变化，请重新确认');}const delivery=ctx.orgType==='store'?{accountId:result.accountId,personName:result.name||ctx.name,roleName:result.roleName||ctx.roleName,shortOrgName:result.shortOrgName||'',orgName:result.orgName||'',loginName:result.loginName||'',initialPassword:result.initialPassword||null,reusedUser:!!result.reusedUser}:null;this.setData({apiMembersBusy:false,staffAccountDelivery:delivery,'form.memberName':'','form.memberMobile':''});wx.showToast({title:delivery?'员工账号已开通':'已加入并指派'+ctx.roleName,icon:'none'});this.loadApiMembers();}).catch(e=>{if(!ctx.alive()||ctx.accountGeneration!==(this.memberAccountGeneration||0)||e&&e.silent)return;if(ctx.orgType!=='store'&&e&&e.code===STAFF_MOBILE_AMBIGUOUS&&userId===undefined)return this.chooseMemberAccount(ctx);this.setData({apiMembersBusy:false});this.fail(e.message||'添加失败，请重试');});},
 chooseMemberAccount(ctx){if(!this.sameMemberAddContext(ctx)){this.setData({apiMembersBusy:false});return this.fail('添加信息或工作身份已变化，请重新确认');}const candidates=this.memberCandidates(ctx.mobile);if(!candidates.length){this.setData({apiMembersBusy:false});return this.fail('本店成员列表无可分辨候选，请联系总部核对同号账号');}try{wx.showActionSheet({itemList:candidates.map(candidate=>candidate.label),success:result=>{try{if(!ctx.alive())return;if(!this.sameMemberAddContext(ctx)){this.setData({apiMembersBusy:false});return this.fail('添加信息或工作身份已变化，请重新确认');}const selected=candidates[Number(result.tapIndex)],fresh=selected&&this.memberCandidates(ctx.mobile).find(candidate=>String(candidate.userId)===String(selected.userId));if(!fresh){this.setData({apiMembersBusy:false});return this.fail('员工候选已变化，请刷新后重新选择');}this.submitMember(ctx,fresh.userId);}catch(e){this.setData({apiMembersBusy:false});this.fail('选择员工失败，请重试');}},fail:()=>{if(ctx.alive())this.setData({apiMembersBusy:false});}});}catch(e){this.setData({apiMembersBusy:false});this.fail('员工选择器打开失败，请重试');}},
 addMember(){if(this.data.apiMembersBusy)return;const post=this.assertManage();if(!post)return;this.memberAccountGeneration=(this.memberAccountGeneration||0)+1;this.setData({staffAccountDelivery:null});const name=(this.data.form.memberName||'').trim(),mobile=(this.data.form.memberMobile||'').trim(),roles=this.data.apiRoleOptionsForAdd;if(!name)return this.fail('请填写员工姓名');if(!/^1\d{10}$/.test(mobile))return this.fail('请输入正确的手机号');const role=roles[Number(this.data.form.roleIndex||0)];if(!role)return this.fail('请选择岗位');const team=this.selectedMemberTeam();if(team===undefined)return this.fail('原分组已变更，请重新选择部门');const ctx=this.memberAddContext(post,name,mobile,role,team);this.setData({apiMembersBusy:true});this.submitMember(ctx);},
 copyStaffAccount(){if(this.data.memberRosterStatus!=='ready'||!this.assertManage())return;const delivery=this.data.staffAccountDelivery;if(!delivery||!delivery.loginName)return this.fail('账号信息已失效，请重新开通或查询');const lines=['姓名：'+(delivery.personName||'员工'),'岗位：'+(delivery.roleName||'员工'),'门店：'+(delivery.shortOrgName||delivery.orgName||'当前门店'),'员工登录账号：'+delivery.loginName,delivery.initialPassword?'密码请单独复制转发':'密码沿用原密码','小程序登录请输入以上完整账号，不使用姓名或简称。'];wx.setClipboardData({data:lines.join('\n'),success:()=>wx.showToast({title:delivery.initialPassword?'账号已复制，密码请单独复制':'账号已复制，可发送给员工',icon:'none'}),fail:()=>this.fail('复制失败，请长按账号手动复制')});},
 copyInitialPassword(){if(this.data.memberRosterStatus!=='ready'||!this.assertManage())return;const delivery=this.data.staffAccountDelivery;if(!delivery||!delivery.initialPassword)return this.fail('初始密码已失效或不存在，请改用原密码');wx.setClipboardData({data:delivery.initialPassword,success:()=>wx.showToast({title:'密码已复制，请粘贴后立即转发，并提醒员工尽快改密',icon:'none'}),fail:()=>this.fail('复制失败，请长按密码手动复制')});},
 memberRemovalReason(userId,postId){const post=auth.currentApiPost();return (this.data.apiStaffRows||[]).some(row=>(postId!=null?String(row.postId)===String(postId):String(row.userId)===String(userId))&&isReservedMemberRole(post,row.roleCode))?RESERVED_MEMBER_REASON:'';},
 revokeRow(e){
  const post=this.assertManage();if(!post)return;
  const postId=e.currentTarget.dataset.postId,name=e.currentTarget.dataset.name;
  const blocked=this.memberRemovalReason(null,postId);if(blocked)return this.fail(blocked);
  const confirmedScope=memberGuard(post);wx.showModal({title:'撤销任职',content:'撤销 '+name+' 的该岗位？撤销后其登录将不再显示此身份。',confirmText:'撤销',success:r=>{
   if(!confirmedScope()||this.memberPageHidden)return;if(!r.confirm)return;
   const current=this.assertManage();if(!current)return;
   if(String(current.postId)!==String(post.postId)||String(current.orgId)!==String(post.orgId))return this.fail('工作身份已变化，请重新确认');
   const alive=memberGuard();
   const nowBlocked=this.memberRemovalReason(null,postId);if(nowBlocked)return this.fail(nowBlocked);
   orgApi.revokePost(postId).then(()=>{if(!alive())return;wx.showToast({title:'已撤销'});this.loadApiMembers();}).catch(err=>{if(alive()&&!err.silent){this.fail(err.message||'撤销结果未确认，请核对成员和待分配清单');this.loadApiMembers();}});
  }});
 },
 toggleActiveRow(e){
  if(this.data.handoverBusy||this.data.apiMembersBusy)return;
  const post=this.assertManage();if(!post)return;
  const userId=e.currentTarget.dataset.userId,name=e.currentTarget.dataset.name,raw=e.currentTarget.dataset.active,active=raw===true||raw==='true';
  const blocked=this.memberRemovalReason(userId);if(active&&blocked)return this.fail(blocked);
  const confirmedScope=memberGuard(post);wx.showModal({title:active?'停用员工':'恢复任职',content:active?'停用后 '+name+' 在本组织的全部任职立即撤销，个人负责的在途事项转入待分配，组织共享账款由财务岗继续处理。请按清单安排补交接，其他组织不受影响。':'全局停用请联系平台管理员启用；本组织停职请通过「加人/追加岗位」重新指派岗位。',confirmText:active?'停用':'知道了',showCancel:active,success:r=>{
   if(!confirmedScope()||this.memberPageHidden)return;if(!r.confirm||!active||this.data.handoverBusy||this.data.apiMembersBusy)return;
   const current=this.assertManage();if(!current)return;
   if(String(current.postId)!==String(post.postId)||String(current.orgId)!==String(post.orgId))return this.fail('工作身份已变化，请重新确认');
   const alive=memberGuard();
   const nowBlocked=this.memberRemovalReason(userId);if(nowBlocked)return this.fail(nowBlocked);
   this.setData({handoverBusy:true,handoverResult:null});orgApi.staffEmergencyRevoke({orgId:current.orgId,userId}).then(result=>{if(!alive())return;this.setData({handoverResult:{...this.handoverResultView(result,name,''),title:name+' 停用与待交接清单'}});wx.showToast({title:'已停用，请核对交接清单',icon:'none'});return this.loadApiMembers();}).then(()=>{if(alive())this.setData({handoverBusy:false});}).catch(err=>{if(alive()&&!err.silent){this.setData({handoverBusy:false});this.fail(err.message||'停用结果未确认，请核对成员和待分配清单');this.loadApiMembers();}});
  }});
 },
 switchRole(){try{A.mutate(s=>A.switchIdentity(s,s.session.companyId,this.data.selectedRole));const role=this.data.selectedRole;wx.switchTab({url:'/pages/'+A.access.home(role)+'/index'});}catch(e){this.fail(e.message);}},
 loadLoginPolicy(){
  if(this.data.loginPolicy)return Promise.resolve(this.data.loginPolicy);
  if(this.loginPolicyPromise)return this.loginPolicyPromise;
  const seq=this.__policySeq||0;
  const pending=auth.loginPolicy().then(policy=>{
   if(seq!==(this.__policySeq||0)||this.data.view!=='login')return null;
   if(!policy||!policy.agreementVersion||!policy.privacyVersion)throw new Error('登录设置暂不可用，请重试');
   this.setData({loginPolicy:policy});return policy;
  }).catch(e=>{if(seq===(this.__policySeq||0)&&!(e&&e.silent))this.fail(e.message||'登录设置获取失败，请重试');return null;});
  this.loginPolicyPromise=pending;
  pending.then(()=>{if(this.loginPolicyPromise===pending)this.loginPolicyPromise=null;});
  return pending;
 },
 ensureLoginConsent(action){
  const policy=this.data.loginPolicy;
  if(policy){this.loginConsent=AccountLogin.consent(policy)||this.loginConsent;
   if(this.loginConsent&&this.loginConsent.accepted===true&&this.loginConsent.agreementVersion===policy.agreementVersion&&this.loginConsent.privacyVersion===policy.privacyVersion)return true;
   this.pendingConsentAction=action;if(wx.hideKeyboard)wx.hideKeyboard();this.setData({consentOpen:true,consentChecked:false,consentDocument:'',error:''});return false;}
  const generation=this.loginGeneration;this.setData({loginBusy:true});
  this.loadLoginPolicy().then(current=>{if(!this.loginFlowCurrent(generation))return;this.setData({loginBusy:false});if(current&&this.ensureLoginConsent(action))this.runConsentAction(action);});return false;
 },
 runConsentAction(action){if(action==='account')return this.accountLogin();if(action==='wechat')return this.wechatLogin();if(action==='password-change')return this.submitNewPassword();},
 toggleConsent(){this.setData({consentChecked:!this.data.consentChecked,error:''});},
 confirmLoginConsent(){if(!this.data.consentOpen||!this.data.loginPolicy)return;if(!this.data.consentChecked)return this.fail('请先勾选同意用户协议和隐私政策');
  const action=this.pendingConsentAction;this.loginConsent=AccountLogin.saveConsent(this.data.loginPolicy);this.pendingConsentAction='';
  this.setData({consentOpen:false,consentChecked:false,consentDocument:'',error:''});this.runConsentAction(action);
 },
 closeLoginConsent(){this.pendingConsentAction='';this.setData({consentOpen:false,consentChecked:false,consentDocument:'',error:''});},
 readLoginDocument(e){const document=e.currentTarget.dataset.document;if(['agreement','policy'].includes(document))this.setData({consentDocument:document});},
 openPrivacyGuide(){
  if(typeof wx.openPrivacyContract!=='function')return wx.showToast({title:'请升级客户端后查看指引',icon:'none'});
  const fail=()=>wx.showToast({title:'指引暂时打不开，请稍后重试',icon:'none'});
  try{wx.openPrivacyContract({fail});}catch{fail();}
 },
 backToConsent(){this.setData({consentDocument:''});},
 togglePasswordVisibility(e){const keys={password:'passwordVisible',newPassword:'newPasswordVisible',confirmPassword:'confirmPasswordVisible'},key=keys[e.currentTarget.dataset.field];if(key)this.setData({[key]:!this.data[key]});},
 loginError(error,fallback){
  const code=Number(error&&error.code),message=error&&error.message;
  if(code===1104000016){AccountLogin.clearConsent();this.loginConsent=null;this.setData({loginPolicy:null});}
  // 手机号验证前置页也会显示服务端错误，保留处理建议，避免混淆登录服务的提供方。
  const tips={
   1104000002:'登录服务暂不可用，请稍后重试',
   1104000014:'当前登录身份已关联其他账号，请联系管理员处理',
   1104000015:'账号关联状态已变化，请重试'
  };
  const detail=/微信|WeChat/i.test(message)?tips[code]:message;
  this.setData({error:detail||fallback});
 },
 passwordLoginError(error){if(Number(error&&error.code)===1104000016)return this.loginError(error,'请重新确认登录协议');this.setData({passwordLoginRecovery:true,error:'登录未完成，请核对完整账号和密码后重试。'});},
 cancelLoginFlow(options){const opts=options||{};this.__loginLanding=null;this.__loginLandingScope=null;this.loginGeneration=(this.loginGeneration||0)+1;this.accountLoginSeq=(this.accountLoginSeq||0)+1;if(this.loginSessionGeneration&&!opts.keepSession){auth.logout();this.loginSessionGeneration=0;}this.pendingConsentAction='';const patch={passwordLoginRecovery:false,loginBusy:false,loginLandingRetry:false,wechatPhoneRequired:false,wechatPhoneGeneration:null,consentOpen:false,consentChecked:false,consentDocument:''};if(opts.clearSensitive)Object.assign(patch,{passwordVisible:false,newPasswordVisible:false,confirmPasswordVisible:false,passwordChangeRequired:false,pendingAccountLogin:null,'form.password':'','form.newPassword':'','form.confirmPassword':''});this.setData(patch);return this.loginGeneration;},
 loginFlowCurrent(generation){return generation===this.loginGeneration&&this.data.view==='login';},
 selectLoginMode(e){const mode=e.currentTarget.dataset.mode;if(mode===this.data.loginMode)return;this.cancelLoginFlow({clearSensitive:true});this.setData({loginMode:mode,error:''});},
 toggleRememberDefault(){this.setData({rememberDefault:!this.data.rememberDefault});},
 clearDefaultAccount(){
  this.cancelLoginFlow({clearSensitive:true});auth.logout();AccountLogin.clearDefault();
  const wasDefault=this.data.defaultAccount&&this.data.form.accountQuery===this.data.defaultAccount.loginName;
  this.setData({defaultAccount:null,'form.accountQuery':wasDefault?'':this.data.form.accountQuery||''});
 },
 accountLogin(){
  if(this.data.loginBusy)return;
  if(this.data.loginLandingRetry)return this.retryLoginLanding();
  const loginName=String(this.data.form.accountQuery||'').trim(),password=this.data.form.password||'';
  if(!loginName)return this.fail('请输入管理员提供的完整账号');
  if(!password)return this.fail('请输入密码');
  if(!this.ensureLoginConsent('account'))return;
  this.submitAccountLogin({loginName},password);
 },
 submitNewPassword(){if(this.data.loginBusy)return;const pending=this.data.pendingAccountLogin,next=this.data.form.newPassword||'',confirm=this.data.form.confirmPassword||'';if(!pending)return this.fail('登录状态已变化，请重新登录');if(!AccountLogin.validNewPassword(next))return this.fail('新密码须为6–64位');if(next!==confirm)return this.fail('两次输入的新密码不一致');if(!this.ensureLoginConsent('password-change'))return;this.submitAccountLogin(pending.account,pending.password,next);},
 submitAccountLogin(account,password,newPassword){
  const generation=this.cancelLoginFlow(),seq=this.accountLoginSeq;
  this.setData({loginBusy:true,error:''});
  const request=account.accountId?auth.accountLogin(account.accountId,password,newPassword,this.loginConsent)
   :auth.accountLoginByName(account.loginName,password,newPassword,this.loginConsent);
  request.then(result=>{
   if(!this.loginFlowCurrent(generation)||seq!==this.accountLoginSeq)return;
   const verified=result&&result.accountId&&result.loginName?{accountId:String(result.accountId),loginName:String(result.loginName)}:null;
   if(result&&result.requirePasswordChange){
    if(!verified){this.setData({loginBusy:false});this.passwordLoginError();return;}
    this.setData({loginBusy:false,passwordChangeRequired:true,pendingAccountLogin:{account:verified,password},'form.newPassword':'','form.confirmPassword':''});return;
   }
   this.setData({passwordChangeRequired:false,pendingAccountLogin:null});
   this.finishAccountLogin(result,generation,verified);
  }).catch(e=>{
   if(!this.loginFlowCurrent(generation)||seq!==this.accountLoginSeq||e&&e.silent)return;
   this.setData({loginBusy:false});this.passwordLoginError(e);
  });
 },
 wechatLogin(){return this.startWechatLogin();},
 onWechatPhoneNumber(e){
  if(this.data.view!=='login'||this.data.loginMode!=='wechat'||!this.data.wechatPhoneRequired||this.data.loginBusy)return;
  const generation=Number(e&&e.currentTarget&&e.currentTarget.dataset.generation);
  if(generation!==this.loginGeneration)return;
  const code=e&&e.detail&&e.detail.code;
  if(typeof code!=='string'||!code.trim())return this.setData({error:'未完成手机号验证，请重试或使用账号密码登录'});
  return this.startWechatLogin(code);
 },
 startWechatLogin(phoneCode){
  if(this.data.loginBusy)return;
  if(this.data.loginLandingRetry)return this.retryLoginLanding();
  if(!this.ensureLoginConsent('wechat'))return;
  const generation=this.cancelLoginFlow({clearSensitive:true});this.setData({loginBusy:true,error:''});
  auth.login({appid:auth.appId(),phoneCode:phoneCode||undefined,consent:this.loginConsent}).then(result=>{
   if(!this.loginFlowCurrent(generation))return;
   if(result&&result.accessToken){this.finishAccountLogin(result,generation);return;}
   const flag=v=>v===true||v==='true'||v===1;
   if(result&&(flag(result.needPhone)||flag(result.needBind))){this.setData({loginBusy:false,wechatPhoneRequired:true,wechatPhoneGeneration:generation,error:''});return;}
   this.setData({loginBusy:false,error:'快捷登录未完成，请重试'});
  }).catch(err=>{
   if(!this.loginFlowCurrent(generation)||err&&err.silent)return;
   this.setData({loginBusy:false,wechatPhoneRequired:!!phoneCode&&Number(err&&err.code)!==1104000016,wechatPhoneGeneration:generation});
   this.loginError(err,'快捷登录失败，请重试');
  });
 },
 finishAccountLogin(result,generation,account){const gen=generation===undefined?this.loginGeneration:generation;if(!this.loginFlowCurrent(gen))return;this.loadLoginSession(result,gen).then(()=>{if(!this.loginFlowCurrent(gen))return;if(account){if(this.data.rememberDefault){AccountLogin.saveDefault(account);this.setData({defaultAccount:account});}else if(this.data.defaultAccount&&String(this.data.defaultAccount.accountId)===String(account.accountId)){AccountLogin.clearDefault();this.setData({defaultAccount:null});}}this.goAfterLogin(gen);}).catch(()=>{});},
 loadLoginSession(result,generation){if(!this.loginFlowCurrent(generation))return Promise.reject({silent:true});if(!result||!result.accessToken){this.setData({loginBusy:false,error:'登录未完成，请重试'});return Promise.reject({silent:true});}auth.saveLogin(result,{remember:this.data.loginMode==='wechat'||this.data.rememberDefault});this.loginSessionGeneration=generation;const alive=auth.postLoadGuard();return auth.myPosts().then(posts=>{if(!this.loginFlowCurrent(generation)||!alive())return Promise.reject({silent:true});const list=(posts||[]).filter(Boolean);if(!list.length){auth.logout();this.loginSessionGeneration=0;this.setData({loginBusy:false,error:'当前账号暂无有效任职，请联系门店老板或平台管理员'});return Promise.reject({silent:true});}const next=O.entryPost(list,result.preferredPostId);auth.savePosts(list);http.saveSession({postId:next.postId});return list;}).catch(e=>{if(!this.loginFlowCurrent(generation)||!alive()||e&&e.silent)throw e;this.setData({loginBusy:false,error:'岗位信息获取失败，请重试或返回登录'});throw e;});},
 afterRealLogin(result){this.finishAccountLogin(result);},
 loginDestination(post,workbenchOnly){
  const home=homeDestination(post),requested=!workbenchOnly&&this.data.view==='login'&&this.options?.return;
  if(typeof requested!=='string'||requested.length>300||String(post.postId)!==String(http.currentPostId())||!O.enabled(post.orgType,post.roleCode))return home;
  const destination=routeValue(requested);
  if(destination==='/pages/profile/index')return {url:destination,native:true};
  if(destination==='/pages/wallet/company-recharge/index')return {url:destination};
  const announcement=require('./announcements/model').returnPath(requested);
  if(announcement)return {url:announcement};
   const allowedService = post.orgType==='store' && ['/pages/account/index?view=services','/pages/account/index?view=selection',trainingRoot+'?entry=academy'].includes(destination);
   const allowedMap = destination===storeMap && (post.orgType==='store'||require('../../utils/store-map-access').canViewAllStores(post));
   const allowedEngineering = post.orgType==='store' && /^\/pages\/build\/(?:projects|record)\/index(?:\?[^#\s]*)?$/.test(destination);
  return allowedService||allowedMap||allowedEngineering||destination===trainingRoot?{url:destination}:home;
 },
 goAfterLogin(generation,workbenchOnly=false){
  if((generation!==undefined&&!this.loginFlowCurrent(generation))||this.__loginLanding)return;
  const post=auth.currentApiPost();
  if(!post){auth.logout();this.loginSessionGeneration=0;this.setData({loginBusy:false,error:'当前账号暂无有效任职，请联系门店老板或平台管理员'});return;}
  // 凭据和任职已确认；只重试进入页面，不重复提交密码或微信凭据。
  this.loginSessionGeneration=0;
  const attempt=this.__loginLanding={},sameSession=this.__loginLandingScope=stayInPost(post);
  const destination=this.loginDestination(post,workbenchOnly);
  this.setData({loginBusy:true,loginLandingRetry:false,loginLandingHomeAvailable:destination.url!==homeDestination(post).url,error:'','form.password':'','form.newPassword':'','form.confirmPassword':''});
  const complete=(failed)=>{
   if(this.__loginLanding!==attempt)return;
   this.__loginLanding=null;
   if(!sameSession())return this.setData({loginBusy:false,loginLandingRetry:false,error:'工作身份已变化，请重新进入'});
   this.setData({loginBusy:false,loginLandingRetry:failed,error:failed?'登录已完成，但页面打开失败。请重试。':''});
  };
  return openDestination(destination,{success:()=>complete(false),fail:()=>complete(true)});
 },
 retryLoginLanding(event){
  if(this.data.loginBusy||!this.data.loginLandingRetry)return;
  const workbenchOnly=String(event?.currentTarget?.dataset?.workbench)==='true';
  if(http.token()&&this.__loginLandingScope?.())return this.goAfterLogin(this.loginGeneration,workbenchOnly);
  if(http.token())return this.resumeLogin();
  this.setData({loginLandingRetry:false,error:'登录已失效，请重新登录'});
 },
 onHide(){this.stopIdentityLanding();if(['profile','identity'].includes(this.data.view)&&(this.data.profileLoading||this.data.busy)&&http.token()){this.__profileNeedsRefresh=true;this.setData({profileLoading:false});}if(this.data.view==='messages'){this.__messagesGen=(this.__messagesGen||0)+1;require('./platform-messages-page').invalidateAction(this);}this.__policySeq=(this.__policySeq||0)+1;this.loginPolicyPromise=null;this.__profileGeneration=(this.__profileGeneration||0)+1;if(this.data.view==='profile')this.setData({busy:false});if(this.data.view==='login')this.cancelLoginFlow({clearSensitive:true});if(this.data.view==='api-members'){this.memberPageHidden=true;this.memberLoadSeq=(this.memberLoadSeq||0)+1;this.resetHandoverPreview();this.resetHandoverSearch();this.memberAccountGeneration=(this.memberAccountGeneration||0)+1;this.setData({...emptyRoster(),apiMembersBusy:false,staffAccountDelivery:null,memberRosterStatus:''});}},
 onUnload(){this.stopIdentityLanding();this.__photoSelections=null;this.memberPageClosed=true;this.handoverActionSeq=(this.handoverActionSeq||0)+1;this.handoverDeferredOutcome=null;this.memberPageHidden=true;this.memberLoadSeq=(this.memberLoadSeq||0)+1;this.resetHandoverPreview();this.resetHandoverSearch();if(this.data.view==='messages')require('./platform-messages-page').invalidateAction(this,false);this.__messagesGen=(this.__messagesGen||0)+1;this.__messagesFlight=null;this.__policySeq=(this.__policySeq||0)+1;this.loginPolicyPromise=null;this.__profileGeneration=(this.__profileGeneration||0)+1;this.cancelLoginFlow({clearSensitive:true});this.memberAccountGeneration=(this.memberAccountGeneration||0)+1;this.setData({apiMembersBusy:false,staffAccountDelivery:null});},
 logout(){this.setData({modal:{type:'logout',title:'退出登录',text:'退出后保留本机已有记录，可重新登录查看。'}});},
 confirmModal(){const m=this.data.modal;if(!m)return;if(m.type==='logout'){try{A.mutate(s=>{A.logout(s);});wx.switchTab({url:'/pages/profile/index'});}catch(e){this.fail('退出失败，请重试');}return;}if(m.type==='lesson')return this.completeLesson();if(m.type==='demo'||m.type==='cancel'||m.type==='cancel-resolution')return this.perform(m.action);this.closeModal();},closeModal(){this.setData({modal:null,error:''});},
 resetClosure(){
  this.setData({closureOpen:false,closureBusy:false,closureError:'',closureReceipt:''});
 },
 openClosure(){
  if(this.data.view!=='privacy'||this.data.closureBusy)return;
  this.setData({closureOpen:true,closureError:http.token()?'':'请先登录，或通过隐私政策中的客服申请注销。'});
 },
 cancelClosure(){if(!this.data.closureBusy)this.resetClosure();},
 async submitClosure(){
  const {view,closureOpen,closureBusy,closureReceipt}=this.data;
  if(view!=='privacy'||!closureOpen||closureBusy||closureReceipt||!http.token())return;
  const actor=this.paymentActorKey,alive=http.sessionGuard();
  const current=()=>alive()&&!this.memberPageClosed&&this.paymentActorKey===actor;
  this.setData({closureBusy:true,closureError:''});
  try{
   const receipt=await http.post('/platform/account/closure-requests',{confirmed:true});
   if(!receipt||!receipt.requestId)throw Error('未取得回执');
   if(current())this.setData({closureReceipt:String(receipt.requestId)});
  }catch(error){
   if(current())this.setData({closureError:error.code===409?'本公司暂无其他可受理的管理员，请联系下方客服。':'暂未确认送达，请重试或联系下方客服。'});
  }finally{if(current())this.setData({closureBusy:false});}
 },
 notice(e){const key=e.currentTarget.dataset.key,texts={companies:'已加入公司：'+this.data.state.companies.map(x=>x.name).join('、')+'。',contact:'如需联系服务方，请在“帮助与反馈”提交问题。',faq:'常见问题：在“公司与工作身份”切换已授权角色；订单中的确认和接收由门店负责人办理。',quote:'该订单尚无正式报价记录，服务内容、费用和周期应在沟通后单独确认。',policy:'本页内容由运营主体发布，以正式公示版本为准。'};this.setData({modal:{type:'notice',title:{contact:'联系服务方',faq:'常见问题',quote:'服务报价',policy:'个人信息使用说明'}[key]||'提示',text:texts[key]||'该服务尚未接入。'}});},backHome(){wx.switchTab({url:'/pages/profile/index'});},noop(){}
});
