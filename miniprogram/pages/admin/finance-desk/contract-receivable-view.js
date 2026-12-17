const {id}=require('../accounting/model');
const identity=value=>typeof value==='string'||typeof value==='number'?id(value):'';
const companyId=row=>row.company_id??row.companyId;
const {finance:stageMoney}=require('../../../utils/contract-stage-money');
const {money}=require('../../../utils/finance-workbench-view');

function cards(rows,books,post,allowRegistration,collapsed){
 const company=identity(post?.orgId);
 if(!company)return [];
 const local=row=>companyId(row)==null||identity(companyId(row))===company;
 const complete=books.some(row=>row.scope==='company'&&local(row));
 const bindings=new Map(), stageCounts=new Map(), grouped=new Map(), output=[];
 for(const row of books){
  const contract=identity(row.sale_contract_id),match=/^project:(\d+)$/.exec(row.scope||'');
  if(!contract||!match||!local(row))continue;
  const project=identity(row.project_id??match[1]),customer=identity(row.customer_id);
  const list=bindings.get(contract)||[];
  list.push({project,customer,valid:!!project&&project===match[1]});bindings.set(contract,list);
 }
 for(const row of rows){
  const key=identity(row.id);
  if(key&&local(row))stageCounts.set(key,(stageCounts.get(key)||0)+1);
 }
 for(const [index,row] of rows.entries()){
  if(!local(row))continue;
  const stageId=identity(row.id),contract=identity(row.contract_id),customer=identity(row.customer_id);
  const links=bindings.get(contract)||[],explicit=identity(row.project_id);
  const linked=new Set(links.map(x=>x.project));
  const conflict=(row.project_id!=null&&row.project_id!==''&&!explicit)||
   links.some(link=>!link.valid||!link.customer||link.customer!==customer)||
   linked.size>1||(explicit&&linked.size===1&&!linked.has(explicit));
  const project=conflict?'':explicit||links[0]?.project||(complete?'unlinked':'');
  const original=stageId&&contract&&customer&&stageCounts.get(stageId)===1&&!conflict;
  const {balance,registration,difference}=stageMoney(row);
  const canAllocate=!!(allowRegistration&&original&&registration>0);
  const canCollect=canAllocate&&row.can_collect===true;
  const stage={id:stageId,key:'stage:'+index,contractId:contract,stageName:row.stageName,
   remainingText:balance==null?'':money(balance),hasRemaining:balance>0,balanceKnown:balance!=null,
   asOf:row.verified_as_of||'',registrationText:canCollect&&difference?money(registration):'',
   sequence:row.sequence,canAllocate,canCollect};
  const groupedKey=contract&&customer&&project&&!conflict
   ?['contract',company,customer,contract,project].join(':'):'';
  const key=groupedKey||'single:'+index;
  let card=groupedKey&&grouped.get(groupedKey);
  if(!card){
   card={key,grouped:!!groupedKey,owner:row.customer_name||'业主',contractId:contract,collapsed:!!groupedKey&&collapsed.has(key),stages:[]};
   output.push(card);
   if(groupedKey)grouped.set(groupedKey,card);
  }
  card.stages.push(stage);
 }
 const titles=new Map();
 for(const card of output)titles.set(card.owner,(titles.get(card.owner)||0)+1);
 for(const card of output){
  card.showContract=titles.get(card.owner)>1&&!!card.contractId;
  if(card.stages.every(row=>row.sequence!=null&&/^\d+$/.test(String(row.sequence))&&Number.isSafeInteger(Number(row.sequence)))){
   card.stages.sort((a,b)=>Number(a.sequence)-Number(b.sequence));
  }
 }
 return output;
}
module.exports={cards};
