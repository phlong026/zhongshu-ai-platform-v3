const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect, render } = require('./role-page-runtime.cjs');
const Learning = require('../miniprogram/utils/learning-catalog');
const Profile = require('../miniprogram/utils/platform-profile');
const flush = async () => { for (let n=0;n<15;n++) await new Promise(resolve=>setImmediate(resolve)); };
const allText = nodes => nodes.map(n => (n.text || '') + allText(n.children)).join('');
const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children)]);
const hasClass = (node, name) => String(node.attrs?.class || '').split(/\s+/).includes(name);
const franchiseCourses = {
  boss: ['ai-video','sales','engineering','finance','design','management'],
  owner: ['ai-video','sales','engineering','finance','design','management'],
  sales: ['ai-video','sales'], 'sales-lead': ['ai-video','sales'],
  engineer: ['engineering'], 'project-manager': ['engineering'],
  finance: ['finance'], 'finance-lead': ['finance']
};

async function setup(role, handler=()=>undefined, imageInfo) {
  const runtime=await connect(),auth=require('../miniprogram/api/auth');
  const post={postId:'post-'+role,userId:7,orgId:'store',orgType:role==='hq-design-admin'?'headquarters':'store',roleCode:role,orgName:'合家美宅-江西南昌-高新区合家美宅-裴火荣'};
  auth.saveLogin({accessToken:'test-token',userId:7});auth.savePosts([post]);auth.switchPost(post.postId);
  const profile={id:7,nickname:'裴火荣',mobile:'13800000000',avatar:'https://example.com/old.png'};
  const calls=[];
  wx.request=options=>{
    const url=new URL(options.url).pathname.replace('/admin-api','');calls.push({url,method:options.method,data:options.data});
    let data=handler(url,options);
    if(data==null&&url==='/franchise/performance/tasks/options')data=[
      {id:'auto:collectionsAmount',label:'回款金额',unit:'元',department:'business'},
      {id:'auto:signedContracts',label:'新增合同签约',unit:'单',department:'business'},
      {id:'auto:baselineCompletedNodes',label:'完成计划节点',unit:'个',department:'engineering'}
    ];
    if(data&&data.__pending)return;
    if(data===undefined&&url.startsWith('/training/app/')){
      const role=auth.currentApiPost()?.roleCode,allowed=Learning.coursesFor(role);
      const categories={'ai-video':'AI短视频获客',sales:'业务销售',engineering:'工程施工',finance:'财务对账',design:'设计交付',management:'经营管理'};
      const brief=c=>({id:c.id,title:c.name,category:categories[c.id],summary:'',lessons:c.lessons,completed:0,percent:0,coverVersionId:''});
      const resources=Learning.resourcesFor(role).map(r=>({...r,versionId:r.id,fileName:r.name+'.pdf',extension:'pdf',preview:true,download:false,version:1}));
      if(url==='/training/app/courses')data=allowed.map(brief);
      else if(url==='/training/app/materials')data=resources;
      else if(url.startsWith('/training/app/courses/')){const id=url.split('/').at(-1),c=allowed.find(c=>c.id===id);data=c?{...brief(c),lessons:Learning.chapters[id].map((title,i)=>({id:id+'-'+i,title,chapter:'岗位实操',attachments:[],completed:false})),attachments:resources.filter(r=>r.courseId===id)}:{__error:'当前岗位无此学习内容权限'};}
    }
    if(data===undefined&&url==='/platform/profile/mine'){
      if(options.method==='PUT'){
        profile.nickname=options.data.nickname.trim();
        if(Object.prototype.hasOwnProperty.call(options.data,'avatar'))profile.avatar=options.data.avatar||null;
      }
      data={...profile}; // 后端 GET/PUT 均返回完整、已持久化的本人资料。
    }
    if(data===undefined)data=url==='/platform/messages/unread-count'?{count:0}:[];
    setImmediate(()=>options.success({statusCode:200,data:data&&data.__error?{code:403,msg:data.__error,data:null}:{code:0,data}}));
  };
  wx.getImageInfo=options=>imageInfo?imageInfo(options):setImmediate(()=>options.success({path:'wxfile://'+new URL(options.src).pathname.slice(1)}));
  return {runtime,auth,post,calls,async open(url){await runtime.callWxMethod('navigateTo',{url});await flush();return getCurrentPages().at(-1);}};
}

