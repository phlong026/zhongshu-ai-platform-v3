// Only an active directory ID can become a default. Historical names remain manual suggestions.
const http = require('../../../api/http');
const api = require('../../../api/finance');
const {context, id} = require('./receipt-options');
const path = '/franchise/finance/workbench/receipt-accounts';
function directory(raw) {
  if (!Array.isArray(raw?.accounts) || typeof raw.canManage !== 'boolean' || !('defaultId' in raw)) throw Error('账户清单暂不可用');
  const seen = new Set();
  const accounts = raw.accounts.map(row => {
    if (typeof row?.id !== 'string' || !id(row.id) || seen.has(row.id) || typeof row.name !== 'string' || !row.name.trim()) throw Error('账户清单暂不可用');
    seen.add(row.id);
    return {id:row.id,name:row.name};
  });
  return {accounts,defaultId:seen.has(raw.defaultId) ? raw.defaultId : null,canManage:raw.canManage};
}
function attach(page) {
  const current = state => state && page.__receiptDirectory === state && context(page)?.identity === state.identity && page.wbKey === state.key;
  const busy = () => page.data.wbBusy || page.data.paymentPending || page.data.registerBusy;
  const selected = state => state.list?.accounts.find(a => a.id === page.data.wbForm?.receiptAccountId && a.name === page.data.wbForm?.accountName);
  function render(state) {
    if (!current(state)) return;
    const list = state.list?.accounts || [], chosen = selected(state), def = list.find(a=>a.id === state.list?.defaultId);
    const names = [...new Set([...list.map(a=>a.name), ...(page.data.journeyAccounts || [])])];
    const activeNames=new Set(list.map(a=>a.name));
    const labels=names.map(n=>activeNames.has(n)?n:n+'（手填）');
    page.setData({receiptDirectory:{names,labels,ready:!!state.list,canManage:state.list?.canManage === true,
      selectedId:chosen?.id || '',defaultName:def?.name || '',selectedDefault:!!chosen && def?.id === chosen.id,
      manage:state.manage,busy:state.busy,message:state.message}});
  }
  function discard() {
    const s=page.__receiptDirectory,f=page.data.wbForm;
    if (s?.autoId && f?.receiptAccountId === s.autoId && !busy()) {
      page.setData({'wbForm.accountName':'','wbForm.receiptAccountId':null});
    }
    page.__receiptDirectory = null;
    if (page.data.receiptDirectory) page.setData({receiptDirectory:null});
  }
  function read(state, prefill) {
    const request = state.read = {};
    state.busy = true; render(state);
    return Promise.resolve().then(()=>http.get(path)).then(raw=>{
      if (!current(state) || state.read !== request) return;
      state.list = directory(raw);
      const f = page.data.wbForm;
      if (f.receiptAccountId && (!selected(state) || state.autoId === f.receiptAccountId && state.list.defaultId !== state.autoId)) {
        // Never silently downgrade a retired directory selection to unvalidated free text.
        page.setData({'wbForm.accountName':'','wbForm.receiptAccountId':null});
        state.autoId=null;state.touched = true; state.message = '原默认或所选账户已变化，请重新选择';
      }
      const def = state.list.accounts.find(a=>a.id === state.list.defaultId);
      if (prefill && def && !state.touched && !f.accountName && !f.receiptAccountId && !busy()) {
        state.autoId=def.id;page.setData({'wbForm.accountName':def.name,'wbForm.receiptAccountId':def.id});
      }
    }).catch(error=>{
      if (!current(state) || state.read !== request) return;
      if (error?.postInvalid || [401,403].includes(Number(error?.code))) {
        discard();
        if (page.invalidateFinanceAccess) page.invalidateFinanceAccess(error);
        else page.setData({wbForm:null,wbError:'当前岗位无收款权限，请重新核对'});
        return;
      }
      state.list = null; state.message = '账户清单暂不可用，可重试或手填';
    }).finally(()=>{
      if (current(state) && state.read === request) {state.busy=false;render(state);}
    });
  }
  page.syncReceiptDirectory = function () {
    const who = context(page);
    if (!who || !page.wbKey) {discard();return;}
    let state = page.__receiptDirectory;
    if (!current(state)) {
      state = page.__receiptDirectory = {identity:who.identity,key:page.wbKey,list:null,busy:false,manage:false,touched:false,message:''};
      return read(state,true);
    }
    render(state);
  };
  page.resetReceiptDirectory = discard;
  page.touchReceiptAccount = function () {
    const s=page.__receiptDirectory;
    if (current(s)) {s.autoId=null;s.touched=true;page.setData({'wbForm.receiptAccountId':null});render(s);}
  };
  page.beginReceiptAccountPick = function () {
    const s=page.__receiptDirectory;
    if (current(s) && !busy() && !s.busy) s.picker={names:[...(page.data.receiptDirectory?.names||[])],accounts:s.list?.accounts||[],scope:page.data.wbForm.scope};
  };
  page.pickReceiptAccount = function (index) {
    const s=page.__receiptDirectory;
    if (!current(s) || busy() || s.busy) return;
    const opened=s.picker;s.picker=null;
    if (!opened || opened.scope!==page.data.wbForm.scope) return;
    const name=opened.names[index];
    if (!name || !page.data.receiptDirectory?.names.includes(name)) return;
    const original=opened.accounts.find(a=>a.name===name);
    const account=s.list?.accounts.find(a=>a.name===name);
    if ((original?.id||null)!==(account?.id||null)) {
      page.setData({wbError:'收款账户清单已变化，请重新打开选择'});return;
    }
    s.autoId=null;s.touched=true;
    page.setData({'wbForm.accountName':name,'wbForm.receiptAccountId':account?.id || null});render(s);return true;
  };
  page.validReceiptAccount = function () {
    if (page.__receiptDirectory && !current(page.__receiptDirectory)) return false;
    if (!page.data.wbForm?.receiptAccountId) return true;
    const s=page.__receiptDirectory;
    return !!(current(s) && !s.busy && selected(s));
  };
  page.refreshRejectedReceiptAccount = function (accountId) {
    const s=page.__receiptDirectory;
    if (current(s) && page.data.wbForm.receiptAccountId===accountId) return read(s,false);
  };
  page.manageReceiptAccounts = function () {
    const s=page.__receiptDirectory;
    if (!current(s) || busy() || s.busy) return;
    if (!s.list) {s.message='';return read(s,true);}
    s.manage=!s.manage;render(s);
  };
  page.changeReceiptAccountSetting = async function (e) {
    const s=page.__receiptDirectory, op=e.currentTarget.dataset.op;
    if (!current(s) || busy() || s.busy || !s.list || (['add','disable'].includes(op) && !s.list.canManage)) return;
    const row=selected(s);
    if (['disable','default'].includes(op) && !row || op==='clear' && !s.list.defaultId) return;
    if (!['add','disable','clear','default'].includes(op)) return;
    s.busy=true;s.message='';render(s);
    try {
      let name;
      if (op==='add' || op==='disable') {
        const answer=await new Promise(resolve=>wx.showModal({
          ...(op==='add'?{title:'新增收款账户别名',editable:true,placeholderText:'如：公司工行（尾号1234）'}:
            {title:'停用收款账户？',content:'停用「'+row.name+'」后，本门店所有人都无法再选此目录账户，同名也不能重新添加。历史收款不变。只想取消自己的默认，请选「清除默认」。'}),
          success:resolve,fail:()=>resolve({confirm:false})}));
        if (!answer.confirm || !current(s) || busy()) return;
        if (op==='add') {
          name=String(answer.content||'').trim();
          if (Array.from(name).length<2 || Array.from(name).length>32 || (name.match(/[0-9]/g)||[]).length>4) {
            s.message='请填写 2–32 字的账户别名，数字限尾号 4 位';return;
          }
        }
      }
      if (!current(s) || busy()) return;
      const signature=JSON.stringify([op,row?.id,name]);
      if (s.last?.signature!==signature) s.last={signature,key:api.idemKey('receipt-account')};
      const headers={'Idempotency-Key':s.last.key};
      if (op==='add') await http.post(path,{name},headers);
      else if (op==='disable') await http.post(path+'/'+row.id+'/disable',{},headers);
      else await http.put(path+'/default',{accountId:op==='clear'?null:row.id},headers);
      if (!current(s)) return;
      s.last=null;s.message='设置已保存';await read(s,false);
    } catch(error) {
      if (!current(s)) return;
      s.message=error?.message || '尚未确认变更结果，请核对账户清单';
      await read(s,false);
    } finally {
      if (current(s)) {s.busy=false;render(s);}
    }
  };
}
module.exports={attach,directory};
