const encode=encodeURIComponent,financeFlow='/pages/admin/finance-desk/index?view=flows&tab=',metricRecord='/pages/home-metrics/record?';
function sourceUrl(row,role,key,period,roleCode,projectOverviewOnly=false){
 const id=encode(row.source_id||''),customer=encode(row.customer_id||''),project=encode(row.project_id||''),base='/pages/build/record/index?id='+project;
 const projectParam=project?'&projectId='+project:'';
 const financeStage=stage=>financeFlow+'receivables&homeStage='+encode(stage)+projectParam+
  (row.plan_version==null?'':'&homeStageVersion='+encode(row.plan_version));
 switch(row.source_type){
 case 'customer':return '/pages/workflow/index?view=customer&id='+customer;
 case 'budget':return metricRecord+'type=budget&customerId='+customer+'&id='+id+'&version='+encode(row.version||'');
 case 'receivable':if(role==='owner')return metricRecord+'role=owner&metric='+encode(key)+'&period='+encode(period)+'&type=receivable&id='+encode(row.stage_id||row.id);
 case 'contract':if(role==='owner')return id?'/pages/workflow/payment-plan/read?contractId='+id:'';
  return role==='finance'?financeStage(row.id):'/pages/workflow/index?view=contract&id='+customer+'&contractId='+id;
 case 'commission':return '/pages/workflow/commission/index?commissionId='+id+'&customerId='+customer+'&view=progress';
 case 'customer_handover':return customer?'/pages/external-handover/index?customerId='+customer:'';
 case 'handover':return '/pages/workflow/commission/index?commissionId='+id+'&customerId='+customer+'&view='+(role==='engineering'?'receive':'progress');
 case 'publication':return '/pages/studio/index?view=detail&record='+encode(row.id)+(role==='owner'&&key==='videoPublications'?'&published=1':'');
 case 'project':return base+'&view=overview';
 case 'node':return row.milestone==='START'||(!row.milestone&&row.subtitle==='正式开工')?base+'&view=start':base+'&view=node&nodeId='+id;
 case 'material':return base+'&view=material&homeSupply='+id;
 case 'quality':return '/pages/build/issues/index?project='+project+'&supply='+id+'&receipt='+encode(row.id);
 case 'issue':return '/pages/build/issues/index?project='+project+'&issue='+id;
 case 'project-receivable': {
  if(projectOverviewOnly)return /^[1-9]\d*$/.test(project)?base+'&view=payments':'';
  if(row.agreement_term_id)return !row.stage_id&&row.stage_code
   ?base+'&view=collection&stage='+encode(row.stage_code)+'&agreementTermId='+encode(row.agreement_term_id)
   :base+'&view=payments';
  const stage=({SIGN_AFTER:'start',START:'start',BASE_DONE:'base',CAP_DONE:'topping',TOPPING:'topping',tail:'tail',签约后收款:'start',基础完成款:'base',封顶款:'topping',交付尾款:'tail'})[row.stage_code||row.subtitle];
  if(!stage)return row.stage_id?base+'&view=collection&installmentId='+encode(row.stage_id):base+'&view=payments';
  if(stage==='tail'&&['finance','finance-lead'].includes(roleCode)&&row.stage_id)return financeStage(row.stage_id);
  return base+'&view=collection&stage='+stage+(row.stage_id?'&installmentId='+encode(row.stage_id):'');
 }
 case 'declaration':return financeFlow+'receivables&messageType=sale_collection_declaration&messageObject='+id+projectParam;
 case 'expense':if(role!=='owner'||key!=='unpostedExpense'||!id)return ''; // fall through
 case 'receipt':case 'payment':case 'refund':case 'payable':case 'reimbursement':
  if(role==='business'||role==='owner'||(role==='finance'&&key==='materialPayableReview'&&row.source_type==='payable'))return metricRecord+'role='+role+'&metric='+encode(key)+'&period='+period+'&type='+row.source_type+'&id='+id;
  return financeFlow+'ledger&scope=all&messageType=fin_'+(row.source_type==='reimbursement'?'payable':row.source_type)+'&messageObject='+id;
 default:return '';
 }
}
module.exports=sourceUrl;