const liveCourse=(completed=3,extra={})=>({id:'live-course',title:'服务端实操课程',category:'业务销售',lessons:8,completed,percent:completed/8*100,coverVersionId:'',...extra});
const replyCourse=(request,completed=5,extra={})=>request.success({statusCode:200,data:{code:0,data:[liveCourse(completed,extra)]}});
const profileMarkup=()=>path.resolve(__dirname,'../miniprogram/pages/profile/index.wxml');
test('我的页同身份后台更新保留课程进度，重复show合并，完成后再次返回读取最新进度',async()=>{
 let hold=false;const requests=[];
 const env=await setup('sales',(url,options)=>{if(url==='/training/app/courses'){if(hold){requests.push(options);return {__pending:true};}return [liveCourse()];}});
 const page=await env.open('/pages/profile/index');assert.equal(page.data.progress.completed,3);
 hold=true;page.onShow();page.onShow();
 assert.equal(page.data.courseId,'live-course');assert.equal(page.data.progress.completed,3);assert.equal(requests.length,1);
 assert(allText(render(profileMarkup(),page.data)).includes('已完成3/8节'));
 replyCourse(requests[0],5);await flush();assert.equal(page.data.progress.completed,5);
 page.onHide();page.onShow();assert.equal(requests.length,2);assert.equal(page.data.progress.completed,5);
 replyCourse(requests[1],6);await flush();assert.equal(page.data.progress.completed,6);
});
test('同课程和封面版本刷新保留已展示海报，直到新票据返回',async()=>{
 let hold=false;const tickets=[];
 const env=await setup('sales',(url,options)=>{
  if(url==='/training/app/courses')return [liveCourse(3,{coverVersionId:'v1'})];
  if(url.endsWith('/ticket')){if(hold){tickets.push(options);return {__pending:true};}return {path:'/training/poster/first'};}
 });
 const page=await env.open('/pages/profile/index'),first=page.data.courseImage;assert(first.endsWith('/training/poster/first'));
 hold=true;page.onShow();await flush();assert.equal(page.data.courseImage,first);assert.equal(tickets.length,1);
 tickets[0].success({statusCode:200,data:{code:0,data:{path:'/training/poster/next'}}});await flush();assert(page.data.courseImage.endsWith('/training/poster/next'));
});
test('我的页后台课程网络失败保留已学进度，在原课程提示槽展示失败',async()=>{
 let pending;const env=await setup('sales',(url,options)=>{if(url==='/training/app/courses'){if(pending===false){pending=options;return {__pending:true};}return [liveCourse()];}});
 const page=await env.open('/pages/profile/index');pending=false;page.onShow();pending.fail({errMsg:'offline'});await flush();
 assert.equal(page.data.courseId,'live-course');assert.equal(page.data.progress.completed,3);assert(page.data.learningError);
 const rendered=allText(render(profileMarkup(),page.data));assert(rendered.includes('已完成3/8节'));assert(rendered.includes('更新失败'));
});
test('同post服务端角色或组织类型改变立即清旧课程，旧拒权不能清新身份进度',async()=>{
 for(const field of ['roleCode','orgType']){
  let hold=false;const requests=[];const env=await setup('sales',(url,options)=>{if(url==='/training/app/courses'){if(hold){requests.push(options);return {__pending:true};}return [liveCourse()];}});
  const page=await env.open('/pages/profile/index');hold=true;page.onShow();
  env.auth.savePosts([{...env.post,[field]:field==='roleCode'?'finance':'headquarters'}]);page.onShow();
  assert.equal(page.data.courseId,'',field);assert.equal(page.data.progress.completed,0,field);assert.equal(requests.length,2,field);
  replyCourse(requests[1],2,{id:'fresh-course'});await flush();
  requests[0].success({statusCode:200,data:{code:403,msg:'old role denied'}});await flush();
  assert.equal(page.data.courseId,'fresh-course',field);assert.equal(page.data.progress.completed,2,field);
 }
});
test('hide和unload使课程、资料及未读迟到响应全部失效，再show另发刷新',async()=>{
 for(const action of ['onHide','onUnload']){
  let hold=false;const requests=[];const env=await setup('sales',(url,options)=>{
   if(hold&&['/training/app/courses','/platform/profile/mine','/platform/messages/center/summary'].includes(url)){requests.push({url,options});return {__pending:true};}
   if(url==='/training/app/courses')return [liveCourse()];
  });
  const page=await env.open('/pages/profile/index'),name=page.data.name;hold=true;page.onShow();page[action]();
  for(const {url,options} of requests){const data=url==='/training/app/courses'?[liveCourse(8)]:url==='/platform/profile/mine'?{id:7,nickname:'隐藏后旧姓名'}:{count:99};options.success({statusCode:200,data:{code:0,data}});}
  await flush();assert.equal(page.data.progress.completed,3);assert.equal(page.data.name,name);assert.notEqual(page.data.unread,99);
  const count=requests.length;page.onShow();assert.equal(requests.length,count+3);
  for(const {url,options} of requests.slice(count)){const data=url==='/training/app/courses'?[liveCourse(5)]:url==='/platform/profile/mine'?{id:7,nickname:name}:{count:1};options.success({statusCode:200,data:{code:0,data}});}
  await flush();assert.equal(page.data.progress.completed,5);
 }
});
test('当前课程401、403和岗位失效清除受保护进度，退出后不回填旧课程',async()=>{
 for(const code of [401,403,1103000002]){
  let request;const env=await setup('sales',(url,options)=>{if(url==='/training/app/courses'){if(request===false){request=options;return {__pending:true};}return [liveCourse()];}});
  const page=await env.open('/pages/profile/index');request=false;page.onShow();request.success({statusCode:200,data:{code,msg:'access denied'}});await flush();
  assert.notEqual(page.data.courseId,'live-course',String(code));assert.equal(page.data.progress.completed,0,String(code));
 }
});
test('四个真实我的模板显式传递课程标识及异步状态，不依赖测试渲染器继承外层变量',()=>{
 for(const file of ['profile/index.wxml','account/sales/index.wxml','admin/profile/index.wxml','admin/finance-desk/index.wxml']){
  const source=fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages',file),'utf8'),bindings=source.match(/<template is="profile" data="([^"]+)"/)[1];
  for(const field of ['courseId','learningLoading','learningError','profileLoading','profileError'])assert.match(bindings,new RegExp('\\b'+field+'\\b'),file+': '+field);
 }
});
test('财务兼容我的页也委托隐藏和卸载生命周期，旧课程不回填且返回发起新刷新',async()=>{
 for(const action of ['onHide','onUnload']){
  let hold=false;const requests=[];
  const env=await setup('finance',(url,options)=>{if(url==='/training/app/courses'){if(hold){requests.push(options);return {__pending:true};}return [liveCourse()];}});
  const page=await env.open('/pages/admin/finance-desk/index?view=profile');hold=true;page.onShow();page[action]();
  replyCourse(requests[0],8);await flush();assert.equal(page.data.progress.completed,3,action);
  page.onShow();assert.equal(requests.length,2);replyCourse(requests[1],5);await flush();assert.equal(page.data.progress.completed,5);
 }
});
test('资料权限被拒后再次刷新也不重新显示此前的本地资料缓存',async()=>{
 let hold=false;const requests=[];
 const env=await setup('sales',(url,options)=>{if(hold&&url==='/platform/profile/mine'){requests.push(options);return {__pending:true};}if(url==='/training/app/courses')return [liveCourse()];});
 const page=await env.open('/pages/profile/index');assert(page.data.name);hold=true;page.onShow();
 requests[0].success({statusCode:200,data:{code:403,msg:'profile denied'}});await flush();assert.equal(page.data.name,'');
 page.onShow();assert.equal(page.data.name,'');requests[1].success({statusCode:200,data:{code:0,data:{id:7,nickname:'重新授权资料'}}});await flush();assert.equal(page.data.name,'重新授权资料');
});
test('部分请求已完成时重复show不把已完成课程重新锁在加载态',async()=>{
 const requests=[];const env=await setup('sales',(url,options)=>{
  if(url==='/platform/profile/mine'){requests.push(options);return {__pending:true};}
  if(url==='/training/app/courses')return [liveCourse()];
 });
 const page=await env.open('/pages/profile/index');assert.equal(page.data.learningLoading,false);assert.equal(page.data.profileLoading,true);
 page.onShow();assert.equal(requests.length,1);assert.equal(page.data.learningLoading,false);
 requests[0].success({statusCode:200,data:{code:0,data:{id:7,nickname:'资料已就绪'}}});await flush();
 assert.equal(page.data.learningLoading,false);assert.equal(page.data.profileLoading,false);
});
test('课程海报重签后保持已加载图片，候选图片实际读完才替换，网络失败保留',async()=>{
 let poster='first';const images=[];
 const env=await setup('sales',url=>url==='/training/app/courses'?[liveCourse(3,{coverVersionId:'v1'})]:url.endsWith('/ticket')?{path:'/poster/'+poster}:undefined,
  options=>{if(options.src.endsWith('/first'))options.success({path:'wxfile://first.jpg'});else images.push(options);});
 const page=await env.open('/pages/profile/index');assert.equal(page.data.courseImage,'wxfile://first.jpg');
 poster='next';page.onShow();await flush();assert.equal(images.length,1);assert.equal(page.data.courseImage,'wxfile://first.jpg');
 images[0].fail({errMsg:'download timeout'});await flush();assert.equal(page.data.courseImage,'wxfile://first.jpg');
 page.onShow();await flush();assert.equal(page.data.courseImage,'wxfile://first.jpg');images[1].success({path:'wxfile://next.jpg'});await flush();assert.equal(page.data.courseImage,'wxfile://next.jpg');
});
test('隐藏和同post换权限后，旧课程海报预读不能覆盖新版本',async()=>{
 let poster='first',version='v1';const images=[];
 const env=await setup('sales',url=>url==='/training/app/courses'?[liveCourse(3,{coverVersionId:version})]:url.endsWith('/ticket')?{path:'/poster/'+poster}:undefined,
  options=>{if(options.src.endsWith('/first'))options.success({path:'wxfile://first.jpg'});else images.push(options);});
 const page=await env.open('/pages/profile/index');poster='old';page.onShow();await flush();page.onHide();
 env.auth.savePosts([{...env.post,roleCode:'finance'}]);poster='new';version='v2';page.onShow();await flush();
 assert.notEqual(page.data.courseImage,'wxfile://first.jpg');assert.equal(images.length,2);
 images[1].success({path:'wxfile://new.jpg'});await flush();images[0].success({path:'wxfile://old.jpg'});await flush();assert.equal(page.data.courseImage,'wxfile://new.jpg');
});
test('当前课程海报预读明确拒权时清除旧图，普通图片失败不扩大到课程进度',async()=>{
 let poster='first',image;
 const env=await setup('sales',url=>url==='/training/app/courses'?[liveCourse(3,{coverVersionId:'v1'})]:url.endsWith('/ticket')?{path:'/poster/'+poster}:undefined,
  options=>{if(options.src.endsWith('/first'))options.success({path:'wxfile://first.jpg'});else image=options;});
 const page=await env.open('/pages/profile/index');poster='forbidden';page.onShow();await flush();assert(image);
 image.fail({code:403});await flush();assert.equal(page.data.courseImage,'');assert.equal(page.data.progress.completed,3);
});
test('新建个人页不能复活已经被403拒绝的资料缓存',async()=>{
 let hold=false;const requests=[];
 const env=await setup('sales',(url,options)=>{if(hold&&url==='/platform/profile/mine'){requests.push(options);return {__pending:true};}if(url==='/training/app/courses')return [liveCourse()];});
 const page=await env.open('/pages/profile/index');assert.ok(page.data.name);
 hold=true;page.onShow();requests[0].success({statusCode:200,data:{code:403,msg:'profile revoked'}});await flush();assert.equal(page.data.name,'');
 page.onUnload();await env.runtime.callWxMethod('reLaunch',{url:'/pages/profile/index'});await flush();const fresh=getCurrentPages().at(-1);
 assert.notEqual(fresh,page);assert.equal(fresh.data.name,'');assert.equal(fresh.data.avatar,Profile.emptyProfile().avatar);
});
test('旧账号迟到403不能清除新账号已经核验的姓名和持久缓存',async()=>{
 let hold=false;const requests=[];
 const env=await setup('sales',(url,options)=>{if(hold&&url==='/platform/profile/mine'){requests.push(options);return {__pending:true};}if(url==='/training/app/courses')return [liveCourse()];});
 const page=await env.open('/pages/profile/index');hold=true;page.onShow();
 env.auth.saveLogin({accessToken:'new-token',userId:8});env.auth.savePosts([{...env.post,userId:8,postId:'new-post'}]);env.auth.switchPost('new-post');page.onShow();
 requests[1].success({statusCode:200,data:{code:0,data:{id:8,nickname:'新账号资料',avatar:'https://example.com/new-user.png'}}});await flush();
 requests[0].success({statusCode:200,data:{code:403,msg:'old denied'}});await flush();
 assert.equal(page.data.name,'新账号资料');const cached=require('../miniprogram/utils/account').load().profile;assert.equal(cached.apiUserId,'8');assert.equal(cached.name,'新账号资料');
});

