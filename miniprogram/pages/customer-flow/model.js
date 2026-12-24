const houseSelection = require('./house-selection');
const { id, attachments, reusableDesign, quotationFileIds } = require('../../utils/customer-quote-files');
const workflowProgress = require('../../utils/platform-crm').workflowProgress;
const field = (key, label, type = 'text', extra = {}) => ({ key, label, type,
  maxLength: ['requirements', 'feedback'].includes(key) ? 4000 : 1000, ...extra });
const STEPS = [
  { code: 'INVITATION', name: '邀约进店', dateLabel: '邀约日期', fields: [
    field('contactMethod', '邀约方式', 'pick', { options: ['电话', '微信', '当面沟通', '其他'].map(value => ({ value, label: value })) }),
    field('invitationResult', '邀约结果', 'pick', { options: [{ value: 'PENDING', label: '待客户确认' }, { value: 'CONFIRMED', label: '客户已确认' }, { value: 'DECLINED', label: '暂不进店' }] }),
    field('appointmentAt', '约定到店', 'datetime')
  ] },
  { code: 'INTRODUCTION', name: '店面讲解', dateLabel: '讲解日期', fields: [
    field('receptionist', '接待人'), field('requirements', '建房需求', 'textarea'), field('feedback', '讲解反馈', 'textarea')
  ] },
  { code: 'HOUSE_SELECTION', name: '户型选择', dateLabel: '选型日期', fields: [
    field('selectionMode', '选型方式', 'pick', { options: houseSelection.options }),
    field('customDirection', '实际定制方向', 'textarea'),
    field('referenceCaseId', '参考户型', 'reference'), field('referenceCaseName', '户型名称', 'hidden'),
    field('selectionResult', '选型结果', 'textarea'), field('versionLabel', '确认版本'), field('confirmed', '客户已确认选型', 'boolean')
  ] },
  { code: 'SITE_VISIT', name: '带看工地', dateLabel: '带看日期', fields: [
    field('siteName', '工地／案例名称'), field('address', '工地地址'), field('feedback', '客户反馈', 'textarea')
  ] },
  { code: 'MEASUREMENT', name: '现场测量', dateLabel: '测量日期', fields: [
    field('address', '实测地址'), field('measurer', '测量人'), field('width', '面宽', 'number', { unit: 'm' }),
    field('depth', '进深', 'number', { unit: 'm' }), field('area', '建筑面积', 'number', { unit: '㎡' }),
    field('floors', '层数', 'integer', { unit: '层' }), field('orientation', '实测朝向（选填）'),
    field('siteElevationNote', '影响设计的现场高差或说明（选填）', 'textarea'), field('checked', '测量资料已核对', 'boolean'),
    field('designContractAssetId', '设计合同', 'hidden'), field('designContractName', '设计合同名称', 'hidden')
  ] },
  { code: 'QUOTATION', name: '别墅报价', dateLabel: '报价日期', fields: [
    field('quoteId', '正式报价原单', 'hidden'),
    field('amountCents', '正式报价金额', 'money', { unit: '元' }), field('scope', '报价范围', 'textarea'),
    field('versionLabel', '报价版本'), field('result', '沟通结果', 'textarea'), field('communicated', '已向客户说明报价', 'boolean'),
    field('quoteFileAssetId', '报价文件', 'hidden'), field('quoteFileName', '报价文件名称', 'hidden'),
    field('designFileAssetId', '设计文件', 'hidden'), field('designFileName', '设计文件名称', 'hidden')
  ] },
  { code: 'CONTRACT', name: '合同签约', fields: [] },
  { code: 'START', name: '开工大吉', fields: [] }
];
const STATUS = { TODO: '待办理', DRAFT: '已记录', COMPLETED: '已完成' };
const FLOW_STATUS = { ACTIVE: '跟进中', PAUSED: '已暂停', LOST: '已流失', COMPLETED: '已开工' };
/** 时间线上的动作：八步事件、补充记录、客资再次咨询、升级前的普通跟进。 */
const EVENT = { SAVE: '保存记录', COMPLETE: '完成步骤', SKIP: '已跳过带看', REOPEN: '重新办理', STATUS: '更新状态', SUPPLEMENT: '补充记录', CONSULT: '再次咨询', LEGACY: '跟进记录', VISIT: '实际接待' };
const QUOTE_SNAPSHOT_FIELDS = new Set(['amountCents', 'scope', 'versionLabel']);
/** 专用资料槽位：05 步设计合同、06 步设计文件。文件引用存在步骤 fields 里，与通用附件列表分开。 */
const SLOTS = {
  designContract: { code: 'MEASUREMENT', asset: 'designContractAssetId', name: 'designContractName', fallback: '设计合同' },
  quoteFile: { code: 'QUOTATION', asset: 'quoteFileAssetId', name: 'quoteFileName', fallback: '报价文件' },
  designFile: { code: 'QUOTATION', asset: 'designFileAssetId', name: 'designFileName', fallback: '设计文件' }
};
/** 已登记的槽位文件转成附件形状，供预览和历史查看复用附件渲染。 */
function slotFiles(source = {}) {
  const fields = source.fields || {};
  return Object.entries(SLOTS).flatMap(([, slot]) => {
    const assetId = id(fields[slot.asset]);
    return assetId ? [{ assetId, title: String(fields[slot.name] || slot.fallback), mimeType: '' }] : [];
  });
}
const definition = code => STEPS.find(step => step.code === code);
/** 步骤日期按节点命名（邀约日期、测量日期……），口径与界面一致；签约开工等事实步骤兜底「发生日期」。 */
const dateLabel = code => definition(code)?.dateLabel || '发生日期';
function date(value) {
  if (Array.isArray(value)) return value.length === 3 ? value.map((n, i) => i ? String(n).padStart(2, '0') : n).join('-') : '';
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '';
}
const today = () => require('../../utils/finance-date').day(Date.now());
function dateTime(value) {
  if (!value) return '';
  const timestamp = typeof value === 'number' ? (Math.abs(value) < 1e12 ? value * 1000 : value) : Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '';
}
function fromCents(value) {
  const text = String(value == null ? '' : value);
  if (!/^\d+$/.test(text)) return '';
  const padded = text.replace(/^0+(?=\d)/, '').padStart(3, '0');
  return padded.slice(0, -2) + '.' + padded.slice(-2);
}
function toCents(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  if (!/^\d{1,16}(\.\d{1,2})?$/.test(text)) throw Error('报价金额须为不超过两位小数的正数');
  const [whole, decimals = ''] = text.split('.');
  return (whole + decimals.padEnd(2, '0')).replace(/^0+(?=\d)/, '');
}
/** 编辑时以客户现约为准（包括已取消）；只读原记录仍保留当时的日期。 */
function nextFollowOnOf(step = {}, current) {
  const own = date(step.nextFollowOn), existing = date(current), day = today();
  if (step.canWrite && current !== undefined) return existing >= day ? existing : '';
  if (step.canWrite && own && own < day) return '';
  return own || (existing && existing >= day ? existing : '');
}
function form(step = {}, currentNextFollowOn) {
  const def = definition(step.code), source = step.fields || {}, fields = {};
  for (const row of def ? def.fields : []) fields[row.key] = row.type === 'boolean' ? source[row.key] === true
    : row.type === 'money' ? fromCents(source[row.key]) : String(source[row.key] == null ? '' : source[row.key]);
  if (step.code==='HOUSE_SELECTION'&&step.canWrite&&!houseSelection.isCustom({fields})) {
    if (['待客户确认','需要调整方案'].includes(fields.selectionResult)) fields.confirmed=false;
    if (!fields.confirmed&&fields.selectionResult==='客户已确认方案') fields.selectionResult='待客户确认';
  }
  const appointment = ['PENDING','DECLINED'].includes(source.invitationResult) ? '' : String(source.appointmentAt || '');
  // 升级前第 1 步的“下次联系”不再是表单项；已保存的值原样带回，不因本版的一次保存而丢失。
  const legacyNextContactOn = step.code === 'INVITATION' && /^\d{4}-\d{2}-\d{2}$/.test(String(source.nextContactOn || ''))
    ? String(source.nextContactOn) : '';
  return { occurredOn: date(step.occurredOn), nextFollowOn: nextFollowOnOf(step, currentNextFollowOn), note: String(step.note || ''), fields,
    legacyNextContactOn, quoteFileSlotUsed: source.quoteFileSlotUsed === true,
    appointmentDate: date(appointment), appointmentTime: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(appointment) ? appointment.slice(11, 16) : '',
    attachments: attachments(step.attachments) };
}
const customChoice = '自定义填写';
const QUOTE_CHOICES = {
  scope: ['主体施工','主体及装修','设计与施工',customChoice],
  result: ['已发给客户','已向客户讲解','客户要求调整',customChoice]
};
function quotationMaterials(form, workflow) {
  const designId = id(form.fields.designFileAssetId);
  const designIds = new Set(designId ? [designId] : reusableDesign(workflow).map(file => file.assetId));
  const prices = quotationFileIds(form.fields, form.attachments, form.clearQuoteFile || form.quoteFileSlotUsed);
  const hasDesign = designIds.size > 0;
  const hasQuote = prices.some(assetId => assetId && !designIds.has(assetId));
  const duplicated = !hasQuote && prices.some(assetId => assetId && designIds.has(assetId));
  return {hasDesign, hasQuote, duplicated};
}
const PRESETS = {
  INTRODUCTION: {requirements: ['自住新建','改善居住','旧房重建'], feedback: ['想进一步了解','需要调整方案','稍后再联系']},
  HOUSE_SELECTION: {selectionResult: ['客户已确认方案','待客户确认','需要调整方案'], customDirection: ['按宅基地定制','调整现有户型','重新设计户型']},
  SITE_VISIT: {feedback: ['认可施工质量','想再看其他工地','有问题需跟进']},
  MEASUREMENT: {orientation: ['坐北朝南','坐南朝北','坐东朝西','坐西朝东','东南向','西南向','东北向','西北向'],
    siteElevationNote: ['场地平整','临路有高差','地块有坡度','需现场复核']}
};
const NOTES = {INVITATION:['已发送门店定位','已告知到店准备事项'], INTRODUCTION:['已介绍建房流程','已介绍服务范围','需进一步沟通需求'],
  HOUSE_SELECTION:['已发送方案供家庭讨论','已说明方案调整内容'], SITE_VISIT:['已介绍现场施工工艺','需安排二次带看'],
  MEASUREMENT:['已核对用地边界','已拍摄现场情况','需进一步复测'], QUOTATION:['已发送报价明细','已解释报价范围','等待客户反馈']};
