const http = require('../../api/http');
const api = require('../../api/franchise/engineering');
const { day } = require('../../utils/finance-date');
const { cancelledMaterialPlan, centsText, fundsSummary, projectMaterials, startPlanReady } = require('../../utils/platform-engineering');
const id = value => typeof value === 'number' && !Number.isSafeInteger(value) ? '' : /^[1-9]\d{0,18}$/.test(String(value || '')) ? String(value) : '';
const amount = value => (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value))
  && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const money = value => amount(value) == null ? '—' : (Number(value) / 100).toFixed(2);
const { milestoneLabel } = require('../../utils/payment-milestones');
const label = { BEFORE_START: '开工前', NODE_COMPLETED: '工程节点完成', DATE: '指定日期', MANUAL: '手动确认', LEGACY_BASE_DONE: '基础完工（原约定）', LEGACY_TOPPING: '主体封顶（原约定）' };
const field = (key, name, type = 'text') => ({ key, label: name, type, ...(type === 'textarea' ? { maxLength: 1000 } : {}) });
const collectionMethods = [
  { label: '请选择', value: '' },
  { label: '银行转账', value: 'bank' },
  { label: '现金', value: 'cash' },
  { label: '其他', value: 'other' }
];
const revoked = error => error?.postInvalid || [401, 403, 404, 1115000000].includes(Number(error?.code));
const errorText = error => String(error?.msg || error?.message || '操作未完成，请重试');
const beforeStart = row => ['ON_SIGN', 'BEFORE_START'].includes(row.trigger) || !row.trigger && ['SIGN_AFTER', 'START'].includes(row.key);
function stageBalance(rows, stage, version) {
  const candidates = rows.filter(balance => String(balance.stage) === stage.key || id(balance.stageId) === stage.id);
  const [balance] = candidates;
  return candidates.length === 1 && String(balance.stage) === stage.key && id(balance.stageId) === stage.id
    && amount(balance.planVersion) === version ? balance : null;
}
function declarationVisible(row, bundle) {
  if (row.cancelled === true || row.planCancelled === true || row.lineCancelled === true) return false;
  const projectId = row.projectId ?? row.project_id;
  if (projectId != null && String(projectId) !== String(bundle.detail.id)) return false;
  const plans = projectMaterials(bundle.materials, bundle.detail.id);
  const planId = row.materialPlanId ?? row.material_plan_id ?? row.planId ?? row.plan_id;
  if (planId != null) {
    const plan = plans.find(item => String(item.materialPlanId) === String(planId));
    if (!plan || cancelledMaterialPlan(plan)) return false;
  }
  const materialId = row.materialId ?? row.material_id;
  if (materialId != null) {
    return plans.some(plan => !cancelledMaterialPlan(plan)
      && (plan.lines || []).some(line => String(line.materialId) === String(materialId) && !line.cancelled));
  }
  if (planId != null) return true;
  return true;
}
function read(projectId, view) {
  if (!['overview', 'prepare', 'start'].includes(view)) return Promise.resolve(undefined);
  const request = http.get('/franchise/engineering/' + encodeURIComponent(projectId) + '/payment-plan');
  return request.catch(error => {
    if (error?.postInvalid || Number(error?.code) === 401) throw error;
    const forbidden = [403,1115000000].includes(Number(error?.code)) || errorText(error) === '无权查看该工程付款计划';
    return {readError: true, forbidden};
  });
}
function parse(response) {
  if (!response || !Object.prototype.hasOwnProperty.call(response, 'paymentPlan') || typeof response.needsRefresh !== 'boolean'
      || typeof response.contractChanged !== 'boolean') throw Error('工程付款计划尚未确认，请重新加载');
  if (response.paymentPlan == null) return null;
  const plan = response.paymentPlan;
  if (!id(plan.contractId) || !Number.isSafeInteger(plan.version) || plan.version < 1 || !amount(plan.totalCents)
      || !Array.isArray(plan.stages) || !plan.stages.length || plan.stages.length > 20) throw Error('正式付款计划数据不完整，请重新加载');
  const rows = plan.stages.map(row => {
    if (!id(row.id) || !String(row.key || '') || amount(row.amountCents) == null) throw Error('正式付款节点数据不完整，请重新加载');
    return { ...row, id: id(row.id), key: String(row.key), label: String(row.label || row.key),
      amountText: money(row.amountCents), ratioText: row.ratioBps == null ? '' : (Number(row.ratioBps) / 100).toFixed(2) + '%',
      condition: (milestoneLabel(row) || label[row.trigger] || '原合同约定') + (row.trigger === 'NODE_COMPLETED' ? ' · 第' + row.nodeIndex + '节点' : ''), dueDate: day(row.dueDate) };
  }).sort((a, b) => a.sequence - b.sequence);
  if (new Set(rows.map(r => r.id)).size !== rows.length || new Set(rows.map(r => r.key)).size !== rows.length
      || rows.reduce((sum, r) => sum + Number(r.amountCents), 0) !== Number(plan.totalCents)) throw Error('正式付款计划汇总不一致，请重新加载');
  return { contractId: id(plan.contractId), version: plan.version, totalText: money(plan.totalCents), rows,
    preparedVersion: response.preparedVersion, needsRefresh: response.needsRefresh, contractChanged: response.contractChanged };
}
function applyCollectionPending(data, collections, declarations) {
  const originals = new Map((collections.stages || []).map(row => [String(row.stage), row]));
  const pending = new Map();
  const seen = new Set();
  for (const row of declarations || []) {
    const cents = amount(row.amountCents), key = String(row.stage), reference = id(row.id);
    if (row.status !== 'PENDING' || cents == null || reference && seen.has(reference)) continue;
    if (reference) seen.add(reference);
    pending.set(key, (pending.get(key) || 0) + cents);
  }
  data.installments = data.installments.map(row => {
    const original = originals.get(row.key);
    const projected = amount(original?.pendingCents);
    // The server omits amounts and returns an empty declarations list to restricted readers.
    const readable = amount(original?.expectedCents) != null || projected != null;
    const pendingCents = !readable ? null : projected ?? (declarations ? pending.get(row.key) || 0 : null);
    return {...row, pendingCents, pendingText:money(pendingCents)};
  });
}
function prepareFunds(plan, collectionStages) {
  const unavailable = { expected: '—', net: '—', balance: '—' };
  if (!plan || plan.contractChanged) return unavailable;
  const matched = plan.rows.filter(beforeStart).map(stage => {
    const row = stageBalance(collectionStages || [], stage, plan.version);
    const cents = [row?.expectedCents, row?.confirmedCents, row?.remainingCents].map(amount);
    return cents.includes(null) || cents[0] !== amount(stage.amountCents)
      || cents[2] !== Math.max(0, cents[0] - cents[1]) ? null : cents;
  });
  // Prefer the first verifiable outstanding installment. Don't show a settled row when another is unknown.
  const selected = matched.find(cents => cents?.[2] > 0) || (matched.every(Boolean) ? matched[0] : null);
  if (!selected) return unavailable;
  const [expected, net, balance] = selected.map(centsText);
  return { expected, net, balance };
}
function openingFunds(plan, stages, installments) {
  if (plan?.contractChanged) return [];
  const opening = plan ? plan.rows.filter(beforeStart) : installments.filter(beforeStart);
  return opening.map(stage=>{
    const projected = installments.find(row=>row.key===stage.key && (!plan || row.stageId===stage.id));
    const balance = plan && stageBalance(stages || [],stage,plan.version);
    const verified = !plan || !!balance && amount(balance.expectedCents)===amount(stage.amountCents)
      && amount(balance.confirmedCents)!=null && amount(balance.remainingCents)!=null;
    return {name:stage.label || stage.name, key:stage.key,
      expected:verified ? projected?.expected || '—' : '—',
      confirmed:verified ? projected?.confirmed || '—' : '—',
      remaining:verified ? projected?.remaining || '—' : '—',
      url:verified && projected?.collectible ? projected.url : ''};
  });
}

