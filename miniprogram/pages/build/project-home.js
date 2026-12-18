const record = '/pages/build/record/index';
const list = '/pages/build/projects/index';
const contextKeys = ['nodeId', 'stage', 'planId', 'homeSupply', 'materialId', 'installmentId', 'agreementTermId', 'tab', 'focus', 'filter', 'tag', 'notice'];
const materialKeys = ['materialId','homeSupply','planId'];
const objectKeys = ['nodeId','installmentId','agreementTermId',...materialKeys];
const has = (table, key) => Object.prototype.hasOwnProperty.call(table, key);
const groups = {
  progress: {plan:'project', site:'node'},
  funds: {materials:'materials', payments:'payments'}
};
const defaults = {progress:'project', funds:'materials'};
const aliases = {schedule:'project', site:'node', inspection:'node', projects:'overview',
  delivery:'closure', settlement:'closure', archive:'closure'};
const destinations = {prepare:'prepare', schedule:'schedule', progress:'schedule', documents:'documents',
  payments:'payments', collection:'payments', site:'site', inspection:'inspection', materials:'materials', material:'materials', funds:'materials'};

function view(options) {
  if(options.view==='opening')return options.focus==='start'?'start':'prepare';
  const group = has(groups, options.view) && groups[options.view];
  let target = group ? (has(group, options.tab) ? group[options.tab] : defaults[options.view])
    : has(aliases, options.view) ? aliases[options.view] : options.view;
  if (options.view === 'funds' && !options.tab && (has(options,'installmentId') || options.stage)) target = 'payments';
  if (options.view === 'progress' && !options.tab && options.nodeId) target = 'node';
  if (target === 'materials' && (options.materialId || options.planId || options.homeSupply)) target = 'material';
  if (target === 'material' && !(options.materialId || options.planId || options.homeSupply)) target = 'materials';
  if (target === 'payments' && (options.installmentId || options.stage)) target = 'collection';
  if (target === 'collection' && !(options.installmentId || options.stage)) target = 'payments';
  return target || 'overview';
}

function url(id, target = 'overview', context = {}) {
  if (!id) {
    const destination = target==='funds' && context.tab==='payments' ? 'payments' : has(destinations, target) && destinations[target];
    const args=[destination&&'destination='+destination,context.filter&&'filter='+encodeURIComponent(context.filter),context.tag&&'tag='+encodeURIComponent(context.tag)].filter(Boolean);
    return list + (args.length ? '?' + args.join('&') : '');
  }
  const query = contextKeys.filter(key => context[key] || (objectKeys.includes(key) && has(context,key) && context[key]==='')).map(key => '&' + key + '=' + encodeURIComponent(context[key])).join('');
  return record + '?view=' + encodeURIComponent(target) + '&id=' + encodeURIComponent(id) + query;
}

const notices = {
  noNode:'本项目暂无可查阅的施工节点，请查看施工计划。',
  node:'原施工节点缺失、已停用或已变化，请重新选择。',
  material:'原材料或计划已变化，请从本项目重新选择。',
  installment:'原合同期次缺少可核对的编号或已变化，请重新选择。'
};
function unavailable(kind, parent, nodeId) {
  return Object.assign(Error(notices[kind]), {kind, parent, nodeId});
}
function fallbackUrl(id, {parent,kind,nodeId}, entry) {
  const {tab,filter,tag}=entry;
  return url(id,parent,{tab,filter,tag,nodeId,notice:kind});
}