test('姓名下只保留品牌、地区、岗位，删除组织名称中重复品牌和负责人姓名',()=>{
  assert.equal(Profile.compactIdentity('合家美宅-江西南昌-高新区合家美宅-裴火荣','老板'),'合家美宅 · 江西南昌高新 · 老板');
  assert.equal(Profile.compactIdentity('总部','财务专员'),'总部 · 财务');
  assert.equal(Profile.compactIdentity('',''),'');
});

test('所有岗位课程和资料使用同一规则，未知身份不显示课程',()=>{
  for(const role of Object.keys(Learning.roleCourses)) {
    const courses=Learning.coursesFor(role),resources=Learning.resourcesFor(role);
    assert.ok(courses.length>0);
    assert.ok(resources.every(resource=>Learning.canStudy(role,resource.courseId)));
    assert.ok(courses.every(course=>Learning.chapters[course.id].length===course.lessons));
  }
  assert.deepEqual(Learning.coursesFor('finance').map(c=>c.id),['finance']);
  assert.deepEqual(Learning.coursesFor('engineer').map(c=>c.id),['engineering']);
  assert.deepEqual(Learning.coursesFor('boss').map(c=>c.id),Learning.courses.map(c=>c.id));
  assert.deepEqual(Learning.coursesFor('owner').map(c=>c.id),Learning.courses.map(c=>c.id));
  assert.deepEqual(Object.keys(franchiseCourses).sort(),[...require('../miniprogram/utils/organization').templates.store].sort());
  assert.deepEqual(Learning.coursesFor('unknown'),[]);
});

for(const [role,expected] of Object.entries(franchiseCourses)) test(role+'从服务端展示课程、详情和资料，个人主页保留学习入口',async()=>{
 const env=await setup(role),profile=await env.open('/pages/profile/index');
 assert.equal(profile.data.showStoreServices,true);assert.equal(profile.data.learningAvailable,true);
 assert.equal(profile.data.courseId,['boss','owner'].includes(role)?'management':expected[0]);
 const nodes=render(path.resolve(__dirname,'../miniprogram/pages/profile/index.wxml'),profile.data);
 const sections=flatten(nodes);
 const franchise=sections.find(node=>hasClass(node,'franchise-section'));
 const training=sections.find(node=>hasClass(node,'academy-section'));
 assert.ok(franchise&&training);
 assert.deepEqual(flatten(franchise.children).filter(node=>node.tag==='button').map(node=>node.attrs['data-action']),
   ['services','selection','storeMap','academy']);
 assert.deepEqual(flatten(training.children).filter(node=>node.tag==='button').map(node=>node.attrs['data-action']),
   ['learning','course','resources']);
 const text=allText(nodes);
 assert.ok(text.indexOf('学习培训')>=0&&text.indexOf('学习培训')<text.indexOf('帮助与反馈'));
 let page=await env.open('/pages/account/index?view=learning');
 assert.equal(page.route,'pages/account/training/index');assert.deepEqual(page.data.visibleCourses.map(c=>c.id),expected);
 assert.deepEqual(page.data.visibleResources.map(r=>r.courseId),Learning.resourcesFor(role).map(r=>r.courseId));
 for(const c of Learning.courses){page=await env.open('/pages/account/index?view=course&id='+c.id);if(expected.includes(c.id)){assert.equal(page.data.course.id,c.id);assert.equal(page.data.course.lessons.length,c.lessons);}else{assert.equal(page.data.course,null);assert.match(page.data.error,/无此学习内容权限/);}}
 assert.ok(env.calls.some(c=>c.url==='/training/app/courses'));assert.ok(!env.calls.some(c=>c.url==='/franchise/learning/progress'));
});

