const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../miniprogram/pages/customer-flow/model');

test('金额用十进制字符串传输，草稿允许留空，非法金额不能被四舍五入成有效报价', () => {
  assert.equal(model.toCents('1234567890.01'), '123456789001');
  assert.equal(model.toCents('0.10'), '10');
  assert.equal(model.toCents(''), '');
  assert.equal(model.fromCents('900719925474099999'), '9007199254740999.99');
  for (const value of ['1.001', '-1', '1e5', '￥100', 'NaN']) assert.throws(() => model.toCents(value));
});

test('八步表单只序列化本步字段，报价和参考资料不会串到其他步骤', () => {
  const step = { code: 'INVITATION', fields: { contactMethod: '微信', invitationResult: 'PENDING', amountCents: '9999' }, attachments: [] };
  const form = model.form(step);
  form.appointmentDate = '2026-11-25'; form.appointmentTime = '10:30';
  form.fields.unexpected = 'hidden';
  const body = model.payload('INVITATION', form, 4);
  assert.equal(body.fields.appointmentAt, '2026-11-25T10:30');
  assert.equal(body.fields.invitationResult, 'PENDING');
  assert.equal(body.fields.amountCents, undefined);
  assert.equal(body.fields.unexpected, undefined);
  assert.equal(body.revision, 4);
  assert.equal(body.completed, undefined, '保存草稿不能冒充完成命令');
  assert.equal(body.fields.nextContactOn, undefined, '新记录不带升级前的“下次联系”');
  // 升级前保存的第 1 步“下次联系”不再是表单项，保存时原样带回，不影响客户的下次跟进日期
  const legacy = model.form({ code: 'INVITATION', nextFollowOn: '2026-12-03', fields: { contactMethod: '微信', nextContactOn: '2026-11-25' }, attachments: [] }, '2026-12-01');
  assert.equal(legacy.fields.nextContactOn, undefined, '旧日期不进入表单项');
  assert.equal(legacy.nextFollowOn, '2026-12-03');
  const kept = model.payload('INVITATION', legacy, 5).fields;
  assert.equal(kept.nextContactOn, '2026-11-25');
  assert.equal(model.payload('INTRODUCTION', { ...model.form({ code: 'INTRODUCTION', fields: { nextContactOn: '2026-11-25' } }) }, 5).fields.nextContactOn, undefined);
});

test('客户和资产ID保持字符串，拒绝不安全数字和任意URL附件', () => {
  const id = '900719925474099999';
  assert.equal(model.id(id), id);
  assert.equal(model.id(Number(id)), '');
  const f = model.form({ code: 'HOUSE_SELECTION', fields: {}, attachments: [{ assetId: id, title: '方案.pdf' }] });
  assert.equal(model.payload('HOUSE_SELECTION', f, 0).attachments[0].assetId, id);
  f.attachments.push({ url: 'https://outside.test/private.pdf', title: '伪引用' });
  assert.throws(() => model.payload('HOUSE_SELECTION', f, 0), /资料/);
});

test('流程响应必须属于当前客户，缺失步骤或重复步骤不能显示为正常流程', () => {
  const response = { customerId: '42', totalSteps: 8, revision: 0, completedCount: 0, progressPercent: 0,
    status: 'ACTIVE', canWrite: true, steps: model.STEPS.map((s, i) => ({ code: s.code, name: s.name, order: i + 1, status: 'TODO', fields: {}, attachments: [], source: i > 5 ? i === 6 ? 'CONTRACT' : 'ENGINEERING' : 'MANUAL' })) };
  assert.equal(model.workflow(response, '42').steps.length, 8);
  assert.throws(() => model.workflow(response, '43'), /客户/);
  assert.throws(() => model.workflow({ ...response, steps: response.steps.slice(1) }, '42'), /步骤/);
  assert.throws(() => model.workflow({ ...response, steps: Array(8).fill(response.steps[0]) }, '42'), /步骤/);
});

test('合同和开工保持事实展示，客户端不能序列化为手动完成记录', () => {
  for (const code of ['CONTRACT', 'START']) assert.throws(() => model.payload(code, model.form({ code }), 1), /事实/);
});

