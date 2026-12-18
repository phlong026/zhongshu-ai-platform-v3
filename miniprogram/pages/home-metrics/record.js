const OwnerDisplay=require('./owner-display');
const http=require('../../api/http');
const Home=require('../../utils/home-metrics');
const Business=require('../../utils/business-home-period');
const apiScope=require('../../utils/api-scope');
const {day}=require('../../utils/finance-date');
const financialAmount=value=>value==null||value===''?'—':Home.money(value,false).value;
const amount=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0?'¥'+Home.money(Number(value),false).value:'未记录';
function budgetRecord(detail,customerId,id,version){
  const scheme=(detail?.schemes||[]).find(s=>String(s.id)===id);
  if(String(detail?.customer?.id)!==customerId||!scheme||scheme.kind!=='BUDGET'||String(scheme.customerId)!==customerId||String(scheme.version)!==version)throw Error('预算原单或版本不匹配，请从客户资料重新进入');
  let payload={};try{payload=JSON.parse(scheme.payload||'{}')||{};}catch(e){}
  const snapshot=payload.itemizedBudget?.model==='ITEMIZED_V1'?payload.itemizedBudget:null;
  const fields=snapshot?.inputSummary||{};
  const basis=[['面宽',scheme.width,'m'],['进深',scheme.depth,'m'],['层数',scheme.floors,'层'],['建筑面积',scheme.area,'㎡'],['占地面积',fields.footprintArea,'㎡'],['屋顶面积',fields.roofArea,'㎡'],['建造地区',snapshot?.regionName,'']].map(([label,value,unit])=>({label,value:value==null||value===''?'未记录':String(value)+unit}));
  const status={PRICED:'已计价',MISSING_PRICE:'待补价',MISSING_QUANTITY:'待补量',MISSING_BOTH:'待补配置/量价',EXCLUDED:'本次未包含'};
  const groups=(Array.isArray(snapshot?.items)?snapshot.items:[]).filter(item=>item&&typeof item==='object').map(item=>({
    name:item.publicName||'预算分项',category:({BODY:'主体类',EXTERIOR:'外装类'})[item.category]||'',amount:amount(item.amountCents),subtotal:item.amountCents==null&&item.pricedSubtotalCents!=null?amount(item.pricedSubtotalCents):'',
    lines:(Array.isArray(item.lines)?item.lines:[]).filter(line=>line&&typeof line==='object').map(line=>({name:line.optionLabel||'已归档子项',status:status[line.status]||'',quantity:line.quantity==null?'':String(line.quantity)+(line.unit||''),amount:amount(line.amountCents)}))
  }));
  return {id:String(scheme.id),version:scheme.version,title:scheme.title,customerName:detail.customer.name,total:amount(scheme.totalCents),date:day(scheme.createTime),basis,groups,
    confirmation:scheme.confirmedAt?'已记录参考预算确认':'未记录参考预算确认',confirmationNote:scheme.confirmationNote||'',
    incomplete:scheme.totalCents==null,subtotal:scheme.totalCents==null&&snapshot?.pricedSubtotalCents!=null?amount(snapshot.pricedSubtotalCents):'',missing:(Array.isArray(snapshot?.missingItems)?snapshot.missingItems:[]).filter(v=>typeof v==='string').join('、')};
}
Page({
  data:{row:null,budget:null,error:'',title:'资金原单'},
  onLoad(options){this.options=options;this.setData({ownerMode:options.role==='owner',optionsType:options.type});},
  toggleId(){if(this.data.row)this.setData({showId:!this.data.showId});},
  onHide(){this.__sequence=(this.__sequence||0)+1;},
  onUnload(){this.__sequence=(this.__sequence||0)+1;},
  async onShow(){
    const {role,period,metric,type,id,range,asOf}=this.options;
    const ranged=range!==undefined||asOf!==undefined;
    const owner=ranged&&role==='owner',finance=ranged&&role==='finance',business=ranged&&!owner&&!finance;
    const Finance=finance?require('../../utils/finance-home-period'):null;
    const OwnerPeriod=owner?require('../../utils/owner-home-period'):null;
    const window={range,asOf};
    const ref=owner&&metric==='projectDueAmount'?OwnerPeriod.dueRef(this.options.contractId,this.options.planVersion,this.options.projectId):null;
    const guard=http.requestGuard('home-financial-record'),scope=apiScope(),sequence=this.__sequence=(this.__sequence||0)+1;
    const alive=()=>guard()&&scope===apiScope()&&sequence===this.__sequence;
    this.setData({row:null,budget:null,showId:false,error:'',...(type==='budget'?{title:'参考预算原单'}:{})});
    try{
      if(owner&&(!OwnerPeriod.canRead(require('../../api/auth').currentApiPost())||!OwnerPeriod.canReadRecord(metric,type)||
        !OwnerPeriod.numberId(id)||!OwnerPeriod.validRange(range)||!OwnerPeriod.validAnchor(asOf)||metric==='projectDueAmount'&&!ref))throw Error('当前身份或资金原单期间无效');
      if(finance&&(!Finance.canRead(require('../../api/auth').currentApiPost())||!Finance.canReadRecord(metric,type)||
        !Business.numberId(id)||!Business.validRange(range)||!Business.validAnchor(asOf)))throw Error('当前岗位或财务原单期间无效');
      if(business&&(role!=='business'||metric!=='customerNet'||!['receipt','refund'].includes(type)||
        !Business.numberId(id)||!Business.validRange(range)||!Business.validAnchor(asOf)))throw Error('资金原单的统计期间无效');
      if(type==='budget'){
        const {customerId,version}=this.options;
        if(![customerId,id,version].every(v=>typeof v==='string'&&/^[1-9]\d*$/.test(v)))throw Error('预算原单编号或版本无效');
        const detail=await require('../../api/franchise/crm').customers.get(customerId);
        if(alive())this.setData({budget:budgetRecord(detail,customerId,id,version)});
        return;
      }
      const result=finance?await Finance.record(metric,type,id,window):owner?await OwnerPeriod.record(http,metric,type,id,window,ref):business?await Business.cash(http,type,id,window):
       await http.get('/franchise/home/metrics/'+encodeURIComponent(metric)+'/record',{role,period,type,id});
      if(!alive())return;
      if(finance&&(!Business.inside(result?.date,Finance.windowOf(result,window))||result.key!==metric||
        result.type!==type||result.id!==id||typeof result.amount_cents!=='string'||typeof result.original_cents!=='string'||
        ![result.amount_cents,result.original_cents].every(cents=>/^-?\d+$/.test(cents))))throw Error('财务原单与所选期间不符');
      const row=owner?OwnerPeriod.readRecord(result,metric,type,id,window,ref):business?Business.readCash(result,type,id,window):result;
      const title=({expense:'工程费用原单',contract:'施工合同原单',receivable:'合同应收期次',receipt:'收款原单',payment:'付款原单',refund:metric==='expenseRefund'?'支出退回原单':'退款原单',payable:'应付原单',reimbursement:'报销原单'})[type]||'资金原单';
      const status=this.data.ownerMode?OwnerDisplay.status(type,row.status):({SIGNED:'已签署',SIGN_AFTER:'签约后收款',BASE_DONE:'基础完成款',CAP_DONE:'封顶款'})[row.status]||row.status;
      this.setData({title,row:{...row,status,original:financialAmount(row.original_cents),metricAmount:financialAmount(row.amount_cents??row.amount)}});
    }catch(e){if(alive())this.setData({error:e.msg||e.message||'原单加载失败'});}
  }
});
