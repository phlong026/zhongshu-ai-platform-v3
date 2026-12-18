const P = require('../../../utils/platform-engineering');

// In-memory only: do not persist notes or uploaded assets. Hold the exact command, not a content fingerprint.
let materialScope={identity:'',pending:new Map()};
function materialTickets(identity){
 if(materialScope.identity!==identity)materialScope={identity,pending:new Map()};
 return materialScope.pending;
}
function materialTicketKey(project,node){return String(project)+':'+String(node);}
function projectMaterialTickets(scope,project){
 return [...materialTickets(scope).values()].filter(ticket=>ticket.project===String(project));
}
function clearMaterialTickets(scope,project){
 const tickets=materialTickets(scope);
 for(const ticket of projectMaterialTickets(scope,project))tickets.delete(materialTicketKey(project,ticket.body.nodeId));
}
function materialTemporary(error){
 const codes=[Number(error?.statusCode),Number(error?.code)];
 return !error?.postInvalid&&!codes.some(code=>[401,403,404].includes(code))
   &&(codes.some(code=>code===-1||code===429||code>=500&&code<600)||!!error?.retryable);
}

// The first click only picks an authorized project; the canonical record page
// and POST still verify owner, original node, budget and the original request key.
function canOpenMaterialPlan(post) {
  return post?.orgType === 'store' && ['engineer','project-manager'].includes(post.roleCode)
    && Array.isArray(post.permissions) && post.permissions.includes('franchise:engineering:write');
}

const MATERIAL_STATES = [['pending','待到货'], ['confirm','待确认'], ['received','已到货']];

function materialBuckets(counts = {}) {
  return MATERIAL_STATES.map(([key,label]) => ({ key, label, count:Number(counts[key] || 0) }));
}

function materialState(line) {
  if (line.cancelled || !line.supplyId) return '';
  if (line.termsReviewPending === true) return 'confirm';
  if (line.materialState) return line.qualityPending && line.materialState==='received' ? 'confirm' : line.materialState;
  // Older summaries only identify previously recorded terms by supplier or payment lock.
  if (line.termsMissing ? line.termsMissing.length : !line.supplier && line.termsLocked !== true) return 'confirm';
  return Number(line.remaining ?? line.remainingQty) > 0 ? 'pending' : line.qualityPending ? 'confirm' : 'received';
}

function materialPlanBuckets(plans) {
  const counts = {}, seen = new Set();
  for (const plan of plans) {
    for (const line of plan.lines) {
      const state = materialState(line);
      if (!state || seen.has(line.supplyId)) continue;
      seen.add(line.supplyId);
      counts[state] = (counts[state] || 0) + 1;
    }
  }
  return materialBuckets(counts);
}

async function followup(projectId, form, key) {
  const note = String(form.note || '').trim();
  if (!note || note.length > 500) throw { code:0, msg:'请填写500字以内的催到货联系说明' };
  return P.api.materials.followup(projectId, form.planId, form.promiseDate || null, note, key);
}

async function submitPlan(projectId, form, node, key, alive, send = P.api.materials.submit) {
  const body = P.materialPlanPayload(form, node);
  if (!body.nodeId || !body.due || !body.lines.length) throw Error('请选择施工节点和需到场日期，并填写材料清单');
  if (body.lines.some(line => !line.unit || !Number.isFinite(line.quantity) || line.quantity <= 0)) {
    throw Error('请填写材料单位和大于 0 的需用数量');
  }
  const photos = new Set();
  for (const photo of form.files || []) {
    photos.add(String(await P.uploadVoucher(photo.path, 'ENG_SITE_PHOTO')));
    if (!alive()) return;
  }
  if (photos.size) body.photoAssetIds = [...photos];
  return send(projectId, body, key);
}

