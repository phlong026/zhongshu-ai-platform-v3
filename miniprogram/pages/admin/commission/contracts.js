const http = require('../../../api/http');
const { commission } = require('../../../api/franchise/performance');
const { money } = require('../../../utils/money');
const P = require('../../../utils/platform-performance');
const N = require('../../../utils/page-navigation');
const { selectVoucher } = require('../../../utils/finance-voucher');
const finance = require('../../../api/finance');

const empty = () => ({ person:null, percent:'', preview:'', note:'', file:null, review:'', difference:'', checked:false });
const financeRole = post => ['finance','finance-lead'].includes(post?.roleCode);
const amount = cents => money(cents,{na:'待核实'});
const id = value => /^[1-9]\d{0,18}$/.test(String(value)) ? String(value) : '';

function calculation(value, signed) {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  const bps = Math.round(Number(value)*100);
  if (bps < 1 || bps > 10000 || !Number.isSafeInteger(Number(signed))) return null;
  // Avoid multiplying the maximum contract in cents by 10,000 in floating point.
  const total = Math.floor(signed/10000)*bps + Math.round((signed%10000)*bps/10000);
  return { bps, total };
}

function detail(c, rows, isFinance) {
  const stages = c.stages.map(stage => ({
    ...stage, planned:amount(stage.expectedCents), received:amount(stage.netCents),
    receipts:c.receipts.filter(r=>r.stageId===stage.stageId).map(r=>({
      ...r, received:amount(r.amountCents), returned:r.refundedCents>0 ? amount(r.refundedCents) : ''
    }))
  }));
  const rules = rows.filter(r=>r.contractId===c.contractId).map(r=>({
    ...r, total:amount(r.totalCents), rate:Number(r.rateBps)/100, released:amount(r.releasedCents),
    eligible:amount(r.eligibleCents), next:amount(r.nextCents), canRelease:isFinance && r.nextCents>0,
    canReview:isFinance && r.reviewDue===true,
    due:(r.due||[]).map(f=>({...f,amount:amount(f.amountCents)})),
    differences:(r.differences||[]).map(f=>({...f,current:amount(f.effectiveCents),original:amount(f.confirmedCents),paid:amount(f.paidCents)})),
    bills:r.bills.map(b=>({
      ...b, amount:amount(b.amountCents), paid:amount(b.paidCents), returned:b.returnedCents>0?amount(b.returnedCents):'',
      canPay:isFinance && b.eligible===true && !b.reviewDue && Number(b.amountCents)>Number(b.paidCents)
    }))
  }));
  return { ...c, signed:amount(c.signedCents), net:amount(c.netCents), stages, rules };
}

function scope(page) {
  const post=P.apiPost(), session=http.sessionGuard(), key=http.currentPostId();
  const ticket=page.__contractTicket={};
  const alive=()=>!page.__disposed && page.__contractTicket===ticket && session() &&
    key===http.currentPostId() && post?.roleCode===P.apiPost()?.roleCode && String(post?.orgId)===String(P.apiPost()?.orgId);
  return { post, key, alive };
}