test('切换岗位后重新请求服务端目录并移除旧岗位课程',async()=>{
 const env=await setup('owner'),list=await env.open('/pages/account/index?view=learning');
 assert.equal(list.data.visibleCourses.length,6);
 env.auth.savePosts([env.post,{...env.post,postId:'post-finance',roleCode:'finance'}]);env.auth.switchPost('post-finance');list.onShow();await flush();
 assert.deepEqual(list.data.visibleCourses.map(c=>c.id),['finance']);
 env.auth.switchPost('post-owner');list.onShow();await flush();assert.equal(list.data.visibleCourses.length,6);
});

test('服务端未发布课程时不回落本地演示目录',async()=>{
 const env=await setup('boss',url=>url.startsWith('/training/app/')?[]:undefined),page=await env.open('/pages/account/index?view=learning');
 assert.deepEqual(page.data.visibleCourses,[]);assert.equal(page.data.resumeCourse,null);
});

test('未登录的我的页展示培训课程，课程入口登录后再访问且不加载个人进度',async()=>{
  const runtime=await connect(),requests=[],navigations=[];
  wx.request=options=>requests.push(options);
  await runtime.callWxMethod('navigateTo',{url:'/pages/profile/index'});await flush();
  const page=getCurrentPages().at(-1),ui=await runtime.currentPage();
  assert.equal(page.data.loggedIn,false);assert.equal(page.data.learningAvailable,true);
  assert.equal(page.data.courseId,'ai-video');assert.ok(page.data.courseImage);
  const text=allText(render(path.resolve(__dirname,'../miniprogram/pages/profile/index.wxml'),page.data));
  assert.ok(text.includes('学习培训')&&text.includes('AI短视频获客实战')&&text.includes('登录后学习'));
  assert.ok(!text.includes('已完成'));assert.equal(requests.length,0);
  wx.navigateTo=options=>{navigations.push(options.url);return {};};
  for(const [selector,target] of [
    ['.academy-section .course-card','/pages/account/training/index'],
    ['.franchise-section [data-action="academy"]','/pages/account/training/index?entry=academy'],
    ['.franchise-section [data-action="services"]','/pages/account/index?view=services'],
    ['.franchise-section [data-action="selection"]','/pages/account/index?view=selection'],
    ['.franchise-section [data-action="storeMap"]','/pages/account/store-map/index']
  ]){
    await (await ui.$(selector)).tap();
    const url=new URL(navigations.at(-1),'http://local');
    assert.equal(url.pathname,'/pages/account/index');assert.equal(url.searchParams.get('view'),'login');
    assert.equal(url.searchParams.get('return'),target);
  }
  assert.equal(requests.length,0);
});

test('用户协议归入隐私政策，返回协议上一级仍是隐私政策',async()=>{
  const runtime=await connect();
  await runtime.callWxMethod('navigateTo',{url:'/pages/account/index?view=policy'});await flush();
  const page=getCurrentPages().at(-1),ui=await runtime.currentPage();
  const screen=allText(render(path.resolve(__dirname,'../miniprogram/pages/account/index.wxml'),page.data));
  assert.match(screen,/生效日期.*2026-12-26.*用户协议.*我们收集的信息.*数字人.*撤回授权/s);
  assert.match(screen,/查看小程序隐私保护指引/);
  assert.ok(await ui.$('button[bindtap="openPrivacyGuide"]'));
  await (await ui.$('button[data-view="agreement"]')).tap();await flush();
  const agreement=getCurrentPages().at(-1);
  assert.equal(agreement.data.view,'agreement');
  assert.equal(require('../miniprogram/utils/page-navigation').parent(agreement),'/pages/account/index?view=policy');
});

test('头像上传和资料保存全部成功才更新显示，保存失败保留原头像',async()=>{
  const env=await setup('sales');const page=await env.open('/pages/account/index?view=profile');
  let uploads=0;wx.uploadFile=options=>{uploads++;assert.equal(options.name,'file');setImmediate(()=>options.success({statusCode:200,data:JSON.stringify({code:0,data:'https://example.com/new.png'})}));};
  const oldRequest=wx.request;
  wx.request=options=>options.method==='PUT'?setImmediate(()=>options.success({statusCode:200,data:{code:500,msg:'系统异常'}})):oldRequest(options);
  await page.onChooseAvatar({detail:{avatarUrl:'wxfile://avatar.png'}});
  assert.equal(page.data.profile.avatar,'https://example.com/old.png');assert.match(page.data.error,/系统异常/);assert.equal(page.data.busy,false);
  wx.request=oldRequest;await page.onChooseAvatar({detail:{avatarUrl:'wxfile://avatar.png'}});
  assert.equal(page.data.profile.avatar,'https://example.com/new.png');assert.equal(uploads,2);
  const writes=env.calls.filter(call=>call.method==='PUT').length;
  wx.uploadFile=options=>options.success({statusCode:200,data:JSON.stringify({code:0,data:'wxfile://not-a-public-url'})});
  await page.onChooseAvatar({detail:{avatarUrl:'wxfile://avatar.png'}});
  assert.equal(env.calls.filter(call=>call.method==='PUT').length,writes);assert.equal(page.data.profile.avatar,'https://example.com/new.png');
  const markup=fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages/account/index.wxml'),'utf8');
  const section=markup.slice(markup.indexOf("view==='profile'"),markup.indexOf("view==='learning'"));
  assert.ok(!/我的工作身份|资料使用说明|公司与岗位由管理员维护|点击头像可使用/.test(section));
});

