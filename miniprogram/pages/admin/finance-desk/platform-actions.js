/**
 * 平台账簿操作层（B2 板块 C / F2-F6）：登记表单校验与提交、到账确认。
 * 纯逻辑注入 page（零 wx 依赖的部分留在 utils/platform-finance.js）。
 */
const httpApi = require('../../../api/http');
const authApi = require('../../../api/auth');

module.exports = function attach(page, financeApi, PF) {
  require('./payment-recovery')(page, financeApi, httpApi, authApi, wx, PF);
  const beginBusy = target => {
    if (typeof target.beginFinanceBusy === 'function') return target.beginFinanceBusy();
    if (target.data.busy) return null;
    const token = {}; target.__financeBusyOwner = token; target.setData({ busy: true }); return token;
  };
  const ownsBusy = (target, token) => typeof target.ownsFinanceBusy === 'function'
    ? target.ownsFinanceBusy(token) : !!token && target.__financeBusyOwner === token;
  const finishBusy = (target, token, patch = {}) => {
    if (typeof target.finishFinanceBusy === 'function') return target.finishFinanceBusy(token, patch);
    if (!ownsBusy(target, token)) return false;
    target.__financeBusyOwner = null; target.setData({ busy: false, ...patch }); return true;
  };
  page.openRegister = function (e) {
    if (this.data.registerBusy || this.data.wbBusy || this.data.busy) return;
    const type = e.currentTarget.dataset.type;
    if (!['receipt', 'payment', 'refund', 'expense-refund', 'payable'].includes(type)) return;
    this.registerIdem = null; // M08-T04：新开表单换新键
    const form = {payDate:require('../../../utils/account').localDate(),receivedDate:require('../../../utils/account').localDate()};
    // M08-T05/R04：退款/支出退回均预填真实今日（日期必填——picker 显示实际值，用户可改；不冒充已填）
    if (type === 'expense-refund' || type === 'refund') form.date = require('../../../utils/account').localDate();
    this.wbGeneration = (this.wbGeneration || 0) + 1;
    this.setData({ wbForm: null, wbError: '', bookEntryDetail:null, registerType: type, registerForm: form, registerError: '' });
  };
  page.cancelRegister = function () {
    if (this.data.paymentPending) return;
    this.registerIdem = null; // M08-T04：放弃表单换新键
    this._registerSeq = (this._registerSeq || 0) + 1; // R3 P2-1：取消使挂起中的旧登记回调过期（不清新表单/不复位新操作）
    this.revisionHistGen = (this.revisionHistGen || 0) + 1;
    this._correctionCtx = null; // M08-T08 批次#34：放弃更正即清上下文
    this.setData({ registerType: '', registerError: '', registerBusy: false, revisionBusy: false, revisionForm: null, // busy 一并解除：挂起请求放弃后不阻塞下次提交
      policyKey: null, policyKeyCtx: null, reconcileKey: null, reconcileKeyCtx: null });
  };
  page.registerInput = function (e) {
    const field = e.currentTarget.dataset.field;
    const value = field === 'method' ? ['bank', 'cash', 'other'][Number(e.detail.value)] : field === 'refundFundingType' ? [this.data.registerForm?.originalRefundFundingType,'COMPANY','EMPLOYEE'][Number(e.detail.value)] : field === 'fundingType' ? ['COMPANY','EMPLOYEE'][Number(e.detail.value)] : e.detail.value;
    this.setData({ ['registerForm.' + field]: value });
  };
  page.registerPick = function (e) {
    const field = e.currentTarget.dataset.field;
    const idx = Number(e.detail.value);
    if(field==='payerUserId'){const row=(this.data.workbenchStaff||[])[idx];if(row)this.setData({'registerForm.payerUserId':row.id,'registerForm.payerName':row.name});return;}
    const reg = this.data.platformRegister || {};
    const options = field === 'payableId' ? (reg.payables || [])
      : field === 'paymentId' ? (reg.expenseRefundable || [])
      : (reg.refundable || []);
    const choice = options[idx];
    if (!choice) return;
    if (field === 'receiptId' || field === 'paymentId') return this.selectRefundSource(field, choice.id, choice.label);
    this.setData({ ['registerForm.' + field]: choice.id, ['registerForm.' + field + 'Label']: choice.label,...(field==='payableId'?{'registerForm.allowEmployee':['design','manual'].includes(choice.sourceType),'registerForm.fundingType':'COMPANY'}:{}) });
  };
  page.selectRefundSource = function (field, id, label) {
    const form = this.data.registerForm || {};
    if (this.data.registerBusy || this.data.paymentPending || String(form[field]) === String(id)) return;
    if (form.replacesId) return this.setData({ registerError: '更正须沿用原收款或付款单' });
    this.registerIdem = null;
    this.__voucherSelection = (this.__voucherSelection || 0) + 1;
    this.setData({
      ['registerForm.'+field]:String(id), ['registerForm.'+field+'Label']:label,
      'registerForm.voucherPath':'', 'registerForm.voucherName':'',
      registerError:form.voucherPath ? '已更换原单，请重新选择凭据' : ''
    });
  };
  page.registerUpload = function () {
    if (this.data.registerBusy || !this.data.registerType) return;
    const session = httpApi.sessionGuard(), generation = this.wbGeneration, sequence = this._registerSeq;
    const selection = this.__voucherSelection = (this.__voucherSelection || 0) + 1;
    const context = () => { const f = this.data.registerForm || {}; return JSON.stringify([this.data.registerType,f.payableId,f.receiptId,f.paymentId,f.scope]); };
    const original = context();
    const alive = () => session() && !this.__disposed && generation === this.wbGeneration && sequence === this._registerSeq && selection === this.__voucherSelection && context() === original;
    return require('../../../utils/finance-voucher').selectVoucher({ alive }).then(file => {
      if (file && alive()) this.setData({ 'registerForm.voucherPath': file.path, 'registerForm.voucherName': file.name, registerError: '' });
    }).catch(error => { if (alive()) this.setData({ registerError: error.message }); });
  };
  page.bankPick = function (e) {
    const flowId = e.currentTarget.dataset.flowId;
    const options = this.bankReceiptOptions ? this.bankReceiptOptions(flowId) : this.data.platformRegister?.pendingReceipts || [];
    if(this.__bankConfirmRetry||!flowId)return;
    const index=Number(e.detail.value),placeholder=String(e.currentTarget.dataset.hasPlaceholder)==='1';
    // Index zero is a placeholder in the native picker; one exact candidate still requires selection.
    const receipt=options[index-(placeholder?1:0)];
    if(receipt||placeholder&&index===0)this.setData({bankReceiptIds:{...(this.data.bankReceiptIds||{}),[flowId]:receipt?String(receipt.id):''}});
  };
  const bankScope = () => {
    const post = authApi.currentApiPost() || {};
    return [httpApi.sessionGeneration(), String(httpApi.tenantId?.()||''), String(post.orgId||''), String(post.postId||'')].join('|');
  };
  page.retryBankConfirmation = function () {
    const pending=this.__bankConfirmRetry;
    if(!pending||pending.scope!==bankScope()||this.__financeHidden||this.__disposed)return;
    return this.confirmBankSubmitInner({currentTarget:{dataset:{flowId:pending.flowId,frozen:true}}});
  };
  page.confirmBankSubmitInner = function (e) {
    const {flowId:rawFlowId,frozen} = e.currentTarget.dataset;
    const flowId=String(rawFlowId||'');
    if (!flowId || this.data.busy||this.__financeHidden||this.__disposed) return;
    const scope=bankScope(),pending=this.__bankConfirmRetry;
    if(pending&&pending.scope===scope&&!frozen){
      wx.showToast({title:'请先核对并重试原匹配',icon:'none'});
      return;
    }
    if(frozen&&(!pending||pending.scope!==scope||pending.flowId!==flowId))return;
    const options=this.bankReceiptOptions ? this.bankReceiptOptions(flowId) : this.data.platformRegister?.pendingReceipts || [];
    const receiptId=frozen?pending.receiptId:String(this.data.bankReceiptIds?.[flowId]||'');
    const receipt=frozen?pending:options.find(r => String(r.id) === String(receiptId));
    if (!receiptId||!receipt) {
      wx.showToast({ title: '请先选择对应待登记应收', icon: 'none' });
      return;
    }
    const context = [scope,flowId,receiptId].join('|');
    const idem = frozen ? pending.idem : this.bankConfirmIdemCtx===context ? this.bankConfirmIdem : financeApi.idemKey('confirm');
    this.bankConfirmIdem = idem;
    this.bankConfirmIdemCtx = context;
    const stillSameScope = () => scope===bankScope();
    const busyToken = beginBusy(this); if (!busyToken) return;
    return financeApi.confirmBank(flowId, receiptId, idem) // 同一业务上下文失败重试复用同键
      .then(() => {
        if (!ownsBusy(this, busyToken)||!stillSameScope()) return;
        if (this.bankConfirmIdemCtx === context) { this.bankConfirmIdem = null; this.bankConfirmIdemCtx = null; }
        this.__bankConfirmRetry=null;this.setData({bankConfirmRetry:false});
        if(this.__financeHidden||this.__disposed)return;
        wx.showToast({ title: '已确认入账' }); this.loadPlatformFinance(true); this.refreshFinanceTasks?.();
      })
      .catch(err => {
        if(!ownsBusy(this,busyToken)||!stillSameScope())return;
        const code=Number(err?.statusCode??err?.code);
        const unknown=code===-1||code>=500&&code<600;
        this.__bankConfirmRetry=unknown?Object.freeze({scope,flowId,receiptId,idem}):null;
        this.setData({bankConfirmRetry:unknown});
        if(!this.__financeHidden&&!this.__disposed)wx.showToast({title:unknown?'未能确认原匹配结果，请按原单核对':PF.errorMessage(err),icon:'none'});
      })
      .finally(() => finishBusy(this, busyToken));
  };

  page.submitRegister = function (snapshot) {
    // R1 P2-1：更正作废挂起中（busy）同样不许发起新登记——双向互斥防表单互相覆盖
    if (this.data.registerBusy || this.data.busy) return;
    const type = snapshot?.form ? snapshot.type : this.data.registerType;
    const recoverable = ['payment', 'refund', 'expense-refund'].includes(type);
    const form = snapshot?.form || { ...this.data.registerForm };
    const fail = msg => this.setData({ registerError: msg });
    const amount = PF.toCents(form.amount);
    if (!amount) return fail('请输入正确的金额（最多两位小数）');
    let body; let call;
    if (type === 'receipt') {
      if (!form.name) return fail('请输入款项名称');
      if ((form.method || 'bank') === 'bank' && !(form.transactionNo || '').trim()) return fail('银行收款须填流水号');
      body = { sourceType: 'manual', name: form.name.trim(), amountCents: amount,
        method: form.method || 'bank', transactionNo: (form.transactionNo || '').trim(),
        receivedDate: form.receivedDate || undefined };
      call = financeApi.registerReceipt;
    } else if (type === 'payment') {
      if (!form.payableId) return fail('请选择关联应付');
      if (!form.cancelledMaterialPayment&&this.__financeFacts?.payables?.some(row=>
        String(row.id)===String(form.payableId)&&row.materialReturnHold===true))return fail('原应付有退料待核实，不能登记普通付款');
      if (form.cancelledMaterialPayment && !form.payDate) return fail('请选择实际付款日期');
      const transactionNo=(form.transactionNo || '').trim() || undefined;
      if (form.cancelledMaterialPayment && !/^[1-9]\d*$/.test(form.materialReviewId||'')) return fail('原材料核实事项已变化，请返回重新核对');
      if (form.cancelledMaterialPayment && !transactionNo && !form.voucherPath) return fail('请填写实际付款流水号或上传付款凭据');
      body = { payableId: String(form.payableId), amountCents: amount, // M08-T07：雪花串逐字一致（Number 截断 >2^53）
        accountName:form.accountName,fundingType: form.fundingType || 'COMPANY', payerUserId: form.payerUserId, payerName: form.payerName, payDate: form.payDate || undefined, transactionNo,
        ...(form.cancelledMaterialPayment ? { materialReviewId: form.materialReviewId } : {}) };
      call = financeApi.registerPayment;
    } else if (type === 'refund') {
      if (!form.receiptId) return fail('请选择关联收款');
      const reg = this.data.platformRegister || {};
      const src = (reg.refundable || []).find(r => String(r.id) === String(form.receiptId));
      const receipt = this.__financeFacts?.receipts?.find(row => String(row.id) === String(form.receiptId));
      if (PF.isFundMovement(receipt)) return fail('请从资金往来原单办理');
      if (PF.isEmployeeRecovery(receipt)) return fail('员工归还不属于客户退款，请核对员工往来');
      const sourceDate = src?.date || receipt?.receivedDate;
      if (sourceDate && form.date && form.date < sourceDate) return fail('退款日期不能早于原收款日期');
      if (src && amount > src.refundableCents) return fail('超过剩余可退金额，请刷新余额');
      // M08-T08 批次#34：更正链重登携 replacesId（CAS 替代原记录；雪花串传输）
      body = { receiptId: String(form.receiptId), amountCents: amount, reason: (form.reason || '').trim(),
        date: form.date || undefined, transactionNo: (form.transactionNo || '').trim() || undefined,
        replacesId: form.replacesId ? String(form.replacesId) : undefined };
      call = financeApi.registerRefund;
    } else if (type === 'expense-refund') {
      // M08-T08：支出退回——供应商/劳务退回，冲减已付现金（上限=该付款单剩余可退回额度，后端行锁内复核）
      if (!form.paymentId) return fail('请选择关联付款单');
      const reg = this.data.platformRegister || {};
      const src = (reg.expenseRefundable || []).find(r => String(r.id) === String(form.paymentId));
      const payment = this.__financeFacts?.payments?.find(row => String(row.id) === String(form.paymentId));
      const payable = payment && this.__financeFacts?.payables?.find(row => String(row.id) === String(payment.payableId));
      if (PF.isFundMovement(payable)) return fail('请从资金往来原单办理');
      const sourceDate = src?.date || payment?.payDate;
      if (sourceDate && form.date && form.date < sourceDate) return fail('退回日期不能早于原付款日期');
      if (src && amount > src.refundableCents) return fail('超过该付款单剩余可退回金额，请刷新余额');
      // R2 P1：日期兜底真实今日（picker 预填后仍防清空提交）；更正链携 replacesId
      body = { fundingType:form.refundFundingType, paymentId: String(form.paymentId), amountCents: amount, reason: (form.reason || '').trim(),
        date: form.date || require('../../../utils/account').localDate(),
        transactionNo: (form.transactionNo || '').trim() || undefined,
        replacesId: form.replacesId ? String(form.replacesId) : undefined };
      call = financeApi.registerExpenseRefund;
    } else {
      if (!(form.recipient || '').trim()) return fail('请输入收款方');
      body = { stage: (form.stage || '').trim() || undefined, totalCents: amount,
        recipient: form.recipient.trim(), projectId: form.projectId ? String(form.projectId) : undefined, // M08-T07
        agreementRef: (form.agreementRef || '').trim() || undefined };
      call = financeApi.registerPayable;
    }
    this.setData({ registerBusy: true });
    // M08-T04/I04：粘性幂等键——响应丢失（busy 复位但表单未关）后重试复用同键，后端去重只登记一笔；
    // 成功（表单关闭）/cancelRegister/openRegister 换新键
    if (!this.registerIdem) this.registerIdem = financeApi.idemKey(type);
    const idem = this.registerIdem;
    const seq = this._registerSeq = (this._registerSeq || 0) + 1; // R1 P2-1：代次戳——旧登记回调不得覆盖后续更正表单
    const sessionAlive = httpApi.sessionGuard(), post = httpApi.currentPostId(), generation = this.wbGeneration;
    const alive = () => sessionAlive() && httpApi.currentPostId() === post && !this.__disposed &&
      seq === this._registerSeq && generation === this.wbGeneration;
    const withVoucher = (form.voucherPath
      ? financeApi.uploadVoucher(form.voucherPath, form.voucherName).then(assetId => { body.voucherFileId = assetId; })
      : Promise.resolve());
    return withVoucher
      .then(() => {
        if (!alive()) return;
        if (recoverable) return this.dispatchPreparedPayment(body, idem, form, type);
        return call(body, idem);
      })
      .then(result => {
        if (recoverable || !alive()) return; // 恢复模块持有原请求；身份/代次过期不得清理新表单
        if(this.financeEntrySaved)this.financeEntrySaved(type,form,result);
        wx.showToast({ title: type === 'payment' ? '付款登记完成' : ['refund', 'expense-refund'].includes(type) ? '退款登记完成' : '已登记' }); this.registerIdem = null; this.setData({ registerType: '', registerForm: {} }); this.loadPlatformFinance(true);if(this.loadWorkbench)this.loadWorkbench();
        if (this.loadDesignFees) this.loadDesignFees();
        if(this.refreshFinanceTasks)this.refreshFinanceTasks();
      })
      .catch(err => { if (alive()) this.setData({ registerError: PF.errorMessage(err) }); })
      .finally(() => { if (alive() && !this.data.paymentPending) this.setData({ registerBusy: false }); });
  };

  // ===================== M08-T08 批次#34：更正链双端（作废→重登携 replacesId 走 CAS 替代） =====================
  const correctionReason = '更正重登';
  const recoveryReceipt = (receipts, id) => id != null && (receipts || []).some(r =>
    String(r.id) === String(id) && PF.isEmployeeRecovery(r));
  const recoveryRefund = (row, receipts) => row?.employeeRecoveryRefund === true ||
    row?.refundDirection !== 'expense' && recoveryReceipt(receipts, row?.receiptId);
  const pendingCorrection = row => row && row.status === '已作废' &&
    row.voidReason === correctionReason && row.replacedById == null &&
    row.id != null && (row.refundDirection === 'expense' ? row.paymentId != null : row.receiptId != null);
  page.pendingRefundCorrections = (rows, role, receipts) => role === 'finance-lead' ? (rows || []).filter(row => pendingCorrection(row) && !recoveryRefund(row, receipts))
    .map(row => ({ id: String(row.id), label: row.refundDirection === 'expense' ? '支出退回' : '客户退款',
      amount: PF.yuan(row.amountCents), date: require('../../../utils/finance-date').day(row.date) || '日期待补' })) : [];
  const correctionGuard = target => {
    const session = httpApi.sessionGuard(), post = httpApi.currentPostId(), generation = target.wbGeneration;
    return () => session() && post === httpApi.currentPostId() && generation === target.wbGeneration &&
      !target.__disposed && !target.__financeHidden && target.data.refundVoidable === true;
  };
  const startCorrection = (target, token, row) => {
    if (recoveryRefund(row, target.__financeFacts?.receipts)) {
      return finishBusy(target, token, { ledgerError: '员工归还不能作为客户退款重登，请核对员工往来' });
    }
    if (target.data.journeyEnabled && target.rememberEntryOrigin) target.rememberEntryOrigin();
    const isExpense = row.refundDirection === 'expense', type = isExpense ? 'expense-refund' : 'refund';
    const sourceId = isExpense ? row.paymentId : row.receiptId;
    const source = (target.__journeyCash || []).find(r => r.sourceKind === (isExpense ? 'payment' : 'receipt') && String(r.id) === String(sourceId));
    const sourceLabel = source ? source.projectName + ' · ' + source.name : isExpense ? '原付款' : '原收款';
    const date = require('../../../utils/finance-date').day(row.date) || require('../../../utils/account').localDate();
    const originalRefundFundingType = ['COMPANY', 'EMPLOYEE'].includes(row.fundingType) ? row.fundingType : undefined;
    const form = { amount: row.amountCents ? (row.amountCents / 100).toFixed(2) : '',
      reason: row.reason || '', date, transactionNo: row.transactionNo || '', replacesId: row.id,
      ...(isExpense ? { paymentId: sourceId, paymentIdLabel: sourceLabel,
        refundFundingType: originalRefundFundingType, originalRefundFundingType } : { receiptId: sourceId, receiptIdLabel: sourceLabel }) };
    target.registerIdem = null;
    target._registerSeq = (target._registerSeq || 0) + 1;
    const route = target.data.view === 'desk' ? { view: 'flows', title: '资金流水', flowTab: 'ledger' } : {};
    if (!finishBusy(target, token, { ...route, registerType: type, registerForm: form, registerError: '',
      bookEntryDetail: null, journeyResult: null, wbForm: null })) return;
    if (target.syncJourneyForm) target.syncJourneyForm();
    target.loadPlatformFinance(true);
  };
  const canEnterCorrection = target => target.data.refundVoidable === true &&
    !target.data.busy && !target.data.registerBusy && !target.data.wbBusy && !target.data.paymentPending;
  page.openCorrection = function (e) {
    if (!canEnterCorrection(this)) return;
    const refundId = String(e.currentTarget.dataset.id || '').replace(/^f-/, '');
    const fromMessage = this.data.bookEntryDetail?.financeMessageSource && this.data.bookEntryDetail.key === 'f-' + refundId;
    const findRefund = () => fromMessage ? this.financeMessageRow?.('f-' + refundId, 'canCorrect')
      : (this._refundRows || []).find(r => String(r.id) === refundId)
      || this.financeMessageRow?.('f-' + refundId, 'canCorrect');
    const row = findRefund();
    if (!PF.isActiveRefund(row)) return this.setData({ registerError: '仅已核实的退款可更正重登' });
    const alive = correctionGuard(this);
    if (recoveryRefund(row, this.__financeFacts?.receipts)) {
      // 只撤销实际没有发生的历史退款，不再发起一笔客户退款。
      let handled = false;
      return wx.showModal({
        title: '作废员工归还误退', editable: true, placeholderText: '填写误登记原因',
        content: '仅在实际未退款时作废 ¥' + PF.yuan(row.amountCents) + ' 的记录。员工净归还将恢复，不会自动重登或转账。',
        success: res => {
          if (handled || !res.confirm || !alive() || !canEnterCorrection(this)) return;
          handled = true;
          const reason = String(res.content || '').trim();
          const error = PF.voidReasonError(reason);
          if (error) return wx.showToast({title:error,icon:'none'});
          const current = findRefund();
          if (!PF.isActiveRefund(current) || !recoveryRefund(current, this.__financeFacts?.receipts)
              || String(row.receiptId)!==String(current.receiptId) || row.amountCents!==current.amountCents) {
            return wx.showToast({title:'原记录已变化，请刷新核对',icon:'none'});
          }
          const token = beginBusy(this); if (!token) return;
          financeApi.voidRefund(refundId, '员工归还误退：' + reason, financeApi.idemKey('refund-void'))
            .then(() => {
              if (!alive()) return finishBusy(this,token);
              if (!finishBusy(this,token,{bookEntryDetail:null,ledgerError:''})) return;
              this.loadPlatformFinance(true);
              this.loadWorkbench?.();
              if (this.data.view==='book') this.loadBookLedger?.();
              this.refreshFinanceTasks?.();
              wx.showToast({title:'误退记录已作废'});
            })
            .catch(err => {
              const active = alive();
              if (finishBusy(this,token) && active) {
                wx.showToast({title:PF.errorMessage(err),icon:'none'});
                this.loadPlatformFinance(true);
              }
            });
        }
      });
    }
    wx.showModal({
      title: row.refundDirection === 'expense' ? '作废并重登支出退回' : '作废并重登退款',
      content: '原记录 ¥' + PF.yuan(row.amountCents) + ' 将作废留痕。若中途退出，可从「退款待重登」继续。',
      success: res => {
        if (!res.confirm || !alive() || !canEnterCorrection(this) || findRefund() !== row) return;
        const token = beginBusy(this); if (!token) return;
        financeApi.voidRefund(refundId, correctionReason, financeApi.idemKey('refund-void'))
          .then(() => alive() && ownsBusy(this, token) ? startCorrection(this, token, row) : finishBusy(this, token))
          .catch(err => {
            if (!alive()) return finishBusy(this, token);
            if (finishBusy(this, token, { ledgerError: PF.errorMessage(err) })) this.loadPlatformFinance(true);
          });
      }
    });
  };
  page.resumeRefundCorrection = function (e) {
    if (this.data.view === 'desk' && this.data.journeyEnabled && !this.__financeFacts && this.loadDeskDetails)
      return this.loadDeskDetails(() => this.resumeRefundCorrection(e));
    if (!canEnterCorrection(this) || this.data.registerType || this.data.wbForm) return;
    const refundId = String(e.currentTarget.dataset.id || '');
    if (!refundId || !(this._refundRows || []).some(row => String(row.id) === refundId && pendingCorrection(row) && !recoveryRefund(row, this.__financeFacts?.receipts))) return;
    const alive = correctionGuard(this), token = beginBusy(this);
    if (!token) return;
    return financeApi.refunds().then(rows => {
      if (!alive() || !ownsBusy(this, token)) return finishBusy(this, token);
      const row = (rows || []).find(r => String(r.id) === refundId);
      if (pendingCorrection(row)) return startCorrection(this, token, row);
      if (finishBusy(this, token)) {
        wx.showToast({ title: '这笔不再待重登', icon: 'none' });
        this.loadPlatformFinance(true);
      }
    }).catch(err => {
      if (alive() && finishBusy(this, token)) wx.showToast({ title: PF.errorMessage(err), icon: 'none' });
      else finishBusy(this, token);
    });
  };

  // ===================== P1 批6：付款单撤销（DELETE /franchise/finance/payments/{id}，1_102_000_012/037） =====================
  page.openPaymentVoid = function (e) {
    const canEnter = () => !this.__disposed && !this.__financeHidden &&
      !this.data.busy && !this.data.registerBusy && !this.data.wbBusy &&
      !this.data.paymentPending && !this.data.declarationPending;
    if (!canEnter()) return;
    const rowId = String(e.currentTarget.dataset.id || '');
    if (!rowId.startsWith('p-') || rowId.length <= 2) return;
    const paymentId = rowId.slice(2);
    const apiScope = require('../../../utils/api-scope');
    const scope = apiScope();
    // A role change can precede the next page refresh; never use a previous identity's rows.
    if (!scope || scope !== this.__financeIdentity) return;
    const fromMessage = this.data.bookEntryDetail?.financeMessageSource && this.data.bookEntryDetail.key === rowId;
    const findRow = () => fromMessage ? this.financeMessageRow?.(rowId, 'canVoid')
      : (this.data.platformLedger || []).find(r => String(r.id) === rowId)
      || (this.ledgerSource || []).find(r => String(r.id) === rowId)
      || this.financeMessageRow?.(rowId, 'canVoid');
    const canVoid = row => row && row.canVoid === true &&
      PF.canVoidPayment((authApi.currentApiPost() || {}).roleCode, row.sourceKind, row.status);
    const row = findRow();
    if (!canVoid(row)) {
      return this.setData({ ledgerError: '仅财务负责人可撤销已核实付款，请刷新列表后重试' });
    }
    // Freeze account, source and view before showing the confirmation.
    const original = { ...row };
    const rowKey = r => JSON.stringify([r.id, r.sourceKind, r.status, r.amountCents, r.date]);
    const originalKey = rowKey(original);
    const viewKey = () => JSON.stringify([this.data.view, this.data.flowTab, this.data.flowScope, this.data.selectedMonth]);
    const view = viewKey(), generation = this.wbGeneration, epoch = this.__financeReadEpoch;
    const seq = this._voidSeq = (this._voidSeq || 0) + 1;
    const sameVisibleAccount = () => scope === apiScope() && scope === this.__financeIdentity &&
      !this.__disposed && !this.__financeHidden;
    const refreshOriginalAccount = () => {
      // The committed mutation is still real after hide/return, but never refresh another account.
      // Profile and original-design read-only pages reload their own content when entered.
      if (!sameVisibleAccount() || ['profile','design-fees'].includes(this.data.view)) return;
      this.loadPlatformFinance(true);
      this.refreshFinanceTasks?.();
      if (this.loadWorkbench) this.loadWorkbench();
      if (this.data.view === 'book' && this.loadBookLedger) this.loadBookLedger();
    };
    const stillSame = () => seq === this._voidSeq && sameVisibleAccount() &&
      generation === this.wbGeneration &&
      epoch === this.__financeReadEpoch && view === viewKey();
    let handled = false;
    const amountText = original.amountCents ? (original.amountCents / 100).toFixed(2) : '';
    wx.showModal({
      title: '撤销付款',
      content: '该笔付款' + (amountText ? ' ¥' + amountText : '') + '将作废留痕，对应应付未付余额恢复；请填写撤销原因。',
      editable: true,
      placeholderText: '撤销原因（必填）',
      success: res => {
        if (handled) return;
        handled = true;
        if (!res.confirm || !stillSame() || !canEnter()) return;
        const current = findRow();
        if (!canVoid(current) || rowKey(current) !== originalKey) {
          return this.setData({ ledgerError: '原付款记录已变化，请刷新列表后重试' });
        }
        const reason = String(res.content || '').trim();
        const reasonError = PF.voidReasonError(reason);
        if (reasonError) return this.setData({ ledgerError: reasonError });
        const busyToken = beginBusy(this); if (!busyToken) return;
        this.setData({ ledgerError: '', voidNotice: '' });
        return financeApi.voidPayment(paymentId, reason, financeApi.idemKey('payment-void'))
          .then(() => {
            if (!stillSame()) {
              finishBusy(this, busyToken);
              // Read fresh facts on the active account; do not apply the old dialog's UI or toast.
              refreshOriginalAccount();
              return;
            }
            if (!finishBusy(this, busyToken, { voidNotice: PF.voidNoticeText(original),bookEntryDetail:null })) {
              refreshOriginalAccount();
              return;
            }
            wx.showToast({ title: '付款已撤销', icon: 'none' });
            refreshOriginalAccount();
          })
          .catch(err => {
            if (!stillSame()) return finishBusy(this, busyToken);
            finishBusy(this, busyToken, { ledgerError: PF.errorMessage(err) });
          });
      }
    });
  };

  // ===================== M5 F2：收款修订（business 来源后端拒绝/退款下限后端拒绝；失败保留输入） =====================
  page.openRevision = function (e, messageSource = false) {
    const rawId = String(e.currentTarget.dataset.id || '').replace(/^r-/, ''); // ledger 行 id=key（r-123）→ receiptId
    const key = String(e.currentTarget.dataset.id), fromMessage = messageSource || (this.data.bookEntryDetail?.financeMessageSource && this.data.bookEntryDetail.key === key);
    const row = fromMessage ? this.financeMessageRow?.(key, 'canRevise')
      : (this.data.platformLedger || []).find(r => String(r.id) === key)
      || (this.ledgerSource || []).find(r => String(r.id) === String(e.currentTarget.dataset.id))
      || this.financeMessageRow?.(String(e.currentTarget.dataset.id), 'canRevise');
    if (!rawId || !row || row.category !== '收款') return this.setData({ registerError: '仅收款可修订' });
    if (PF.isEmployeeRecovery(row) || recoveryReceipt(this.__financeFacts?.receipts,rawId)) {
      return this.setData({ registerError: '员工归还不能作为普通收款修订' });
    }
    const gen = this.revisionHistGen = (this.revisionHistGen || 0) + 1;
    this.setData({ registerType: 'revision', revisionBusy:false, revisionForm: { receiptId: rawId,
      baseRevisionVersion: row.revisionVersion || 1, originAmount: row.amountText || '', amount: '', note: '' },
      registerError: '', revisionHistory: { status: 'loading', rows: [] } });
    return loadRevisionHistory(this, rawId, revisionAlive(this, rawId, gen));
  };
  function revisionAlive(target, id, gen) {
    const session = httpApi.sessionGuard(), post = httpApi.currentPostId();
    return () => session() && !target.__disposed && httpApi.currentPostId() === post &&
      gen === target.revisionHistGen && target.data.registerType === 'revision' &&
      !target.data.revisionForm?.contract && String(target.data.revisionForm?.receiptId) === String(id);
  }
  async function loadRevisionHistory(target, id, alive) {
    try {
      const rows = await financeApi.revisions(id);
      if (!alive()) return;
      const list = (rows || []).map(h => ({
        versionAfter: (h.baseRevisionVersion || 0) + 1, originalText: PF.yuan(h.originalAmountCents),
        newText: PF.yuan(h.newAmountCents), note: h.note || '',
        dateText: String(h.createTime || '').slice(0, 16).replace('T', ' ')
      }));
      target.setData({ revisionHistory:{ status:list.length?'ready':'empty', rows:list } });
    } catch (_) {
      if (alive()) target.setData({ 'revisionHistory.status':'failed' });
    }
  }
  page.revisionInput = function (e) {
    this.setData({ ['revisionForm.' + e.currentTarget.dataset.field]: e.detail.value });
  };
  page.submitRevision = async function () {
    if (this.data.revisionBusy || this.data.revisionForm?.reloading) return;
    const form = this.data.revisionForm || {};
    if (recoveryReceipt(this.__financeFacts?.receipts,form.receiptId)) {
      return this.setData({ registerError: '员工归还不能作为普通收款修订' });
    }
    const amountCents = PF.toCents(form.amount);
    if (!amountCents) return this.setData({ registerError: '请输入正确的新金额' });
    if (!String(form.note || '').trim()) return this.setData({ registerError: '请填写修订说明（留痕）' });
    let alive = revisionAlive(this, form.receiptId, this.revisionHistGen);
    if (!alive()) return;
    this.setData({ revisionBusy: true });
    try {
      await financeApi.reviseReceipt(form.receiptId, form.baseRevisionVersion, amountCents, form.note);
      if (!alive()) return;
      this.setData({ registerType:'', revisionForm:null, revisionBusy:false, revisionKey:null });
      this.loadPlatformFinance(true);
      this.refreshFinanceTasks?.();
      wx.showToast({ title:'已修订留痕' });
    } catch (error) {
      if (!alive()) return;
      if (Number((error?.data || error)?.code) !== 1102000003) return this.setData({ registerError:PF.errorMessage(error) });
      this.setData({ revisionBusy:false, 'revisionForm.reloading':true, registerError:'正在重新核对原单金额和版本' });
      try {
        const receipts = await financeApi.receipts();
        if (!alive()) return;
        const current = (receipts || []).find(row => String(row.id) === String(form.receiptId));
        if (!current) return this.setData({ registerError:PF.errorMessage(error) });
        const gen = this.revisionHistGen = (this.revisionHistGen || 0) + 1;
        alive = revisionAlive(this, form.receiptId, gen);
        this.setData({
          registerError:'收款已被他人修订，已刷新最新版本与金额，请确认后重试',
          'revisionForm.baseRevisionVersion':current.revisionVersion,
          'revisionForm.originAmount':PF.yuan(current.amountCents)
        });
        await loadRevisionHistory(this, form.receiptId, alive);
      } catch (readError) {
        if (alive()) this.setData({ registerError:PF.errorMessage(readError) });
      }
    } finally {
      if (alive()) this.setData({ revisionBusy:false, 'revisionForm.reloading':false });
    }
  };
  require('./contract-receipt-correction')(page, financeApi, PF, httpApi, authApi);
};
