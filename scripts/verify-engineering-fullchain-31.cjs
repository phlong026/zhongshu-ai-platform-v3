const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, render } = require('./role-page-runtime.cjs');
const Hub = require('../miniprogram/pages/build/project-home');
const auth = require('../miniprogram/api/auth');

const projectId = '9007199254740993', customerId = '311', contractId = '312', companyId = '313';
const nodeId = '321', recordId = '322', planId = '323', materialId = '324', supplyId = '325', payableId = '326';
const preDeliveryId = '331', retentionId = '332', retentionStage = 'STAGE_332';
const contractAsset = '9007199254741011', siteAsset = '9007199254741012';
const signatureAsset = '9007199254741013', settlementAsset = '9007199254741014';
const projectPath = '/admin-api/franchise/engineering/' + projectId;
const handoverPath = '/admin-api/franchise/customers/' + customerId + '/engineering-handover';
const contractTicket = handoverPath + '/versions/2/materials/CONTRACT/assets/' + contractAsset + '/download-tickets';
const settlementTicket = projectPath + '/documents/' + settlementAsset + '/download-tickets';
const today = '2026-12-05';
const siteNote = '合成现场记录';
const current = () => getCurrentPages().at(-1);
const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children)]);
const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve));
};

async function fixture() {
  const runtime = await connect({ lifecycles: true });
  const query = 'franchise:engineering:query';
  const engineer = { postId: '341', userId: '351', orgId: companyId, orgType: 'store', roleCode: 'engineer',
    permissions: [query, 'franchise:engineering:write'] };
  const finance = { ...engineer, postId: '342', roleCode: 'finance', permissions: [query, 'franchise:engineering:collect'] };
  auth.saveLogin({ accessToken: 'synthetic-fullchain-31', userId: engineer.userId });
  auth.savePosts([engineer, finance]);
  auth.switchPost(engineer.postId);

  // Keep the real expand controls available for exercising the node and record lists.
  const priorNodes = ['317', '318', '319'].map((id, index) => ({ id, nodeIndex: index + 1,
    name: '合成前置节点 ' + id, status: 'DONE', completedAt: '2026-12-04' }));
  const priorRecords = ['327', '328', '329'].map(id => ({ id, node_id: nodeId, note: '合成历史记录 ' + id,
    occurred_at: Date.parse('2026-12-04T08:00:00+08:00'), file_asset_ids: '[]', completion: false }));
  const node = { id: nodeId, nodeIndex: 4, name: '合成验收节点', status: 'IN_PROGRESS', startDate: '2026-12-04', endDate: '2026-12-08' };
  const detail = { id: projectId, customerId, saleContractId: contractId, customer: '合成客户', name: '合成主工程',
    managerUserId: engineer.userId, assignedEngineerUserId: engineer.userId,
    actualStartAt: '2026-12-01', status: 'IN_PROGRESS', handoverMode: 'CUSTOMER_DIRECT',
    sourceCustomerHandoverId: '361', customerHandoverVersion: 2, nodes: [...priorNodes, node], siteRecords: priorRecords, closure: {} };
  const stages = [
    { stageId: preDeliveryId, stage: 'STAGE_331', label: '交付前进度款', expectedCents: 1000, confirmedCents: 800,
      remainingCents: 200, planVersion: 4, trigger: 'ON_SIGN', afterDelivery: false },
    { stageId: retentionId, stage: retentionStage, label: '交付后保留款', expectedCents: 2000, confirmedCents: 0,
      remainingCents: 2000, planVersion: 4, trigger: 'DATE', due: '2026-12-10', afterDelivery: true }
  ];
  const paymentPlan = { contractId, version: 4, totalCents: 3000, stages: stages.map((row, index) => ({
    id: row.stageId, key: row.stage, label: row.label, trigger: row.trigger,
    amountCents: row.expectedCents, sequence: index + 1
  })) };
  const handover = { mode: 'DIRECT', projectId, customerId, packets: [{
    version: 2, status: 'ACCEPTED', designFiles: [], quoteFiles: [],
    businessMaterials: { sections: [{ code: 'CONTRACT', recordId: contractId,
      files: [{ assetId: contractAsset, title: '合成施工合同.pdf' }] }] },
    paymentPlan: { source: 'CONTRACT', companyId, customerId, contractId, contractPlanVersion: 4, revision: 1,
      totalCents: paymentPlan.totalCents, stages: paymentPlan.stages }
  }] };
  const line = { materialId, supplyId, payableId, nodeId, name: '合成材料', supplier: '合成供应商', unit: '件',
    quantity: 4, received: 2, remaining: 2, totalCents: 400, paidCents: 100, remainingCents: 300 };
  const materials = { projectId, plans: [{ materialPlanId: planId, nodeId, arrival: '部分到货', lines: [line] }] };
  const settle = { materialsTotalCents: 400, materialsPaidCents: 100, materialsRemainingCents: 300 };
  const writes = [], tickets = [], opened = [], unexpectedWrites = [];
  const uploadIds = [siteAsset, signatureAsset, settlementAsset];
  wx.showModal = ({ success }) => success({ confirm: true });
  wx.getFileSystemManager = () => ({
    readFile: ({ success }) => success({ data: '/9j/4AAQ' }),
    statSync: () => ({ size: 6 }),
    readFileSync: () => '%PDF-1.4'
  });
  wx.base64ToArrayBuffer = data => Buffer.from(data, 'base64');
  wx.downloadFile = request => {
    const asset = new URL(request.url).pathname.split('/').at(-2);
    setImmediate(() => request.success({ statusCode: 200, tempFilePath: '/synthetic/' + asset + '.pdf' }));
    return { onHeadersReceived: listener => listener({ header: { 'Content-Type': 'application/pdf' } }) };
  };
  wx.openDocument = ({ filePath }) => opened.push(filePath);

  wx.request = req => {
    const path = new URL(req.url).pathname, method = req.method || 'GET';
    const postId = auth.currentApiPost()?.postId;
    const reply = (data, code = 0) => setImmediate(() => req.success({ statusCode: 200, data: { code, data, msg: '合成请求拒绝' } }));
    if (method === 'GET') {
      if (path.endsWith('/engineering/projects/contract-filing')) return reply(postId === engineer.postId);
      if (path === handoverPath) return reply(handover);
      if (path === projectPath) return reply({ ...detail, canReadHandover: postId === engineer.postId });
      if (path === projectPath + '/collections') return reply({ stages, records: [], declarations: [] });
      if (path === projectPath + '/materials/summary') return reply(materials);
      if (path === projectPath + '/settle-summary') return reply(settle);
      if (path === projectPath + '/payment-plan') return reply({ paymentPlan, needsRefresh: false, contractChanged: false });
      if (path === projectPath + '/site-records') return reply({ records: detail.siteRecords });
      if (path === projectPath + '/plan/history') return reply([{ version: 1,
        nodes: JSON.stringify([{ nodeIndex: 1, name: '合成计划原版', status: 'DONE' }]) }]);
      return reply([]);
    }
    if (path.endsWith('/download-tickets')) {
      tickets.push({ path, postId });
      if (path !== contractTicket && path !== settlementTicket) return reply(null, 1099000002);
      const asset = path.split('/').at(-2);
      return reply({ downloadUrl: '/admin-api/franchise/assets/' + asset + '/content?token=synthetic' });
    }
    if (path === '/admin-api/franchise/assets/upload-tickets') {
      const assetId = uploadIds.shift();
      assert.ok(assetId, '每条写入只上传一份独立凭据');
      return reply({ assetId, uploadUrl: '/admin-api/franchise/assets/' + assetId + '/content?token=synthetic' });
    }
    if (path.startsWith('/admin-api/franchise/assets/') && method === 'PUT' && path.endsWith('/content')) return reply({});
    if (path.startsWith('/admin-api/franchise/assets/') && method === 'POST' && path.endsWith('/complete')) return reply({ uploadStatus: 'ACCEPTED' });
    const body = req.data;
    if (method !== 'POST' || !['site-records', 'deliver', 'settle', 'archive'].some(action => path === projectPath + '/' + action)) {
      unexpectedWrites.push({ path, method });
      return reply(null, 1099000002);
    }
    writes.push({ path, body });
    if (path === projectPath + '/site-records') {
      detail.siteRecords.unshift({ id: recordId, node_id: body.nodeId, occurred_at: Date.parse(body.occurredAt + 'T08:00:00+08:00'), note: body.note,
        file_asset_ids: JSON.stringify(body.fileAssetIds), completion: false });
      return reply({ createdId: recordId, records: { records: [{
        id: recordId, nodeId: body.nodeId, occurredAt: body.occurredAt, note: body.note,
        fileAssetIds: JSON.stringify(body.fileAssetIds), completion: false
      }] } });
    }
    if (path === projectPath + '/deliver') {
      detail.status = 'DELIVERED';
      Object.assign(detail.closure, { deliveredAt: body.date, recipient: body.recipient, fileAssetId: body.fileAssetId,
        ownerAssetId: body.ownerAssetId });
    } else if (path === projectPath + '/settle') {
      Object.assign(detail.closure, { settledAt: body.date, settleNote: body.note, settleAssetId: body.assetId });
    } else {
      detail.status = 'ARCHIVED';
      detail.closure.archivedAt = today;
    }
    return reply({ status: detail.status });
  };
  return { runtime, detail, node, line, stages, finance, writes, tickets, opened, unexpectedWrites };
}