test('上月自定义任务来自服务端，复用不复制完成状态，确认派发后下月仍可再用',async()=>{
  const records=new Map([['2026-11',[{id:'9007199254741001',period:'2026-11',title:'每周回访重点客户',type:'manual',targetCents:0,assigneeUserId:'7',assigneeName:'张业务',assigneeDept:'business',due:'2026-11-30',status:'已完成',manualDone:'{"note":"已完成"}'}]]]);
  const created=[];
  const env=await setup('boss',(url,options)=>{
    if(url==='/platform/org/staff')return[{userId:'7',postId:'p7',name:'张业务',roleCode:'sales',active:true}];
    if(url==='/franchise/performance/tasks'){
      if(options.method==='GET')return records.get(options.data.period)||[];
      created.push(options.data);const row={...options.data,id:'9007199254741002',status:'进行中'};records.set(row.period,[row]);return row;
    }
  });
  let page=await env.open('/pages/admin/tasks/index?view=team&period=2026-12');
  let ui=await env.runtime.currentPage();
  assert.equal(await ui.$('.task-dropdown-toggle'),null);
  await (await ui.$('.team-create')).tap();
  await (await ui.$('.task-dropdown-toggle')).tap();assert.equal(page.data.reusableTasks.length,1);
  const markupText=allText(render(path.resolve(__dirname,'../miniprogram/pages/admin/tasks/index.wxml'),page.data));
  assert.ok(!/上月实绩建议|生成本月建议任务|复用上月自定义任务/.test(markupText));
  await (await ui.$('[data-id="reuse:9007199254741001"]')).tap();
  assert.equal(page.data.form.title,'每周回访重点客户');assert.equal(page.data.form.due,'2026-12-30');assert.equal(created.length,0);
  assert.equal(page.data.form.manualDone,undefined);assert.equal(page.data.form.assigneeId,'7');
  await page.submitTask({detail:{value:{}}});await flush();
  assert.equal(created.length,1);assert.equal(created[0].targetCents,0);assert.equal(created[0].period,'2026-12');
  assert.equal(page.data.rows[0].status,'进行中');
  page=await env.open('/pages/admin/tasks/index?view=team&period=2027-01');await page.loadReusableTasks();
  assert.equal(page.data.reusableTasks[0].title,'每周回访重点客户');assert.equal(page.data.reusableTasks[0].manualDone,null);
  records.set('2027-01',[{...records.get('2026-12')[0],period:'2027-01',due:'2027-01-31'}]);
  page=await env.open('/pages/admin/tasks/index?view=team&period=2027-02');await page.loadReusableTasks();
  page.useReusableTask({currentTarget:{dataset:{id:'9007199254741002'}}});assert.equal(page.data.form.due,'2027-02-28');
});

test('标准金额锁住名称与来源，自定义才能填写名称并绑定数据源',async()=>{
  const created=[];
  const env=await setup('boss',(url,options)=>{
    if(url==='/platform/org/staff')return[{userId:'7',postId:'p7',name:'张业务',roleCode:'sales',active:true}];
    if(url==='/franchise/performance/tasks'&&options.method==='POST'){created.push(options.data);return {id:'8',...options.data};}
  });
  const page=await env.open('/pages/admin/tasks/index?view=team&period=2026-11');
  const ui=await env.runtime.currentPage();
  assert.equal(await ui.$('.task-dropdown-toggle'),null);
  await (await ui.$('.team-create')).tap();
  await (await ui.$('.task-dropdown-toggle')).tap();
  await (await ui.$('[data-id="type:auto:collectionsAmount"]')).tap();
  assert.equal(page.data.form.type,'auto:collectionsAmount');assert.equal(page.data.form.title,'回款金额');
  await (await ui.$('.task-assignee')).trigger('change',{value:1});
  await page.submitTask({detail:{value:{}}});assert.equal(created.length,0);assert.match(page.data.error,/目标值/);
  page.field({currentTarget:{dataset:{key:'target'}},detail:{value:'123.45'}});
  await page.submitTask({detail:{value:{}}});await flush();
  assert.equal(created[0].targetCents,12345);assert.equal(created[0].type,'auto:collectionsAmount');
  assert.equal(created[0].presetId,'auto:collectionsAmount');
  await (await ui.$('.team-create')).tap();
  await (await ui.$('.task-dropdown-toggle')).tap();
  await (await ui.$('[data-id="type:auto:signedContracts"]')).tap();
  assert.equal(await ui.$('.custom-source'),null);
  assert.equal(await ui.$('.task-title-input'),null);
  page.field({currentTarget:{dataset:{key:'target'}},detail:{value:'12.5'}});
  await page.submitTask({detail:{value:{}}});
  assert.match(page.data.error,/正整数/);
  await (await ui.$('.task-dropdown-toggle')).tap();
  await (await ui.$('[data-id="manual"]')).tap();
  await (await ui.$('.task-title-input')).input('安排客户回访');
  assert.equal(page.data.taskOptionsOpen,false);
  assert.equal(page.data.form.type,'manual');
  await (await ui.$('.task-assignee')).trigger('change',{value:1});
  await page.submitTask({detail:{value:{}}});await flush();
  assert.equal(created[1].title,'安排客户回访');assert.equal(created[1].targetCents,0);
});

test('派发响应丢失后原内容重试复用键，成功后再次派发使用新键',async()=>{
  const env=await setup('boss',url=>url==='/platform/org/staff'?[{userId:'7',postId:'p7',name:'张业务',roleCode:'sales',active:true}]:undefined);
  const page=await env.open('/pages/admin/tasks/index?view=team&period=2026-11');
  const original=wx.request,stored=new Map(),attempts=[];let loseResponse=true;
  wx.request=options=>{
    if(options.method!=='POST'||!options.url.endsWith('/franchise/performance/tasks'))return original(options);
    const key=options.header['Idempotency-Key'],body=JSON.stringify(options.data);attempts.push({key,body});
    if(stored.has(key))assert.equal(stored.get(key),body,'相同幂等键必须对应同一请求内容');
    else stored.set(key,body);
    setImmediate(()=>loseResponse?options.fail({errMsg:'响应丢失'}):options.success({statusCode:200,data:{code:0,data:{id:'8'}}}));
  };
  const form={title:'每周回访重点客户',assigneeId:'7',due:'2026-11-30',type:'manual',target:''};
  page.setData({form});await page.submitTask({detail:{value:{}}});
  assert.equal(page.data.form.title,form.title);assert.equal(stored.size,1);assert.equal(page.data.submitting,false);
  loseResponse=false;await page.submitTask({detail:{value:{}}});await flush();
  assert.equal(stored.size,1);assert.equal(attempts[0].key,attempts[1].key);assert.equal(page.data.form.title,'');
  page.setData({form});await page.submitTask({detail:{value:{}}});await flush();
  assert.equal(stored.size,2);assert.notEqual(attempts[1].key,attempts[2].key);
});

