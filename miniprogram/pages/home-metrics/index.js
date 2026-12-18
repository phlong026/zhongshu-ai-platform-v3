const OwnerDisplay=require('./owner-display');
const Business=require('../../utils/business-home-period');
const sourceUrl=require('../../utils/home-source-url');
const Home=require('../../utils/home-metrics'),http=require('../../api/http'),auth=require('../../api/auth');
const nav=require('../../utils/page-navigation');
const apiScope=require('../../utils/api-scope');
const validMonth=value=>/^\d{4}-(0[1-9]|1[0-2])$/.test(value||'');
const queryIdentity=(page,scope=apiScope())=>JSON.stringify([scope,page.role,page.key,page.data.period,!!page.overdueOnly,
 page.businessWindow?.range,page.businessWindow?.asOf,page.ownerWindow?.range,page.ownerWindow?.asOf,page.financeWindow?.range,page.financeWindow?.asOf]);
const empty={rows:[],more:false,selected:null,note:'',saving:false,metric:null,noteText:'',showDefinition:false,lastSuccess:'',stale:false,ready:false,intervalLabel:''};
const denied=error=>error?.postInvalid||[error?.code,error?.statusCode,error?.status].some(code=>[401,403,1103000002].includes(Number(code)));
const dateSources={UNDATED:'未约定财务到期日',FINANCE_REGISTERED:'财务登记到期日',ENGINEERING_ESTIMATE:'工程节点估算到期日',CONTRACT_TRIGGER:'合同正式触发到期日'};
function financeCaption(row,monthly) {
 const stages={SIGN_AFTER:'签约后',BASE_DONE:'基础完成',CAP_DONE:'封顶',START:'开工',TOPPING:'封顶'};
 const states={REGISTERED:'已登记',OPEN:'未结清',PARTIAL:'部分结清',PAID:'已付款',CANCELLED:'已取消',CONFIRMED:'已确认'};
 const raw=String(row.subtitle||'').trim();
 const kind=row.source_type==='receivable'?'合同期次':row.source_type==='project-receivable'?'工程原约定':'';
 const label=kind?(/^STAGE_\d+$/.test(raw)?'':stages[raw]||raw):states[raw]||raw;
 const prefix={FINANCE_REGISTERED:'财务到期日',ENGINEERING_ESTIMATE:'工程预计到期',UNDATED:'未约定到期日'}[row.date_source];
 const when=prefix||(!row.date?(monthly?'实际日期待核':'无约定日期'):'');
 return [kind,label!==row.title&&label!==kind?label:'',when].filter(Boolean).join(' · ');
}
Page({
 data:{ownerMode:false,title:'业务明细',period:'',monthly:false,loading:false,error:'',...empty},
 onLoad(o={}){
  this.role=o.role;this.key=o.metric;
  const ownerMode=this.role==='owner';
  const ranged=o.range!==undefined||o.asOf!==undefined;
  this.ownerRequested=ownerMode&&ranged;
  const OwnerPeriod=this.ownerPeriod=this.ownerRequested?require('../../utils/owner-home-period'):null;
  this.ownerWindow=this.ownerRequested&&OwnerPeriod.canReadKey(this.key)&&OwnerPeriod.validRange(o.range)&&
   OwnerPeriod.validAnchor(o.asOf)?{range:o.range,asOf:o.asOf}:null;
  this.financeRequested=ranged&&this.role==='finance';
  this.financeWindow=this.financeRequested&&require('../../utils/finance-home-period').periodic(this.key)&&Business.validRange(o.range)&&
   Business.validAnchor(o.asOf)?{range:o.range,asOf:o.asOf}:null;
  this.businessRequested=ranged&&!ownerMode&&!this.financeRequested;
  const businessKey=this.businessRequested&&this.role==='business'&&
   (Business.periodKeys.includes(this.key)||Business.currentKeys.includes(this.key));
  this.businessWindow=businessKey&&Business.validRange(o.range)&&Business.validAnchor(o.asOf)?{range:o.range,asOf:o.asOf}:null;
  this.businessEntryDate=this.businessWindow?.asOf||'';
  this.overdueOnly=ownerMode&&this.key==='dueReceipt'&&o.overdue==='1';
  const title=(this.ownerRequested&&OwnerPeriod.labels[this.key])||(businessKey&&Business.labels[this.key])||(ownerMode&&OwnerDisplay.titles[this.key])||Home.metric(this.key,null,this.role).label||'业务明细';
  this.setData({ownerMode,canRegisterVisit:this.role==='business'&&['sales','sales-lead'].includes((auth.currentApiPost()||{}).roleCode),
   ownerPeriodMode:this.ownerRequested,fixedPeriod:this.ownerRequested||this.financeRequested,key:this.key,title:this.overdueOnly?'逾期待收':title,historicalLimit:this.businessEntryDate.slice(0,7),
   period:this.financeWindow?this.financeWindow.asOf.slice(0,7):this.ownerWindow?this.ownerWindow.asOf.slice(0,7):this.businessWindow?this.businessEntryDate.slice(0,7):validMonth(o.period)?o.period:Home.currentPeriod()});
 },
 onShow(){this.__disposed=false;this.load();},onHide(){this.__generation=(this.__generation||0)+1;this.closeDefinition();},onUnload(){this.__disposed=true;this.__generation=(this.__generation||0)+1;},
 onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh());},
 async load(append=false){
  const post=auth.currentApiPost(),scope=apiScope(),period=this.data.period,{role,key,overdueOnly}=this;
  const identity=queryIdentity(this,scope);
  if(append&&this.__identity===identity&&(this.data.loading||!this.data.more||this.data.stale))return;
  const generation=this.__generation=(this.__generation||0)+1;
  if(this.__identity!==identity){
   this.__identity=identity;this.__page=0;this.__receivableMode=null;this.__failedAppend=false;append=false;
   this.setData(empty);
  }
  if(!scope||!post){this.setData({...empty,loading:false,error:'请登录后查看业务明细'});return;}
  const finance=this.financeWindow,business=this.businessWindow,owner=this.ownerWindow,OwnerPeriod=this.ownerPeriod;
  const Finance=finance?require('../../utils/finance-home-period'):null;
  if(this.ownerRequested&&(!owner||!OwnerPeriod.canRead(post))){
   this.setData({...empty,loading:false,error:owner?'当前身份无法查看老板指标':'统计期间无效，请从老板工作台重新进入'});
   return;
  }
  if(this.financeRequested&&(!finance||!Finance.canRead(post))){
   this.setData({...empty,loading:false,error:'当前岗位或财务统计期间无效，请从财务工作台重新进入'});
   return;
  }
  if(this.businessRequested&&(!business||!Business.canRead(post))){
   this.setData({...empty,loading:false,error:business?'当前身份无法查看业务明细':'统计期间无效，请从业务工作台重新进入'});
   return;
  }
  let page=append?this.__page+1:1;
  const alive=()=>{
   if(this.__disposed||generation!==this.__generation||identity!==queryIdentity(this,scope))return false;
   if(scope===apiScope())return true;
   this.__page=0;this.__receivableMode=null;this.__failedAppend=false;
   this.setData({...empty,loading:false,error:'工作身份已变化，请重新加载'});
   return false;
  };
  this.setData({loading:true,error:'',financeMode:role==='finance'});
  try{
   const result=finance?await Finance.details(key,page,finance):owner?await OwnerPeriod.details(http,key,page,owner):business?await Business.details(http,key,page,business):overdueOnly?
    await Home.overduePage(period,page,alive):await Home.details(role,period,key,page);
   if(!alive())return;
   if(!result)throw Error('明细数据不完整');
   const window=finance?Finance.windowOf(result,finance):owner?OwnerPeriod.readDetail(result,key,page,owner):business&&Business.readDetail(result,key,page,business);
   if(finance&&(result.key!==key||result.monthly!==true||result.page!==page||result.pageSize!==30||
    !Array.isArray(result.rows)||!Home.metric(key,result,role).known||
    result.rows.length!==Math.max(0,Math.min(30,Number(result.total)-(page-1)*30))||
    result.rows.some(r=>!Finance.canReadRecord(key,r.source_type)||!Business.numberId(r.id)||r.id!==r.source_id||
     !Business.inside(r.date,window)||typeof r.amount_cents!=='string'||!(/^-?\d+$/).test(r.amount_cents))))
    throw Error('财务明细与所选期间或原单不符');
   if(overdueOnly)page=result.page;
   const more=overdueOnly?result.more:page*result.pageSize<Number(result.total);
   if(!Array.isArray(result?.rows)||result.period&&result.period!==period||result.page&&Number(result.page)!==page)throw Error('明细响应与当前月份或页码不符');
   const mode=Home.agreementMetric(key)?(Home.confirmsReceivableView(result)?'verified':'compat'):null;
   if(append&&mode!==this.__receivableMode){
    // Different read formats can have different rows and offsets; page 2 is not a valid replacement for page 1.
    this.__page=0;this.__receivableMode=null;this.__failedAppend=false;
    this.setData({...empty,loading:true});
    return this.load();
   }
   const oldReceivableView=mode==='compat';
   const fresh=result.rows.map(r=>{
    const projectOverviewOnly=oldReceivableView&&r.source_type==='project-receivable';
    const visible=projectOverviewOnly?{...r,stage_id:null,agreement_term_id:null,amount:null,amount_cents:null}:r;
    let url=finance?Finance.original(key,r.source_type,r.source_id,window):business&&key==='customerNet'?Business.cashUrl(r,window):sourceUrl(r,role,key,period,post.roleCode,projectOverviewOnly);
    if(owner&&url&&(key==='customerNet'||key==='projectDueAmount'))url+=OwnerPeriod.query(window)+(key==='projectDueAmount'?OwnerPeriod.dueQuery(r):'');
    return {...visible,key:r.source_type+':'+r.id,
     amountText:(visible.amount_cents??visible.amount)==null?'':Home.money(visible.amount_cents??visible.amount,false).value,
     dateSource:dateSources[r.date_source]||'',
     ownerMeta:this.data.ownerMode?(owner&&key==='projectDueAmount'&&!r.project_id?'未关联工程 · ':'')+
       OwnerDisplay.detail(r,key,this.data.title,dateSources[r.date_source],result.monthly):'',
     url,
     action:projectOverviewOnly?'查看项目款项':r.source_type==='budget'?'核对预算':key==='materialPayableReview'||role==='owner'||(role==='business'&&['receipt','refund'].includes(r.source_type))?'查看原单':'进入办理'};
   });
   // The shared row appends the date itself. Finance puts the stage and its basis on the same line.
   if(role==='finance')for(const row of fresh)row.dateSource=financeCaption(row,result.monthly);
   const rows=append?[...this.data.rows,...fresh]:fresh;
   const facts=(business||owner||finance)&&JSON.stringify([String(result.total),String(result.centsExact??result.cents),result.unclassifiedCount]);
   if((business||owner||finance)&&(new Set(rows.map(row=>row.key)).size!==rows.length||append&&facts!==this.__businessFacts)){
    this.__page=0;
    this.__failedAppend=false;
    this.setData({...empty,loading:false,error:'明细列表已变化，请重新加载'});
    return;
   }
   this.__page=page;this.__receivableMode=mode;this.__businessFacts=facts;
   const lastSuccess=new Date(Date.now()+8*3600000).toISOString().slice(0,16).replace('T',' ');
   const metric=owner?OwnerPeriod.metric(key,result,Home.confirmsReceivableView(result)):Home.metric(key,result,role,oldReceivableView);
   this.setData({rows,intervalLabel:window&&result.monthly?window.label:'',monthly:result.monthly,
    noteText:typeof result.note==='string'?result.note.trim():'',metric,loading:false,more,lastSuccess,ready:true,stale:false});
  }catch(e){if(alive()){
   const forbidden=denied(e)||finance&&Business.denied(e)||business&&Business.denied(e)||owner&&OwnerPeriod.denied(e);
   this.__failedAppend=append&&!forbidden;
   if(forbidden){this.__page=0;this.__receivableMode=null;}
   this.setData({loading:false,...(forbidden?empty:{stale:this.data.ready&&!append}),error:(business||owner||finance)&&Business.unavailable(e)?'当前服务暂不支持该期间明细':e.message||e.msg||'明细加载失败，请重试'});
  }}
 },
 openDefinition(){if(this.data.noteText&&this.__identity===queryIdentity(this))this.setData({showDefinition:true});},
 closeDefinition(){if(this.data.showDefinition)this.setData({showDefinition:false});},
 more(){return this.load(true);},retry(){return this.load(this.__failedAppend);},
 month(e){
  const value=e.detail.value;
  if(this.data.fixedPeriod||!validMonth(value)||value===this.data.period)return;
  if(this.businessRequested){
   const asOf=Business.anchorForMonth(value,this.businessEntryDate);
   if(!asOf||!Business.periodKeys.includes(this.key))return;
   this.businessWindow={range:'month',asOf};
  }
  this.setData({period:value});return this.load();
 },
 async open(e){const row=this.data.rows.find(r=>r.key===e.currentTarget.dataset.key);if(!row||this.__identity!==queryIdentity(this))return;
  if(row.source_type!=='budget'){if(row.url)nav.open(row.url);return;}
  const guard=http.requestGuard('home-budget'),scope=apiScope(),generation=this.__generation;
  const alive=()=>guard()&&!this.__disposed&&scope===apiScope()&&generation===this.__generation;
  try{const detail=await require('../../api/franchise/crm').customers.get(row.customer_id);if(!alive())return;
   const budgets=(detail.schemes||[]).filter(b=>b.kind==='BUDGET'&&String(b.customerId)===String(row.customer_id));
   const budget=String(detail.customer?.id)===String(row.customer_id)&&budgets.find(b=>String(b.id)===String(row.source_id));if(!budget){wx.showToast({title:'预算原单不匹配，请刷新',icon:'none'});return;}
   const latest=!budgets.some(b=>Number(b.version)>Number(budget.version));
   const writable=latest&&!budget.confirmedAt&&['sales','sales-lead'].includes((auth.currentApiPost()||{}).roleCode);this.__confirmationKey='budget-confirm-'+Date.now()+'-'+Math.random().toString(16).slice(2,10);
   const readonlyNote=budget.confirmedAt?'本版已记录参考预算确认。':!latest?'历史版本仅供查看，请在最新版本登记确认。':'请由负责该客户的业务同事登记确认。';
   this.setData({selected:{...row,url:sourceUrl({...row,version:budget.version},this.role,this.key,this.data.period),budget,totalText:budget.totalCents==null?'未记录完整总额':'¥'+Home.money(Number(budget.totalCents),false).value,writable,readonlyNote},note:'',confirmError:''});
  }catch(e){if(alive())wx.showToast({title:e.message||'预算加载失败',icon:'none'});}
 },
 note(e){this.setData({note:e.detail.value});},close(){if(!this.data.saving)this.setData({selected:null});},noop(){},openBudget(){const s=this.data.selected;if(s&&s.url)nav.open(s.url);},
 async confirmBudget(){if(this.data.saving||!this.data.selected?.writable)return;const note=this.data.note.trim();if(!note)return this.setData({confirmError:'请填写客户确认的日期、方式和沟通记录'});
  const s=this.data.selected,alive=http.requestGuard('home-budget-confirm');this.setData({saving:true,confirmError:''});
  try{await http.post('/franchise/customers/'+encodeURIComponent(s.customer_id)+'/budget-confirmation',{schemeId:s.source_id,note},{'Idempotency-Key':this.__confirmationKey});if(!alive()||this.__disposed)return;this.setData({selected:null,saving:false});wx.showToast({title:'预算确认已记录',icon:'success'});this.load();}
  catch(e){if(alive()&&!this.__disposed)this.setData({saving:false,confirmError:e.message||e.msg||'保存失败，请重试'});}
 },
 collectVisit(){nav.open('/pages/customers/index');}
});
