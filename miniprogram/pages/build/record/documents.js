const http = require('../../../api/http');
const { id, plan: frozenPlan } = require('../../../utils/handover-payment-plan');
const { day } = require('../../../utils/finance-date');
const { yuan } = require('../../../utils/money');
const Payments = require('../payment-plan');
const Handover = require('../external-handover');

function warn(operation, projectId, error) {
  console.warn('[engineering-documents]', { operation, projectId, code: error?.code || 'DOCUMENT_ERROR' });
}

function sectionGroup(code) {
  if (code === 'CONTRACT') return 'contract';
  if (code === 'MEASUREMENT') return 'measurement';
  if (code === 'HOUSE_SELECTION') return 'design';
  return 'other';
}

function materialMeta(section, handoverVersion, fileVersion) {
  return [
    !fileVersion && section?.code !== 'CONTRACT' && section?.title,
    fileVersion && '文件版本 ' + fileVersion,
    '移交版本 V' + handoverVersion
  ].filter(Boolean).join(' · ');
}

async function build(detail, data, accepted, post, projectId) {
  if (!id(projectId) || id(detail.id) !== id(projectId)) throw Error('工程资料与当前项目不匹配，请重新进入');
  const groups = [
    { key:'contract', title:'合同与付款计划', rows:[] }, { key:'design', title:'设计图纸', rows:[] },
    { key:'measurement', title:'测量与交底', rows:[] }, { key:'other', title:'其他资料', rows:[] }
  ];
  const byGroup = Object.fromEntries(groups.map(group => [group.key, group.rows]));
  const direct = detail.handoverMode === 'CUSTOMER_DIRECT';
  const handoverTitle = direct ? '业务移交' : '工程移交';
  const source = accepted ? (direct ? '业务直接移交' : '设计委托移交') :
    detail.handoverMode === 'LEGACY' ? '设计委托移交' : '';
  const legacy = [], seen = new Set();
  function add(rows, name, file, meta, date = '') {
    const key = file.assetId && [file.customerId, file.commissionId, file.externalVersion, file.stepCode,
      file.dispatchSeq, file.slot, file.assetId].join('/');
    if (key && rows !== legacy) {
      if (seen.has(key)) return;
      seen.add(key);
    }
    const image = /\.(jpe?g|png|webp|gif)$/i.test(name) || /^现场照片/.test(name);
    rows.push({ key: rows.length + 1, name, file, meta, date, image, available: !!(file.assetId || file.text) });
  }
  const directory = accepted?.businessMaterials?.sections || [];
  const contractId = id(detail.saleContractId);
  const packetFiles = new Map();
  for (const section of directory) {
    if (section.code === 'CONTRACT' && contractId && id(section.recordId) !== contractId)
      throw Error('签约原件与工程合同不一致，请核对移交版本');
    for (const file of section.files || []) {
      if (!id(file.assetId)) throw Error('移交原件编号无效，请重新加载');
      packetFiles.set(section.code + '/' + file.assetId, { section, file });
    }
  }
  const rawDocuments = (detail.documents || []).filter(doc => detail.canReadHandover === true ||
    (detail.handoverMode !== 'EXTERNAL' && (!direct || doc.kind !== 'CUSTOMER_HANDOVER')));
  const sourceFiles = new Map();
  for (const [kind, files] of [['design', accepted?.designFiles], ['other', accepted?.quoteFiles]]) {
    for (const file of files || []) sourceFiles.set(file.stepCode + '/' + file.assetId, { kind, file });
  }
  let storedContract;
  for (const [index, row] of data.docs.entries()) {
    const file = row.file, raw = rawDocuments[index];
    if (file.externalHandover) {
      const key = file.stepCode + '/' + file.assetId, original = sourceFiles.get(key);
      const section = packetFiles.get(key)?.section;
      const group = original?.kind || (['RESULT','DRAWING'].includes(file.slot) ? 'design' : sectionGroup(file.stepCode));
      const version = original?.file.originVersionLabel || original?.file.versionLabel ||
        (file.slot === 'DRAWING' ? accepted.drawingVersion : '');
      add(byGroup[group], row.name, file, materialMeta(section, accepted.version, version), day(section?.occurredOn));
    } else if (!raw && file.assetId && file.assetId === id(detail.contractAssetId)) {
      storedContract = {row, file};
      if (accepted && !packetFiles.has('CONTRACT/' + file.assetId)) add(byGroup.contract, row.name, file, '工程合同附件', day(detail.contractDate));
    } else {
      // Old rows have no effective flag. Preserve their recorded version without choosing a newer row by name.
      add(legacy, row.name, file, String(raw?.version || ''));
    }
  }
  // Design commissions persist only the four deliverables as engineering documents.
  // Their signed contract and survey originals live in the separately authorized frozen directory.
  for (const { section, file: original } of packetFiles.values()) {
    const file = { name: original.title || section.title, assetId: id(original.assetId), stepCode: section.code,
      externalVersion: accepted.version, externalHandover: true,
      ...(direct ? { customerId: id(detail.customerId) } : { commissionId: id(detail.sourceCommissionId) }) };
    const rows = byGroup[sectionGroup(section.code)];
    const length = rows.length;
    add(rows, file.name, file, materialMeta(section, accepted.version), day(section.occurredOn));
    if (rows.length > length) data.docs.push({ name: file.name, file });
  }
  if (accepted?.note) {
    const name = direct ? '业务移交说明' : '电子交底';
    add(byGroup.measurement, name, { name, text: accepted.note }, materialMeta(null, accepted.version));
  }
  let plan = null, notice = '', retryPlan = false, formalAssetId = '';
  if (accepted?.paymentPlan?.source === 'CONTRACT') {
    if (!contractId || id(accepted.paymentPlan.contractId) !== contractId) throw Error('移交付款计划与工程合同不一致，请核对原件');
    plan = frozenPlan(accepted.paymentPlan, id(detail.customerId), id(post?.orgId));
  } else if (!accepted && !['EXTERNAL','CUSTOMER_DIRECT'].includes(detail.handoverMode) && (contractId || storedContract)) {
    let value;
    try {
      value = await http.get('/franchise/engineering/' + id(projectId) + '/payment-plan?includeDocuments=true');
    } catch (error) {
      if (Handover.revoked(error)) throw error;
      warn('read-payment-plan', projectId, error);
      notice = '付款计划暂时无法读取，请重试';
      retryPlan = true;
    }
    if (!retryPlan) {
      const signedAsset = id(value?.signedDocumentAssetId);
      if (storedContract && id(value?.projectContractAssetId) === storedContract.file.assetId && signedAsset !== storedContract.file.assetId) {
        add(byGroup.contract, storedContract.row.name, storedContract.file, '工程合同附件', day(detail.contractDate));
      }
      if (contractId && (value?.contractChanged || id(value?.paymentPlan?.contractId) !== contractId)) notice = '关联的施工合同已变化，请核对原档案';
      else if (contractId) {
        plan = Payments.parse(value);
        const assetId = id(value.paymentPlan.assetId);
        if (assetId && assetId === signedAsset) {
          add(byGroup.contract, '施工合同原件', { name:'施工合同原件', assetId }, '正式施工合同');
          formalAssetId = assetId;
        }
      }
    }
  }
  const signedRows = new Map(byGroup.contract
    .filter(row => row.file.externalHandover ? row.file.stepCode === 'CONTRACT' : row.file.assetId === formalAssetId)
    .map(row => [row.file.assetId, row]));
  byGroup.contract.sort((a, b) => Number(signedRows.has(b.file.assetId)) - Number(signedRows.has(a.file.assetId)));
  // A dispatch has its own version and ticket, even if its bytes also appear in the contract.
  const historicalRows = legacy.filter(row => {
    const signed = signedRows.get(row.file.assetId);
    if (!signed || row.file.commissionId || row.file.externalVersion) return true;
    const label = [row.name, row.meta].filter(Boolean).join(' · ');
    if (label) signed.meta += ' · 历史登记 ' + label;
    return false;
  });
  // A source title and date usually distinguish attachments. Number only rows that still look identical.
  const firstByLabel = new Map();
  for (const row of groups.flatMap(group => group.rows).concat(historicalRows)) {
    const label = JSON.stringify([row.name, row.meta, row.date]);
    const first = firstByLabel.get(label);
    if (!first) firstByLabel.set(label, { row, count: 1 });
    else {
      first.row.ordinal = 1;
      row.ordinal = ++first.count;
    }
  }
  if (plan) {
    plan.totalText = yuan(plan.totalText);
    for (const stage of plan.rows) {
      [stage.condition, stage.nodeLabel] = stage.condition.split(' · ');
      stage.amountText = yuan(stage.amountText);
    }
  }
  for (const group of groups) {
    group.empty = group.rows.length === 0 && (group.key !== 'contract' || (!plan && !notice));
  }
  return { projectId: id(projectId), groups, legacy:historicalRows, handoverTitle, source, plan, notice, retryPlan };
}

