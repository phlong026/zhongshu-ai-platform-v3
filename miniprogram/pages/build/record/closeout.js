const Hub = require('../project-home');
const {centsText} = require('../../../utils/platform-engineering');

function materialText(gap) {
  const unit = gap.unit ? ' ' + gap.unit : '';
  return [gap.name, gap.spec, '需用 '+gap.requiredQuantity+unit, '合格实收 '+gap.qualifiedQuantity+unit,
    '差量 '+gap.shortfallQuantity+unit, gap.qualityPending ? '有到货质检待处理' : ''].filter(Boolean).join(' · ');
}

function installmentText(gap) {
  return gap.expectedCents == null ? gap.name+'待核对收款'
    : gap.name+' · 应收 '+centsText(gap.expectedCents)+' · 净实收 '+centsText(gap.netReceivedCents)+' · 差额 '+centsText(gap.shortfallCents);
}

function rectificationBlocker(gap, project) {
  return {key:'rectification-'+gap.issueId, text:gap.name+' · '+(gap.state==='REVIEW'?'待复验':'待整改'),
    url:'/pages/build/issues/index?project='+encodeURIComponent(project)+'&issue='+encodeURIComponent(gap.issueId)};
}

function serverBlockers(error, project) {
  const data = error?.data?.data ?? error?.data;
  const code = Number(error?.code ?? error?.data?.code);
  if (![1115000007,1115000009,1115000012].includes(code) || !Array.isArray(data?.blockers)) return [];
  return data.blockers.flatMap(gap => {
    switch (gap?.kind) {
      case 'rectification': return [rectificationBlocker(gap,project)];
      case 'start': return [{key:'start',text:'尚未记录实际开工',url:Hub.url(project,'start')}];
      case 'node': return [{key:'node-'+gap.nodeId,text:gap.name+'尚未完成',url:Hub.url(project,gap.milestone==='START'?'start':'node',{nodeId:gap.nodeId})}];
      case 'material': return [{key:'material-'+gap.materialId,text:materialText(gap),url:Hub.url(project,'material',{
        planId:gap.materialPlanId,materialId:gap.materialId,homeSupply:gap.supplyId || undefined})}];
      case 'installment': return [{key:'installment-'+gap.installmentId,text:installmentText(gap),
        url:Hub.url(project,'collection',{installmentId:gap.installmentId})}];
      case 'payment-review': return [{key:'payment-review',text:'原施工合同或付款计划无法核实，请先核对原单',url:Hub.url(project,'payments')}];
      case 'legacy-payment': return [{key:'legacy-payment',text:installmentText(gap),url:Hub.url(project,'payments')}];
      default: return [];
    }
  });
}

const stages = [
  {key:'delivery', title:'工程交付', action:'deliver', done:'已交付', waiting:'待交付'},
  {key:'settlement', title:'工程结算登记', action:'settle', done:'已登记', waiting:'待登记'},
  {key:'archive', title:'项目归档', action:'archive', done:'已归档', waiting:'待归档'}
];

function view(project, plans, installments, base, own, openRectifications) {
  const complete = [!!project.delivery, !!project.settlement, project.archived];
  const index = project.archived ? 2 : complete[0] && complete[1] ? 2 : complete[0] ? 1 : 0;
  const stage = stages[index];
  const blockers = [];
  if (index === 0 && !project.archived && own) {
    if (!project.actualStart) {
      blockers.push({key:'start', text:'尚未记录实际开工', url:base+'start'});
    }
    for (const node of project.plan.nodes) {
      if (!node.active || node.status === '已完成' || (node.milestone === 'start' && !project.actualStart)) continue;
      blockers.push({key:'node-'+node.id, text:node.name+'尚未完成', url:Hub.url(project.id,node.milestone==='start'?'start':'node',{nodeId:node.id})});
    }
    for (const plan of plans.filter(row => !row.cancelled)) {
      for (const line of plan.lines.filter(row => !row.cancelled &&
        (Number(row.remainingQty)>0.0001 || row.qualityPending))) {
        const url = line.supplyId ? plan.url+'&homeSupply='+encodeURIComponent(line.supplyId)
          : plan.url+'&materialId='+encodeURIComponent(line.id);
        blockers.push({key:'material-'+line.id, text:materialText({...line,requiredQuantity:line.quantity,
          qualifiedQuantity:line.received,shortfallQuantity:line.remainingQty,
          qualityPending:line.qualityPending}), url});
      }
    }
    for (const installment of installments.filter(row => !row.afterDelivery && (row.legacyDeliveryPending ?? row.collectible))) {
      blockers.push({key:'installment-'+(installment.stageId || installment.key),
        text:installment.oldReceivableView ? installment.name+' · 请核对原收据'
          : installment.agreement ? installment.name+' · 请核对历史交付收款记录'
          : installmentText({...installment,netReceivedCents:installment.confirmedCents,shortfallCents:installment.remainingCents}), url:installment.url});
    }
  }
  const archiveBlockers = (openRectifications || []).map(row=>rectificationBlocker(row,project.id));
  const canAct = own && !project.archived && !blockers.length && (index!==2 || !archiveBlockers.length) &&
    (index>0 || project.statusRaw==='READY_DELIVER');
  return {
    stage:stage.key, action:canAct ? stage.action : '', blockers, archiveBlockers,
    deliveryPending:own && index===0 && !project.archived && !canAct && !blockers.length,
    steps:stages.map((row, i) => ({key:row.key, title:row.title, locked:i>index,
      status:complete[i] ? row.done : i>index ? '待'+stages[i-1].title+'完成' : row.waiting})),
    documentsUrl:base+'documents', historyUrl:base+'project'
  };
}

