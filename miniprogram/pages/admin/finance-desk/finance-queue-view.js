// UI-only: each card points at the original row, not a second copy of the finance list.
const {money}=require('../../../utils/finance-workbench-view');
const states=['待报销','待归还','已结清','待核实'];
function known(value) {
 return (typeof value==='number'||typeof value==='string'&&/^\d+$/.test(value))&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
}
const shown=value=>known(value)?'¥'+money(value):'待核实';
const complete=row=>known(row.eligible_cents)&&known(row.reimbursed_cents)&&Number.isSafeInteger(row.remaining)
  &&(row.recovered_cents===undefined||known(row.recovered_cents));
function payableLanes(rows,originals,payments,reimbursements){
 const lanes=[
  {kind:'review',title:'材料待核实',subtitle:'退料与取消待核单列，不计入普通待付',items:[]},
  {kind:'employee',title:'员工报销',subtitle:'按员工垫付原单办理',items:[]},
  {kind:'ordinary',title:'待付款',subtitle:'材料及其他应付按原单办理',items:[]}
 ];
 const byId=new Map(originals.map(row=>[String(row.id),row]));
 const advances=new Map(payments.filter(row=>row.fundingType==='EMPLOYEE'&&row.status==='已核实'&&!row.deleted)
   .map(row=>[String(row.id),row.amountCents]));
 const claims=new Map(reimbursements.map(row=>[String(row.id),row]));
 rows.forEach((row,index)=>{
  const lane=row.materialReview||row.materialReturnHold===true?lanes[0]:
    row.canPay||row.commissionHold?(row.sourceType==='reimbursement'?lanes[1]:lanes[2]):null;
  if(!lane)return;
  const claim=claims.get(row.id);
  const amountKnown=lane.kind==='employee'
   ? known(advances.get(String(row.sourceRef)))&&(!claim||complete(claim))
   : known(byId.get(row.id)?.totalCents);
  lane.items.push({id:row.id,index,amountKnown});
 });
 return lanes.filter(lane=>lane.items.length);
}
function reimbursementPanel(rows,selected){
 const active=states.includes(selected)?selected:states[0];
 const counts={'待报销':0,'待归还':0,'已结清':0,'待核实':0},visible=[];
 rows.forEach((row,index)=>{
  // Missing required amounts cannot turn an unresolved record into "settled" or an actionable balance.
  const status=complete(row)&&states.includes(row.state)?row.state:'待核实';
  counts[status]++;
  if(status===active)visible.push({id:row.id,index,status,eligibleMoney:shown(row.eligible_cents),reimbursedMoney:shown(row.reimbursed_cents)});
 });
 const tabs=states.filter(state=>state!=='待核实'||counts[state]||active===state)
  .map(state=>({state,count:counts[state]}));
 return {active,tabs,visible,total:rows.length};
}
module.exports={payableLanes,reimbursementPanel};