function rowAt(view, group, key) {
  const rows = group === 'legacy' ? view?.legacy : view?.groups.find(item => item.key === group)?.rows;
  return rows?.find(row => row.key === Number(key));
}

async function preview(page, event) {
  const view = page.data.materialsView, { group, key } = event.currentTarget.dataset;
  const selected = rowAt(view, group, key);
  if (!selected?.available || !page.data.p || view.projectId !== id(page.id)) return;
  const epoch = page.__accessEpoch || 0, scope = page.recordScope(), session = http.sessionGuard(), request = page.__materialPreview = {};
  const alive = () => page.__materialPreview === request && session() && !page.__inactive && !page.__disposed &&
    page.data.view === 'documents' && page.recordScope() === scope && epoch === (page.__accessEpoch || 0) && view.projectId === id(page.id);
  const fileError = message => {
    if (alive() && page.data.p && page.data.materialsView) {
      const current = rowAt(page.data.materialsView, group, key);
      const retryKey = current?.available && JSON.stringify(current.file) === JSON.stringify(selected.file) ? current.key : null;
      page.setData({materialsView:{...page.data.materialsView,fileNotice:{group,message,retryKey}}});
    }
  };
  if (view.fileNotice) page.setData({materialsView:{...view,fileNotice:null}});
  const onFileError = async error => {
    if (!alive()) return;
    if (Handover.revoked(error)) await page.refreshOnline(false);
    fileError(String(error?.msg || error?.message || '该原件暂时无法查看，请重试'));
  };
  if (selected.file.externalHandover) {
    return Handover.preview(page, selected.file, {alive, onFileError});
  }
  // These archive rows have no packet ticket. Re-read membership through the project API before using the original preview.
  const beforeRead = page.data.materialsView;
  await page.refreshOnline(false);
  if (!alive() || !page.data.p) return;
  const row = rowAt(page.data.materialsView, group, key);
  if (beforeRead === page.data.materialsView || !row || row.name !== selected.name || row.meta !== selected.meta || row.date !== selected.date ||
      JSON.stringify(row.file) !== JSON.stringify(selected.file)) {
    warn('preview-membership', view.projectId);
    return fileError('资料已变化，请重新选择当前可查看的原件');
  }
  if (row.file.assetId) {
    const project = view.projectId, asset = id(row.file.assetId);
    try {
      const {commissionId, dispatchSeq, slot} = row.file;
      const ticket = commissionId
        ? await require('../../../api/franchise/commission').commissions.downloadTicket(encodeURIComponent(commissionId), dispatchSeq, encodeURIComponent(slot))
        : await http.post('/franchise/engineering/' + project + '/documents/' + asset + '/download-tickets');
      if (!alive()) return;
      const file = await require('../../../utils/b-asset-download').downloadTicketFile({http, downloadUrl:ticket.downloadUrl, alive, label:'工程资料'});
      if (!alive() || !page.data.p) return;
      const fail = () => {
        if (!alive()) return;
        warn('open-project-file', project);
        fileError('文件暂不能打开，请重试');
      };
      if (/^image\//i.test(file.contentType)) wx.previewImage({urls:[file.tempFilePath], fail});
      else wx.openDocument({filePath:file.tempFilePath, ...(/application\/pdf/i.test(file.contentType) ? {fileType:'pdf'} : {}), showMenu:true, fail});
    } catch (error) {
      if (!alive()) return;
      warn('project-download-ticket', project, error);
      await onFileError(error);
    }
    return;
  }
  await page.preview({ currentTarget: { dataset: { file: row.file } } });
  if (alive() && page.data.error) warn('preview', view.projectId);
}
module.exports = { build, preview, warn };
