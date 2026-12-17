const home=require('./home/page'),projects=require('./projects/page');
const materials=require('./materials/page');
const scope=require('./workspace-scope');
const auth=require('../../api/auth'),http=require('../../api/http');
const engineering=()=>!!http.token()&&['engineer','project-manager'].includes(auth.currentApiPost()?.roleCode);
const indexFor={home:2,projects:8,materials:9};
const defaults=view=>({...home.data,...projects.data,...materials.data,workspaceView:view,view,workspaceEnabled:false,
 homeMounted:view==='home',projectsMounted:view==='projects',materialsMounted:view==='materials',navigationIndex:indexFor[view]});

// switchTab(我的) 会销毁工程 Page。只交接一次原列表的位置与筛选，不保存行数据、表单或凭据。
let profileBookmark;
const bookmarkScope=()=>JSON.stringify([scope(),http.currentUserId?.(),auth.currentApiPost()?.userId,auth.currentApiPost()?.permissions]);
function rememberList(page){
  profileBookmark=null;
  const d=page.data,view=d.workspaceView;
  if(!page.__workspaceVisible||!page.data.workspaceEnabled||page.__workspaceScope!==scope())return;
  let query;
  if(view==='projects'&&!d.creating&&!d.mode&&!d.destination&&d.allowed){
    query={filter:d.filter,keyword:d.keyword,expandedProjects:d.expandedProjects,moreSelected:d.moreSelected};
  }else if(view==='materials'&&d.materialPage){
    query={materialState:d.materialState,materialKeyword:d.materialKeyword,materialProjectFilter:d.materialProjectFilter};
  }else return;
  const key=page.workspaceKey(),position=page.__workspaceScroll[key];
  profileBookmark={view,query,key,position:position&&{...position},scope:bookmarkScope(),time:Date.now()};
}
function resumeList(page,view,options){
  const saved=profileBookmark;
  profileBookmark=null;
  if(!saved||saved.view!==view||!page.data.workspaceEnabled||saved.scope!==bookmarkScope()
    ||Date.now()-saved.time>300000||getCurrentPages().slice(-2)[0]?.route!=='pages/profile/index'
    ||page.route!=='pages/build/projects/index'||Object.keys(options).some(k=>k!=='destination'||options[k]!=='materials'))return;
  page.setData(saved.query);
  if(saved.position)page.__workspaceScroll[saved.key]=saved.position;
  // 新实例只有身份和查询条件，没有缓存数据；showProjectList 仍按原权限重新读取。
  if(view==='projects')page.__identity=scope();
}