function choices(code,key) {
  const options = key==='note' ? NOTES[code] : PRESETS[code]?.[key];
  return options ? [...options,customChoice] : code==='QUOTATION' ? QUOTE_CHOICES[key] : undefined;
}
function choiceState(options, value) {
  if (!Array.isArray(options) || !options.length) return { index: 0, custom: false };
  const exact = options.indexOf(value);
  if (exact >= 0) return { index: exact, custom: options[exact] === customChoice };
  const custom = String(value == null ? '' : value).length > 0 ? options.indexOf(customChoice) : -1;
  return { index: custom >= 0 ? custom : 0, custom: custom >= 0 };
}
const requiredKeys = { INVITATION:['contactMethod','invitationResult','appointmentAt'], INTRODUCTION:['receptionist','requirements','feedback'],
  HOUSE_SELECTION:['customDirection','selectionResult','confirmed'], SITE_VISIT:['siteName','feedback'], MEASUREMENT:['address','measurer','width','depth','area','checked'], QUOTATION:[] };
function completionIssues(code, form, workflow) {
  if (!requiredKeys[code]) return [];
  const def=definition(code), f=form.fields, issues=[];
  const add=(key,label,valid)=>{if (!valid) issues.push({key,label});};
  if (code==='HOUSE_SELECTION'&&!houseSelection.isCustom(form)) add('attachments','方案文件或参考户型',f.referenceCaseId||form.attachments.length);
  if (code==='MEASUREMENT') add('attachments','测量原件',form.attachments.length);
  if (code!=='QUOTATION') add('occurredOn',def.dateLabel,form.occurredOn && form.occurredOn<=today());
  if (code==='INVITATION') {
    add('contactMethod','邀约方式',f.contactMethod);
    add('invitationResult','客户确认邀约',f.invitationResult==='CONFIRMED');
    if (f.invitationResult==='CONFIRMED') add('appointmentAt','到店日期和时间',form.appointmentDate&&form.appointmentTime);
  } else if (code==='QUOTATION') {
    if (workflow?.supportsDirectEngineeringHandover) {
      const material=quotationMaterials(form,workflow);
      add('designFile','设计文件',material.hasDesign);add('quoteFile','报价文件',material.hasQuote);
    } else if (!f.quoteId) add('quoteFile','报价文件',quotationFileIds(f,form.attachments,form.clearQuoteFile || form.quoteFileSlotUsed).some(Boolean));
    add('amountCents','报价金额',Number(f.amountCents)>0);
    if (f.quoteId || !workflow?.supportsAutomaticDocumentVersions) add('versionLabel','报价版本',String(f.versionLabel||'').trim());
    if (!f.quoteId) add('scope','报价范围',String(f.scope||'').trim());
    add('occurredOn',def.dateLabel,form.occurredOn && form.occurredOn<=today());
    if (form.nextFollowOn) add('nextFollowOn','下次跟进日期',form.nextFollowOn>=today());
    add('result','沟通结果',String(f.result||'').trim());
    add('communicated','已向客户说明报价',f.communicated);
  } else {
    for (const row of houseSelection.fields(def,form)) {
      if (!requiredKeys[code].includes(row.key)) continue;
      const value=f[row.key];
      const contradictsConfirmation=code==='HOUSE_SELECTION'&&row.key==='confirmed'&&!houseSelection.isCustom(form)&&['待客户确认','需要调整方案'].includes(f.selectionResult);
      add(row.key,row.label,row.type==='boolean' ? value&&!contradictsConfirmation : row.type==='number' ? Number(value)>0 : String(value||'').trim());
    }
  }
  if (code!=='QUOTATION'&&form.nextFollowOn) add('nextFollowOn','下次跟进日期',form.nextFollowOn>=today());
  return issues;
}
function readyToFinish(code, form, workflow) {
  return !!requiredKeys[code] && !completionIssues(code,form,workflow).length;
}
function displayField(row, value) {
  if (value == null || value === '') return '';
  if (row.type === 'boolean') return value === true ? '是' : '否';
  if (row.type === 'pick') return row.options.find(option => option.value === value)?.label || String(value);
  if (row.type === 'datetime') return String(value).replace('T', ' ').slice(0, 16);
  return String(value) + (row.unit ? ' ' + row.unit : '');
}
function fieldRows(code, value) {
  const linked = code === 'QUOTATION' && id(value.fields.quoteId);
  return houseSelection.fields(definition(code), value).filter(row => row.type !== 'hidden' &&
    (!linked || (!QUOTE_SNAPSHOT_FIELDS.has(row.key) && !['communicated', 'result'].includes(row.key)))).map(row => {
    const current = value.fields[row.key], suggestions = choices(code,row.key)||null;
    const suggestion = choiceState(suggestions,current);
    return { ...row, value: current, displayValue: displayField(row,current), required: requiredKeys[code]?.includes(row.key)||false,
      choices: suggestions, choiceIndex: suggestion.index, choiceCustom: suggestion.custom,
      optionLabel: row.options?.find(option => option.value === current)?.label || String(current || '请选择'),
      optionIndex: Math.max(0,row.options?.findIndex(option => option.value === current) ?? 0) };
  });
}
function payload(code, value, revision, workflow) {
  const def = definition(code);
  if (!def || ['CONTRACT', 'START'].includes(code)) throw Error('签约与开工由业务事实同步');
  const fields = {};
  for (const row of houseSelection.fields(def, value, true)) {
    if (row.key === 'versionLabel' && workflow?.supportsAutomaticDocumentVersions && !value.manualVersion) continue;
    if (code === 'QUOTATION' && id(value.fields.quoteId) && QUOTE_SNAPSHOT_FIELDS.has(row.key)) continue;
    if (code === 'QUOTATION' && ['quoteFileAssetId','quoteFileName'].includes(row.key)
        && !value.fields.quoteFileAssetId && !value.clearQuoteFile) continue;
    const input = value.fields[row.key];
    fields[row.key] = row.type === 'boolean' ? input === true : row.type === 'money' ? toCents(input) : String(input == null ? '' : input).trim();
  }
  if (code === 'INVITATION') {
    fields.appointmentAt = value.appointmentDate && value.appointmentTime ? value.appointmentDate + 'T' + value.appointmentTime : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(value.legacyNextContactOn || ''))) fields.nextContactOn = value.legacyNextContactOn;
  }
  const files = attachments(value.attachments);
  if (files.some(file => !file.assetId)) throw Error('资料尚未上传完成，请重试');
  return { revision, occurredOn: value.occurredOn || null, nextFollowOn: value.nextFollowOn || null, note: value.note.trim(), fields,
    attachments: files.map(({ assetId, title }) => ({ assetId, title })) };
}
function quoteOptions(rows, customerId, companyId) {
  if (!Array.isArray(rows)) throw Error('报价列表格式有误，请重试');
  return rows.flatMap(row => {
    const quoteId = id(row.id), amount = fromCents(row.totalCents);
    if (!quoteId || id(row.customerId) !== customerId || id(row.companyId) !== companyId || !amount || amount === '0.00') return [];
    const price = String(row.priceVersion || '').trim();
    const version = Number.isSafeInteger(row.budgetVersion) && row.budgetVersion > 0
      ? 'V' + row.budgetVersion + (price ? ' · ' + price : '') : price || '报价 #' + quoteId;
    const createdOn = Array.isArray(row.createTime) ? date(row.createTime.slice(0, 3)) : dateTime(row.createTime).slice(0, 10);
    return [{ id: quoteId, amount, version, label: [createdOn, version, '¥' + amount].filter(Boolean).join(' · ') }];
  });
}
function workflow(response, customerId) {
  if (!response || id(response.customerId) !== customerId) throw Error('客户流程响应不匹配，请重新加载');
  if (!Array.isArray(response.steps) || response.steps.length !== 8 || new Set(response.steps.map(s => s.code)).size !== 8
    || STEPS.some(s => !response.steps.some(row => row.code === s.code))) throw Error('客户步骤数据不完整，请重试');
  if (!Number.isInteger(response.revision) || response.revision < 0 || !Number.isInteger(response.completedCount)
    || response.completedCount < 0 || response.completedCount > 8 || !Number.isFinite(response.progressPercent)
    || response.progressPercent < 0 || response.progressPercent > 100) throw Error('流程进度数据异常，请重试');
  const steps = STEPS.map((def, index) => {
    const s = response.steps.find(row => row.code === def.code);
    const skipped = def.code === 'SITE_VISIT' && s.status === 'SKIPPED';
    const finished = s.status === 'COMPLETED' || skipped;
    return { ...s, skipped, finished, name: def.name, dateLabel: def.dateLabel || '', number: String(index + 1).padStart(2, '0'),
      statusLabel: skipped ? '已跳过' : def.code === 'SITE_VISIT' && finished ? '已带看' : STATUS[s.status] || '待核对',
      attachments: attachments(s.attachments), completionErrors: Array.isArray(s.completionErrors) ? s.completionErrors : [],
      canWrite: response.canWrite === true && s.canWrite === true && index < 6,
      canReopen: response.canWrite === true && s.canReopen === true && finished && index < 6 };
  });
  return { ...response, steps, statusLabel: FLOW_STATUS[response.status] || '待核对', ...workflowProgress(response) };
}
function records(rows) {
  return (Array.isArray(rows) ? rows : []).map(row => {
    const occurredText = date(row.occurredOn), createdText = dateTime(row.createdAt);
    return { ...row, id: String(row.id), stepName: definition(row.stepCode)?.name || '跟进记录', dateLabel: dateLabel(row.stepCode),
      actorName: row.actorName || (row.type === 'SKIP' ? row.actorUserId : ''),
      actionLabel: EVENT[row.type] || '更新记录', createdText, occurredText,
      // 业务日期早于录入日即补录：时间线上显式标注，避免与当天记录混淆。
      backdated: !!(occurredText && createdText && occurredText < createdText.slice(0, 10)),
      attachments: attachments(row.attachments) };
  });
}
function invitationCompletionHint(form) {
  const { contactMethod, invitationResult } = form.fields;
  if (['PENDING','DECLINED'].includes(invitationResult)) return '客户确认并约定到店后，可完成邀约。';
  const missing = [];
  if (!form.occurredOn) missing.push('邀约日期');
  if (!contactMethod) missing.push('邀约方式');
  if (invitationResult !== 'CONFIRMED') missing.push('邀约结果');
  if (invitationResult === 'CONFIRMED') {
    if (!form.appointmentDate) missing.push('到店日期');
    if (!form.appointmentTime) missing.push('到店时间');
  }
  if (missing.length) return '请选择' + missing.join('、');
  if (form.occurredOn > today()) return '邀约日期不能晚于今天';
  if (form.nextFollowOn && form.nextFollowOn < today()) return '下次跟进日期不能早于今天';
  return '';
}
// 比对持久化的内容即可。缺少编号的旧附件仍须显示，原件校验在提交时执行。
function sameInvitationDraft(current, saved) {
  return current.occurredOn === saved.occurredOn && current.nextFollowOn === saved.nextFollowOn
    && current.note.trim() === saved.note.trim() && current.legacyNextContactOn === saved.legacyNextContactOn
    && current.fields.contactMethod === saved.fields.contactMethod && current.fields.invitationResult === saved.fields.invitationResult
    && current.appointmentDate === saved.appointmentDate && current.appointmentTime === saved.appointmentTime
    && current.attachments.length === saved.attachments.length
    && current.attachments.every((file, index) => id(file?.assetId) === saved.attachments[index].assetId
      && (file?.title || file?.name || '附件') === saved.attachments[index].title);
}
/** 编辑中的约定即时更新；实际到店始终来自已完成的店面讲解。 */
function invitationView(step = {}, workflow, now = Date.now(), editing) {
  let raw = step.fields?.appointmentAt;
  const result = editing ? editing.fields.invitationResult : step.fields?.invitationResult;
  if (editing) raw = editing.appointmentDate && editing.appointmentTime ? editing.appointmentDate + 'T' + editing.appointmentTime : '';
  if (['PENDING','DECLINED'].includes(result)) raw = '';
  const local = typeof raw === 'string'
    ? raw.match(/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/)
    : null;
  const appointmentText = local ? local[1] + ' ' + local[2] + ':' + local[3] : date(raw);
  const currentLocal = dateTime(now);
  const intro = (workflow?.steps || []).find(s => s.code === 'INTRODUCTION');
  const actualText = intro?.status === 'COMPLETED' ? date(intro.occurredOn) : '';
  const due = local ? currentLocal : currentLocal.slice(0, 10);
  const view = { appointmentText, actualText, overdue: !!(!actualText && appointmentText && appointmentText < due) };
  if (editing) {
    view.hint = invitationCompletionHint(editing);
    view.awaiting = ['PENDING','DECLINED'].includes(result);
    if (view.awaiting && intro && intro.status !== 'COMPLETED') view.hint = '客户确认并约定到店后，可进入店面讲解。';
    // 自动带入的邀约日期和客户提醒不能单独产生沟通记录。
    const hasEntry = !!(result || editing.fields.contactMethod || editing.note.trim() || editing.attachments.length);
    view.saved = !editing.clearNextFollowOn && step.status === 'DRAFT' && sameInvitationDraft(editing, form(step, workflow?.nextFollowOn));
    // 只填一半的预约不能写入后端。保留在当前页面的草稿里，等业务员补齐。
    view.partialAppointment = result === 'CONFIRMED' && Boolean(editing.appointmentDate) !== Boolean(editing.appointmentTime);
    view.canSave = hasEntry && !view.saved && !view.partialAppointment;
  }
  return view;
}
function handoverChecklist(workflow, response) {
  const step = code => workflow?.steps?.find(row => row.code === code) || {};
  const quote = step('QUOTATION'), measurement = step('MEASUREMENT');
  const direct = response?.mode === 'DIRECT';
  const status = response?.currentPacket?.status || response?.status;
  const accepted = status === 'ACCEPTED', returned = ['RETURNED','HANDOVER_RETURNED'].includes(status);
  const submitted = accepted || returned || ['PENDING','HANDOVER_SUBMITTED'].includes(status);
  const canReplaceReceiver = direct && status === 'PENDING' && response?.canReplaceReceiver === true;
  const design = direct ? response.designFiles?.length : id(quote.fields?.designFileAssetId) || reusableDesign(workflow).length;
  const items = [
    {key:'measurement',label:'测量资料',stepCode:'MEASUREMENT',target:'查看测量',done:measurement.status==='COMPLETED'
      && measurement.fields?.checked===true && !!measurement.fields?.measurer && !!measurement.attachments?.length
      && !(response?.missing || []).some(message=>String(message).includes('测量'))},
    {key:'designFile',label:'设计文件',stepCode:'QUOTATION',target:'查看报价',done:!!design},
    {key:'quote',label:'报价文件',stepCode:'QUOTATION',target:'查看报价',done:direct ? !!response.quoteFiles?.length : quote.status === 'COMPLETED' && !!quotationFileIds(quote.fields, quote.attachments).some(assetId=>assetId && assetId!==id(quote.fields?.designFileAssetId))},
    {key:'contract',label:'施工合同',done:step('CONTRACT').status === 'COMPLETED'}
  ].map(row=>({...row,detail:row.done?'已登记':'待补充'}));
  const statusLabel = accepted?'工程已接收':returned?'已退回，需补充':canReplaceReceiver?'原接收人已无法接收，待改派':submitted?'已提交，待工程接收':'待移交工程';
  return {statusLabel,action:'handover',commissionId:id(response?.legacyCommissionId || response?.commissionId),items,
    doneCount:items.filter(row=>row.done).length,totalCount:items.length,accepted,submitted,canReplaceReceiver};
}
function facts(step, workflow = {}) {
  const f = step.fields || {};
  if (step.skipped) return [{label: '跳过原因', value: step.note},
    {label: '经办人', value: f.visitSkip?.actorName || f.visitSkip?.actorUserId},
    {label: '办理时间', value: dateTime(step.completedAt)}];
  if (step.code === 'CONTRACT' && !step.finished && step.status !== 'COMPLETED' && !f.contractId) {
    const quote = workflow.steps?.find(item => item.code === 'QUOTATION');
    return [{ label: '正式报价', value: quote?.status === 'COMPLETED' ? quote.fields?.versionLabel || '已登记' : '待完成报价' },
      { label: '报价金额', value: quote?.status === 'COMPLETED' && fromCents(quote.fields?.amountCents) ? '¥' + fromCents(quote.fields.amountCents) : '' }];
  }
  if (step.code === 'CONTRACT') return [{ label: '合同编号', value: f.contractNo || f.contractId },
    { label: '签约日期', value: date(f.signedDate) }, { label: '合同总额', value: fromCents(f.totalCents) ? '¥' + fromCents(f.totalCents) : '' }];
  if (step.code === 'START') return [{ label: '移交版本', value: f.handoverVersion ? 'V' + f.handoverVersion : '' },
    { label: '主工程编号', value: f.projectId }, { label: '实际开工', value: date(f.actualStartAt) },
    { label: '工程负责人', value: f.managerName || (f.managerUserId ? '编号 ' + f.managerUserId : '') }];
  return [];
}
function errorText(error) { return String(error && (error.msg || error.message) || '操作未完成，请重试'); }
const UPLOAD_HINT = '支持 PDF、JPG/JPEG、PNG、DWG/DXF、Word、Excel。单个文件最大 300 MB，超过 200 MB 的文件无法在微信重新下载。';
module.exports = { UPLOAD_HINT, choices, choiceState, customChoice, completionIssues, QUOTE_CHOICES, houseSelection, STEPS, SLOTS, definition, dateLabel, id, date, dateTime, fromCents, toCents, form, fieldRows, readyToFinish, payload, quoteOptions, slotFiles, workflow, records, facts, invitationView, reusableDesign, quotationMaterials, handoverChecklist, errorText };
