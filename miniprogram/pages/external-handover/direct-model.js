const model = require('./model');
const { day } = require('../../utils/finance-date');
const { CRM_ROLESTEPS } = require('../../utils/platform-crm');

const labels = { READY:'待移交', PENDING:'待工程接收', RETURNED:'已退回', ACCEPTED:'工程已接收' };
const stepLabels=Object.fromEntries(Object.entries(CRM_ROLESTEPS).map(([code,name],index)=>[code,String(index+1).padStart(2,'0')+' '+name]));
const originalLabels={SCHEME_FILE:'已确认方案',MEASUREMENT_FILE:'测量附件',WORKFLOW_FILE:'历史附件',
  DESIGN_FILE:'设计文件',QUOTE_FILE:'报价文件',SUPPLEMENT:'附加资料'};
const corrections = {
  DESIGN_FILE: {label:'设计文件',steps:['HOUSE_SELECTION','QUOTATION']},
  QUOTE_FILE: {label:'报价文件',steps:['QUOTATION']},
  MEASUREMENT: {label:'现场测量',steps:['MEASUREMENT']},
  CONTRACT: {label:'施工合同',steps:['CONTRACT']},
  PAYMENT_PLAN: {label:'付款分期',steps:['CONTRACT']}
};
function missingItems(raw) {
  if (Array.isArray(raw.missingItems) && raw.missingItems.length) return raw.missingItems.map((row,index)=>{
    const rule=Object.hasOwn(corrections,row?.code) && corrections[row.code];
    const step=rule && rule.steps.includes(row.stepCode) ? row.stepCode : '';
    return {key:index,code:row?.code,step,label:rule?.label||'待补资料',message:String(row?.message||'')};
  });
  const messages=Array.isArray(raw.missing)?raw.missing:[];
  return messages.map((message,index)=>{
    const code=/测量/.test(message)?'MEASUREMENT':/合同|签署/.test(message)?'CONTRACT':
      /分期|付款/.test(message)?'PAYMENT_PLAN':/设计|方案/.test(message)?'DESIGN_FILE':/报价/.test(message)?'QUOTE_FILE':'';
    const rule=corrections[code];
    return {key:index,code,step:code==='DESIGN_FILE'?'QUOTATION':rule?.steps[0]||'',label:rule?.label||'待补资料',message:String(message)};
  });
}
function sourceFiles(items, materials, role) {
  if (!Array.isArray(items)) throw Error('工程移交缺少文件清单');
  return items.map(file => {
    const assetId = model.id(file.assetId);
    if (!assetId || !['HOUSE_SELECTION','QUOTATION'].includes(file.stepCode)) throw Error('移交文件来源不匹配');
    const origin=file.originStepCode || file.stepCode;
    const originStep=Object.hasOwn(stepLabels,origin)?stepLabels[origin]:'';
    const kind=Object.hasOwn(originalLabels,file.originSource)?originalLabels[file.originSource]:'';
    const originVersion=file.originVersionLabel || (!file.originSource&&origin===file.stepCode?file.versionLabel:'');
    const separate=origin!==file.stepCode || (!!file.versionLabel && originVersion!==file.versionLabel);
    const fromScheme=role==='design' && origin==='HOUSE_SELECTION' &&
      (file.originSource==='SCHEME_FILE' || file.stepCode==='HOUSE_SELECTION' && !file.originSource);
    const fromQuote=file.originStepCode==='QUOTATION' && (file.originSource==='WORKFLOW_FILE' ||
      file.originSource===(role==='design'?'DESIGN_FILE':'QUOTE_FILE'));
    const sameQuoteVersion=role==='quote' && file.stepCode==='QUOTATION' && file.originStepCode==='QUOTATION' && !file.originSource
      && !!file.versionLabel && file.originVersionLabel===file.versionLabel;
    const reusedBusiness=!!materials?.sections.some(section=>
      section.code===origin && section.status==='已完成' && section.files.some(original=>original.assetId===assetId)
      && (fromScheme||fromQuote||sameQuoteVersion&&!!section.recordId
        && section.entries.some(entry=>entry.label==='报价版本'&&entry.value===file.versionLabel)));
    return {assetId, stepCode:file.stepCode, title:String(file.title||'原件'),
      sourceLabel:originStep?[originStep,kind,originVersion].filter(Boolean).join(' · '):'',
      reusedBusiness,
      filingLabel:separate?[stepLabels[file.stepCode],file.versionLabel].filter(Boolean).join(' · '):''};
  });
}
function contents(raw, customerId, companyId) {
  const businessMaterials=model.materials(raw.businessMaterials);
  return {
    businessMaterials,
    designFiles:sourceFiles(raw.designFiles,businessMaterials,'design'), quoteFiles:sourceFiles(raw.quoteFiles,businessMaterials,'quote'),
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
      !Number.isSafeInteger(raw.revision)||raw.revision<0||!Array.isArray(raw.packets) ||
      raw.legacyCommissionId!=null&&!model.id(raw.legacyCommissionId)) throw Error('客户移交数据不匹配，请重新打开');
  const companyId = model.id(post.orgId), packets=raw.packets.map(row=>packet(row,customerId,companyId));
  if (new Set(packets.map(row=>row.version)).size!==packets.length) throw Error('移交版本重复');
  const current = raw.currentPacket ? packet(raw.currentPacket,customerId,companyId) : null;
  if (current && !packets.some(row=>row.version===current.version && JSON.stringify(row)===JSON.stringify(current))) throw Error('当前移交版本不匹配');
  const canReplaceReceiver = model.canSubmit(post) && raw.canReplaceReceiver===true && raw.status==='PENDING' && current?.status==='PENDING';
  const canPrepare = model.canSubmit(post) && !!raw.businessMaterials &&
    (['READY','RETURNED'].includes(raw.status) || canReplaceReceiver);
  const missingDetails=missingItems(raw);
  const canSubmit = canPrepare && raw.canSubmit===true && !missingDetails.length;
  const canDecide = model.canDecide(post) && raw.canDecide===true && raw.status==='PENDING' &&
    current?.status==='PENDING' && current.managerUserId===model.id(post.userId);
  // After submission, display the frozen material set returned to this reader.
  const currentFiles = current && !canPrepare ? current : contents(raw,customerId,companyId);
  const missing=Array.isArray(raw.missing)?raw.missing.map(String):[];
  return {...currentFiles, customerId, customerName:String(raw.customerName||'当前客户'),revision:raw.revision,
    legacyCommissionId:model.id(raw.legacyCommissionId), projectId:model.id(raw.projectId), status:raw.status,
    statusLabel:raw.status==='READY'&&canSubmit?'待提交':labels[raw.status],canPrepare,canSubmit,canReplaceReceiver,canDecide:!!canDecide,
    canOpenProject:!!model.id(raw.projectId)&&['engineer','project-manager','boss','owner'].includes(post.roleCode),
    missing,missingItems:missingDetails,current,packets};
}
function originalCommission(value, customerId, companyId) {
  const matches = !!customerId && model.id(value?.customerId)===customerId
    && (value.companyId==null || model.id(value.companyId)===companyId);
  // The authorized customer endpoint returns a single commission binding or an explicit absence.
  if (matches && value.mode==='EXTERNAL' && value.status==='NOT_REGISTERED' && value.commissionId===null
    && value.revision===0 && value.currentRequest==null && value.currentResult==null) return '';
  const commissionId=model.id(value?.commissionId);
  const handover=['HANDOVER_SUBMITTED','HANDOVER_RETURNED','ACCEPTED'].includes(value?.status);
  const external=value?.mode==='EXTERNAL' && ['EXTERNAL_PENDING','EXTERNAL_READY'].includes(value.status);
  const dispatchedLegacy=value?.mode==='LEGACY' && value.status==='DISPATCHED';
  if (matches && commissionId && ((['EXTERNAL','LEGACY'].includes(value.mode) && handover) || external || dispatchedLegacy)) return commissionId;
  throw Error('原移交关联待核对，请从客户委托入口核对原单后重试');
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
module.exports={detail,originalCommission,receivers};