test('实际开工是业务日期，不把日期字段显示成虚构的北京时间08:00', () => {
  const facts = model.facts({ code: 'START', fields: { projectId: '91', actualStartAt: '2026-11-25' } });
  assert.equal(facts.find(f => f.label === '实际开工').value, '2026-11-25');
});

const { customerRow, tabFilter, homeSummary } = require('../miniprogram/utils/platform-crm');
test('客户列表的预约跟进与八步邀约日期分开，筛选和卡片使用同一日期', () => {
  const today='2026-11-26';
  const common={id:'1',name:'测试客户',lastFollowAt:'2026-11-25',workflow:{nextContactOn:'2026-11-25',currentStepName:'邀约确认'}};
  const booked=customerRow({...common,nextVisitDate:[2026,12,1]},{today});
  assert.equal(booked.appointment,'2026-12-01');
  assert.doesNotMatch(booked.cue,/逾期/);
  assert.match(booked.cue,/跟进/);
  assert.equal(booked.workflow.nextContactOn,'2026-11-25');
  assert.deepEqual(tabFilter([booked],'appointments',{today}),[booked]);
  const cleared=customerRow({...common,nextVisitDate:null},{today});
  assert.equal(cleared.appointment,'');
  assert.doesNotMatch(cleared.cue,/逾期|回访/);
  assert.deepEqual(tabFilter([cleared],'appointments',{today}),[]);
  const due=customerRow({...common,workflow:{nextContactOn:'2026-12-02'},nextVisitDate:[2026,11,25]},{today});
  assert.equal(due.cue,'逾期 1 天');
  assert.deepEqual(tabFilter([due],'due',{today}),[due]);
});


test('暂停客户保留原再联系日期，不进入到期催办或逾期统计', () => {
  const today = '2026-11-28';
  const base = { id: 'paused', name: '暂缓客户', lastFollowAt: '2026-11-20',
    workflow: { status: 'PAUSED', statusReason: '等待批复' } };
  const cases = [
    { date: [2026,11,27], expected: '2026-11-27' },
    { date: [2026,11,28], expected: '2026-11-28' },
    { date: [2026,12,2], expected: '2026-12-02' },
    { date: null, expected: '' }
  ];
  const rows = cases.map((item, index) => customerRow({ ...base, id: String(index + 1), nextVisitDate: item.date }, { today, canWrite: true }));
  rows.forEach((row, index) => {
    assert.equal(row.appointment, cases[index].expected);
    assert.equal(row.cue, '暂缓');
    assert.equal(row.stageName, '暂缓');
    assert.match(row.detail, /暂缓/);
    assert.deepEqual(tabFilter([row], 'due', { today }), []);
    assert.deepEqual(tabFilter([row], 'appointments', { today }), index === 2 ? [row] : []);
  });
  const summary = homeSummary(cases.map((item, index) => ({
    ...base, id: String(index + 1), nextVisitDate: item.date
  })), [], { roleCode: 'sales' }, today);
  assert.equal(summary.due.length, 0);
  assert.equal(summary.overdue.length, 0);
  assert.equal(summary.upcoming.length, 1);

  const activeOverdue = customerRow({ ...base, id: 'active', nextVisitDate: [2026,11,27],
    workflow: { status: 'ACTIVE' } }, { today, canWrite: true });
  assert.match(activeOverdue.cue, /逾期/);
  assert.deepEqual(tabFilter([activeOverdue], 'due', { today }), [activeOverdue]);
  assert.equal(homeSummary([{ ...base, id: 'active', nextVisitDate: [2026,11,27],
    workflow: { status: 'ACTIVE' } }], [], { roleCode: 'sales' }, today).overdue.length, 1);
});