test('派发失败后改内容、责任人、日期或身份会换键；目标数字格式变化不换键',async()=>{
  const env=await setup('boss',url=>url==='/platform/org/staff'?[
    {userId:'7',postId:'p7',name:'张业务',roleCode:'sales',active:true},
    {userId:'9',postId:'p9',name:'李业务',roleCode:'sales',active:true}]:undefined);
  const page=await env.open('/pages/admin/tasks/index?view=team&period=2026-11');
  const original=wx.request,attempts=[];
  wx.request=options=>{
    if(options.method!=='POST'||!options.url.endsWith('/franchise/performance/tasks'))return original(options);
    attempts.push({key:options.header['Idempotency-Key'],body:options.data});
    setImmediate(()=>options.fail({errMsg:'网络异常'}));
  };
  page.setData({form:{title:'回款金额',assigneeId:'7',due:'2026-11-30',type:'auto:collectionsAmount',presetId:'custom',target:'1'}});
  const submit=()=>page.submitTask({detail:{value:{}}});
  await submit();await submit();assert.equal(attempts[0].key,attempts[1].key);
  page.setData({'form.target':'1.00'});await submit();assert.equal(attempts[1].key,attempts[2].key);
  for(const patch of [{'form.title':'本月回款'},{'form.assigneeId':'9'},{'form.due':'2026-11-29'},{'form.target':'2'}]){
    const before=attempts.at(-1).key;page.setData(patch);await submit();assert.notEqual(attempts.at(-1).key,before);
  }
  const before=attempts.at(-1).key;
  require('../miniprogram/api/http').saveSession({token:'refreshed-token'});await submit();
  assert.notEqual(attempts.at(-1).key,before);
  const previous=attempts.at(-1).key;
  page.month({detail:{value:'2026-12'}});await flush();
  page.setData({form:{title:'本月回款',assigneeId:'9',due:'2026-12-29',type:'auto:collectionsAmount',presetId:'custom',target:'2'}});await submit();
  assert.notEqual(attempts.at(-1).key,previous);assert.equal(attempts.at(-1).body.period,'2026-12');
});

test('完成凭证失败后原内容重试复用键，改说明或换任务后换键',async()=>{
  const env=await setup('sales',(url,options)=>url==='/franchise/performance/tasks'&&options.method==='GET'?[
    {id:'8',period:'2026-11',title:'客户回访',type:'manual',assigneeUserId:'7',due:'2026-11-30'},
    {id:'9',period:'2026-11',title:'整理资料',type:'manual',assigneeUserId:'7',due:'2026-11-30'}]:undefined);
  const page=await env.open('/pages/admin/tasks/index?view=mine&period=2026-11');
  const original=wx.request,attempts=[];
  wx.request=options=>{
    if(options.method!=='POST')return original(options);
    attempts.push({key:options.header['Idempotency-Key'],body:options.data});
    setImmediate(()=>options.fail({errMsg:'网络异常'}));
  };
  page.beginManual({currentTarget:{dataset:{id:'8'}}});
  const submit=note=>page.completeManual({detail:{value:{note}}});
  await submit('已经回访');await submit('已经回访');
  assert.equal(attempts[0].key,attempts[1].key);
  page.setData({'evidence.photos':['wxfile://local-preview.png']});await submit('已经回访');
  assert.equal(attempts[1].key,attempts[2].key);assert.deepEqual(attempts[2].body.photos,[]);
  await submit('已回访并登记需求');assert.notEqual(attempts[2].key,attempts[3].key);
  page.beginManual({currentTarget:{dataset:{id:'9'}}});await submit('已回访并登记需求');
  assert.notEqual(attempts[3].key,attempts[4].key);
});

test('切换月份后，上月任务的迟到响应不会填回新的月份',async()=>{
  const env=await setup('boss');
  const page=await env.open('/pages/admin/tasks/index?view=team&period=2026-11');
  const original=wx.request;let pending;
  wx.request=options=>{
    if(options.method==='GET'&&options.url.endsWith('/franchise/performance/tasks')&&options.data.period==='2026-10')pending=options;
    else original(options);
  };
  const load=page.openTaskOptions();assert(pending);assert.equal(page.data.reuseBusy,true);
  page.month({detail:{value:'2026-12'}});await flush();
  pending.success({statusCode:200,data:{code:0,data:[{id:'old',title:'旧月份任务',type:'manual',assigneeUserId:'7'}]}});
  await load;await flush();
  assert.equal(page.data.period,'2026-12');assert.equal(page.data.reuseBusy,false);assert.equal(page.data.taskOptionsOpen,false);
  assert.deepEqual(page.data.reusableTasks,[]);assert.equal(page.data.form.title,'');
  await page.openTaskOptions();assert.equal(page.data.reusePeriod,'2026-11');
  assert.ok(!page.data.taskOptions.some(option=>option.label==='旧月份任务'));
});


const contractEvidence = (task, override={}) => ({
  id:task.id,period:task.period,assigneeId:task.assigneeUserId,assigneeDept:task.assigneeDept,
  type:task.type,revision:task.revision,...override,rows:[{key:'contract:55',sourceType:'contract',sourceId:'55',
    customerId:'10',date:'2026-11-11',value:'100',type:task.type}]
});
test('本人只有一张进度卡且可以追溯原单，归档单独显示版本又不会自动提交', async()=>{
  const row={id:'8',period:'2026-11',revision:'1',title:'新增合同签约',type:'auto:signedContracts',targetCents:1200,collected:100,
    status:'进行中',unit:'单',assigneeUserId:'7',assigneeName:'示例成员',assigneeDept:'business',due:'2026-11-30'};
  const env=await setup('boss',(url,options)=>{
    if(url.endsWith('/tasks')) return [row];
    if(url.endsWith('/8/originals')) return contractEvidence(row);
    if(url.endsWith('/tasks/archives')) return {archives:[{archiveNo:2,tasks:[row]},
      {archiveNo:1,tasks:[{...row,collected:0}]}],needsRevision:false};
  });
  let page=await env.open('/pages/admin/tasks/index?view=mine&period=2026-11');
  let ui=await env.runtime.currentPage();
  const tree=()=>allText(render(path.resolve(__dirname,'../miniprogram/pages/admin/tasks/index.wxml'),page.data));
  assert.equal((tree().match(/新增合同签约/g)||[]).length,1);
  assert.match(tree(),/12单/);
  assert.equal(await ui.$('.team-create'),null);
  await page.openOriginals({currentTarget:{dataset:{id:'8'}}});await flush();
  assert.equal(page.data.originalTask.rows[0].url,'/pages/workflow/index?view=contract&id=10&contractId=55');
  const visits=[], navigateTo=wx.navigateTo;wx.navigateTo=({url})=>visits.push(url);
  page.openSource({currentTarget:{dataset:{key:'forged',url:'/pages/admin/finance-desk/index'}}});
  assert.deepEqual(visits,[]);
  page.openSource({currentTarget:{dataset:{key:'contract:55',url:'/pages/admin/finance-desk/index'}}});
  assert.deepEqual(visits,['/pages/workflow/index?view=contract&id=10&contractId=55']);
  page.closeOriginals();
  page.openSource({currentTarget:{dataset:{key:'contract:55'}}});
  assert.equal(visits.length,1);
  wx.navigateTo=navigateTo;
  page=await env.open('/pages/admin/tasks/index?view=archive&period=2026-11');
  ui=await env.runtime.currentPage();
  assert.match(tree(),/目标 12单 · 实绩 1单/);
  page.selectArchive({detail:{value:1}});
  assert.match(tree(),/目标 12单 · 实绩 0单/);
  assert.equal(await ui.$('.archive'),null);
  assert.equal(env.calls.filter(call=>call.method==='POST').length,0);
});