test('同一客户、合同和主工程沿四入口走到归档，凭据与原期次保持原作用域', async () => {
  const f = await fixture();
  const open = async url => { await f.runtime.callWxMethod('reLaunch', { url }); await flush(); return current(); };
  const control = async selector => (await f.runtime.currentPage()).$(selector);
  const tap = async selector => {
    const button = await control(selector);
    assert.ok(button, selector);
    await button.tap();
    await flush();
    return current();
  };
  const follow = url => tap('[data-url="' + url + '"]');
  const tapRouteButton = async (className, url, label) => {
    const page = current();
    const matched = flatten(render(page.file, page.data)).filter(node => node.tag === 'button'
      && String(node.attrs.class).split(/\s+/).includes(className) && node.attrs['data-url'] === url);
    assert.equal(matched.length, 1, label + '应显示唯一入口按钮');
    const disabled = matched[0].attrs.disabled;
    assert.ok(disabled === undefined || disabled === false, label + '入口可点击');
    const selector = 'button.' + className + '[data-url="' + url + '"]';
    assert.ok((await (await control(selector)).text()).includes(label), label + '入口文案可见');
    return tap(selector);
  };
  const openEntry = async key => {
    const home = await open(Hub.url(projectId));
    const { hub } = home.data;
    const { url, label } = key==='progress' ? {url:hub.progressUrl,label:'施工进度与现场'} : hub.entries.find(entry=>entry.key===key);
    const page = await tapRouteButton(key==='progress'?'hub-progress-card':'hub-entry', url, label);
    assert.equal(page.data.p.id, projectId);
    assert.equal(page.data.view, {progress:'project',funds:'materials'}[key]||key, label);
    return page;
  };
  const assertSiteRecord = async (page, entry, archived = false) => {
    assert.deepEqual([page.data.p.id, page.data.node.id], [projectId, nodeId], entry);
    assert.ok(await control('.node-site-records'), entry + '显示现场记录区');
    await tap('button.record-more[data-section="site"]');
    await tap('button.site-record-summary[data-id="' + recordId + '"]');
    const section = await control('.node-site-records');
    const visibleText = await section.text();
    assert.ok(visibleText.includes(today) && visibleText.includes(siteNote), entry + '显示原记录日期和正文');
    const edit = await control('.node-site-records button[bindtap="pickSite"][data-id="' + recordId + '"]');
    if (archived) assert.equal(edit, null, entry + '隐藏原记录更正入口');
    else assert.equal(await edit?.text(), '更正', entry + '更正按钮指向原记录');
    const original = page.data.siteRecords.filter(row => row.note === siteNote);
    assert.deepEqual(original.map(row => [row.id, row.nodeId, row.files]),
      [[recordId, nodeId, [{ assetId: siteAsset }]]], entry);
  };

  const home = await open(Hub.url(projectId));
  assert.ok(home.data.hub, home.data.error);
  assert.equal(home.data.paymentPlan.contractId, contractId);
  assert.deepEqual(home.data.hub.entries.map(entry => entry.label), ['项目资料', '项目材料', '项目账本', '交付与结算']);
  const documents = await openEntry('documents');
  const original = documents.data.materialsView.groups.find(group => group.key === 'contract').rows[0];
  assert.equal(documents.data.externalHandoverUrl, '/pages/external-handover/index?customerId=' + customerId);
  assert.equal(documents.data.materialsView.source, '业务直接移交');
  assert.equal(documents.data.externalHandoverVersion, 2);
  assert.equal(documents.data.materialsView.plan.version, 4);
  assert.equal(original.file.assetId, contractAsset);
  await tap('[data-group="contract"][data-key="' + original.key + '"]');
  assert.deepEqual(f.tickets.map(row => row.path), [contractTicket]);
  assert.deepEqual(f.opened, ['/synthetic/' + contractAsset + '.pdf']);

  let progress = await openEntry('progress');
  const history = await tapRouteButton('plan-site-entry', progress.data.nodeRecordUrl + '&focus=site', '现场记录');
  const site = await tap('button.eng-primary[bindtap="toggleSiteEntry"]');
  assert.equal(site, history, '新增施工记录在现场记录原页打开');
  const photo = { name: 'site.jpg', path: '/synthetic/site.jpg' };
  site.setData({ 'form.date': today, 'form.note': siteNote, 'form.file': photo, 'form.files': [photo] });
  await tap('[data-action="site"]');
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].path, projectPath + '/site-records');
  assert.equal(f.writes[0].body.nodeId, nodeId);
  assert.deepEqual(f.writes[0].body.fileAssetIds, [siteAsset]);
  await assertSiteRecord(site, '查看现场记录');
  progress = await openEntry('progress');
  const progressNode = progress.data.nodeRows.find(row => row.id === nodeId);
  assert.ok(progressNode);
  if (progress.data.planHasMore) await tap('button.record-more[data-section="plan"]');
  await tap('button.schedule-summary[data-id="' + progressNode.id + '"]');
  const nodeRecord = await tapRouteButton('plan-node-record', progressNode.url, '查看节点记录');
  assert.equal(nodeRecord.data.node.id, nodeId);
  assert.equal(await (await control('.node-plan-dates')).text(), '计划 2026-12-04 至 2026-12-08');
  assert.ok(await control('button[data-section="inspection"][data-url="' + nodeRecord.data.nodeRecordUrl + '&focus=inspection"]'));
  assert.ok(await control('.node-rectify[data-url="/pages/build/issues/index?project=' + projectId + '&node=' + nodeId + '"]'));
  await assertSiteRecord(await tap('[data-section="site"]'), '节点排期');

  const materials = await openEntry('funds');
  assert.equal(materials.data.plans[0].id, planId);
  assert.deepEqual(materials.data.plans[0].lines.map(row => [row.id, row.supplyId, row.payableId]),
    [[materialId, supplyId, payableId]]);
  assert.equal(await control('.material-payment-link'),null);
  const funds = await open(materials.data.links[3].url);
  const originalPeriod = page => page.data.installments.find(row => row.stageId === retentionId);
  assert.equal(funds.data.materialSummary.payableText, '¥ 4');
  const period = await follow(originalPeriod(funds).detailUrl);
  assert.deepEqual([period.data.p.id, period.data.stage, period.data.form.stageId, period.data.form.planVersion],
    [projectId, retentionStage, retentionId, 4]);
  assert.equal(originalPeriod(period).pendingCents, 0);
  assert.equal(originalPeriod(period).remainingCents, 2000);

  const blocked = await openEntry('closure');
  assert.equal(await control('.closeout-confirm'), null);
  assert.ok(blocked.data.closure.blockers.some(row => row.key === 'installment-' + preDeliveryId));
  const materialBlocker = blocked.data.closure.blockers.find(row => new URL(row.url, 'https://fixture.invalid').searchParams.get('homeSupply') === supplyId);
  assert.ok(materialBlocker, '缺料提醒应直达原供货行');
  const supply = await follow(materialBlocker.url);
  assert.deepEqual([supply.data.p.id, supply.data.plan.id, supply.data.form.supplyId], [projectId, planId, supplyId]);

  // The isolated service fixture advances the existing node, receipt and finance facts.
  Object.assign(f.node, { status: 'DONE', completedAt: today });
  Object.assign(f.line, { received: 4, remaining: 0 });
  Object.assign(f.stages[0], { confirmedCents: 1000, remainingCents: 0 });
  f.detail.status = 'READY_DELIVER';
  const closure = await openEntry('closure');
  closure.setData({ 'form.date': today, 'form.recipient': '合成签收人', 'form.file': { path: '/synthetic/signature.jpg' } });
  await tap('.closeout-confirm[data-action="deliver"]');
  assert.equal(closure.data.p.delivery.ownerAssetId, signatureAsset);
  assert.equal(closure.data.settle.materialsPaidText, '¥ 1');
  assert.equal(originalPeriod(closure).remainingCents, 2000);
  closure.setData({ 'form.date': today, 'form.note': '合成结算', 'form.file': { path: '/synthetic/settlement.jpg' } });
  await tap('.closeout-confirm[data-action="settle"]');
  assert.equal(closure.data.p.settlement.assetId, settlementAsset);
  await tap('.closeout-confirm[data-action="archive"]');
  assert.equal(closure.data.p.archived, true);
  await tap('.closeout-plan-history');
  assert.equal(closure.data.closureHistory.rows[0].nodes[0].name, '合成计划原版');
  await follow(closure.data.closeoutSiteLinks[0].url);
  const archivedSite = await tap('[data-section="site"]');
  await assertSiteRecord(archivedSite, '项目归档', true);
  assert.deepEqual(archivedSite.data.actions, []);

  for (const key of ['progress','funds','documents','closure']) {
    const archived = await openEntry(key);
    assert.equal(archived.data.p.archived, true);
    assert.deepEqual(archived.data.actions, []);
  }
  auth.switchPost(f.finance.postId);
  const financeArchive = await open(Hub.url(projectId, 'closure'));
  assert.equal(financeArchive.data.p.id, projectId);
  await tap('[data-step="settlement"]');
  assert.equal(await control('.closeout-confirm'), null);
  const retention = originalPeriod(financeArchive);
  const financePeriod = await follow(retention.url);
  assert.deepEqual([financePeriod.data.p.id, financePeriod.data.form.stageId, financePeriod.data.form.planVersion],
    [projectId, retentionId, 4]);
  assert.deepEqual(financePeriod.data.actions, []);
  await f.runtime.callWxMethod('navigateBack');
  await flush();
  const ticketCount = f.tickets.length;
  await financeArchive.previewAsset({ currentTarget: { dataset: { assetId: signatureAsset, settlementProof: true } } });
  await tap('[data-settlement-proof]');
  assert.deepEqual(f.tickets.slice(ticketCount), [{ path: settlementTicket, postId: f.finance.postId }]);
  assert.deepEqual(f.opened, ['/synthetic/' + contractAsset + '.pdf', '/synthetic/' + settlementAsset + '.pdf']);
  assert.deepEqual(f.writes.map(row => row.path), ['site-records', 'deliver', 'settle', 'archive'].map(action => projectPath + '/' + action));
  assert.deepEqual(f.unexpectedWrites, []);
});
