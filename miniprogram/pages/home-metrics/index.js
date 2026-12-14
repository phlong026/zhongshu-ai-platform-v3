const sourceUrl=require('../../utils/home-source-url');
const Home=require('../../utils/home-metrics'),http=require('../../api/http'),auth=require('../../api/auth');
const nav=require('../../utils/page-navigation');
const apiScope=require('../../utils/api-scope');
const validMonth=value=>/^\d{4}-(0[1-9]|1[0-2])$/.test(value||'');
const empty={rows:[],more:false,selected:null,note:'',saving:false,metric:null,noteText:'',showDefinition:false,lastSuccess:'',stale:false,ready:false};
const denied=error=>error?.postInvalid||[error?.code,error?.statusCode,error?.status].some(code=>[401,403,1103000002].includes(Number(code)));
const dateSources={UNDATED:'未约定财务到期日',FINANCE_REGISTERED:'财务登记到期日',ENGINEERING_ESTIMATE:'工程节点估算到期日'};
Page({
 data:{title:'业务明细',period:'',monthly:false,loading:false,error:'',...empty},
 onLoad(o={}){this.role=o.role;this.key=o.metric;this.overdueOnly=o.role==='owner'&&o.metric==='dueReceipt'&&o.overdue==='1';this.setData({canRegisterVisit:this.role==='business'&&['sales','sales-lead'].includes((auth.currentApiPost()||{}).roleCode),key:this.key,title:this.overdueOnly?'逾期待收':Home.metric(this.key,null,this.role).label||'业务明细',period:validMonth(o.period)?o.period:Home.currentPeriod()});},
 onShow(){this.__disposed=false;this.load();},onHide(){this.__generation=(this.__generation||0)+1;this.closeDefinition();},onUnload(){this.__disposed=true;this.__generation=(this.__generation||0)+1;},
 onPullDownRefresh(){this.load().finally(()=>wx.stopPullDownRefresh());},
 async load(append=false){
  if(append&&(this.data.loading||!this.data.more||this.data.stale))return;
  const post=auth.currentApiPost(),scope=apiScope(),period=this.data.period,generation=this.__generation=(this.__generation||0)+1;
  const identity=JSON.stringify([scope,period]);
  if(this.__identity!==identity){this.__identity=identity;this.__page=0;this.setData(empty);}
  if(!scope||!post){this.setData({...empty,loading:false,error:'请登录后查看业务明细'});return;}
  let page=append?this.__page+1:1;
  const alive=()=>{
   if(this.__disposed||generation!==this.__generation||period!==this.data.period)return false;
   if(scope===apiScope())return true;
   this.setData({...empty,loading:false,error:'工作身份已变化，请重新加载'});
   return false;
  };
  this.setData({loading:true,error:''});
  try{
   let result=await Home.details(this.role,period,this.key,page);if(!alive())return;
   let more=page*result.pageSize<Number(result.total);
   if(this.overdueOnly){
    // The API orders due bills by descending date. Today's bills precede all overdue bills.
    const overdue=Number(result.overdue_count),size=Number(result.pageSize);
    if(!Number.isSafeInteger(overdue)||overdue<0||overdue>result.total||!(size>0))throw Error('逾期数据不完整');
    if(!append&&overdue>0&&result.total-overdue>=size){
     page=1+Math.floor((result.total-overdue)/size);
     result=await Home.details(this.role,period,this.key,page);if(!alive())return;
    }
    more=overdue>0&&page*size<Number(result.total);
    const today=require('../../utils/account').localDate();
    result={...result,total:result.overdue_count,centsExact:result.overdueCentsExact??result.overdue_cents,cents:null,
     rows:result.rows.filter(row=>row.date&&row.date<today),note:'仅统计约定到期日早于今天的施工合同未收款。'};
   }
   if(!Array.isArray(result?.rows)||result.period&&result.period!==period||result.page&&Number(result.page)!==page)throw Error('明细响应与当前月份或页码不符');
   const fresh=result.rows.map(r=>({...r,key:r.source_type+':'+r.id,amountText:(r.amount_cents??r.amount)==null?'':Home.money(r.amount_cents??r.amount,false).value,
    dateSource:dateSources[r.date_source]||'',
    url:sourceUrl(r,this.role,this.key,period,post.roleCode),action:r.source_type==='budget'?'核对预算':this.key==='materialPayableReview'||this.role==='owner'||(this.role==='business'&&['receipt','refund'].includes(r.source_type))?'查看原单':'进入办理'}));
   const rows=append?[...this.data.rows,...fresh]:fresh;this.__page=page;
   const lastSuccess=new Date(Date.now()+8*3600000).toISOString().slice(0,16).replace('T',' ');
   this.setData({rows,monthly:result.monthly,noteText:typeof result.note==='string'?result.note.trim():'',metric:Home.metric(this.key,result,this.role),loading:false,more,lastSuccess,ready:true,stale:false});
  }catch(e){if(alive()){
   const forbidden=denied(e);
   this.__failedAppend=append&&!forbidden;
   this.setData({loading:false,...(forbidden?empty:{stale:this.data.ready&&!append}),error:e.message||e.msg||'明细加载失败，请重试'});
  }}
 },
 openDefinition(){if(this.data.noteText&&this.__identity===JSON.stringify([apiScope(),this.data.period]))this.setData({showDefinition:true});},
 closeDefinition(){if(this.data.showDefinition)this.setData({showDefinition:false});},
 more(){return this.load(true);},retry(){return this.load(this.__failedAppend);},month(e){if(!validMonth(e.detail.value)||e.detail.value===this.data.period)return;this.setData({period:e.detail.value});return this.load();},
 async open(e){const row=this.data.rows.find(r=>r.key===e.currentTarget.dataset.key);if(!row||this.__identity!==JSON.stringify([apiScope(),this.data.period]))return;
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