function materialTermsMissingText(missing) {
  const labels = {SUPPLIER:'实际供应方',UNIT_PRICE:'单价',BASIS:'采购凭据'};
  const names = (missing || []).map(key=>labels[key]).filter(Boolean);
  return names.length ? '待补 ' + names.join('、') : '';
}
function materialReceiptText(line) {
  const unit = line.unit || '';
  const status = line.qualityPending ? ' · 待质检处置' : '';
  const receipt = `合格实收 ${line.received ?? 0} / ${line.quantity ?? 0}${unit}`;
  return Number(line.remaining) > 0 ? receipt + ` · 尚缺 ${line.remaining}${unit}` + status : receipt + status;
}
function materialLine(projectId, planId, line) {
  const state = materialState(line);
  return {
    supplyDetailUrl: line.supplyId ? '/pages/build/record/index?view=material&id=' + encodeURIComponent(projectId)
      + '&planId=' + encodeURIComponent(planId) + '&homeSupply=' + encodeURIComponent(line.supplyId)
      + '&materialId=' + encodeURIComponent(line.id) : '',
    receiptText: materialReceiptText(line),
    termsMissingText: line.cancelled ? '' : materialTermsMissingText(line.termsMissing),
    materialStateLabel: line.termsReviewPending === true ? '待财务重新确认采购金额' : line.qualityPending ? '待质检处置' : MATERIAL_STATES.find(([key]) => key === state)?.[1] || ''
  };
}
function apply(view, bundle, materialId) {
  if (!view.plan) return;
  const original = bundle.materials?.plans?.find(plan => String(plan.materialPlanId) === view.plan.id);
  const sources = original?.lines || [];
  const indexed = new Map(sources.map(line => [String(line.materialId), line]));
  view.plan = { ...view.plan, note: original?.note || '', photoAssetIds: (original?.photoAssetIds || []).map(String),
    lines: view.plan.lines.map(line => {
    const source = indexed.get(line.id);
    const available = source?.availableQuantity != null && source.consumedQuantity != null
      && Array.isArray(source.movements) && Array.isArray(source.pendingReships);
    const reship = (source?.pendingReships || [])[0];
    return { ...line,
      ...materialLine(bundle.detail.id, view.plan.id, line),
      dueText: line.requiredDate ? '需到场 ' + line.requiredDate : '',
      financeUrl: line.payableId ? '/pages/admin/finance-desk/index?view=flows&tab=payables&homePayable=' + encodeURIComponent(line.payableId)
        + '&projectId=' + encodeURIComponent(bundle.detail.id) : '',
      financeRoleVisible: !!line.payableId && (view.materialFinanceVisible ?? view.finance),
      reshipText: reship ? `待补发 ${reship.expectedQuantity ?? ''}${line.unit || ''}${reship.parentReceiptId ? ' · 原收货单 ' + reship.parentReceiptId : ''}` : '',
      flowUrl: available ? '/pages/build/material-flow/index?project=' + encodeURIComponent(bundle.detail.id)
      + '&plan=' + encodeURIComponent(view.plan.id) + '&material=' + encodeURIComponent(line.id) : '' };
  }) };
  // A supply detail is scoped to one material. Never fall back to the entire plan's sums.
  if (materialId) {
    const line = view.plan.lines.find(item => item.id === materialId);
    const source = indexed.get(materialId);
    view.plan.singleLine = true;
    view.plan.lines = line ? [line] : [];
    if (!view.plan.amountReviewPending) {
      view.plan.totalText = P.centsText(source?.totalCents);
      view.plan.paidText = P.centsText(source?.paidCents);
      view.plan.remainingText = P.centsText(source?.remainingCents);
    }
  }
  const active = view.plan.lines.filter(line => !line.cancelled);
  view.plan.unpriced = active.filter(line => !line.payableId).length;
  // A mixed plan can already have payments. Its totals only cover recorded payables.
  view.plan.hasPayables = view.plan.lines.some(line => !!line.payableId);
  if (view.materialFinanceVisible && view.plan.hasPayables)
    view.plan.payableSplit=P.fundsSummary([view.plan],[],bundle.detail.id);
  const index = view.fields.findIndex(field => field.key === 'actual');
  if (index >= 0) {
    view.fields.splice(index, 0, { key: 'batchExpected', label: '本批应到数量（短货时填写）', type: 'digit' });
    view.fields.splice(index + 2, 0, { key: 'quality', label: '质检结论', type: 'quality', options: ['合格','不合格'] });
  }
}

async function validatePhoto(path, name) {
  const message = '到货凭据请选择 JPG 或 PNG 图片';
  if (name && !/\.(jpe?g|png)$/i.test(name)) throw Error(message);
  const { readFileBase64, sniffMime } = require('../../../api/finance');
  const { base64ToBinary } = require('../../../api/franchise/engineering');
  const bytes = await readFileBase64(path);
  const mime = sniffMime(base64ToBinary(bytes.slice(0, 16)));
  if (!['image/jpeg','image/png'].includes(mime)) throw Error(message);
  return mime === 'image/png' ? 'png' : 'jpg';
}

function expected(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return undefined;
  const value = Number(text);
  if (!/^\d+(\.\d{1,3})?$/.test(text) || value <= 0 || value > 10000000) {
    throw { code: 0, msg: '本批应到数量须大于0、最多三位小数，且不超过一千万' };
  }
  return value;
}
module.exports = { apply, expected, validatePhoto, materialTermsMissingText, materialReceiptText, materialLine, materialBuckets, materialPlanBuckets, canOpenMaterialPlan, followup, submitPlan, materialTickets, materialTicketKey, projectMaterialTickets, clearMaterialTickets, materialTemporary };
