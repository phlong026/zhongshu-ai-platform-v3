const {parseCents}=require('../../../../utils/money');
const {day}=require('../../../../utils/finance-date');
const endpoint='/franchise/finance/payments/material-return-supplements';
const blank={amount:'',payDate:'',accountName:'',transactionNo:'',voucherPath:'',voucherName:'',voucherFileId:''};
const note='补记结果待核验。请用同一请求重试，不要另行登记付款。';
const keyPattern=/^[A-Za-z0-9:_-]{12,100}$/;
const snapshotPattern=/^[a-f0-9]{64}$/;
const editableFields=['amount','payDate','accountName','transactionNo'];
const trim=value=>typeof value==='string'?value.trim():'';
const typedInternetError=(error,...statuses)=>[error?.statusCode,error?.code].some(code=>statuses.includes(Number(code)));
const definiteError=error=>{
  const transport=Number(error?.statusCode);
  if(transport===408||transport===429||transport>=500)return false;
  return typedInternetError(error,400,401,403,404,405,409,422)||
    (Number(error?.code)>=1000000000&&Number(error?.code)<2000000000);
};
const scopeId=value=>typeof value==='string'?value:(Number.isSafeInteger(value)?String(value):'');

module.exports=function supplement({http,auth,finance,identifier,canWrite,selectVoucher,wx}){
  function capability(record){
    return !!record&&canWrite()&&record.state==='PENDING_SETTLE'&&record.canSupplementPayment===true&&
      !!identifier(record.movementId)&&!!identifier(record.payableId)&&snapshotPattern.test(record.snapshot||'')&&
      Number.isSafeInteger(record.version)&&record.version>=0&&
      Number.isSafeInteger(record.supplementRemainingCents)&&record.supplementRemainingCents>0;
  }
  function basis(record){
    return [record.movementId,record.payableId,record.snapshot,record.version,record.supplementRemainingCents].join(':');
  }
  function storageKey(page){
    // Keep only the dispatched immutable command, not the user's editable draft or the local file path.
    // Session generation must not be part of this key: the same logged-in actor may reopen the app.
    const actor=auth.currentApiPost();
    const ids=[http.tenantId?.(),http.currentUserId?.(),actor?.orgId,http.currentPostId?.(),page.movement].map(scopeId);
    if(actor?.postId!=null&&scopeId(actor.postId)!==ids[3])return '';
    return canWrite(actor)&&ids.every(id=>identifier(id))?'fin:material-return-supplement:v1:'+ids.join(':'):'';
  }
  function validSaved(request,page){
    const b=request?.body;
    return b&&keyPattern.test(request.key||'')&&b.movementId===page.movement&&!!identifier(b.payableId)&&
      snapshotPattern.test(b.snapshot||'')&&Number.isSafeInteger(b.expectedVersion)&&b.expectedVersion>=0&&
      Number.isSafeInteger(b.amountCents)&&b.amountCents>0&&day(b.payDate)===b.payDate&&!!b.payDate&&
      !!trim(b.accountName)&&trim(b.accountName).length<=100&&trim(b.transactionNo).length<=128&&
      (!!trim(b.transactionNo)||!!identifier(b.voucherFileId))&&
      (!b.voucherFileId||!!identifier(b.voucherFileId));
  }
  function stored(page,slot){
    if(!slot||typeof wx.getStorageSync!=='function')throw Error('无法可靠保存补记重试记录，本次没有登记。');
    const existing=wx.getStorageSync(slot);
    if(!existing)return null;
    if(!validSaved(existing,page))throw Error('发现待核验补记，资料不完整。请在账本核对原付款，不要重复登记。');
    return existing;
  }
  function locked(page){
    return page.data.busy||page.data.requestPending||page.data.loading||page.data.supplementBusy||
      page.data.supplementPending||!!page.pending;
  }
  return {
    invalidateSupplement(clear=false){
      this.supplementModal=null;this.supplementChoice=null;
      if(this.data.supplementBusy)this.setData({supplementBusy:false});
      if(clear){
        this.supplementFlight=null;
        this.supplementCommand=null;
        this.setData({supplementDraft:null,supplementNotice:'',supplementBusy:false,supplementPending:false,supplementError:''});
      }
    },
    restoreSupplement(){
      if(!this.movement||!canWrite())return;
      const slot=storageKey(this);
      if(!slot)return;
      try{
        const saved=stored(this,slot);
        if(saved){
          if(!this.supplementCommand||this.supplementCommand.slot!==slot||this.supplementCommand.key!==saved.key){
            this.supplementCommand={...saved,slot,replay:true};
          }
          this.setData({supplementPending:true,supplementNotice:note});
        }
      }catch(error){this.setData({supplementDraft:null,supplementError:error.message});}
    },
    supplementCapability(raw){return capability(raw);},
    beginSupplement(){
      const row=this.data.record;
      if(!this.live()||locked(this)||!capability(row))return;
      const slot=storageKey(this);
      try{
        if(stored(this,slot)){this.restoreSupplement();return;}
      }catch(error){return this.setData({supplementError:error.message});}
      this.modal=null;this.invalidateSupplement();
      this.setData({selection:'',refundId:'',reason:'',supplementDraft:{...blank},supplementNotice:'',supplementError:'',supplementDateMax:day(Date.now())});
    },
    cancelSupplement(){
      if(!this.live()||this.data.supplementBusy||this.data.supplementPending)return;
      this.invalidateSupplement();this.setData({supplementDraft:null,supplementError:''});
    },
    editSupplement(event){
      const field=event.currentTarget.dataset.field;
      if(!this.live()||locked(this)||!this.data.supplementDraft||!editableFields.includes(field))return;
      this.supplementModal=null;
      const warning=field==='transactionNo'&&trim(event.detail.value).length>64?'付款流水号最多 64 个字符，请核对完整流水或改用原凭证。':'';
      this.setData({supplementDraft:{...this.data.supplementDraft,[field]:event.detail.value},supplementError:warning});
    },
    chooseSupplementVoucher(){
      const row=this.data.record,draft=this.data.supplementDraft;
      if(!this.live()||locked(this)||!draft||!capability(row))return;
      this.supplementModal=null;
      const actor=this.identity,choice=this.supplementChoice={},original=basis(row);
      const alive=()=>this.live(actor)&&this.supplementChoice===choice&&!!this.data.supplementDraft&&
        !this.data.supplementBusy&&!this.data.supplementPending&&capability(this.data.record)&&basis(this.data.record)===original;
      return selectVoucher({alive}).then(file=>{
        if(file&&alive())this.setData({supplementDraft:{...this.data.supplementDraft,voucherPath:file.path,voucherName:file.name,voucherFileId:''},supplementError:''});
      }).catch(error=>{if(alive())this.setData({supplementError:error.message});});
    },
    submitSupplement(){
      const row=this.data.record,draft=this.data.supplementDraft;
      if(!this.live()||locked(this)||!draft||!capability(row))return;
      let amount;
      const date=trim(draft.payDate),account=trim(draft.accountName),tx=trim(draft.transactionNo);
      try{amount=parseCents(draft.amount);}catch(error){return this.setData({supplementError:error.message});}
      if(amount>row.supplementRemainingCents)return this.setData({supplementError:'补记金额超过原单可登记余额，请核对原付款。'});
      if(!date||day(date)!==date||date>day(Date.now())||!account||account.length>100){
        return this.setData({supplementError:'请填写实际付款日期、扣款账户，日期不能晚于今天。'});
      }
      if(tx.length>64)return this.setData({supplementError:'付款流水号最多 64 个字符，请核对完整流水或改用原凭证。'});
      if(!tx&&!draft.voucherPath&&!identifier(draft.voucherFileId))return this.setData({supplementError:'请填写实际付款流水号或上传原始凭证。'});
      const actor=this.identity,slot=storageKey(this),original=basis(row),draftToken=JSON.stringify(draft),modal=this.supplementModal={};
      const live=()=>this.live(actor)&&this.supplementModal===modal&&storageKey(this)===slot;
      const unchanged=record=>capability(record)&&basis(record)===original&&JSON.stringify(this.data.supplementDraft)===draftToken;
      wx.showModal({title:'确认补记已付',content:'请确认这笔款已在系统外实际支付。这里只登记凭据，不会转账，也不会把退料标为结算。',success:async result=>{
        if(!result.confirm||!live()||locked(this)||!unchanged(this.data.record))return;
        this.supplementChoice=null;
        this.setData({supplementBusy:true,supplementError:'',supplementNotice:''});
        const stale=()=>this.setData({supplementDraft:null,supplementError:'原退料单、可登记余额或岗位已变化，没有提交。请刷新后核对。'});
        try{
          if(stored(this,slot)){this.restoreSupplement();return;}
          let current=await this.load(false);
          if(!live())return;
          if(!current||!unchanged(current)||!unchanged(this.data.record))return stale();
          let voucherId=identifier(draft.voucherFileId);
          if(draft.voucherPath&&!voucherId){
            voucherId=identifier(await finance.uploadVoucher(draft.voucherPath,draft.voucherName));
            if(!live())return;
            if(!voucherId)throw Error('未取得有效的原始凭证编号，请重新选择。');
            current=await this.load(false); // Payment facts and rights may have changed during the upload.
            if(!live())return;
            if(!current||!unchanged(current)||!unchanged(this.data.record))return stale();
            this.setData({supplementDraft:{...draft,voucherFileId:voucherId}});
          }
          const body={payableId:row.payableId,movementId:row.movementId,snapshot:row.snapshot,expectedVersion:row.version,
            amountCents:amount,payDate:date,accountName:account,...(tx?{transactionNo:tx}:{}),...(voucherId?{voucherFileId:voucherId}:{})};
          const saved={key:finance.idemKey('material-return-supplement'),body};
          if(!validSaved(saved,this)||typeof wx.setStorageSync!=='function')throw Error('无法可靠保存补记重试记录，本次没有登记。');
          if(stored(this,slot)){this.restoreSupplement();return;}
          wx.setStorageSync(slot,saved);
          if(stored(this,slot)?.key!==saved.key)throw Error('无法可靠保存补记重试记录，本次没有登记。');
          if(!live())return;
          const command=this.supplementCommand={...saved,slot,replay:false};
          return await this.sendSupplement(command);
        }catch(error){if(live())this.setData({supplementError:error.message||'补记资料未能提交，请核对原单后重试。'});}
        finally{if(live()){this.supplementModal=null;this.setData({supplementBusy:false});}}
      }});
    },
    retrySupplement(){
      if(!this.live()||this.supplementFlight||this.data.supplementBusy||this.data.busy||this.pending)return;
      this.restoreSupplement();
      const cmd=this.supplementCommand;
      if(cmd&&storageKey(this)===cmd.slot)return this.sendSupplement(cmd);
    },
    async sendSupplement(command){
      if(this.supplementFlight||this.supplementCommand!==command||!this.live()||storageKey(this)!==command.slot)return;
      const actor=this.identity,flight=this.supplementFlight={};
      const active=()=>this.live(actor)&&this.supplementCommand===command&&storageKey(this)===command.slot;
      const replay=command.replay;
      command.replay=true; // Any subsequent uncertainty (including timing out before receiving a rejection) is retained.
      this.setData({supplementPending:true,supplementBusy:true,supplementError:'',supplementNotice:note});
      try{
        const result=await http.post(endpoint,command.body,{'Idempotency-Key':command.key},{includeHttpStatus:true});
        if(!active())return;
        const paymentId=identifier(result?.paymentId);
        if(!paymentId)throw Error('付款回执编号待核验');
        wx.removeStorageSync(command.slot);
        if(stored(this,command.slot))throw Error('本机原请求尚未确认清理');
        this.supplementCommand=null;
        this.setData({supplementDraft:null,supplementPending:false,supplementBusy:false,supplementNotice:'已补记原付款，单号 '+paymentId+'。退料仍需单独核实。'});
        return this.load(false);
      }catch(error){
        if(!active())return;
        // A second response that denies access/source does NOT settle whether the first attempt committed.
        if(!replay&&definiteError(error)){
          try{
            wx.removeStorageSync(command.slot);
            if(stored(this,command.slot))throw Error('本机原请求尚未确认清理');
            this.supplementCommand=null;
            const missing=typedInternetError(error,404,405);
            const feedback=missing?'当前服务暂不支持补记已付，没有改用普通付款入口。':
              error.message||'原退料单已变化，未提交。请刷新核对。';
            this.setData({supplementPending:false,supplementBusy:false,supplementNotice:'',supplementError:feedback});
            if(!missing)await this.load(false);
          }catch(_){this.setData({supplementBusy:false,supplementPending:true,supplementNotice:note});}
          return;
        }
        this.setData({supplementBusy:false,supplementPending:true,supplementNotice:note});
      }finally{if(this.supplementFlight===flight)this.supplementFlight=null;}
    }
  };
};