// Resolve every supplied identifier against this project's authorized response.
function item(options, target, bundle) {
  const P=require('../../utils/platform-engineering');
  // 历史项目列表「验收」和「现场」只带工程号；带空值的节点参数仍代表一次明确定位。
  if(target==='node' && !has(options,'nodeId') && options.focus!=='record'){
    const nodes=(bundle.detail.nodes||[]).filter(node=>node.id && P.activeNode(node) && node.milestone!=='START');
    const current=nodes.find(node=>node.status!=='DONE')||nodes[nodes.length-1];
    if(!current)throw unavailable('noNode','project');
    return {nodeId:String(current.id)};
  }
  const nodeRequired=['node','delay','funding'].includes(target);
  const nodeScoped=nodeRequired || (['material','materials','project','start'].includes(target) && has(options,'nodeId'));
  let nodeId='';
  if (nodeScoped) {
    const node=(bundle.detail.nodes||[]).find(row=>options.nodeId && String(row.id)===options.nodeId);
    const parent=target==='funding'?'payments':['materials','material'].includes(target)?'materials':'project';
    if(!node || !P.activeNode(node)
      || (target==='start' && node.milestone!=='START'))throw unavailable('node',parent);
    nodeId=String(node.id);
  }
  if (['material','materials'].includes(target) && materialKeys.some(key=>has(options,key) && !options[key]))throw unavailable('material','materials',nodeId||undefined);
  if (['collection','payments'].includes(target) && has(options,'installmentId') && !options.installmentId)throw unavailable('installment','payments');
  if (target === 'material' && (options.materialId || options.homeSupply || options.planId)) {
    for (const plan of bundle.materials?.plans || []) {
      const history = options.history === '1';
      if (!plan.materialPlanId || (!history && P.cancelledMaterialPlan(plan))) continue;
      if (options.planId && String(plan.materialPlanId) !== options.planId) continue;
      if (nodeId && String(plan.nodeId || plan.lines?.[0]?.nodeId || '') !== nodeId) continue;
      if (!options.materialId && !options.homeSupply) return {planId:String(plan.materialPlanId), ...(history ? {readOnly:true} : {})};
      const line = (plan.lines || []).find(row => (history || !row.cancelled) && (!options.materialId || String(row.materialId) === options.materialId)
        && (!options.homeSupply || String(row.supplyId) === options.homeSupply));
      if (line?.materialId) return {planId:String(plan.materialPlanId), materialId:String(line.materialId), supplyId:String(line.supplyId || ''), ...(history ? {readOnly:true} : {})};
    }
    throw unavailable('material','materials',nodeId||undefined);
  }
  if (target === 'collection') {
    const rows=P.stagesView(bundle.collections?.stages);
    if (has(options,'agreementTermId')) {
      const legacy=rows.filter(row=>row.agreementTermId && row.agreementTermId===options.agreementTermId);
      if (has(options,'installmentId') || legacy.length!==1 || legacy[0].key!==options.stage
        || rows.filter(row=>row.key===options.stage).length!==1) throw unavailable('installment','payments');
      return {stage:legacy[0].key,readOnly:true,originalAgreement:true};
    }
    const matches=rows.filter(row=>(!options.installmentId||row.stageId===options.installmentId)
      && (!options.stage||row.key===options.stage||row.stage===options.stage));
    if(!(options.stage||options.installmentId)||matches.length!==1)throw unavailable('installment','payments');
    const row=matches[0];
    if(options.metricOriginal==='1'&&(!row.stageId||row.stageId!==options.installmentId||row.key!==options.stage
      ||!options.contractId||String(bundle.detail.saleContractId)!==options.contractId
      ||!options.installmentVersion||String(row.planVersion)!==String(options.installmentVersion)))throw unavailable('installment','payments');
    if(!row.key || rows.some(other=>other!==row && (other.key===row.key || row.stageId && row.stageId===other.stageId)))throw unavailable('installment','payments');
    const covered=row.remainingCents>0&&row.pendingCents>=row.remainingCents;
    return {stage:row.key,installmentId:row.stageId,...(covered?{covered}:{}),readOnly:!row.stageId||options.todoReadOnly==='1'||covered};
  }
  return nodeId ? {nodeId} : {};
}

