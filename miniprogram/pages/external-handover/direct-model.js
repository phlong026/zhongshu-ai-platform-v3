const model = require('./model');
const { day } = require('../../utils/finance-date');

const labels = { READY:'待移交', PENDING:'待工程接收', RETURNED:'已退回', ACCEPTED:'工程已接收' };
function sourceFiles(items) {
  if (!Array.isArray(items)) throw Error('工程移交缺少文件清单');
  return items.map(file => {
    const assetId = model.id(file.assetId);
    if (!assetId || !['HOUSE_SELECTION','QUOTATION'].includes(file.stepCode)) throw Error('移交文件来源不匹配');
    return {assetId, stepCode:file.stepCode, title:String(file.title||'原件')};
  });
}
function contents(raw, customerId, companyId) {
  return {
    businessMaterials:model.materials(raw.businessMaterials),
    designFiles:sourceFiles(raw.designFiles), quoteFiles:sourceFiles(raw.quoteFiles),
    paymentPlan:model.plan(raw.paymentPlan,customerId,companyId)
  };
}
function packet(row, customerId, companyId) {
  if (!Number.isSafeInteger(row?.version) || row.version<1 || !['PENDING','RETURNED','ACCEPTED'].includes(row.status)
    || !model.id(row.managerUserId)) throw Error('工程移交版本无效');
  return {...contents(row,customerId,companyId), version:row.version, status:row.status,
    statusLabel:labels[row.status], label:'V'+row.version+' · '+labels[row.status],
    managerUserId:model.id(row.managerUserId), managerName:String(row.managerName||'工程接收人'),
    date:day(row.submittedOn||row.createdAt), decisionNote:String(row.decisionNote||''),note:String(row.note||'')};
}
function detail(raw, customerId, post) {
  if (!raw || raw.mode!=='DIRECT' || model.id(raw.customerId)!==customerId || !labels[raw.status] ||
      !Number.isSafeInteger(raw.revision)||raw.revision<0||!Array.isArray(raw.packets)) throw Error('客户移交数据不匹配，请重新打开');
  const companyId = model.id(post.orgId), packets=raw.packets.map(row=>packet(row,customerId,companyId));
  if (new Set(packets.map(row=>row.version)).size!==packets.length) throw Error('移交版本重复');
  const current = raw.currentPacket ? packet(raw.currentPacket,customerId,companyId) : null;
  if (current && !packets.some(row=>row.version===current.version && JSON.stringify(row)===JSON.stringify(current))) throw Error('当前移交版本不匹配');
  const canWriteCustomer = ['sales','sales-lead'].includes(post.roleCode) &&
    (!Array.isArray(post.permissions)||post.permissions.includes('franchise:customer:write')||post.permissions.includes('franchise:commission:submit'));
  const canSubmit = canWriteCustomer && raw.canSubmit===true && ['READY','RETURNED'].includes(raw.status);
  const canPrepare = canWriteCustomer && !!raw.businessMaterials && ['READY','RETURNED'].includes(raw.status);
  const canDecide = model.canDecide(post) && raw.canDecide===true && raw.status==='PENDING' &&
    current?.status==='PENDING' && current.managerUserId===model.id(post.userId);
  // After submission, display the frozen material set returned to this reader.
  const currentFiles = current && !canPrepare ? current : contents(raw,customerId,companyId);
  const missing=Array.isArray(raw.missing)?raw.missing.map(String):[];
  return {...currentFiles, customerId, customerName:String(raw.customerName||'当前客户'),revision:raw.revision,
    projectId:model.id(raw.projectId), status:raw.status,statusLabel:labels[raw.status],canPrepare,canSubmit,canDecide:!!canDecide,
    canOpenProject:!!model.id(raw.projectId)&&['engineer','project-manager','boss','owner'].includes(post.roleCode),
    missing,needsMeasurement:missing.some(item=>item.includes('测量')),current,packets};
}
function receivers(rows, userId) {
  if (!Array.isArray(rows)) throw Error('接收人列表暂不可用');
  const seen = new Set();
  return rows.flatMap(row=>{
    const id=model.id(row.userId);
    if (!id || id===userId || seen.has(id) || row.active===false) return [];
    seen.add(id);
    return [{userId:id,name:String(row.name||'工程接收人')}];
  });
}
module.exports={detail,receivers};