test('列表与八步页共用当前原包及主工程事实，接收不等于开工',()=>{
  const CRM=require('../miniprogram/utils/platform-crm');
  const response={customerId:'42',totalSteps:8,revision:1,completedCount:2,progressPercent:25,currentStepCode:'HOUSE_SELECTION',status:'ACTIVE',
    steps:model.STEPS.map((step,i)=>({code:step.code,status:i<2?'COMPLETED':'TODO',fields:{},attachments:[]}))};
  const cases=[
    [{commissionStatus:'EXTERNAL_PENDING'},'TODO','待登记外部成果'],
    [{commissionStatus:'EXTERNAL_READY',contractSigned:false},'TODO','待提交工程移交，缺正式施工合同'],
    [{commissionStatus:'HANDOVER_SUBMITTED',handoverStatus:'PENDING',handoverVersion:2},'TODO','已移交，待指定工程人员接收 · 移交 V2'],
    [{commissionStatus:'HANDOVER_RETURNED',handoverStatus:'RETURNED',handoverVersion:2},'TODO','移交已退回，待补齐重提 · 移交 V2'],
    [{commissionStatus:'HANDOVER_SUBMITTED',handoverStatus:null,handoverVersion:3},'TODO','移交资料待核对 · 移交 V3'],
    [{commissionStatus:'HANDOVER_SUBMITTED',handoverStatus:'PENDING',handoverVersion:2,projectId:'991'},'DRAFT','已移交，待指定工程人员接收 · 移交 V2'],
    [{commissionStatus:'HANDOVER_RETURNED',handoverStatus:'RETURNED',handoverVersion:2,projectId:'991',actualStartAt:'2026-11-27'},'DRAFT','移交已退回，待补齐重提 · 移交 V2'],
    [{commissionStatus:'HANDOVER_SUBMITTED',handoverStatus:null,handoverVersion:3,projectId:'991'},'DRAFT','移交资料待核对 · 移交 V3'],
    [{commissionStatus:'ACCEPTED'},'TODO','工程已接收，但缺少关联主工程'],
    [{commissionStatus:'ACCEPTED',projectId:'991'},'DRAFT','工程已接收，待实际开工'],
    [{projectId:'991',actualStartAt:'2026-11-27'},'DRAFT','已登记开工日期，开工凭据待核对'],
    [{projectId:'991',actualStartAt:'2026-11-27'},'COMPLETED','已实际开工']
  ];
  for(const [fields,status,expected] of cases){
    response.steps[7]={...response.steps[7],status,fields:{commissionId:'900719925474099999',...fields}};
    const detail=model.workflow(response,'42');
    const summary={...response,steps:undefined,start:response.steps[7]};
    for(const mainStatus of ['ACTIVE','PAUSED','LOST']){
      const row=CRM.customerRow({id:'42',name:'原客户',workflow:{...summary,status:mainStatus}},{canWrite:true});
      assert.equal(row.engineeringHint,expected);assert.equal(detail.engineeringHint,expected);
      assert.match(row.progress,/^2\/8步/);assert.equal(row.workflow.status,mainStatus);
      if(mainStatus==='ACTIVE')assert.equal(row.stageName,'户型选择');
      else assert.equal(row.stageName,mainStatus==='LOST'?'已流失':'暂缓');
    }
    assert.equal(detail.currentStepName,'户型选择');
  }
});

test('步骤日期按节点命名，补录显式标注，邀约的计划与实际到店成对', () => {
  assert.equal(model.dateLabel('INVITATION'), '邀约日期');
  assert.equal(model.dateLabel('MEASUREMENT'), '测量日期');
  assert.equal(model.dateLabel('QUOTATION'), '报价日期');
  assert.equal(model.dateLabel('CONTRACT'), '发生日期', '事实步骤兜底通用口径');
  const created = '2026-12-01T02:00:00Z';
  const rows = model.records([
    { id: '1', stepCode: 'MEASUREMENT', type: 'COMPLETE', occurredOn: '2026-11-20', createdAt: created, attachments: [] },
    { id: '2', stepCode: 'INVITATION', type: 'SAVE', occurredOn: '2026-12-01', createdAt: created, attachments: [] },
    { id: '3', stepCode: 'QUOTATION', type: 'SAVE', occurredOn: null, createdAt: created, attachments: [] }
  ]);
  assert.equal(rows[0].backdated, true); assert.equal(rows[0].dateLabel, '测量日期');
  assert.equal(rows[1].backdated, false); assert.equal(rows[1].dateLabel, '邀约日期');
  assert.equal(rows[2].backdated, false); assert.equal(rows[2].dateLabel, '报价日期');
  const flow = { steps: [
    { code: 'INVITATION', status: 'COMPLETED', occurredOn: '2026-11-25', fields: {} },
    { code: 'INTRODUCTION', status: 'TODO', occurredOn: null, fields: {} } ] };
  const waiting = model.invitationView({ code: 'INVITATION', fields: { appointmentAt: '2020-01-01T14:00' } }, flow);
  assert.equal(waiting.appointmentText, '2020-01-01 14:00', '服务端保存的是北京时间，不随设备时区变化'); assert.equal(waiting.actualText, ''); assert.equal(waiting.overdue, true, '约定已过且未讲解即待确认到店');
  const visited = model.invitationView({ code: 'INVITATION', fields: { appointmentAt: '2020-01-01T14:00' } },
    { steps: [flow.steps[0], { ...flow.steps[1], status: 'COMPLETED', occurredOn: '2020-01-02' }] });
  assert.equal(visited.actualText, '2020-01-02'); assert.equal(visited.overdue, false, '已讲解即实际到店成立');
  const planned = model.invitationView({ code: 'INVITATION', fields: { appointmentAt: '2099-01-01T09:00' } }, flow);
  assert.equal(planned.overdue, false, '未来约定不算逾期');
  assert.equal(model.invitationView({ code: 'INVITATION', fields: {} }, flow).appointmentText, '');
});