module.exports = {
  async loadContracts() {
    const { post,key,alive }=scope(this);
    this.__upload=null;
    this.__contracts=null;
    this.setData({ currentContract:null, choices:[], availableStaff:[], contractForm:empty(), error:'',
      isFinance:false, isBoss:false, ready:false, busy:false, canConfigure:false, evidenceUploading:false });
    if (!P.online() || !post || !id(key)) return this.fail('请重新确认工作身份');
    try {
      const result=await commission.contracts();
      if (!alive()) return;
      const target=this.options||{};
      const requested=['ruleId','contractId','payableId','commissionFact','org','post'].some(k=>Object.hasOwn(target,k));
      const rows=result.rows;
      const rule=rows.find(r=>r.ruleId===target.ruleId && r.contractId===target.contractId);
      if (result.companyId!==String(post.orgId) || result.postId!==String(key) ||
          (requested && (!financeRole(post) || target.org!==result.companyId || target.post!==result.postId ||
           !rule || (Object.hasOwn(target,'payableId') && !rule.bills.some(b=>b.payableId===target.payableId)))))
        return this.fail('该原单或工作身份已变化，请返回待办刷新');
      const choices=result.contracts.map(c=>({ id:c.contractId, label:c.name+' · '+c.signedDate+' · '+c.contractId }));
      const selected=choices.findIndex(c=>c.id===(target.contractId||this.__contractId));
      if (requested && selected<0) return this.fail('未找到原合同，请返回待办刷新');
      this.__contracts={...result,alive};
      this.setData({ ready:true, choices, isFinance:financeRole(post), isBoss:post.roleCode==='boss', targeted:!!requested });
      if (choices.length) this.showContract(Math.max(0,selected),rule?.family||this.data.family||'BUSINESS');
    } catch(error) { if (alive()) this.fail(P.errorText(error)); }
  },

  showContract(index,family) {
    const source=this.__contracts;
    if (!source?.alive() || this.data.busy || this.__upload) return;
    const c=source.contracts[index];
    if (!c) return;
    this.__contractId=c.contractId;
    this.setData({showFacts:false});
    const detailRow=detail(c,source.rows,this.data.isFinance);
    const current=detailRow.rules.find(r=>r.family===family);
    if (this.data.targeted) {
      detailRow.rules=detailRow.rules.filter(r=>r.ruleId===this.options.ruleId);
      if (this.options.commissionFact) {
        const target=detailRow.rules[0];
        target.due=target.due.filter(f=>f.key===this.options.commissionFact);
        target.differences=target.differences.filter(f=>f.factKey===this.options.commissionFact);
        target.canRelease=false;
      }
      if (this.options.payableId) {
        const target=detailRow.rules[0];
        target.bills=target.bills.filter(b=>b.payableId===this.options.payableId);
        target.differences=target.differences.filter(f=>f.payableId===this.options.payableId);
        target.canRelease=false;
        target.due=[];
      }
    }
    const noProject=family==='ENGINEERING' && !c.projectId;
    const members=source.staff.filter(m=>m.family===family).map(m=>({...m,display:m.name+' · '+m.userId}));
    this.setData({ currentContract:detailRow, contractIndex:index, family, availableStaff:members, contractForm:empty(),
      canConfigure:this.data.isBoss && !current && !noProject && !c.problem, noProject, error:'' });
  },
  toggleContractFacts() { this.setData({showFacts:!this.data.showFacts}); },
  selectContract(event) {
    if (!this.data.targeted) this.showContract(Number(event.detail.value),this.data.family);
  },
  selectFamily(event) {
    if (this.data.isBoss) this.showContract(this.data.contractIndex,event.currentTarget.dataset.family);
  },
  selectMember(event) {
    if (this.data.busy || !this.data.canConfigure) return;
    this.setData({'contractForm.person':this.data.availableStaff[Number(event.detail.value)]||null,'contractForm.checked':false});
  },
  changeContractField(event) {
    if (this.data.busy) return;
    const field=event.currentTarget.dataset.field, value=event.detail.value;
    if (field==='note') this.setData({'contractForm.note':value,'contractForm.checked':false});
    if (field==='percent') {
      const result=calculation(value,this.data.currentContract.signedCents);
      this.setData({'contractForm.percent':value,'contractForm.preview':result?amount(result.total):'','contractForm.checked':false});
    }
  },
  confirmContractFields() {
    if (!this.data.busy) this.setData({'contractForm.checked':!this.data.contractForm.checked});
  },
  toggleContractReview(event) {
    if (this.__upload || this.data.busy) return;
    const {rule:ruleId,fact=''}=event.currentTarget.dataset;
    const same=this.data.contractForm.review===ruleId && this.data.contractForm.difference===fact;
    this.setData({contractForm:{...empty(),review:same?'':ruleId,difference:same?'':fact},error:''});
  },
  async contractVoucher() {
    const original=this.__contracts;
    if (!original?.alive() || this.data.busy || this.__upload) return;
    const ticket=this.__upload={};
    const alive=()=>original.alive() && this.__upload===ticket;
    this.setData({evidenceUploading:true,'contractForm.checked':false});
    try {
      const file=await selectVoucher({alive});
      if (!file || !alive()) return;
      this.setData({'contractForm.file':null});
      const assetId=await finance.uploadVoucher(file.path,file.name);
      if (alive() && id(assetId)) this.setData({'contractForm.file':{name:file.name,assetId:String(assetId)},error:''});
    } catch(error) { if (alive()) this.fail(P.errorText(error)); }
    finally {
      if (this.__upload===ticket) {
        this.__upload=null;
        if (original.alive()) this.setData({evidenceUploading:false});
      }
    }
  },
  async submitContract(event) {
    const source=this.__contracts;
    const {currentContract:c,contractForm:form,family,isFinance,canConfigure,busy}=this.data;
    if (!source?.alive() || !c || busy || this.__upload) return;
    const {action,rule,fact}=event.currentTarget.dataset;
    const row=c.rules.find(r=>r.ruleId===rule);
    const proof={note:form.note.trim(),evidenceId:form.file?.assetId};
    let payload,summary;
    if (action==='rule' && canConfigure) {
      const result=calculation(form.percent,c.signedCents);
      if (!form.person || form.person.family!==family) return this.fail('请选择在岗归属人');
      if (!result || result.total<(family==='ENGINEERING'?2:1)) return this.fail('请输入有效比例（0.01% 至 100%，最多两位小数）');
      payload={...proof,contractId:c.contractId,family,assigneeUserId:form.person.userId,
        rateBps:String(result.bps),expected:c.expected,confirmed:true};
      summary=form.person.name+' · 签约额 '+c.signed+' × '+form.percent+'% = '+amount(result.total)+'。确认后本合同该岗位不能重复设定。';
    } else if (isFinance && action==='release-fact') {
      const chosen=row?.due.find(item=>item.key===fact);
      if (!chosen) return;
      payload={ruleId:rule,expected:row.expected,confirmed:true,factKey:chosen.key};
      summary=row.title+' · '+chosen.label+' · '+row.assignee+' · '+chosen.amount+'。只生成应付，不会自动付款。';
    } else if (isFinance && action==='release' && row?.canRelease) {
      payload={ruleId:rule,expected:row.expected,confirmed:true};
      summary=row.title+' · '+row.assignee+' · 本次 '+row.next+'。只生成应付，不会自动付款。';
    } else if (isFinance && action==='review-fact' && form.review===rule && form.difference===fact) {
      const chosen=row?.differences.find(item=>item.factKey===fact && item.reviewDue);
      if (!chosen) return;
      payload={...proof,ruleId:rule,expected:row.expected,confirmed:true,factKey:fact};
      summary=chosen.label+'。记录本次人工核对，不改原应付或已付款，不自动冲账。';
    } else if (isFinance && action==='review' && row?.canReview && form.review===rule) {
      payload={...proof,ruleId:rule,expected:row.expected,confirmed:true};
      summary=row.title+' · '+row.assignee+'。保留原核算和已付记录，按最新净收付继续办理。';
    } else return;
    if (!action.startsWith('release') && (!form.checked || !proof.note || !id(proof.evidenceId)))
      return this.fail('请补齐说明、凭据并勾选核对项');
    this.setData({busy:true,error:''});
    try {
      const ok=await new Promise(resolve=>wx.showModal({title:c.name,content:summary,confirmText:'确认',
        success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
      if (!ok || !source.alive()) return;
      const kind=action==='release-fact'?'release':action==='review-fact'?'review':action;
      // Each fact has its own replay key, even if an older response still shows the same contract snapshot.
      const key=payload.factKey ? 'cf:'+kind+':'+payload.expected.slice(0,31)+':'+payload.factKey
        : (action==='rule'?family:action)+':'+payload.expected;
      await commission.confirmContract(kind,payload,key);
      if (!source.alive()) return;
      wx.showToast({title:kind==='release'?'已生成原应付':action==='review'?'已核对':'提成规则已确认',icon:'none'});
      await this.loadContracts();
    } catch(error) {
      if (!source.alive()) return;
      const code=Number(error?.data?.code||error.code);
      if ([403,409].includes(code)) await this.loadContracts();
      if (this.__contracts?.alive()) this.fail(P.errorText(error));
    } finally { if (source.alive()) this.setData({busy:false}); }
  },
  payContract(event) {
    const payable=event.currentTarget.dataset.payable;
    if (!this.__contracts?.alive() || this.data.busy || !id(payable)) return;
    const current=this.data.currentContract.rules.flatMap(r=>r.bills).find(b=>b.payableId===payable);
    if (current?.canPay) N.open('/pages/admin/finance-desk/index?view=flows&tab=payables&messageType=fin_payable&messageObject='+payable+'&from=commission');
  },
  useLegacyCommission() {
    if (this.data.busy || this.__upload || this.data.targeted) return;
    this.__contractTicket=null;
    this.__contracts=null;
    this.__refresh=(this.__refresh||0)+1;
    this.setData({ contractMode:!this.data.contractMode, currentContract:null, choices:[], availableStaff:[],
      contractForm:empty(), ready:false, commissionReview:null, commissionRows:[], commissionPolicyReady:false });
    this.refresh();
  }
};
