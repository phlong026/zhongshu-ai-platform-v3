const http = require('../../api/http');
const scope = require('../../utils/api-scope');
const id = value => typeof value === 'number' && !Number.isSafeInteger(value) ? '' : /^[1-9]\d{0,18}$/.test(String(value || ''))
  && (String(value).length < 19 || String(value) <= '9223372036854775807') ? String(value) : '';
const slots = ['RESULT', 'DRAWING', 'REVIEW', 'CONFIRMATION'];
const base = commissionId => '/franchise/commissions/' + encodeURIComponent(commissionId) + '/external-handover';
const get = commissionId => http.get(base(commissionId));
const customerBase = customerId => '/franchise/customers/' + encodeURIComponent(customerId) + '/engineering-handover';
const revoked = error => error?.postInvalid || [401, 403, 404, 1099000002, 1110000000, 1110000001, 1112000000].includes(Number(error?.code));
function directFiles(value, projectId, customerId, version) {
  if (value?.mode !== 'DIRECT' || id(value.customerId) !== customerId || id(value.projectId) !== projectId)
    throw { code: 1099000002, msg: '移交资料与当前客户或工程不匹配' };
  const accepted = value.packets?.find(row => row.version === version && row.status === 'ACCEPTED');
  if (!Array.isArray(accepted?.designFiles) || !Array.isArray(accepted.quoteFiles))
    throw { code: 1099000002, msg: '工程移交版本不可查看' };
  const originals = [...accepted.designFiles,...accepted.quoteFiles];
  for (const section of accepted.businessMaterials?.sections || []) {
    for (const file of section.files || []) originals.push({...file,stepCode:section.code});
  }
  return originals.map(file=>({assetId:id(file.assetId),title:file.title,stepCode:file.stepCode}));
}
async function bindDirect(detail, data, alive) {
  const documents = detail.documents || [], rows = data.docs || [];
  if (detail.canReadHandover !== true) {
    data.docs = rows.filter((_,index) => documents[index]?.kind !== 'CUSTOMER_HANDOVER');
  } else {
    const customerId = id(detail.customerId), projectId = id(detail.id), version = detail.customerHandoverVersion;
    if (!projectId || !customerId || !id(detail.sourceCustomerHandoverId) || !Number.isSafeInteger(version) || version < 1)
      throw { code: 1099000002, msg: '工程移交版本缺失，请重新核对' };
    const response = await http.get(customerBase(customerId)); if (!alive()) return;
    const files = directFiles(response, projectId, customerId, version);
    data.docs = rows.map((row,index) => {
      const doc = documents[index];
      if (doc?.kind !== 'CUSTOMER_HANDOVER') return row;
      const assetId = id(doc.fileRef), source = assetId && files.find(file => file.assetId === assetId);
      if (!source || !source.stepCode) throw { code:1099000002, msg:'资料未绑定当前移交版本' };
      return {...row,file:{name:row.name || source.title,assetId,customerId,stepCode:source.stepCode,externalVersion:version,externalHandover:true}};
    });
    data.externalHandoverVersion = version;
    data.externalHandoverUrl = '/pages/external-handover/index?customerId=' + encodeURIComponent(customerId);
  }
  if (data.p) data.p.documents = data.docs;
}
function packet(value, projectId, commissionId, version) {
  if (!id(projectId) || !id(commissionId) || !Number.isSafeInteger(version) || version < 1
      || value?.mode !== 'EXTERNAL' || id(value.commissionId) !== commissionId || id(value.projectId) !== projectId || !Array.isArray(value.packets))
    throw { code: 1099000002, msg: '工程与移交版本不匹配，请重新进入项目' };
  const record = value.packets.find(row => row.version === version && row.status === 'ACCEPTED');
  if (!record || !Array.isArray(record.files) || record.files.length !== 4 || new Set(record.files.map(file => file.slot)).size !== 4
      || record.files.some(file => !slots.includes(file.slot) || !id(file.assetId))) throw { code: 1099000002, msg: '当前身份不能查看该版工程移交资料' };
  return record;
}
async function bind(detail, data, alive) {
  data.externalHandoverUrl = ''; data.externalHandoverVersion = 0;
  if (detail.handoverMode === 'CUSTOMER_DIRECT') return bindDirect(detail,data,alive);
  if (detail.handoverMode !== 'EXTERNAL') return;
  if (detail.canReadHandover !== true) {
    data.docs = (data.docs || []).slice((detail.documents || []).length);
    if (data.p) data.p.documents = data.docs;
    return;
  }
  const projectId = id(detail.id), commissionId = id(detail.sourceCommissionId), version = detail.externalHandoverVersion;
  if (!projectId || !commissionId || !Number.isSafeInteger(version) || version < 1) throw { code: 1099000002, msg: '工程移交编号缺失，请重新核对' };
  const response = await get(commissionId); if (!alive()) return;
  const record = packet(response, projectId, commissionId, version), documents = detail.documents || [];
  const converted = documents.map(doc => {
    // fileRef is an opaque decimal asset ID. Never parse it as a JS number or use a generic BUSINESS_DOCUMENT ticket.
    const assetId = id(doc.fileRef), file = record.files.find(row => id(row.assetId) === assetId);
    if (!assetId || !file) throw { code: 1099000002, msg: '工程资料未绑定当前移交版本' };
    return { name: doc.name, date: '', file: { name: doc.name || file.title, assetId, commissionId, externalVersion: version, slot: file.slot, externalHandover: true } };
  });
  data.docs = converted.concat((data.docs || []).slice(documents.length));
  if (data.p) data.p.documents = data.docs;
  data.externalHandoverUrl = '/pages/external-handover/index?commissionId=' + encodeURIComponent(commissionId);
  data.externalHandoverVersion = version;
}
function clear(page, error) {
  page.discardExpense?.();
  page.__accessEpoch = (page.__accessEpoch || 0) + 1; page.__externalPreview = null; page.__previewClosed = true;
  page.__fileSelectionGeneration = (page.__fileSelectionGeneration || 0) + 1; page.__idemKeys = {}; page.initialized = false;
  page.__paymentPending = null; page.__paymentRead = (page.__paymentRead || 0) + 1;
  const patch = {};
  for (const [key, value] of Object.entries(page.data)) {
    if (['view', 'title', 'expenseMode', 'platEng'].includes(key)) continue;
    patch[key] = ['form', 'expanded', 'fileNames'].includes(key) ? {} : Array.isArray(value) ? [] : typeof value === 'boolean' ? false
      : typeof value === 'number' ? 0 : typeof value === 'string' ? '' : null;
  }
  page.setData({ ...patch, p: null, error });
}
async function preview(page, data) {
  const savedScope = scope(), projectId = id(page.id), commissionId = id(data.commissionId), version = data.externalVersion, assetId = id(data.assetId), slot = data.slot;
  const customerId = id(data.customerId), stepCode = data.stepCode;
  const referenced = () => (page.data.docs || []).some(row => row.file?.externalHandover && row.file.assetId === assetId
    && row.file.externalVersion === version && (customerId ? row.file.customerId === customerId && row.file.stepCode === stepCode : row.file.commissionId === commissionId && row.file.slot === slot));
  if (!savedScope || !projectId || !assetId || !Number.isSafeInteger(version) || version < 1 || !referenced()) return;
  if (customerId ? !/^[A-Z][A-Z_]+$/.test(stepCode) : !commissionId || !slots.includes(slot)) return;
  const check = async () => {
    if (customerId) {
      const fresh = await http.get(customerBase(customerId));
      return directFiles(fresh,projectId,customerId,version).some(file => file.assetId === assetId && file.stepCode === stepCode);
    }
    return packet(await get(commissionId),projectId,commissionId,version).files.some(row => row.slot === slot && id(row.assetId) === assetId);
  };
  const request = page.__externalPreview = {}, epoch = page.__accessEpoch || 0;
  const alive = () => page.__externalPreview === request && !page.__disposed && !page.__inactive && !page.__previewClosed
    && id(page.id) === projectId && scope() === savedScope && (page.__accessEpoch || 0) === epoch && referenced();
  try {
    const url = customerId ? customerBase(customerId) + '/versions/' + version + '/materials/' + encodeURIComponent(stepCode) + '/assets/' + encodeURIComponent(assetId) + '/download-tickets'
      : base(commissionId) + '/versions/' + version + '/assets/' + slot + '/download-tickets';
    const ticket = await http.post(url); if (!alive()) return;
    const file = await require('../../utils/b-asset-download').downloadTicketFile({ http, downloadUrl: ticket?.downloadUrl, alive, label: '工程移交资料' }); if (!alive()) return;
    const allowed = await check(); if (!alive()) return;
    if (!allowed) throw { code: 1099000002, msg: '移交资料权限已变化' };
    if (/^image\//i.test(file.contentType)) wx.previewImage({ urls: [file.tempFilePath] });
    else wx.openDocument({ filePath: file.tempFilePath, fileType: 'pdf', showMenu: true, fail: () => { if (alive()) page.fail('文件暂不能打开，请重试'); } });
  } catch (error) {
    if (!alive()) return;
    if (revoked(error)) return clear(page, String(error.msg || error.message || '工程资料权限已变化'));
    try { const allowed = await check(); if (!alive()) return; if (!allowed) return clear(page, '移交资料权限已变化'); }
    catch (accessError) { if (alive() && revoked(accessError)) return clear(page, String(accessError.msg || accessError.message || '工程资料权限已变化')); }
    if (alive()) page.fail(String(error.msg || error.message || '工程移交资料查看失败，请重试'));
  }
}
module.exports = { bind, preview, clear, revoked };
