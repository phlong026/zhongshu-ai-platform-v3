const Home=require('../../utils/home-metrics');
const Business=require('../../utils/business-home-period');
const financeService=()=>require('../../utils/finance-home-period');
const http=require('../../api/http');
const auth=require('../../api/auth');
const shanghaiTime=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,16).replace('T',' ');
const businessReuseMs=20000;
const validMonth=value=>/^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const partition=(metrics,period)=>Object.fromEntries(Object.entries(metrics).filter(([key])=>financeService().periodic(key)===period));
function context(component){
 const post=http.token()?auth.currentApiPost():null,role=component.properties.role,month=component.data.month;
 const finance=role==='finance'&&component.properties.financeSelection?.range?component.properties.financeSelection:null;
 const business=role==='business'&&!!component.properties.businessPeriod,range=component.data.businessRange;
 const identity=JSON.stringify([http.sessionGeneration(),http.currentUserId?.()||'',http.tenantId?.()||'',post?.userId||'',post?.tenantId||'',post?.orgId||'',post?.postId||'',post?.roleCode||'',post?.orgType||'',role,
  ...((business||finance)?[http.currentPostId?.(),post?.teamId,post?.lead,post?.permissions]:[])]);
 const businessDay=business?shanghaiTime().slice(0,10):'';
 return {post,role,month,key:JSON.stringify([identity,finance||(business?[range,businessDay]:month)]),business,range,identity,finance,businessDay};
}
Component({
 properties:{dashboard:Boolean,businessPeriod:Boolean,financeSelection:{type:Object,value:null,observer(){if(this.__attached&&!this.__hidden)this.load();}},suspended:{type:Boolean,value:false,observer(value){
  if(value){this.__flight=null;return;}
  const period=this.properties.period;
  if(validMonth(period)&&period!==this.data.month)this.setData({month:period});
  this.load();
 }},role:{type:String,value:'business',observer(){if(this.__attached&&!this.__hidden)this.load();}},period:{type:String,value:'',observer(value){if(validMonth(value)&&value!==this.data.month){this.setData({month:value});if(this.__attached&&!this.__hidden)this.load();}}}},
 data:{month:'',monthLabel:'',board:null,loading:false,error:'',lastSuccess:'',tab:'operating',detailsExpanded:false,
  businessRange:'month',businessWindow:null,financeWindow:null},
 lifetimes:{attached(){this.__attached=true;this.__hidden=false;this.setData({month:validMonth(this.properties.period)?this.properties.period:Home.currentPeriod()});return this.load();},detached(){this.__attached=false;this.__flight=null;}},
 pageLifetimes:{show(){this.__hidden=false;if(this.__attached)return this.load();},hide(){this.__hidden=true;this.__flight=null;}},
 methods:{
  // Custom owner layout consumes the very same scope/month-guarded response.
  publish(patch,result){
   this.setData(patch);
   if(this.properties.dashboard)this.triggerEvent('overview',{month:this.data.month,loading:this.data.loading,
    error:this.data.error,clear:!!patch.board&&!result,result:result||null});
  },
  load({rangeOnly=false}={}){
   if(!this.__attached||this.__hidden||this.properties.suspended)return;
   const ctx=context(this);
   const {post,role,month,key,business}=ctx;
   if(this.__flight?.key===key)return this.__flight.promise;
   if(ctx.finance)return this.loadFinance(ctx);
   if(business)return this.loadBusiness(ctx,rangeOnly);
   const patch={loading:!!post,error:post?'':'登录后查看业务数据',monthLabel:role==='finance'?month.replace('-','年')+'月':month};
   // A visible board belongs to one identity, role and month. Refresh it in place.
   if(this.__scope!==key||!this.data.board)Object.assign(patch,{board:Home.view(role),lastSuccess:'',detailsExpanded:false});
   this.__scope=key;this.publish(patch);
   if(!post){this.__flight=null;return;}
   const flight={key,promise:null};this.__flight=flight;
   const alive=()=>{
    if(!this.__attached||this.__hidden||this.properties.suspended||this.__flight!==flight)return false;
    const now=context(this);
    if(now.key===key)return true;
    // Identity can change while the request is pending, before another show event.
    this.__scope=now.key;this.publish({board:Home.view(now.role),loading:false,lastSuccess:'',detailsExpanded:false,error:now.post?'':'登录后查看业务数据'});
    return false;
   };
   flight.promise=(async()=>{
    try{const result=await Home.load(role,month);if(alive()){
     if(!result?.metrics||result.period&&result.period!==month||result.role&&result.role!==role)throw Error('业务概览响应不完整');
     this.publish({board:Home.view(role,result),loading:false,error:'',lastSuccess:shanghaiTime()},result);
    }}
    catch(error){
     if(alive()){
      const denied=!error?.silent&&(error?.postInvalid||[error?.code,error?.statusCode,error?.status].some(code=>[401,403,1103000002].includes(Number(code))));
      this.publish({loading:false,error:error?.silent?'':denied?'当前身份无法查看业务数据':this.data.lastSuccess?'概览暂时无法加载，显示上次数据':'概览暂时无法加载',...(denied?{board:Home.view(role),lastSuccess:'',detailsExpanded:false}:{})});
     }
    }finally{if(this.__flight===flight)this.__flight=null;}
   })();
   return flight.promise;
  },
  changeMonth(e){const value=e.detail.value;if(!validMonth(value)||value===this.data.month)return;this.setData({month:value});this.load();this.triggerEvent('monthchange',{value});},
  loadBusiness({post,range,identity,key,businessDay},rangeOnly){
   const cacheScope=JSON.stringify([identity,businessDay]);
   if(this.__businessCacheScope!==cacheScope)this.clearBusinessCache();
   this.__businessCacheScope=cacheScope;
   const allowed=Business.canRead(post);
   const cached=rangeOnly&&allowed&&this.__businessCache?.get(range);
   if(cached&&cached.expires>Date.now()){
    this.__flight=null;this.__scope=key;
    this.publish({board:Business.board(cached.metrics,this.__businessCurrent?.metrics),businessWindow:cached.window,
     loading:false,error:'',lastSuccess:cached.success});
    return;
   }
   const loading={loading:allowed,error:allowed?'':post?'当前身份无法查看业务数据':'登录后查看业务数据'};
   if(!allowed||this.__scope!==key||!this.data.board)Object.assign(loading,{
    board:Business.board({},this.__businessCurrent?.metrics),businessWindow:null,lastSuccess:''
   });
   this.__scope=key;
   this.publish(loading);
   if(!allowed){this.clearBusinessCache();this.__flight=null;return;}
   const includeCurrent=!rangeOnly||!this.__businessCurrent;
   const version=this.__businessVersion=(this.__businessVersion||0)+1;
   const flight={key,promise:null};this.__flight=flight;
   const denied=error=>{
    if(!Business.denied(error))return false;
    const now=context(this);
    // A cached view is not a new permission check. A late denial still applies to this
    // viewing authority unless a newer server read has explicitly validated it.
    if(now.business&&now.identity===identity&&now.businessDay===businessDay&&this.__businessVerified<=version){
     this.clearBusinessCache();
     this.__flight=null;this.__scope=now.key;
     if(this.__attached)this.publish({board:Business.board(),businessWindow:null,loading:false,lastSuccess:'',
      error:'当前身份无法查看业务数据'});
    }
    return true;
   };
   const alive=()=>{
    if(!this.__attached||this.__hidden||this.properties.suspended||this.__flight!==flight)return false;
    const now=context(this);
    if(now.key===key)return true;
    this.clearBusinessCache();
    this.__scope=now.key;
    this.publish({board:now.business?Business.board():Home.view(now.role),businessWindow:null,loading:false,lastSuccess:'',
     error:!now.post?'登录后查看业务数据':now.identity===identity?'统计日期已变化，请重新加载':'工作身份已变化，请重新加载'});
    return false;
   };
   flight.promise=(async()=>{
    try{
     const payload=await Business.home(http,range,includeCurrent);
     if(!alive())return;
     const {window,metrics}=Business.readOverview(payload,range,includeCurrent,businessDay);
     this.__businessVerified=version;
     if(includeCurrent)this.__businessCurrent={window,metrics};
     const success=shanghaiTime();
     if(!this.__businessCache)this.__businessCache=new Map();
     this.__businessCache.set(range,{window,metrics,expires:Date.now()+businessReuseMs,success});
     this.publish({board:Business.board(metrics,this.__businessCurrent?.metrics),businessWindow:window,
      loading:false,error:'',lastSuccess:success});
    }catch(error){
     if(denied(error)||!alive())return;
     if(Business.unavailable(error)){
      // Older servers can keep current reminders, but their monthly numbers never stand in for an interval.
      if(!this.__businessCurrent&&(post.roleCode==='sales'||post.lead===true))try{
       const legacyMonth=Home.currentPeriod(),legacy=await Home.load('business',legacyMonth);
       if(!alive())return;
       if(legacy?.role==='business'&&legacy.period===legacyMonth&&legacy.metrics)this.__businessCurrent={window:null,metrics:legacy.metrics};
      }catch(fallbackError){if(denied(fallbackError))return;}
      if(!alive())return;
      this.publish({board:Business.board({},this.__businessCurrent?.metrics),businessWindow:null,loading:false,
       error:'当前服务暂不支持日周月年统计',lastSuccess:''});
      return;
     }
     this.publish({loading:false,error:error?.silent?'':this.data.lastSuccess?
      '概览暂时无法加载，显示上次数据':'概览暂时无法加载'});
    }finally{if(this.__flight===flight)this.__flight=null;}
   })();
   return flight.promise;
  },
  clearBusinessCache(){this.__businessCacheScope=null;this.__businessCurrent=null;this.__businessCache=null;this.__businessVerified=0;},
  loadFinance({post,key,identity,finance}){
   const Finance=financeService();
   if(this.__financeIdentity!==identity){this.__financeIdentity=identity;this.__financeCurrent=null;}
   const includeCurrent=!this.__financeCurrent||this.__financeCurrent.asOf!==finance.asOf||this.__scope===key;
   const allowed=Finance.canRead(post);
   this.__scope=key;
   const current=()=>this.__financeCurrent?.asOf===finance.asOf?this.__financeCurrent.metrics:{};
   const pendingBoard=()=>{
    const board=Home.view('finance',{metrics:allowed?current():{},oldReceivableView:this.__financeCurrent?.old});
    // 保留上一屏退款行的布局，不拿旧金额充当新期间数据，也不因未知而多出退款行。
    const previous=allowed&&this.__financeCurrent?.asOf===finance.asOf&&this.data.board;
    board.showClientRefund=!!previous?.showClientRefund;board.showExpenseRefund=!!previous?.showExpenseRefund;
    return board;
   };
   this.publish({board:pendingBoard(),financeWindow:null,
    loading:allowed,error:allowed?'':'当前岗位无法查看财务数据',lastSuccess:''});
   if(!allowed){this.__financeCurrent=null;this.__flight=null;return;}
   const flight=this.__flight={key};
   const alive=()=>{
    if(!this.__attached||this.__hidden||this.properties.suspended||this.__flight!==flight)return false;
    if(context(this).key===key)return true;
    this.__financeCurrent=null;
    this.publish({board:Home.view('finance'),financeWindow:null,loading:false,error:'工作身份已变化，请重新加载'});
    return false;
   };
   return flight.promise=(async()=>{
    try{
     const result=await Finance.home(finance,includeCurrent);
     if(!alive())return;
     const window=Finance.windowOf(result,finance);
     if(!Home.groups.finance.primary.concat(['clientRefund','expenseRefund']).every(k=>Home.metric(k,result.metrics?.[k],'finance').known)
      ||includeCurrent&&!result.metrics?.payable)throw Error('财务概览响应不完整');
     if(includeCurrent)this.__financeCurrent={asOf:finance.asOf,metrics:partition(result.metrics,false),old:result.oldReceivableView};
     this.publish({board:Home.view('finance',{...result,metrics:{...current(),...partition(result.metrics,true)},oldReceivableView:this.__financeCurrent?.old}),financeWindow:window,
      loading:false,error:'',lastSuccess:shanghaiTime()});
    }catch(error){
     if(!alive())return;
     if(Business.unavailable(error)&&!Business.denied(error)&&!this.__financeCurrent)try{
      const legacy=await Home.load('finance',finance.asOf.slice(0,7));
      if(!alive())return;
      if(legacy?.role==='finance'&&legacy.period===finance.asOf.slice(0,7)&&legacy.metrics)
       this.__financeCurrent={asOf:finance.asOf,metrics:partition(legacy.metrics,false),old:legacy.oldReceivableView};
     }catch(fallback){if(Business.denied(fallback))error=fallback;}
     if(!alive())return;
     if(Business.denied(error))this.__financeCurrent=null;
     this.publish({board:pendingBoard(),
      loading:false,error:error?.silent?'':Business.denied(error)?'当前岗位无法查看财务数据':
       Business.unavailable(error)?'当前服务暂不支持日周月年统计':'财务概览暂时无法加载',financeWindow:null});
    }finally{if(this.__flight===flight)this.__flight=null;}
   })();
  },
  changeFinanceRange(e){this.triggerEvent('rangechange',{value:e.detail?.value??e.currentTarget.dataset.range});},
  changeBusinessRange(e){
   const value=e.detail?.value??e.currentTarget.dataset.range;
   if(!Business.validRange(value)||value===this.data.businessRange)return;
   this.setData({businessRange:value});return this.load({rangeOnly:true});
  },
  metric(e){
   const metricKey=e.currentTarget.dataset.key;
   if(!this.data.board?.metrics[metricKey]?.known)return;
   const {business,key,post,finance}=context(this);
   let url=Home.detailUrl(this.properties.role,metricKey,this.data.month);
   if(finance){
    const Finance=financeService();
    if(this.__scope!==key||!Finance.canRead(post))return;
    if(Finance.periodic(metricKey)){
     if(!this.data.financeWindow)return;
     url+=Finance.query(this.data.financeWindow);
    }else url=Home.detailUrl('finance',metricKey,finance.asOf.slice(0,7));
   }
   if(business){
    if(this.__scope!==key||!Business.canRead(post))return;
    const isCurrent=Business.currentKeys.includes(metricKey);
    const window=isCurrent?this.__businessCurrent?.window:this.data.businessWindow;
    if(window)url=Business.detailUrl(metricKey,window);
    else if(!isCurrent||!this.__businessCurrent)return;
   }
   require('../../utils/page-navigation').open(url);
  },
  openCashLedger(){
   if(this.properties.role!=='owner'||!http.token())return;
   require('../../utils/page-navigation').open('/pages/admin/cash-ledger/index?period='+encodeURIComponent(this.data.month));
  },
  toggleDetails(){if(this.data.board?.hasDetails)this.setData({detailsExpanded:!this.data.detailsExpanded});},
  switchTab(e){this.setData({tab:e.currentTarget.dataset.tab});}
 }
});