// Both historical entry routes host this same build-subpackage workbench.
// Public Page lifecycles run only on native navigation, never on local tab changes.
module.exports=initial=>({
 ...home,...projects,...materials,data:defaults(initial),
 onLoad(options={}){
  const view=options.destination==='materials'?'materials':['home','projects'].includes(options.view)?options.view:initial;
  this.__workspaceScope=scope();this.__workspaceScroll={};
  this.setData({...defaults(view),workspaceEnabled:engineering()});
  this.initHome();
  if(view==='projects')this.applyProjectEntry(options);
  if(view==='materials')this.applyMaterialEntry(options);
  resumeList(this,view,options);
 },
 syncWorkspaceScope(){
  const identity=scope();
  if(this.__workspaceScope===identity)return;
  this.cancelWorkspaceScroll();
  this.__workspaceScope=identity;
  const view=this.data.workspaceView;
  this.invalidateHome();this.hideProjectList();this.stopMaterialRead();
  this.__platRows=[];this.__projectPage=0;this.__projectQuery='';this.__projectRevision='';this.__projectStale=false;this.__projectReadError=null;this.__workspaceScroll={};
  this.__homeVisited=false;this.__projectsVisited=false;this.homeProfileName='';
  this.setData({...defaults(view),workspaceEnabled:engineering()});
  const todoGeneration=this.__ptLoadGen||0;
  this.initHome();this.__ptLoadGen=todoGeneration+1;
  this.__disposed=false;this.__inactive=false;
 },
 clearWorkspaceAccess(){
  this.cancelWorkspaceScroll();this.cancelProjectSearch();
  this.__workspaceAccessGen=(this.__workspaceAccessGen||0)+1;
  this.invalidateHome();this.__projectLoadGen=(this.__projectLoadGen||0)+1;this.__projectFlight=null;
  this.__platRows=[];this.__projectPage=0;this.__projectQuery='';this.__projectRevision='';this.__projectStale=false;this.__projectReadError=null;this.__workspaceScroll={};this.clearMaterials();
  this.__homeVisited=false;this.__projectsVisited=false;this.homeProfileName='';
  const {navigationIndex,destination,selectedLabel,mode}=this.data;
  this.setData({...projects.data,navigationIndex,destination,selectedLabel,mode,eng:null,homeError:'',loading:false});
  const todoGeneration=this.__ptLoadGen||0;
  this.initHome();this.__ptLoadGen=todoGeneration+1;
 },
 onShow(){
  this.__workspaceVisit={};this.__workspaceVisible=true;this.__disposed=false;this.__inactive=false;
  this.syncWorkspaceScope();
  if(this.data.workspaceView==='home'){this.__homeVisited=true;this.showHome();}
  else if(this.data.workspaceView==='materials')this.loadMaterials();
  else{this.__projectsVisited=true;this.showProjectList();}
  clearInterval(this.__projectRefreshTimer);
  this.__skipProjectTick=false;
  this.__projectRefreshTimer=setInterval(()=>{
   if(!this.__workspaceVisible||this.data.workspaceView!=='projects')return;
   this.syncWorkspaceScope();
   if(!http.token()||!this.canRefreshVisibleProjects()){this.__skipProjectTick=false;return;}
   // 只在整页未变时让过一个 6 秒时隙；变更、重试、重新进入立即恢复。
   if(this.__skipProjectTick){this.__skipProjectTick=false;return;}
   return this.refreshOnline(false,true);
  },6000);
  this.__projectRefreshTimer?.unref?.();
  this.restoreWorkspaceScroll();
 },
 onHide(){this.__workspaceVisible=false;this.cancelWorkspaceScroll();clearInterval(this.__projectRefreshTimer);this.__homeVisited=false;this.__projectsVisited=false;this.__materialsNeedRefresh=true;this.invalidateHome();this.hideProjectList();this.stopMaterialRead();},
 onUnload(){this.__workspaceVisible=false;this.cancelWorkspaceScroll();clearInterval(this.__projectRefreshTimer);this.invalidateHome();this.disposeProjectList();this.stopMaterialRead();this.__ptLoadGen=(this.__ptLoadGen||0)+1;},
 ...require('./workspace-scroll'),
 hasWorkspaceSubpage(){return this.data.workspaceView==='projects'&&!!(this.data.mode||this.data.destination);},
 switchWorkspaceTab(tab){
  this.syncWorkspaceScope();
  if(tab.key==='profile'&&tab.native&&engineering()){rememberList(this);return false;}
  if(!engineering()||!['engineering','projects','materials'].includes(tab.key))return false;
  this.__skipProjectTick=false;
  if(tab.key!=='projects')this.cancelProjectSearch();
  if(tab.key!=='materials'){
   if(this.data.workspaceView==='materials')this.__materialsNeedRefresh=true;
   this.stopMaterialRead();
  }
  if(tab.key==='engineering'){
   this.setData({workspaceView:'home',view:'home',homeMounted:true,navigationIndex:2});
   if(!this.__homeVisited){this.__homeVisited=true;this.showHome();}
  }else if(tab.key==='materials'){
   this.setData({workspaceView:'materials',view:'materials',materialsMounted:true,navigationIndex:9});
   this.showMaterialPanel();
  }else{
   this.setData({workspaceView:'projects',view:'projects',projectsMounted:true,destination:'',selectedLabel:'',mode:'',navigationIndex:8});
   if(!this.__projectsVisited){this.__projectsVisited=true;this.showProjectList();}
  }
  this.restoreWorkspaceScroll();return true;
 },
 openWorkspaceUrl(url){
  this.syncWorkspaceScope();
  if(!engineering()||url.split('?')[0]!=='/pages/build/projects/index')return false;
  const options={};
  (url.split('?')[1]||'').split('&').filter(Boolean).forEach(pair=>{
   const [key,...value]=pair.split('=');if(['filter','destination','mode'].includes(key))options[key]=value.join('=');
  });
  if(options.destination==='materials'){
   this.applyMaterialEntry(options);
   this.switchWorkspaceTab({key:'materials'});
   return true;
  }
  this.stopMaterialRead();
  this.cancelProjectSearch();
  const previousQuery=this.data.filter+'\n'+this.data.keyword;
  this.applyProjectEntry(options);
  const changed=previousQuery!==this.data.filter+'\n';
  const needsRead=!this.__projectsVisited||changed;
  this.setData({workspaceView:'projects',view:'projects',projectsMounted:true,keyword:'',expandedProjects:false,
    ...(needsRead?{projectRequestPending:true}:{}),
    ...(changed?{cards:[],visibleCards:[],hasMoreProjects:false,error:''}:{})});
  this.restoreProjectExpansion();
  if(!changed)this.applyProjectFilters();
  if(needsRead){this.__projectsVisited=true;this.showProjectList();}
  this.restoreWorkspaceScroll();return true;
 },
 restoreNavigationState(){
  this.syncWorkspaceScope();
  if(this.data.workspaceView==='home')this.showHome();
  else if(this.data.workspaceView==='materials')this.loadMaterials();
  else{if(this.data.workspaceEnabled)this.setData({navigationIndex:8});this.showProjectList();}
 }
});
