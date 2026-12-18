const { commission } = require('../../../api/franchise/performance');
const http = require('../../../api/http');
const P = require('../../../utils/platform-performance');

const fields = ['business','engineering'];
const format = bps => Number.isInteger(bps) && bps >= 0 && bps <= 10000 ? String(bps / 100) : '';
function rateLabel(row) {
  return row ? '业务 '+format(row.businessBps)+'% · 工程 '+format(row.engineeringBps)+'%' : '';
}
function rateView(data) {
  return {businessRate:format(data.businessBps),engineeringRate:format(data.engineeringBps),
    ratesCurrent:rateLabel(data.current),ratesPending:rateLabel(data.pending),ratesEffectiveDate:data.pending?.effectiveDate||''};
}
function requireSnapshot(data, scope) {
  if (data?.companyId!==scope.companyId || data.postId!==scope.postId) throw Error('当前门店或工作身份已变化');
  if (data.policyMode!=='NEXT_SHANGHAI_DAY') throw Error('当前服务未支持次日生效，请更新后重试');
}

function rate(value) {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, decimal=''] = value.split('.');
  const units = Number(whole)*100+Number(decimal.padEnd(2,'0'));
  return units <= 10000 ? units : null;
}

module.exports = {
  async loadStoreRates() {
    const post=P.apiPost(), postId=String(http.currentPostId()), session=http.sessionGuard(), ticket=this.__ratesTicket={};
    this.__rates=null;
    this.setData({ratesMode:true,ratesReady:false,error:'',busy:false,businessRate:'',engineeringRate:'',
      ratesCurrent:'',ratesPending:'',ratesEffectiveDate:''});
    const alive=()=>!this.__disposed && this.__ratesTicket===ticket && session() &&
      postId===String(http.currentPostId()) && P.apiPost()?.roleCode==='boss' && String(P.apiPost()?.orgId)===String(post?.orgId);
    if (!P.online() || post?.roleCode!=='boss') return this.setData({error:'请切换到老板身份'});
    try {
      const data=await commission.storeRates();
      if (!alive()) return;
      const scope={alive,companyId:String(post.orgId),postId};
      requireSnapshot(data,scope);
      this.__rates={...scope,version:data.version};
      this.setData({ratesReady:true,...rateView(data)});
    } catch (error) { if (alive()) this.setData({error:P.errorText(error)}); }
  },
  inputStoreRate(event) {
    const field=event.currentTarget.dataset.field;
    if (this.__rates?.alive() && !this.data.busy && fields.includes(field))
      this.setData({[field+'Rate']:event.detail.value.trim(),error:''});
  },
  async saveStoreRates() {
    const scope=this.__rates;
    if (!scope?.alive() || this.data.busy) return;
    const businessBps=rate(this.data.businessRate), engineeringBps=rate(this.data.engineeringRate);
    if (businessBps===null || engineeringBps===null)
      return this.setData({error:'请输入 0–100% 的比例，最多两位小数'});
    const input={expectedVersion:scope.version,businessBps,engineeringBps};
    const fingerprint=JSON.stringify(input);
    if (!this.__ratesRequest || this.__ratesRequest.fingerprint!==fingerprint || this.__ratesRequest.scope!==scope)
      this.__ratesRequest={fingerprint,scope,key:'store-rates:'+http.currentPostId()+':'+Date.now()};
    this.setData({error:'',busy:true});
    try {
      const data=await commission.saveStoreRates(input,this.__ratesRequest.key);
      if (!scope.alive()) return;
      requireSnapshot(data,scope);
      scope.version=data.version;
      this.__ratesRequest=null;
      this.setData(rateView(data));
      // Another boss may save even the same values later. Only a no-op or this write is a confirmation.
      const ownVersion=data.version===input.expectedVersion || data.version===input.expectedVersion+1;
      const sameValues=data.businessBps===input.businessBps && data.engineeringBps===input.engineeringBps;
      wx.showToast(ownVersion && sameValues ? {title:'提成比例已保存',icon:'success'} : {title:'设置已有更新，已显示最新比例',icon:'none'});
    } catch (error) { if (scope.alive()) this.setData({error:P.errorText(error)}); }
    finally { if (scope.alive()) this.setData({busy:false}); }
  }
};