function summary(data, payment) {
  const {p} = data;
  const nodes = (data.nodeRows || []).filter(node => node.active !== false);
  const current = nodes.find(node => node.status !== '已完成');
  const total = nodes.length;
  const done = nodes.filter(node => node.status === '已完成').length;
  const progress = {done, total, percent:total ? done*100/total : 0};
  const archived = p.archived || p.statusRaw === 'ARCHIVED';
  const delivered = !!p.delivery || p.statusRaw === 'DELIVERED';
  const showCurrent = !archived && !delivered && p.statusRaw === 'IN_PROGRESS' && !!current;
  const overdue = archived || delivered ? [] : nodes.filter(node =>
    /^-?[1-9]\d*$/.test(String(node.id)) && node.status !== '已完成' && Number(node.deviationDays) > 0);
  const firstOverdue = overdue[0];
  const delayName = firstOverdue?.name || '施工节点';
  const repeatedDelayName = firstOverdue && nodes.some(node => node !== firstOverdue && node.name === firstOverdue.name);
  const delayReminder = firstOverdue ? {
    text: '延期 ' + overdue.length + ' 个节点',
    label: data.own ? '处理延期' : '查看延期',
    nodeName: repeatedDelayName ? delayName+'（第 '+(nodes.indexOf(firstOverdue)+1)+' 个节点）' : delayName,
    showNode: overdue.length > 1 || !showCurrent || firstOverdue.id !== current.id,
    url: url(p.id, 'delay', {nodeId:firstOverdue.id})
  } : null;
  const closureTab = archived || p.settlement ? 'archive' : delivered ? 'settlement' : 'delivery';
  let heading = current?.name || (nodes.length ? '施工节点已完成' : '暂无施工节点');
  let action, start;
  if (archived) {
    heading = '工程已归档';
    action = {title:'查看档案', url:url(p.id, 'closure', {tab:'archive'})};
  } else if (delivered || p.statusRaw === 'READY_DELIVER') {
    heading = p.settlement ? '工程结算已登记，待归档' : delivered ? '已交付，待登记工程结算' : '待交付';
    if (data.own) action = {title:p.settlement ? '办理归档' : delivered ? '登记工程结算' : '登记交付', url:url(p.id, 'closure', {tab:closureTab})};
  } else if (p.statusRaw === 'PENDING_START' && !p.actualStart && p.sourceType !== 'INCREMENT') {
    const starts = p.plan?.nodes.filter(node => node.milestone === 'start') || [];
    const hasStart = starts.length === 1 && starts[0].active !== false;
    const planned = hasStart && require('../../utils/platform-engineering').startPlanReady(starts);
    const versionKnown = payment && !payment.readError && typeof payment.contractChanged === 'boolean'
      && (payment.paymentPlan === null || data.paymentPlan);
    const saved = !!p.recordFlow?.prepared;
    const needsReconfirm = saved && versionKnown && (payment.contractChanged || !!data.paymentPlan
      && (payment.needsRefresh || String(payment.preparedVersion) !== String(data.paymentPlan.version)));
    heading = !saved ? '待开工准备' : needsReconfirm ? '开工准备待重新确认' : '开工准备已记录';
    const target = data.own && (!saved || !planned || needsReconfirm) ? 'prepare' : 'start';
    const title = target === 'prepare' ? '去完善开工准备'
      : data.own && data.startPaymentReady ? '登记正式开工' : '查看开工要求';
    action = {title, url:url(p.id,'opening',{focus:target==='start'?'start':''})};
    start = {
      date: planned ? starts[0].start : hasStart && !starts[0].start && !starts[0].end ? '待设置' : '待核对',
      payment: data.startPaymentState || '待核对',
      scheduleUrl: url(p.id,'opening'),
      paymentUrl: url(p.id,'opening',{focus:'start'}),
      needsReconfirm
    };
  } else if (p.statusRaw === 'IN_PROGRESS' && data.own && p.actualStart && current && current.milestone !== 'start') {
    action = {title:'记现场', url:url(p.id, 'progress', {tab:'site', nodeId:current.id, focus:'record'})};
  } else if (!['PENDING_START','IN_PROGRESS'].includes(p.statusRaw)) {
    heading = '工程状态待核对';
  }
  if (!action) {
    action = delivered || p.statusRaw === 'READY_DELIVER'
      ? {title:'查看交付记录', url:url(p.id, 'closure', {tab:closureTab})}
      : {title:'查看施工计划', url:url(p.id, 'progress')};
  }
  const entries = [
    {key:'documents', label:'项目资料', icon:'/pages/engineering/assets/folder.png', url:url(p.id, 'documents')},
    {key:'funds', label:'项目材料', icon:'/pages/engineering/assets/material.png', url:url(p.id, 'funds')},
    ...(data.projectLedgerUrl ? [{key:'ledger', label:'项目账本', icon:'/pages/build/assets/ledger.png'}] : []),
    {key:'closure', label:'交付与结算', icon:'/pages/engineering/assets/inspection.png', url:url(p.id, 'closure', {tab:closureTab})}
  ];
  return {heading, action, showCurrent, progress, progressUrl:url(p.id, 'progress'), entries, archived, delayReminder, start};
}

module.exports = {url, view, item, summary, fallbackUrl, notices};
