const navigate=options=>require('../../../utils/page-navigation').open(options.url);
const P=require('../../../utils/platform-engineering');
const auth=require('../../../api/auth');
const http=require('../../../api/http');
const Job=require('../../../utils/organization');
const PTPage=require('../../../utils/platform-todos-page');
const WRPage=require('../../../utils/work-reports-page');
const scope=require('../workspace-scope');
const denied=e=>e?.postInvalid||[e?.code,e?.statusCode,e?.status].some(code=>[401,403,1103000002].includes(Number(code)));
// 工程工作台首页（纯 API 态）：项目统计/最近项目来自 engineering projects 接口，待办走平台待办中心；
// 本地账簿视图（build/workbench.home）已随生产剔除下线。
const emptyDesk=()=>({name:(auth.currentApiPost()||{}).name||'工程同事',date:'',
  stats:P.homeStats([],false),loaded:false,recent:null,projectCount:0});
module.exports={data:{eng:null,homeError:'',platformTodos:null,engReport:null},initHome(){PTPage.init(this);WRPage.init(this,'engReport','ENG');},showHome(){
  if(!auth.currentApiPost()||!P.online()){wx.switchTab({url:'/pages/profile/index'});return;}
  this.loadOnline();
  PTPage.refresh(this,false);
  this.loadEngReport();
},
invalidateHome(){this.loadGen=(this.loadGen||0)+1;this.invalidateEngReport();},
invalidateEngReport(){WRPage.invalidate(this,'engReport','ENG');},
loadEngReport(reportType=this.data.engReport?.reportType){
  if(!this.__workspaceVisible||this.data.workspaceView!=='home'||this.__workspaceScope!==scope())return;
  return WRPage.load(this,{key:'engReport',line:'ENG',reportType});
},
loadOnline(){
  this.syncWorkspaceScope?.();
  const loadGen=(this.loadGen=(this.loadGen||0)+1);
  const identity=scope();
  const current=()=>loadGen===this.loadGen && scope()===identity;
  if(!this.data.eng||this.deskScope!==identity){
    this.deskScope=identity;
    this.homeProfileName='';
    this.setData({eng:emptyDesk(),homeError:''});
  }
  http.get('/platform/profile/mine').then(profile=>{if(current()&&profile&&profile.nickname){this.homeProfileName=profile.nickname;this.setData({'eng.name':profile.nickname});}}).catch(e=>{
    if(current()&&denied(e)){this.clearWorkspaceAccess();this.setData({eng:emptyDesk(),homeError:e.message||e.msg||'当前工作身份无法查看'});}
  });
  return P.api.projects.overview().then(async summary=>{
    if(!current())return;
    const recent=summary.recent?P.listCards([summary.recent])[0]:null;
    this.setData({homeError:'',eng:{
      name:this.homeProfileName||(auth.currentApiPost()||{}).name||'工程同事',date:'',
      stats:P.homeStats([],true,summary),
      loaded:true,projectCount:summary.total,
      recent:recent?{name:recent.name,stage:recent.statusText,image:recent.image,status:recent.statusText,
        date:recent.actualStart||recent.date||'',progress:recent.progress>=0?recent.progress:null,
        progressKnown:recent.progress>=0,url:recent.url,overdue:0}:null
    }});
    const canCreate=await this.checkContractFiling(Job.apiContext(auth.currentApiPost()));
    if(current()&&this.data.workspaceView==='home')this.setData({canCreate});
  }).catch(e=>{
    if(!http.token()&&this.__workspaceScope===identity&&loadGen===this.loadGen&&!this.__disposed){this.syncWorkspaceScope();return;}
    if(!current())return;
    const unauthorized=denied(e);
    if(unauthorized)this.clearWorkspaceAccess();
    this.setData({eng:unauthorized?emptyDesk():(this.data.eng||emptyDesk()),homeError:(e&&e.message)||'工程数据加载失败，请重试'});
  });
},
retryLoad(){this.loadOnline();if(this.data.engReport?.status==='idle')this.loadEngReport();},
retryPlatformTodos(){PTPage.retry(this);},openPlatformTodo(e){PTPage.open(this,e);},
switchEngReportType(e){this.loadEngReport(e.detail?.type);},
retryEngReport(){this.loadEngReport();},
openContractFiling(){
  this.syncWorkspaceScope();
  if(this.data.workspaceView==='home'&&this.data.canCreate)return navigate({url:'/pages/build/projects/index?mode=filing'});
},
openStat(e){const filter=e.detail&&e.detail.filter;if(!['全部','在建','待开工','待交付'].includes(filter))return;const url='/pages/build/projects/index'+(filter==='全部'?'':'?filter='+encodeURIComponent(filter));return this.openWorkspaceUrl(url)||navigate({url});},
 openEngineering(e){const d=e.currentTarget.dataset,urls={projects:'/pages/build/projects/index',prepare:'/pages/build/projects/index?destination=prepare',schedule:'/pages/build/projects/index?destination=schedule',materials:'/pages/build/projects/index?destination=materials',store:'/pages/account/index?view=selection',todos:'/pages/build/projects/index?mode=tasks'};const url=d.url||urls[d.action]||(d.filter?'/pages/build/projects/index?filter='+encodeURIComponent(d.filter):'');if(url&&!this.openWorkspaceUrl(url))navigate({url});}};
