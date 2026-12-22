const home=require('./home/page'),projects=require('./projects/page');
const materials=require('./materials/page');
const scope=require('./workspace-scope');
const auth=require('../../api/auth'),http=require('../../api/http');
const engineering=()=>!!http.token()&&['engineer','project-manager'].includes(auth.currentApiPost()?.roleCode);
const indexFor={home:2,projects:8,materials:9,profile:4};
const defaults=view=>({...home.data,...projects.data,...materials.data,workspaceView:view,view,workspaceEnabled:false,
 homeMounted:view==='home',projectsMounted:view==='projects',materialsMounted:view==='materials',profileMounted:view==='profile',profileIdentity:'',navigationIndex:indexFor[view]});

// Both historical entry routes host this same build-subpackage workbench.
// Public Page lifecycles run only on native navigation, never on local tab changes.
module.exports=initial=>({
 ...home,...projects,...materials,data:defaults(initial),
 onLoad(options={}){
  const view=options.destination==='materials'?'materials':['home','projects'].includes(options.view)?options.view:initial;
  this.__workspaceScope=scope();this.__workspaceScroll={};
  this.setData({...defaults(view),workspaceEnabled:engineering(),profileIdentity:engineering()?this.__workspaceScope:''});
  this.initHome();
  if(view==='projects')this.applyProjectEntry(options);
  if(view==='materials')this.applyMaterialEntry(options);
 },
 syncWorkspaceScope(){
  const identity=scope();
  if(this.__workspaceScope===identity)return;
  this.cancelWorkspaceScroll();
  this.__workspaceScope=identity;
  this.__workspaceProfileRecovery=null;
  const view=this.data.workspaceView;
  this.invalidateHome();this.hideProjectList();this.stopMaterialRead();
  this.__platRows=[];this.__projectPage=0;this.__projectQuery='';this.__projectRevision='';this.__projectStale=false;this.__projectReadError=null;this.__workspaceScroll={};
  this.__homeVisited=false;this.__projectsVisited=false;this.homeProfileName='';
  this.setData({...defaults(view),workspaceEnabled:engineering(),profileIdentity:engineering()?this.__workspaceScope:''});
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
  this.setData({...projects.data,navigationIndex,destination,selectedLabel,mode,profileIdentity:this.workspaceProfileRecoveryActive()?this.__workspaceScope:'',eng:null,homeError:'',loading:false});
  const todoGeneration=this.__ptLoadGen||0;
  this.initHome();this.__ptLoadGen=todoGeneration+1;
 },
 onShow(){
  this.__workspaceVisit={};this.__workspaceVisible=true;this.__disposed=false;this.__inactive=false;
  this.syncWorkspaceScope();
  if(this.data.workspaceView==='home'){this.__homeVisited=true;this.showHome();}
  else if(this.data.workspaceView==='materials')this.loadMaterials();
  else if(this.data.workspaceView==='projects'){this.__projectsVisited=true;this.showProjectList();}
  else if(!engineering())wx.switchTab({url:'/pages/profile/index'});
  clearInterval(this.__projectRefreshTimer);
  this.__skipProjectTick=false;
  this.__lastProjectRefreshInteraction=this.__projectInteractionToken||0;
  this.__projectRefreshTimer=setInterval(()=>{
   if(!this.__workspaceVisible||this.data.workspaceView!=='projects')return;
   this.syncWorkspaceScope();
   if(!http.token()||!this.canRefreshVisibleProjects()){this.__skipProjectTick=false;return;}
   // 低频保活，交互期间不刷新，避免列表跳动和无效请求。
   if(this.__skipProjectTick){this.__skipProjectTick=false;return;}
   // Each interaction suppresses at most the next quiet refresh. This is
   // deterministic in WeChat and keeps the polling interval itself low.
   if((this.__projectInteractionToken||0)!==(this.__lastProjectRefreshInteraction||0)){
    this.__lastProjectRefreshInteraction=this.__projectInteractionToken||0;
    return;
   }
   return this.refreshOnline(false,true);
  },30000);
  this.__projectRefreshTimer?.unref?.();
  this.restoreWorkspaceScroll();
 },
 onHide(){this.__workspaceVisible=false;this.cancelWorkspaceScroll();clearInterval(this.__projectRefreshTimer);this.__homeVisited=false;this.__projectsVisited=false;this.__materialsNeedRefresh=true;this.invalidateHome();this.hideProjectList();this.stopMaterialRead();},
 onUnload(){this.__workspaceVisible=false;this.cancelWorkspaceScroll();clearInterval(this.__projectRefreshTimer);this.invalidateHome();this.disposeProjectList();this.stopMaterialRead();this.__ptLoadGen=(this.__ptLoadGen||0)+1;},
 ...require('./workspace-scroll'),
 hasWorkspaceSubpage(){return this.data.workspaceView==='projects'&&!!(this.data.mode||this.data.destination);},
 switchWorkspaceTab(tab){
  this.syncWorkspaceScope();
  if(!engineering()||!['engineering','projects','materials','profile'].includes(tab.key))return false;
  if(this.workspaceProfileRecoveryActive())return true;
  const wasHome=this.data.workspaceView==='home';
  if(wasHome&&(tab.key==='projects'||tab.key==='materials'))this.invalidateEngReport();
  this.__skipProjectTick=false;
  if(tab.key!=='projects')this.cancelProjectSearch();
  if(tab.key!=='materials'){
   if(this.data.workspaceView==='materials')this.__materialsNeedRefresh=true;
   this.stopMaterialRead();
  }
  if(tab.key==='profile'){
   // Retire hidden requests, but keep the verified same-role list and its scroll anchor.
   if(wasHome){
    this.invalidateHome();
    this.__homeVisited=!!this.data.eng?.loaded;
   }else if(this.data.workspaceView==='projects'){
    if(this.__projectStale||this.__projectFlight&&!this.__projectFlight.quiet||!this.data.allowed)this.__projectsVisited=false;
    this.hideProjectList();
   }
   this.setData({workspaceView:'profile',view:'profile',profileMounted:true,profileIdentity:this.__workspaceScope,navigationIndex:4});
  }else if(tab.key==='engineering'){
   this.setData({workspaceView:'home',view:'home',homeMounted:true,navigationIndex:2});
   if(!this.__homeVisited){this.__homeVisited=true;this.showHome();}
   else if(!wasHome)this.loadEngReport();
  }else if(tab.key==='materials'){
   this.setData({workspaceView:'materials',view:'materials',materialsMounted:true,navigationIndex:9});
   this.showMaterialPanel();
  }else{
   this.__inactive=false;
   this.setData({workspaceView:'projects',view:'projects',projectsMounted:true,destination:'',selectedLabel:'',mode:'',navigationIndex:8});
   if(!this.__projectsVisited){this.__projectsVisited=true;this.showProjectList();}
   else if(this.data.creating&&this.data.filingMode==='loading'&&!this.__filingRequest)this.searchFiling();
  }
  this.restoreWorkspaceScroll();return true;
 },
 openWorkspaceUrl(url){
  this.syncWorkspaceScope();
  if(!engineering()||url.split('?')[0]!=='/pages/build/projects/index')return false;
  if(this.workspaceProfileRecoveryActive())return true;
  const options={};
  (url.split('?')[1]||'').split('&').filter(Boolean).forEach(pair=>{
   const [key,...value]=pair.split('=');if(['filter','destination','mode'].includes(key))options[key]=value.join('=');
  });
  if(options.destination==='materials'){
   this.applyMaterialEntry(options);
   this.switchWorkspaceTab({key:'materials'});
   return true;
  }
  if(this.data.workspaceView==='home')this.invalidateEngReport();
  this.stopMaterialRead();
  this.cancelProjectSearch();
  const previousQuery=this.data.filter+'\n'+this.data.keyword;
  this.applyProjectEntry(options);
  const changed=previousQuery!==this.data.filter+'\n';
  const needsRead=!this.__projectsVisited||changed;
  this.__inactive=false;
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
  else if(this.data.workspaceView==='projects'){if(this.data.workspaceEnabled)this.setData({navigationIndex:8});this.showProjectList();}
 },
 workspaceProfileRecoveryActive(){return this.__workspaceProfileRecovery?.scope===scope();},
 profilePostRecovery(event){
  const id=String(event.invalidPostId||'');
  if(event.phase==='begin'){
   if(!event.visible||this.data.workspaceView!=='profile'||!id||id!==String(http.currentPostId())||!engineering())return;
   this.__workspaceProfileRecovery={id,scope:scope()};
   // The pane handles the existing identity prompt. Invalidate retained engineering data before another tab can reveal it.
   this.clearWorkspaceAccess();
  }else{
   if(this.__workspaceProfileRecovery?.id!==id)return;
   if(event.status!=='retry')this.__workspaceProfileRecovery=null;
  }
  this.selectComponent?.('#engineering-profile')?.receivePostRecovery(event);
 }
});