// 与后台的班组分隔规则一致。换分隔符、首尾空格不算修改；纯分隔符交给表单拒绝。
function sameCrew(value, loaded) {
  if (value === loaded) return true;
  if (!loaded || !value) return false;
  const names = raw => String(raw).split(/[,，、\s]+/).filter(Boolean).join('、');
  return names(value) === names(loaded);
}

function apply(data, bundle, response, options = {}) {
  data.paymentPlan = null; data.paymentNotice = ''; data.paymentConflict = false; data.paymentUncertain = false;
  data.startPayment = '暂无法核实开工前款项，请核对原合同及财务记录。';
  data.startPaymentState = '';
  data.startPaymentReady = false;
  data.startPaymentLookup = '';
  const collections = bundle.collections || {};
  const declarations = Array.isArray(collections.declarations)
    ? collections.declarations.filter(row => declarationVisible(row, bundle)) : null;
  if (['payments','collection','prepare'].includes(options.view) && Array.isArray(data.installments)) {
    applyCollectionPending(data, collections, declarations);
  }
  data.collectionResubmitRequested=false; data.collectionResubmit=null; data.collectionResubmitNotice='';
  if (options.view === 'collection') {
    const entry=options.entry||{}, exact=Object.prototype.hasOwnProperty.call(entry,'returnDeclarationId');
    const part = data.installments.find(r => r.key === data.form.stage);
    data.partLabel = part?.name || '付款节点不存在，请返回项目刷新';
    data.dunning = data.dunning.filter(r => r.stage === part?.key);
    const statuses = { PENDING: '待财务核实', RETURNED: '已退回', SUPERSEDED: '已重新提交', CONFIRMED: '已核实到账' };
    data.collectionDeclarations = (declarations || [])
      .filter(row => row.stage === part?.key).map(row => ({
      id: id(row.id), amountText: money(row.amountCents), date: day(row.receivedDate), transactionNo: row.transactionNo,
      method: row.method, methodLabel: ({ bank: '银行转账', cash: '现金', other: '其他' })[row.method] || '',
      status: statuses[row.status] || '待核对', rawStatus:row.status, reason: row.returnReason, receiptId: id(row.receiptId),
      replacementStageId:id(row.replacementStageId), replacementPlanVersion:amount(row.replacementPlanVersion),
      resubmitUrl: data.own && collections.declarationResubmitVersion===1 && row.canResubmit===true
        && row.status==='RETURNED' && id(row.id) && id(bundle.detail.id) && part?.collectible && !part.waitingForWork
        && id(row.replacementStageId)===part.stageId && amount(row.replacementPlanVersion)>0
        ? '/pages/build/record/index?view=collection-resubmit&id='+id(bundle.detail.id)+'&stage='+encodeURIComponent(part.key)
          +'&installmentId='+part.stageId+'&planVersion='+amount(row.replacementPlanVersion)+'&returnDeclarationId='+id(row.id) : ''
    }));
    const term = bundle.collections?.stages?.find(row => row.stage === part?.key);
    const blockDunning = part?.stageId && term?.dunningNotDue === true
      && (term.afterDelivery || ['DATE','MANUAL'].includes(term.trigger))
      && stageBalance(collections.stages, {key:part.key,id:part.stageId}, part.planVersion) === term;
    if (data.own && part?.stageId && Array.isArray(bundle.collections?.declarations) && Number.isSafeInteger(term?.remainingCents)
        && Number.isSafeInteger(term.planVersion) && data.actions.some(a => a.action === 'dunning')) {
      part.remainingCents = term.remainingCents; part.planVersion = term.planVersion;
      const methodField = field('method', '收款方式', 'method');
      methodField.options = collectionMethods;
      data.fields.push(field('amount','本次到账金额（元）','digit'),field('date','实际到账日期','date'),
        methodField,field('transaction','银行流水号（转账必填）'),field('file','本笔到账凭据（图片或 PDF）','file'));
      data.collectionMethodIndex = Math.max(0, collectionMethods.findIndex(row => row.value === data.form.method));
      if (data.form.method) data.form.methodLabel = collectionMethods.find(row => row.value === data.form.method)?.label || '';
      data.actions.push({ action: 'declare', label: '提交到账凭据给财务' });
    }
    if (blockDunning) {
      // The existing owner/receipt checks still build the declaration form before removing only dunning controls.
      part.dunningNotDue = true;
      data.actions = data.actions.filter(row => row.action !== 'dunning');
      data.fields = data.fields.filter(row => row.key !== 'promiseDate' && row.key !== 'note');
    }
    if (!part) { data.fields = []; data.actions = []; }
    if (exact) {
      data.collectionResubmitRequested=true;
      const wanted=id(entry.returnDeclarationId), wantedStage=id(entry.installmentId), wantedVersion=amount(entry.planVersion);
      // A malformed/stale deep link never reopens an ordinary declaration or dunning form.
      const candidates=(data.collectionDeclarations||[]).filter(row=>row.id===wanted);
      data.collectionDeclarations=candidates.map(row=>({...row,resubmitUrl:''}));
      const selected=candidates.length===1&&candidates[0], ready=selected?.resubmitUrl && agreedScope()
        && wanted && wantedStage===part?.stageId && wantedVersion>0 && data.actions.some(row=>row.action==='declare')
        && selected.replacementStageId===wantedStage && selected.replacementPlanVersion===wantedVersion
        && term?.planVersion===wantedVersion;
      if (!ready) {
        data.fields=[]; data.actions=[];
        data.collectionResubmitNotice=collections.declarationResubmitVersion!==1
          ? '当前服务暂无法按原单重新申报。' : '这笔原申报已处理、约定已变化或当前岗位无权重提，请重新核对。';
      } else {
        data.collectionResubmit={id:wanted,stageId:wantedStage,planVersion:wantedVersion};
        const editable=new Set(['amount','date','method','transaction','file']);
        data.fields=data.fields.filter(row=>editable.has(row.key));
        data.actions=[{action:'declare',label:'补充并重新提交财务'}];
        if (options.reset) {
          Object.assign(data.form,{amount:selected.amountText,date:selected.date,method:selected.method,
            methodLabel:selected.methodLabel,transaction:selected.transactionNo||'',file:null});
          data.collectionMethodIndex=Math.max(0,collectionMethods.findIndex(row=>row.value===selected.method));
        }
      }
      function agreedScope() { return id(bundle.detail.id)===id(entry.id||entry.projectId) && entry.stage===part?.key; }
    }
  }
  if (options.view === 'payments' && declarations) {
    const stages = new Map(data.installments.map(row=>[row.key,row]));
    const statuses = { PENDING: '待财务核实', RETURNED: '已退回', SUPERSEDED: '已重新提交', CONFIRMED: '已核实到账' };
    data.paymentDeclarations = declarations.map(row=>{
      const stage=stages.get(String(row.stage));
      return {id:id(row.id),stage:stage?.name||row.stage,amountText:money(row.amountCents),date:day(row.receivedDate),transactionNo:row.transactionNo,
        method:row.method,methodLabel:({bank:'银行转账',cash:'现金',other:'其他'})[row.method]||'',status:statuses[row.status]||'待核对'};
    });
  }
  if (options.view === 'payments' && data.materialSummary) {
    data.materialSummary = fundsSummary(data.plans, data.installments, bundle.detail.id);
    if (data.installments.some(row => row.pendingCents == null)) data.materialSummary.pendingText = '—';
  }
  if (response === undefined) return;
  let plan;
  try {
    if (!response?.readError) plan = parse(response);
  } catch (error) {
    if (!['start','overview','prepare'].includes(options.view)) throw error;
    response = {readError:true};
  }
  if (response?.readError) {
    data.startPaymentLookup = response.forbidden ? 'denied' : 'retry';
    data.startPayment = response.forbidden ? '当前岗位无权查看开工前款项。' : '暂无法核实开工前款项，请重新核实开工条件。';
    if (options.view === 'start' || options.view === 'prepare') { data.fields = []; data.actions = []; }
    if (options.view === 'prepare') {
      data.paymentNotice = response.forbidden ? '当前岗位仅可查看施工计划，款项待有权人员核对。' : '付款计划待核对，请重新加载后继续办理。';
      data.paymentConflict = !response.forbidden;
    }
    return;
  }
  const detail = bundle.detail, base = '/pages/build/record/index?id=' + encodeURIComponent(detail.id) + '&view=';
  data.paymentPlan = plan;
  if (response.contractChanged) {
    data.paymentNotice = '已关联的合同已变更或作废，请先核对合同。'; data.paymentConflict = true;
    data.startPayment = '未满足 · 已关联合同变更或作废，请核对原合同。';
    if (['prepare', 'start'].includes(options.view)) { data.fields = []; data.actions = []; }
    if (!data.p.actualStart) data.next = { title: '核对工程关联的合同', url: base + 'prepare' };
  } else if (plan) {
    const balances = bundle.collections?.stages || [];
    const early = plan.rows.filter(beforeStart);
    const matches = row => balances.find(b => String(b.stage) === row.key);
    const mixed = plan.rows.some(r => { const b = matches(r); return !b || b.planVersion != null && Number(b.planVersion) !== plan.version || b.expectedCents != null && Number(b.expectedCents) !== Number(r.amountCents); });
    const confirmed = early.map(row => {
      const balance = stageBalance(balances, row, plan.version);
      return amount(balance?.expectedCents) === amount(row.amountCents) ? amount(balance?.confirmedCents) : null;
    });
    const verified = !!detail.preparedAt && amount(plan.preparedVersion) === plan.version && !plan.needsRefresh && !mixed
      && confirmed.every(cents => cents != null);
    const unpaid = verified ? early.filter((row, index) => confirmed[index] < amount(row.amountCents)) : [];
    const paid = verified && !unpaid.length;
    data.startPaymentReady = paid;
    if (detail.preparedAt && response.needsRefresh) {
      data.startPayment = '未满足 · 付款计划已更新，请重新确认开工准备。';
    } else if (verified) {
      data.startPaymentState = unpaid.length ? '待收齐' : early.length ? '已核实收齐' : '无开工前约定款';
      data.startPayment = unpaid.length ? '未满足 · 待财务核实收齐 ' + unpaid.map(row=>row.label).join('、')
        : early.length ? '当前版本的开工前各期款项已核实收齐。' : '当前确认版本没有“合同签约”或“开工前”付款节点。';
    }
    const scheduled = startPlanReady(data.p.plan.nodes);
    data.paymentConflict = mixed;
    data.paymentNotice = mixed ? '付款约定与收款汇总正在更新，请重新加载。'
      : !data.p.actualStart && response.needsRefresh && detail.preparedAt ? '付款计划已有变更，请重新确认开工准备。'
      : unpaid.length ? '开工前待确认：' + unpaid[0].label : '';
    if (options.view === 'prepare') {
      if (options.reset) data.form.note = detail.preparedNote || '';
      // 只改备注时不把打开页面时的旧班组覆盖回去。普通刷新只更新未编辑的班组。
      const loadedWorkers = data.p.recordFlow.prepared?.workers || '';
      if (options.reset || data.form.workersAtLoad == null || sameCrew(data.form.workers, data.form.workersAtLoad)) {
        data.form.workers = loadedWorkers;
      }
      data.form.workersAtLoad = loadedWorkers;
      for (const key of ['total', 'first', 'signAfter', 'baseDone', 'capDone', 'file']) delete data.form[key];
      data.form.paymentPlanVersion = plan.version;
      if (data.actions.some(a => a.action === 'prepare') && !mixed) {
        data.fields = [field('workers', '施工班组（选填）'), field('note', '开工准备记录', 'textarea')];
        data.actions = [{ action: 'prepare', label: '确认继承 V' + plan.version + ' 并保存准备' }];
      } else { data.fields = []; data.actions = []; }
    }
    if (options.view === 'start') {
      data.fields = []; data.actions = [];
      if (data.own && !data.p.archived && !data.p.actualStart && scheduled && paid) {
        data.fields = [field('date', '实际开工日期', 'date'), field('note', '现场情况', 'textarea'), field('file', '开工凭据（jpg/png/pdf）', 'file')];
        data.actions = [{ action: 'start', label: '记录实际开工' }];
      }
    }
    if (!data.p.actualStart && !data.p.archived) {
      data.next = !detail.preparedAt || response.needsRefresh || mixed ? { title: '确认合同付款计划与开工准备', url: base + 'prepare' }
        : !scheduled ? { title: '填写计划开工日期', url: base + 'project' }
        : paid ? { title: '记录实际开工', url: base + 'start' }
        : unpaid.length ? { title: '跟进' + unpaid[0].label, url: base + 'collection&stage=' + encodeURIComponent(unpaid[0].key) + '&installmentId=' + encodeURIComponent(unpaid[0].id) }
        : { title: '核对开工前款项', url: base + 'payments' };
    }
  } else {
    delete data.form.paymentPlanVersion;
    if (options.view === 'prepare') data.paymentNotice = '尚无已签正式付款计划；手工项目按原合同记录约定。';
  }
  if (options.view === 'start' && (plan || response.contractChanged)) {
    data.startBlocked = data.actions.some(a => a.action === 'start') ? '' : data.next?.title || data.paymentNotice;
    data.startPrerequisiteUrl = data.next?.url || base + 'prepare';
  }
  data.pending = (data.pending || []).map(row => row.id === 'next' && data.next ? { ...row, title: data.next.title, url: data.next.url } : row);
}
function payload(page, action, form) {
  if (action === 'declare') {
    const stage = page.data.installments.find(row => row.stageId === form.stageId && row.key === form.stage);
    const value = String(form.amount || '').trim(), transactionNo = String(form.transaction || '').trim();
    const method = String(form.method || '').trim();
    if (!stage?.collectible || !stage.stageId || stage.waitingForWork) throw Error('请核对当前收款节点');
    const source=page.data.collectionResubmit;
    if (page.data.collectionResubmitRequested && (!id(source?.id) || source.stageId!==stage.stageId || source.planVersion!==stage.planVersion))
      throw Error('无法按原申报重新提交，请重新核对。');
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value) || Number(value) <= 0 || Math.round(Number(value) * 100) > stage.remainingCents) throw Error('本次金额须大于零且不超过该期余款');
    if (!['bank','cash','other'].includes(method)) throw Error('请选择收款方式');
    if (method === 'bank' && !transactionNo) throw Error('银行转账请填写银行流水号');
    if (!day(form.date) || !form.file?.path) throw Error('请填写实际到账日期并选择本笔到账凭据');
    return { stage: stage.key, stageId: stage.stageId, planVersion: stage.planVersion, amount: value,
      occurredAt: day(form.date), method, transactionNo: transactionNo || null };
  }
  if (action === 'dunning') {
    const part = page.data.installments.find(r => r.stageId && r.stageId === form.stageId && r.key === form.stage);
    if (part?.dunningNotDue === true) throw Error('本期尚未到期，请核对正式交付和合同约定日期');
    if (!part || !part.collectible || part.waitingForWork) throw Error('本节点暂不满足催收条件，请刷新核对');
    if (form.promiseDate && !day(form.promiseDate)) throw Error('请选择有效承诺付款日期');
    return { stage: part.key, stageId: part.stageId, promiseDate: form.promiseDate || null, note: String(form.note || '').trim() };
  }
  const plan = page.data.paymentPlan;
  if (!plan || plan.contractChanged || page.data.paymentConflict || form.paymentPlanVersion !== plan.version) throw Error('付款计划已变化，请刷新后核对');
  const note = String(form.note || '').trim();
  if (!note || note.length > 1000) throw Error('请填写开工准备记录，不超过1000字');
  const nodes = (form.nodes || []).map(n => ({ nodeIndex: Number(n.nodeIndex ?? n.index), name: String(n.name || '').trim(), startDate: day(n.start) || null, endDate: day(n.end) || null }));
  if (!nodes.length || nodes.some((n, index) => !Number.isSafeInteger(n.nodeIndex) || n.nodeIndex < 0
      || n.nodeIndex === 0 && form.nodes[index].milestone !== 'start' || !n.name
      || form.nodes[index].start && !n.startDate || form.nodes[index].end && !n.endDate
      || !!n.startDate !== !!n.endDate || n.startDate && n.endDate < n.startDate
      || form.nodes[index].milestone === 'start' && n.startDate !== n.endDate)) throw Error('请保留原施工节点；起止日期须成对填写且结束不早于开始，计划开工只填同一天');
  if (plan.rows.some(r => r.trigger === 'NODE_COMPLETED' && !nodes.some(n => n.nodeIndex === r.nodeIndex))) throw Error('合同付款节点对应的施工节点不存在，请核对合同');
  const crew = {};
  if (form.workers != null && !sameCrew(form.workers, form.workersAtLoad)) {
    const workers = String(form.workers).trim();
    if (form.workers === '' && form.workersAtLoad) {
      crew.workers = '';
      crew.clearWorkers = true;
    } else if (!/[^,，、\s]/.test(workers)) {
      throw Error('请填写施工班组名称，或删除全部内容后保存');
    } else {
      crew.workers = workers;
    }
  }
  return { paymentPlanVersion: plan.version, note, nodes, ...crew,
    ...(form.constructionPlanToken != null ? {expectedPlanToken: form.constructionPlanToken} : {}) };
}
function submit(page, action, form) {
  if (page.data.busy || page.__paymentPending || !page.data.actions.some(a => a.action === action)) return;
  if (page.__identity !== String(http.currentPostId()) + ':' + http.sessionGeneration() || String(page.data.p?.id) !== String(page.id)) return page.setData({ error: '工作身份或项目已变化，请重新加载' });
  try {
    const body = payload(page, action, form), guard = http.sessionGuard(), post = http.currentPostId(), projectId = String(page.id);
    const returnedId=action==='declare'&&page.data.collectionResubmitRequested ? page.data.collectionResubmit.id : null;
    page.__paymentPending = { action, body, projectId, returnedId, filePath: action === 'declare' ? form.file.path : null, key: 'eng-plan-' + action + '-' + Date.now() + '-' + Math.random().toString(36).slice(2),
      alive: () => guard() && !page.__disposed && String(page.id) === projectId && String(http.currentPostId()) === String(post) };
    return retry(page);
  } catch (error) { page.setData({ error: errorText(error) }); }
}
async function retry(page) {
  const command = page.__paymentPending;
  if (!command || page.data.busy || !command.alive()) return;
  page.__paymentRead = (page.__paymentRead || 0) + 1;
  page.setData({ busy: true, paymentUncertain: false, error: '' });
  try {
    let result;
    if (!command.sent && page.entry?.metricOriginal==='1' && ['dunning','declare'].includes(command.action)) {
      const live=await api.collections.page(command.projectId);
      if(!command.alive()||page.__paymentPending!==command||page.__inactive)return;
      const row=(live.stages||[]).find(r=>id(r.stageId)===id(command.body.stageId)&&r.stage===command.body.stage
        && String(r.planVersion)===page.entry.installmentVersion);
      if(!row || amount(row.remainingCents)==null || amount(row.pendingCents)==null || row.remainingCents<=row.pendingCents
          || command.action==='declare' && Math.round(Number(command.body.amount)*100)>row.remainingCents-row.pendingCents
          || command.action==='dunning' && (row.dunningNotDue || row.waitingForWork)){
        page.__paymentPending=null;page.setData({busy:false});
        await page.refreshOnline(false);return;
      }
    }
    if (command.action === 'declare') {
      if (!command.body.fileAssetId) {
        const assetId = await api.uploadVoucher(command.filePath, 'FIN_VOUCHER');
        if (!command.alive() || page.__paymentPending !== command) return;
        if (!id(assetId)) throw Error('上传凭据待核对，请重试');
        command.body = { ...command.body, fileAssetId: id(assetId) };
      }
      if (page.__inactive) throw Error('请返回工程收款继续提交已上传的凭据');
      command.sent=true;
      result = command.returnedId
        ? await api.collections.resubmit(command.projectId,command.returnedId,command.body,command.key)
        : await api.collections.register(command.projectId, command.body, command.key);
      if (result?.stageStatus !== 'PENDING_CONFIRMATION' || !id(result.declarationId)
          || command.returnedId && (id(result.replacementDeclarationId)!==command.returnedId || id(result.declarationId)===command.returnedId))
        throw Error('申报回执待核对，请重试');
    } else if (command.action === 'prepare') {
      result = await api.plan.prepare(command.projectId, command.body, command.key);
    } else {
      command.sent=true;
      result = await api.collections.dunning(command.projectId, command.body.stage, command.body.promiseDate, command.body.note, command.key);
    }
    if (!command.alive() || page.__paymentPending !== command) return;
    if (command.action === 'prepare' && id(result?.id) !== command.projectId) throw Error('保存结果尚未确认，请重试核对');
    if (command.action === 'prepare') page.clearOpeningPrepareDraft?.();
    page.__paymentPending = null;
    page.setData({ busy: false, paymentUncertain: false, paymentConflict: false });
    wx.showToast({ title: command.action === 'declare' ? '已提交财务核实' : command.action === 'prepare' ? '开工准备已保存' : '催收已登记', icon: 'none' });
    if (!page.__inactive) {
      if (command.action==='prepare' && page.afterPreparationSaved) return page.afterPreparationSaved();
      return page.refreshOnline(true);
    }
    page.initialized = false;
  } catch (error) {
    if (!command.alive() || page.__paymentPending !== command) return;
    if (command.returnedId && [404,405,501].some(code=>[Number(error?.code),Number(error?.statusCode),Number(error?.status)].includes(code))) {
      page.__paymentPending=null;
      page.setData({busy:false,paymentUncertain:false,collectionResubmit:null,fields:[],actions:[],
        collectionResubmitNotice:'当前服务暂无法按原单重新申报。'});
      return;
    }
    const code = Number(error?.code), uncertain = !Number.isFinite(code) || code === -1 || code >= 500 && code < 600 || code === 1099000000;
    if (!uncertain) page.__paymentPending = null;
    if (revoked(error)) {
      page.__paymentPending = null;
      page.__paymentRead += 1;
      page.setData({ p: null, form: {}, fields: [], actions: [], docs: [], fileNames: {}, paymentPlan: null, installments: [], dunning: [], collections: [], busy: false, paymentUncertain: false, error: errorText(error) });
      return;
    }
    page.setData({ busy: false, paymentUncertain: uncertain,
      ...(command.action === 'prepare' && code === 1115000013 ? {planConflict: true} : {}),
      paymentConflict: !uncertain && /付款计划|合同已变更|合同.*作废/.test(errorText(error)),
      error: uncertain ? '保存结果尚未确认，请用原请求重试核对。' : errorText(error) });
  }
}
module.exports = { read, parse, apply, sameCrew, prepareFunds, openingFunds, payload, submit, retry };