function validate(action, form, project, today) {
  if (action === 'archive') return '';
  if (action === 'settle') {
    if (!project.delivery?.date) return '请核对交付日期';
    if (!form.date) return '请选择结算日期';
    if (form.date < project.delivery.date) return '结算日期不能早于交付日期';
    if (form.date > today) return '结算日期不能晚于今天';
    return String(form.note || '').trim() ? '' : '请填写结算确认说明';
  }
  if (!form.date) return '请选择交付日期';
  if (form.date > today) return '交付日期不能晚于今天';
  const earliest = project.plan.nodes.reduce((date, node) =>
    node.active && node.completedAt > date ? node.completedAt : date, project.actualStart.date);
  if (form.date < earliest) return '交付日期不能早于最后施工完成日期';
  if (!String(form.recipient || '').trim()) return '请填写业主或授权签收人';
  if (!form.file?.path) return '请选择业主签收凭据';
  return '';
}

function financeStatus(installments, settlement, paymentUrl) {
  const readable = installments.length && installments.every(row=>row.remaining!=='—');
  const receivable = installments.filter(row=>row.collectible);
  const originalReceiptToReview = installments.some(row=>row.oldReceivableView || row.review);
  const payables = [settlement?.materialsRemainingCents,settlement?.expensesRemainingCents];
  const notes = [];
  if(installments.some(row=>row.agreement)) notes.push('历史约定仅供核对，交付按原登记校验。');
  if (settlement?.materialsNote || settlement?.expenseReviewRows?.length) notes.push('有费用或材料原单待财务核对');
  return {
    receipts: originalReceiptToReview ? '请核对原收据' : receivable.length ? receivable.length+' 期待财务确认收齐' : readable ? '当前期次无待收余额' : '请财务核对',
    payable: payables.some(value=>Number(value)>0) ? '仍有待付款项'
      : payables.every(value=>value!=null) ? '当前费用无待付余额' : '请财务核对',
    note:notes.join(''),
    url:receivable.length===1 ? receivable[0].url : paymentUrl
  };
}

function apply(data, detail, previous, reset, today, settlement) {
  const project = data.p;
  const base = '/pages/build/record/index?id='+encodeURIComponent(project.id)+'&view=';
  const closure = view(project, data.plans, data.installments, base, data.own, detail.closure?.openRectifications);
  data.closureFinance = financeStatus(data.installments,settlement,base+'payments');
  const sameStage = !reset && previous.closure?.stage === closure.stage;
  const field = (key,label,type='text') => ({key,label,type});
  data.closure = closure;
  data.closureOpen = sameStage ? previous.closureOpen : closure.stage;
  if (sameStage) data.fileNames = previous.fileNames;
  else Object.assign(data.form, {date:today, note:'', recipient:'', file:null});
  if (closure.action) {
    const label = {deliver:'确认工程交付',settle:'保存工程结算记录',archive:'确认项目归档'}[closure.action];
    data.actions = [{action:closure.action,label}];
    if (closure.action === 'deliver') {
      data.fields = [field('date','交付日期','date'),field('recipient','业主或授权签收人'),
        field('file','签收凭据（jpg/png/pdf）','file'),field('note','交付说明（选填）','textarea')];
    } else if (closure.action === 'settle') {
      data.fields = [field('date','结算确认日期','date'),field('note','结算说明（收付款与成本核对情况）','textarea'),
        field('file','结算凭据（选填）','file')];
    }
  }
  const recordedNodes = new Set((detail.siteRecords || []).map(row=>String(row.node_id)));
  data.closeoutSiteLinks = project.archived ? data.nodeRows.filter(node=>
    node.active && node.milestone!=='start' && recordedNodes.has(node.id)) : [];
}

function history(rows) {
  return rows.map(row=>({
    version:row.version,
    nodes:typeof row.nodes==='string' ? JSON.parse(row.nodes) : row.nodes
  })).sort((a,b)=>b.version-a.version);
}

module.exports = {apply, validate, history, serverBlockers};