test('换月立刻隐藏上个月原单，迟到数据不能恢复旧原单入口', async()=>{
  const prior={id:'8',period:'2026-11',revision:'1',title:'新增合同签约',type:'auto:signedContracts',targetCents:1200,collected:100,
    status:'进行中',unit:'单',assigneeUserId:'7',assigneeDept:'business',due:'2026-11-30'};
  const env=await setup('boss',(url,options)=>url.endsWith('/tasks')&&options.data.period==='2026-11'?[prior]:undefined);
  const page=await env.open('/pages/admin/tasks/index?view=team&period=2026-11');
  const ui=await env.runtime.currentPage();
  assert.ok(await ui.$('[bindtap="openOriginals"]'));
  const request=wx.request;let delayed,lateOriginal,originalRequests=0;
  wx.request=options=>{
    if(options.url.endsWith('/tasks')&&options.data.period==='2026-12') delayed=options;
    else if(options.url.endsWith('/originals')) { lateOriginal=options;originalRequests++; }
    else request(options);
  };
  const previousOpen=page.openOriginals({currentTarget:{dataset:{id:'8'}}});
  assert.equal(originalRequests,1);
  assert.equal(page.data.originalTask.id,'8');
  page.month({detail:{value:'2026-12'}});
  assert.equal(await ui.$('[bindtap="openOriginals"]'),null);
  assert.equal(page.data.originalTask,null);
  await page.openOriginals({currentTarget:{dataset:{id:'8'}}});
  assert.equal(originalRequests,1);
  delayed.success({statusCode:200,data:{code:0,data:[]}});
  await flush();
  lateOriginal.success({statusCode:200,data:{code:0,data:contractEvidence(prior)}});
  await previousOpen;await flush();
  assert.equal(page.data.period,'2026-12');
  assert.equal(page.data.originalTask,null);
  assert.equal(await ui.$('[bindtap="openOriginals"]'),null);
});

test('任务被重新分配、过滤或明确拒权时关闭旧原单并阻断旧链接', async()=>{
  const row={id:'8',period:'2026-11',revision:'1',title:'新增合同签约',type:'auto:signedContracts',targetCents:1200,collected:100,
    status:'进行中',unit:'单',assigneeUserId:'7',assigneeDept:'business',due:'2026-11-30'};
  const env=await setup('boss',(url)=>{
    if(url.endsWith('/tasks'))return [row];
    if(url.endsWith('/originals'))return contractEvidence(row);
  });
  const page=await env.open('/pages/admin/tasks/index?view=team&period=2026-11');
  await page.openOriginals({currentTarget:{dataset:{id:'8'}}});
  const saved=wx.request, oldNavigateTo=wx.navigateTo, outbound=[];
  let taskRequest,outcome='filtered';
  wx.request=options=>{
    if(options.url.endsWith('/tasks'))taskRequest=options;
    else saved(options);
    return {abort(){}};
  };
  wx.navigateTo=({url})=>outbound.push(url);
  for(const state of ['filtered','reassigned','denied']){
    outcome=state;
    const refreshing=page.refreshOnline();
    page.openSource({currentTarget:{dataset:{key:'contract:55'}}});
    assert.deepEqual(outbound,[]);
    taskRequest.success(outcome==='denied'?{statusCode:403,data:{code:403,msg:'权限已收回'}}:
      {statusCode:200,data:{code:0,data:outcome==='reassigned'?[{...row,assigneeUserId:'9'}]:[]}});
    await refreshing;await flush();
    assert.equal(page.data.originalTask,null);
    if(outcome==='reassigned') assert.equal(page.data.rows[0].assigneeId,'9');
    else assert.deepEqual(page.data.rows,[]);
    page.openSource({currentTarget:{dataset:{key:'contract:55'}}});
    assert.deepEqual(outbound,[]);
    if(outcome!=='denied'){
      wx.request=saved;
      await page.refreshOnline();
      await page.openOriginals({currentTarget:{dataset:{id:'8'}}});
      assert.equal(page.data.originalTask.id,'8');
      wx.request=options=>{if(options.url.endsWith('/tasks'))taskRequest=options;else saved(options);return {abort(){}};};
    }
  }
  wx.navigateTo=oldNavigateTo;
});

test('服务器回执与当前任务归属或版本不同，即使列表没有刷新也不展开原单', async()=>{
  const row={id:'8',period:'2026-11',revision:'1',title:'新增合同签约',type:'auto:signedContracts',
    assigneeUserId:'7',assigneeDept:'business',due:'2026-11-30'};
  const env=await setup('boss',url=>{
    if(url.endsWith('/tasks'))return [row];
    if(url.endsWith('/originals'))return contractEvidence(row,{assigneeId:'9',revision:'2'});
  });
  const page=await env.open('/pages/admin/tasks/index?view=team&period=2026-11');
  await page.openOriginals({currentTarget:{dataset:{id:'8'}}});
  assert.equal(page.data.originalTask,null);
  assert.match(page.data.error,/任务已更新/);
});

test('总部我的使用真实资料与四个现有入口，切回总部财务恢复原个人页', async () => {
 const env=await setup('hq-admin', url=>url==='/training/app/courses'?[liveCourse(3,{summary:'总部课程说明'})]:undefined);
 env.auth.savePosts([{...env.post,orgType:'headquarters',orgName:'测试总部'}]);env.auth.switchPost(env.post.postId);
 const page=await env.open('/pages/profile/index');
 assert.equal(page.data.headquartersProfile,true);assert.equal(page.data.identityRole,'总部管理员');
 assert.equal(page.data.name,'裴火荣');assert.equal(page.data.courseSummary,'总部课程说明');
 let nodes=flatten(render(profileMarkup(),page.data));
 const inManagement=node=>{for(let p=node.parent;p;p=p.parent)if(hasClass(p,'hq-management-section'))return true;return false;};
 const services=nodes.filter(n=>n.tag==='button'&&inManagement(n));
 assert.deepEqual(services.map(n=>allText([n]).trim()),['加盟商管理','账号与岗位','品牌地图','公告管理']);
 assert.equal(services[0].attrs['data-admin'],'加盟商名录');
 assert.equal(services[1].attrs['data-admin'],'账号与岗位');
 assert.equal(services[2].attrs['data-action'],'storeMap');
 assert.equal(services[3].attrs['data-admin'],'公告管理');
 for(const action of ['profile','identity','messages','settings','policy','learning'])assert(nodes.some(n=>n.tag==='button'&&n.attrs['data-action']===action),action);
 assert(nodes.some(n=>n.tag==='button'&&n.attrs.bindtap==='logout'));
 assert(!nodes.some(n=>n.attrs?.['data-url']?.includes('api-members')));
 assert(allText(nodes.filter(n=>hasClass(n,'continue'))).includes('继续学习'));
 const bindings=fs.readFileSync(profileMarkup(),'utf8').match(/<template is="profile" data="([^"]+)"/)[1];
 for(const field of ['headquartersProfile','courseSummary'])assert(bindings.split(/[{},]/).includes(field));
 env.auth.savePosts([{...env.post,orgType:'headquarters',roleCode:'finance'}]);page.onShow();await flush();
 assert.equal(page.data.headquartersProfile,false);
 nodes=flatten(render(profileMarkup(),page.data));
 assert(!nodes.some(n=>hasClass(n,'hq-management-section')));
 assert(nodes.some(n=>hasClass(n,'message-section')));
 assert(allText(nodes).includes('加盟商地图'));
});