test('移交任务卡聚合八步资料与委托成果，按阶段给出动作', () => {
  const workflow = { steps: [
    { code: 'MEASUREMENT', fields: { checked: true }, attachments: [{ assetId: '1', title: 'a' }] },
    { code: 'QUOTATION', fields: { designFileAssetId: '2', quoteId: '9', versionLabel: 'V2', communicated: true } } ] };
  const none = model.handoverChecklist(workflow, null);
  assert.equal(none.statusLabel, '待登记委托'); assert.equal(none.action, 'entrust');
  assert.equal(none.items.filter(item => item.done).length, 4, '05/06 已有资料自动勾选');
  const communication = none.items.find(item => item.key === 'quoteCommunication');
  assert.equal(communication.label, '报价已沟通');
  assert.equal(communication.done, true);
  assert.equal(none.items.some(item => item.label === '客户确认凭据' && item.done), false, '沟通记录不是确认凭据');
  assert.equal(none.items.find(item => item.key === 'resultFile').detail, '可引用 06 步已传设计文件');
  const entrust = { status: 'EXTERNAL_READY', commissionId: '9007199254740991234',
    currentResult: { version: 1, data: { resultAssetId: '11', drawingAssetId: '12', reviewAssetId: '13' }, attachments: [] } };
  const ready = model.handoverChecklist(workflow, entrust);
  assert.equal(ready.statusLabel, '待移交工程'); assert.equal(ready.action, 'handover');
  assert.equal(ready.doneCount, 7); assert.equal(ready.commissionId, '9007199254740991234'); assert.equal(ready.submitted, false);
  assert.equal(model.handoverChecklist(workflow, { status: 'HANDOVER_SUBMITTED', commissionId: '9007199254740991234' }).submitted, true);
  const accepted = model.handoverChecklist(workflow, { status: 'ACCEPTED', commissionId: '9007199254740991234' });
  assert.equal(accepted.accepted, true); assert.equal(accepted.action, '');
  const bare = model.handoverChecklist({ steps: [{ code: 'MEASUREMENT', fields: {}, attachments: [] }, { code: 'QUOTATION', fields: {} }] }, null);
  assert.equal(bare.items.filter(item => item.done).length, 0);
});

test('只认已完成的讲解，按北京时间判断当天预约是否已过', () => {
  const step = { fields: { appointmentAt: '2026-12-01T09:00' } };
  const before = Date.parse('2026-12-01T00:59:00Z');
  const after = Date.parse('2026-12-01T06:00:00Z');
  const draft = { steps: [{ code: 'INTRODUCTION', status: 'DRAFT', occurredOn: '2026-12-01' }] };
  assert.deepEqual(model.invitationView(step, draft, before), {
    appointmentText: '2026-12-01 09:00', actualText: '', overdue: false
  });
  assert.deepEqual(model.invitationView(step, draft, after), {
    appointmentText: '2026-12-01 09:00', actualText: '', overdue: true
  });
  const finished = { steps: [{ ...draft.steps[0], status: 'COMPLETED' }] };
  assert.deepEqual(model.invitationView(step, finished, after), {
    appointmentText: '2026-12-01 09:00', actualText: '2026-12-01', overdue: false
  });

});
