const { id, money } = require('../accounting/model');
const { day } = require('../../../utils/finance-date');
const FAMILIES = [{ key: 'BUSINESS', label: '业务岗位' }, { key: 'ENGINEERING', label: '工程岗位' }, {key:'FINANCE',label:'财务岗位'}];
const revision = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : -1;
const family = value => FAMILIES.some(row => row.key === value);
function month(value) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || '')) ? String(value) : ''; }
function cents(value, signed = false) {
  const text = String(value ?? '').trim(); if (!(signed ? /^-?\d+(\.\d{1,2})?$/ : /^\d+(\.\d{1,2})?$/).test(text)) return null;
  const parts = text.replace(/^-/, '').split('.'), result = Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0'));
  return Number.isSafeInteger(result) && result <= 1e12 ? (text.startsWith('-') ? -result : result) : null;
}
function inputMoney(value) { const text = money(value); return text === '—' ? '' : text.replace(/,/g, ''); }
function rule(value, company) {
  if (!value || !id(value.id) || id(value.companyId) !== company || !family(value.family) || revision(value.version) < 1
      || !month(value.effectiveMonth) || value.calculationMode !== 'MANUAL_ONLY') throw Error('薪酬规则响应不匹配');
  return { id: id(value.id), companyId: company, family: value.family, version: revision(value.version), effectiveMonth: value.effectiveMonth,
    baseSalaryNote: String(value.baseSalaryNote || ''), assessmentNote: String(value.assessmentNote || ''), commissionNote: String(value.commissionNote || ''),
    evidenceNote: String(value.evidenceNote || ''), date: day(value.createdAt) };
}
function context(value, company, period) {
  if (!value || id(value.companyId) !== company || value.month !== period || (value.manualOnly !== true && !(value.manualOnly===false&&Array.isArray(value.schemes)&&value.schemes.length)) || typeof value.canWrite !== 'boolean'
      || !Array.isArray(value.rules) || !Array.isArray(value.staff) || !Array.isArray(value.projects)) throw Error('薪酬工作范围响应不匹配');
  const rules = value.rules.map(item => {
    if (!family(item.family) || revision(item.latestVersion) < 0 || !['UNCONFIGURED', 'CONFIGURED'].includes(item.status)
        || (item.status === 'UNCONFIGURED') !== (item.effectiveRule == null)) throw Error('薪酬规则状态不明确');
    const effective = item.effectiveRule ? rule(item.effectiveRule, company) : null;
    if (effective && (effective.family !== item.family || effective.effectiveMonth > period || effective.version > revision(item.latestVersion))) throw Error('薪酬规则生效范围不匹配');
    return { family: item.family, status: item.status, latestVersion: revision(item.latestVersion), effectiveRule: effective };
  });
  const schemes=Array.isArray(value.schemes)?value.schemes:[];
  if (!['BUSINESS','ENGINEERING',...(schemes.length?['FINANCE']:[])].every(k=>rules.some(r=>r.family===k)) || new Set(rules.map(row => row.family)).size !== rules.length) throw Error('业务和工程规则状态不完整');
  return { companyId: company, month: period, canWrite: value.canWrite, rules, schemes, schemeVersion:value.schemeVersion||"",
    staff: value.staff.map(person => { if (!id(person.id) || !family(person.family)) throw Error('员工范围无效'); const scheme=schemes.find(s=>s.role===person.role&&person.family===s.family);
      if(schemes.length&&!scheme)throw Error('考核岗位不匹配');
      return { id:id(person.id), name:String(person.name||'本公司员工')+(scheme?' · '+scheme.name:''), family:person.family, role:person.role||'' }; }),
    projects: value.projects.map(project => { if (!id(project.id)) throw Error('项目编号无效'); return { id: id(project.id), name: String(project.name || '工程项目') }; }) };
}
function reviewLabel(status) {
  return ({PENDING:'待复核',APPROVED:'已通过',RETURNED:'已退回'})[status]||'';
}
function record(value, company) {
  const facts = value?.snapshot;
  if (!value || !id(value.id) || id(value.companyId) !== company || !id(value.userId) || !month(value.month) || !family(value.family)
      || revision(value.version) < 1 || id(facts?.companyId) !== company || id(facts?.userId) !== id(value.userId) || facts?.month !== value.month || facts?.family !== value.family
      || !['MANUAL_ONLY','SCORECARD'].includes(facts?.calculationMode) || facts?.cashFact !== false || !Array.isArray(facts.commissions)) throw Error('薪酬核算记录响应不匹配');
  for (const key of ['baseSalaryCents', 'commissionCents', 'adjustmentCents', 'totalCents']) if (money(facts[key]) === '—') throw Error('薪酬金额无效');
  if (!['UNCONFIGURED', 'CONFIGURED'].includes(facts.ruleStatus) || (facts.ruleStatus === 'UNCONFIGURED') !== (facts.rule == null)) throw Error('历史规则依据无效');
  const appliedRule = facts.rule ? rule(facts.rule, company) : null;
  if (appliedRule && (appliedRule.family !== value.family || appliedRule.effectiveMonth > value.month)) throw Error('历史规则生效范围不匹配');
  const lines = facts.commissions.map((line, index) => {
    if (!id(line.projectId) || money(line.amountCents) === '—' || line.stage && !id(line.stage.stageId)) throw Error('提成依据无效');
    return { key: String(index), projectId: id(line.projectId), projectName: String(line.projectName || ''), stageId: line.stage ? id(line.stage.stageId) : '',
      stageName: line.stage ? String(line.stage.label || line.stage.stageKey) : '未关联付款节点', netText: line.stage ? money(line.stage.netCollectedCents) : '',
      amountText: money(line.amountCents), amount: inputMoney(line.amountCents), basis: String(line.basis || '') };
  });
  const award=facts.incentive;
  if(facts.calculationMode==='SCORECARD'&&(!award?.input||!award.scheme?.metrics||!Array.isArray(award.input.scores)))throw Error('考核明细不完整');
  const assessment=award?{...award,gross:money(facts.grossCents),award:money(award.awardCents),score:(Number(award.scoreHundredths)/100).toFixed(2),
    withheld:money(String(award.input.withholdingCents)),target:money(String(award.input.targetCents)),
    metrics:award.scheme.metrics.map((metric,i)=>({...metric,score:award.input.scores[i]??'不适用'}))}:null;
  return { assessment, reviewLabel:reviewLabel(value.reviewStatus), id: id(value.id), companyId: company, userId: id(value.userId), userName: String(facts.userName || '员工'), family: value.family, month: value.month,
    version: revision(value.version), date: day(value.createdAt), note: String(value.note || ''), rule: appliedRule,
    ruleLabel: appliedRule ? '规则 V' + appliedRule.version : assessment ? '月奖方案 ' + assessment.input.version : '规则待配置 · 人工确认',
    baseText: money(facts.baseSalaryCents), commissionText: money(facts.commissionCents), adjustmentText: money(facts.adjustmentCents), totalText: money(facts.totalCents),
    base: inputMoney(facts.baseSalaryCents), adjustment: inputMoney(facts.adjustmentCents), commissions: lines };
}
function settlement(value) {
  if (!id(value?.currentRecordId) || !Number.isSafeInteger(value.registrationCount) || value.registrationCount < 0 ||
      !Number.isSafeInteger(value.paymentCount) || value.paymentCount < 0) throw Error('原单归属尚未核实');
  const result = { currentRecordId: id(value.currentRecordId), registrationCount: value.registrationCount, paymentCount: value.paymentCount };
  if (value.latestPaymentId != null && !id(value.latestPaymentId)) throw Error('财务付款原单编号无效');
  result.latestPaymentId = id(value.latestPaymentId);
  for (const key of ['due', 'gross', 'refunded', 'paid', 'unpaid', 'overpaid']) {
    const amount = value[key + 'Cents'];
    if (typeof amount !== 'string' || !/^\d{1,19}$/.test(amount)) throw Error('付款核对金额无效');
    result[key + 'Text'] = money(amount);
  }
  const unpaid = Number(value.unpaidCents);
  result.canRegister = Number.isSafeInteger(unpaid) && unpaid > 0 && unpaid <= 1e12 && result.overpaidText === '0.00';
  return result;
}
function page(value, expectedPage, company, kind) {
  if (!value || !Array.isArray(value.list) || Number(value.pageNo) !== expectedPage || !Number.isSafeInteger(Number(value.total)) || Number(value.total) < 0) throw Error('薪酬分页响应无效');
  return { rows: value.list.map(item => kind === 'rules' ? rule(item, company) : record(item, company)), total: Number(value.total) };
}
function stages(value, projectId) {
  if (!value || id(value.projectId) !== projectId || !Array.isArray(value.stages)) throw Error('提成项目响应不匹配');
  return [{ stageId: '', label: '不关联付款节点', netText: '' }, ...value.stages.map(row => {
    if (!id(row.stageId) || !id(row.contractId) || money(row.expectedCents) === '—' || money(row.netCollectedCents) === '—') throw Error('付款节点数据无效');
    return { stageId: id(row.stageId), label: String(row.label || row.stageKey || '付款节点'), netText: money(row.netCollectedCents), expectedText: money(row.expectedCents) };
  })];
}
function startScore(ctx,person,previous) {
  const scheme=ctx.schemes?.find(s=>s.role===person.role&&s.family===person.family);
  if(!scheme)return {};
  const old=previous?.input?.role===person.role&&previous.input.version===ctx.schemeVersion?previous.input:null;
  return {scorecard:{version:ctx.schemeVersion,role:scheme.role,name:scheme.name,target:old?inputMoney(String(old.targetCents)):'',
    withheld:old?inputMoney(String(old.withholdingCents)):'0',metrics:scheme.metrics.map((m,i)=>({...m,
      na:!!old&&old.scores[i]==null,score:String(old?.scores[i]??'')}))}};
}
function trial(form){
  const s=form?.scorecard;
  if(!s)return null;
  const targetCents=cents(s.target), withholdingCents=cents(s.withheld);
  const scores=s.metrics.map(m=>m.na?null:/^\d{1,3}$/.test(m.score)?Number(m.score):NaN);
  const valid=s.metrics.filter(m=>!m.na);
  const w=valid.reduce((a,m)=>a+m.weight,0), points=valid.reduce((a,m)=>a+Number(m.score)*m.weight,0);
  if(!w||targetCents==null||targetCents>1e10||withholdingCents==null||scores.some(x=>x!==null&&(!Number.isInteger(x)||x>100)))return null;
  const award=Math.floor((targetCents*points+w*50)/(w*100));
  const base=cents(form.base),adj=cents(form.adjustment,true);
  return {score:(Math.round(100*points/w)/100).toFixed(2),award:money(String(award)),earned:award,net:award-withholdingCents,
    gross:base==null||adj==null?'—':money(String(base+adj+award)),
    input:{version:s.version,role:s.role,targetCents,withholdingCents,scores}};
}
function total(form) {
  const base = cents(form?.base), adjustment = cents(form?.adjustment, true), lines = form?.commissions || [];
  if (base == null || adjustment == null || lines.some(line => cents(line.amount) == null)) return '—';
  const calculated=trial(form);
  if(form.scorecard&&!calculated)return '—';
  return money(String(base + adjustment + (calculated?.net||0) + lines.reduce((sum, line) => sum + cents(line.amount), 0)));
}
function recordPayload(form, ctx, selectedFamily) {
  if (!ctx.canWrite || !ctx.staff.some(person => person.id === form.userId && person.family === selectedFamily)) throw Error('请选择本公司当前岗位的员工');
  const base = cents(form.base), adjustment = cents(form.adjustment, true), note = String(form.note || '').trim();
  if (base == null || adjustment == null || !form.confirmed || !note || note.length > 1000 || revision(form.expectedVersion) < 0) throw Error('请填写底薪、调整及说明，并确认人工核算金额');
  if (form.commissions.length > 30) throw Error('提成明细最多30项');
  const commissions = form.commissions.map(line => {
    const amount = cents(line.amount), basis = String(line.basis || '').trim();
    if (!ctx.projects.some(p => p.id === line.projectId) || !amount || !basis || basis.length > 1000 || line.stageId && !(line.stages || []).some(s => s.stageId === line.stageId))
      throw Error('请核对每项提成的项目、付款节点、人工金额及依据');
    return { projectId: line.projectId, stageId: line.stageId || null, amountCents: amount, basis };
  });
  const calculated=trial(form);
  if(ctx.schemes?.length&&(!calculated||!ctx.staff.some(p=>p.id===form.userId&&p.role===calculated.input.role)))throw Error('请核对岗位、目标奖和各项评分，至少一项有效');
  if(calculated&&commissions.length)throw Error('请先核对历史提成，项目提成另走项目应付');
  const sum = base + adjustment + (calculated?.net||0) + commissions.reduce((sum, row) => sum + row.amountCents, 0);
  if (sum < 0 || sum > 1e12) throw Error('核算合计超出允许范围');
  return { ...(calculated?{incentive:calculated.input}:{}), userId: form.userId, family: selectedFamily, month: ctx.month, expectedVersion: form.expectedVersion,
    ruleId: ctx.rules.find(r => r.family === selectedFamily)?.effectiveRule?.id || null, baseSalaryCents: base, adjustmentCents: adjustment, commissions, note, manuallyConfirmed: true };
}
function rulePayload(form, ctx, selectedFamily) {
  if (!ctx.canWrite || !form.confirmed || !month(form.effectiveMonth)) throw Error('请填写生效月份，并确认规则由管理层提供');
  const body = { family: selectedFamily, expectedVersion: ctx.rules.find(r => r.family === selectedFamily).latestVersion, effectiveMonth: form.effectiveMonth, managementConfirmed: true };
  for (const key of ['baseSalaryNote', 'assessmentNote', 'commissionNote', 'evidenceNote']) {
    body[key] = String(form[key] || '').trim(); if (!body[key] || body[key].length > (key === 'evidenceNote' ? 1000 : 2000)) throw Error('请完整填写底薪、考核、提成规则及管理层确认依据');
  }
  return body;
}
module.exports = { reviewLabel, trial, startScore, FAMILIES, id, money, month, cents, context, record, settlement, rule, page, stages, total, recordPayload, rulePayload };
