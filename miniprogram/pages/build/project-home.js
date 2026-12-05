const record = '/pages/build/record/index';
const list = '/pages/build/projects/index';
const contextKeys = ['nodeId', 'stage', 'planId', 'homeSupply', 'materialId', 'installmentId', 'tab', 'focus'];
const has = (table, key) => Object.prototype.hasOwnProperty.call(table, key);
const groups = {
  progress: {plan:'project', site:'node'},
  funds: {materials:'materials', payments:'payments'},
  closure: {delivery:'delivery', settlement:'settlement', archive:'archive'}
};
const defaults = {progress:'project', funds:'materials', closure:'delivery'};
const aliases = {schedule:'project', site:'node', inspection:'node', projects:'overview'};
const destinations = {prepare:'prepare', schedule:'schedule', progress:'schedule', documents:'documents',
  payments:'payments', collection:'payments', site:'site', inspection:'inspection', materials:'materials', material:'materials', funds:'materials'};

function view(options) {
  const group = has(groups, options.view) && groups[options.view];
  let target = group ? (has(group, options.tab) ? group[options.tab] : defaults[options.view])
    : has(aliases, options.view) ? aliases[options.view] : options.view;
  if (options.view === 'funds' && !options.tab && (options.installmentId || options.stage)) target = 'payments';
  if (options.view === 'progress' && !options.tab && options.nodeId) target = 'node';
  if (target === 'materials' && (options.materialId || options.planId || options.homeSupply)) target = 'material';
  if (target === 'material' && !(options.materialId || options.planId || options.homeSupply)) target = 'materials';
  if (target === 'payments' && (options.installmentId || options.stage)) target = 'collection';
  if (target === 'collection' && !(options.installmentId || options.stage)) target = 'payments';
  return target || 'overview';
}

function url(id, target = 'overview', context = {}) {
  if (!id) {
    const destination = has(destinations, target) && destinations[target];
    return list + (destination ? '?destination=' + destination : '');
  }
  const query = contextKeys.filter(key => context[key]).map(key => '&' + key + '=' + encodeURIComponent(context[key])).join('');
  return record + '?view=' + encodeURIComponent(target) + '&id=' + encodeURIComponent(id) + query;
}

// Resolve every supplied identifier against this project's authorized response.
function item(options, target, bundle) {
  if (target === 'material' && (options.materialId || options.homeSupply || options.planId)) {
    for (const plan of bundle.materials?.plans || []) {
      if (options.planId && String(plan.materialPlanId) !== options.planId) continue;
      if (options.nodeId && String(plan.nodeId) !== options.nodeId) continue;
      if (!options.materialId && !options.homeSupply) return {planId:String(plan.materialPlanId)};
      const line = (plan.lines || []).find(row => (!options.materialId || String(row.materialId) === options.materialId)
        && (!options.homeSupply || String(row.supplyId) === options.homeSupply));
      if (line) return {planId:String(plan.materialPlanId), supplyId:String(line.supplyId || '')};
    }
    throw Error('原材料或供货事项已变化，请返回项目核对');
  }
  if (target === 'collection' && options.installmentId) {
    const stages=require('../../utils/platform-engineering').stagesView(bundle.collections?.stages);
    const sameStage=row=>row.key===options.stage||row.stage===options.stage;
    let row=stages.find(s=>s.stageId===options.installmentId);
    // Historical engineering terms expose only their unique stage code.
    if(!row&&['start','base','topping','tail'].includes(options.stage)){
      const legacy=stages.filter(sameStage);
      if(legacy.length===1&&!legacy[0].stageId)row=legacy[0];
    }
    if(!row||(options.stage&&!sameStage(row)))throw Error('原合同期次已变化，请返回项目核对');
    return {stage:row.key};
  }
  return {};
}

function summary(data) {
  const {p, next} = data;
  const nodes = data.nodeRows || [];
  const current = nodes.find(node => node.status !== '已完成');
  const archived = p.archived || p.statusRaw === 'ARCHIVED';
  const delivered = !!p.delivery || p.statusRaw === 'DELIVERED';
  const closureTab = archived || p.settlement ? 'archive' : delivered ? 'settlement' : 'delivery';
  let heading = current?.name || (nodes.length ? '施工节点已完成' : '暂无施工节点');
  let action;
  if (archived) {
    heading = '工程已归档';
    action = {title:'查看档案', url:url(p.id, 'closure', {tab:'archive'})};
  } else if (delivered || p.statusRaw === 'READY_DELIVER') {
    heading = p.settlement ? '已结算，待归档' : delivered ? '已交付，待结算' : '待交付';
    if (data.own) action = {title:p.settlement ? '办理归档' : delivered ? '办理结算' : '登记交付', url:url(p.id, 'closure', {tab:closureTab})};
  } else if (p.statusRaw === 'PENDING_START') {
    heading = p.recordFlow?.prepared ? '开工准备已记录' : '待开工准备';
    if (data.own) action = next;
  } else if (p.statusRaw === 'IN_PROGRESS' && data.own && p.actualStart && current && current.milestone !== 'start') {
    action = {title:'记现场', url:url(p.id, 'progress', {tab:'site', nodeId:current.id, focus:'record'})};
  }
  if (!action) {
    action = delivered || p.statusRaw === 'READY_DELIVER'
      ? {title:'查看交付记录', url:url(p.id, 'closure', {tab:closureTab})}
      : {title:'查看施工计划', url:url(p.id, 'progress')};
  }
  const pendingMaterials=(data.plans||[]).reduce((count,plan)=>count+plan.lines.filter(line=>!line.cancelled&&Number(line.remainingQty)>0).length,0);
  const entries = [
    ['进度与现场', 'calendar', 'progress', current?.name || '施工节点与记录'],
    ['材料与款项', 'material', 'funds', pendingMaterials ? pendingMaterials+' 项待到货' : '材料与项目款项'],
    ['项目资料', 'folder', 'documents', '合同、图纸与交底'],
    ['交付与结算', 'inspection', 'closure', heading === '待交付' || delivered || archived ? heading : '交付记录']
  ].map(([label,icon,target,note]) => ({label,note,icon:'/pages/engineering/assets/'+icon+'.png',
    url:url(p.id, target, target === 'closure' ? {tab:closureTab} : {})}));
  return {heading, action, entries, archived};
}

module.exports = {url, view, item, summary};