test('总部课程缺失不使用示例课，未开始和完成课程的入口与真实进度一致', async () => {
 let rows=[];
 const env=await setup('hq-admin',url=>url==='/training/app/courses'?rows:undefined);
 env.auth.savePosts([{...env.post,orgType:'headquarters'}]);env.auth.switchPost(env.post.postId);
 const page=await env.open('/pages/profile/index');
 assert.equal(page.data.courseId,'');assert.equal(page.data.courseSummary,'');
 assert(allText(render(profileMarkup(),page.data)).includes('当前岗位暂无已开放课程'));
 rows=[liveCourse(0),liveCourse(0,{id:'management-course',category:'经营管理'})];page.onShow();await flush();
 assert.equal(page.data.courseId,'management-course','无在学课程时优先总部经营课程');
 for(const [completed,label] of [[0,'开始学习'],[8,'回顾课程']]){
  rows=[liveCourse(completed)];page.onShow();await flush();
  assert(allText(render(profileMarkup(),page.data)).includes(label));
 }
});

test('个人页退出登录在独立按钮内水平、垂直居中，并沿用统一控件高度', () => {
  const styles = fs.readFileSync(path.join(__dirname, '../miniprogram/styles/profile.wxss'), 'utf8');
  const logout = styles.split('.profile-page .profile-logout{')[1].split('}')[0];
  for (const rule of ['display:flex','align-items:center','justify-content:center','text-align:center','min-height:var(--zs-control-height)']) {
    assert.ok(logout.includes(rule), rule);
  }
});

test('总部我的可逐行进入业务查询、未读消息、设置和账号隐私，退出需二次确认', async () => {
  const env = await setup('hq-admin', url => url === '/platform/messages/center/summary' ? { count: 105 } : undefined);
  const post = { ...env.post, orgType: 'headquarters' };
  env.auth.savePosts([post]);
  const profile = await env.open('/pages/profile/index');
  const click = async selector => {
    const control = await (await env.runtime.currentPage()).$(selector);
    assert.ok(control, selector);
    await control.tap();
    await flush();
    return getCurrentPages().at(-1);
  };
  const rows = flatten(render(profileMarkup(), profile.data));
  const buttons = rows.filter(n => n.tag === 'button');
  const byAction = action => buttons.find(n => n.attrs['data-action'] === action);
  assert.equal(rows.find(n => n.tag === 'brand-header').attrs.fixed, true);
  assert.ok(hasClass(buttons.find(n => n.attrs.bindtap === 'openHeadquartersQuery'), 'service-row'));
  assert.ok(hasClass(byAction('messages'), 'service-row'));
  assert.ok(hasClass(byAction('settings'), 'service-row'));
  assert.ok(allText([byAction('messages')]).includes('99+'));
  assert.equal(byAction('privacy'), undefined);
  assert.equal(buttons.at(-1).attrs.bindtap, 'logout');
  assert.ok(hasClass(buttons.at(-1), 'profile-logout'));
  assert.equal((await click('[bindtap="openHeadquartersQuery"]')).route, 'pages/headquarters/index');
  await env.runtime.callWxMethod('navigateBack');
  assert.equal((await click('[data-action="messages"]')).data.view, 'messages');
  await env.runtime.callWxMethod('navigateBack');
  const settings = await click('[data-action="settings"]');
  assert.equal(settings.route, 'pages/account/settings/index');
  assert.equal((await click('[bindtap="openPrivacy"]')).data.view, 'privacy');
  await env.runtime.callWxMethod('navigateBack', { delta: 2 });
  const http = require('../miniprogram/api/http');
  let confirmation;
  wx.showModal = options => { confirmation = options; };
  await click('[bindtap="logout"]');
  assert.equal(confirmation.title, '退出登录');
  confirmation.success({ cancel: true });
  assert.ok(http.token());
  assert.equal(getCurrentPages().at(-1), profile);
  await click('[bindtap="logout"]');
  confirmation.success({ confirm: true });
  assert.equal(http.token(), '');
  assert.equal(env.auth.currentApiPost(), null);
  assert.equal(getCurrentPages().at(-1).data.loggedIn, false);
});

test('切换账号或岗位后旧设置和待确认的退出操作失效，其余岗位保留原个人页', async () => {
  const env = await setup('hq-admin');
  const hq = { ...env.post, orgType: 'headquarters' };
  env.auth.savePosts([hq]);
  const profile = await env.open('/pages/profile/index');
  let confirmation;
  wx.showModal = options => { confirmation = options; };
  profile.logout();
  const settings = await env.open('/pages/account/settings/index');
  const replacement = { ...hq, postId: 'other', userId: '8', roleCode: 'finance' };
  env.auth.saveLogin({ accessToken: 'second-test-session', userId: '8' });
  env.auth.savePosts([replacement]);
  env.auth.switchPost(replacement.postId);
  confirmation.success({ confirm: true });
  assert.equal(env.auth.currentApiPost()?.postId, replacement.postId);
  settings.openPrivacy();
  await flush();
  assert.equal(getCurrentPages().at(-1).route, 'pages/profile/index');
  for (const post of [replacement, { ...replacement, orgType: 'store', roleCode: 'engineer' }]) {
    env.auth.savePosts([post]);
    const current = await env.open('/pages/profile/index');
    const nodes = flatten(render(profileMarkup(), current.data));
    const actions = nodes.filter(n => n.tag === 'button').map(n => n.attrs['data-action']);
    assert.ok(actions.includes('privacy') && actions.includes('messages'));
    assert.ok(!actions.includes('settings'));
    assert.ok(!nodes.find(n => n.tag === 'brand-header').attrs.fixed);
    const stale = await env.open('/pages/account/settings/index');
    assert.equal(stale.route, 'pages/profile/index');
  }
});

test('总部设置拒绝失配的选中岗位、账号和租户', async () => {
  const env = await setup('hq-admin');
  const post = { ...env.post, orgType: 'headquarters' };
  for (const [savedPost, selected] of [
    [post, 'revoked-post'],
    [{ ...post, userId: 'another-user' }, post.postId],
    [{ ...post, tenantId: 'another-tenant' }, post.postId]
  ]) {
    env.auth.savePosts([savedPost]);
    env.auth.switchPost(selected);
    const current = await env.open('/pages/account/settings/index');
    assert.equal(current.route, 'pages/profile/index');
  }
});
