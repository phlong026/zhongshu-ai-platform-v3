const http = require('../../api/http');
const api = require('./api');
const model = require('./model');
const {downloadTicketFile} = require('../../utils/b-asset-download');

const roles = ['designFile', 'quoteFile'];
const sources = {
  SCHEME_FILE: ['HOUSE_SELECTION', 'designFile'],
  MEASUREMENT_FILE: ['MEASUREMENT'],
  WORKFLOW_FILE: ['QUOTATION'],
  DESIGN_FILE: ['QUOTATION', 'designFile'],
  QUOTE_FILE: ['QUOTATION', 'quoteFile'],
  SUPPLEMENT: []
};

function choices(response) {
  if (!Array.isArray(response?.items)) throw Error('已有原件列表读取失败');
  return response.items.flatMap(item => {
    const assetId = model.id(item?.assetId);
    if (!assetId || !Object.prototype.hasOwnProperty.call(sources,item.source) || !model.definition(item.stepCode)) return [];
    if (!Array.isArray(item.allowedSlots)) return [];
    const [requiredStep, requiredRole] = sources[item.source];
    if (requiredStep && requiredStep !== item.stepCode) return [];
    const allowedSlots = roles.filter(role => item.allowedSlots?.includes(role) && (!requiredRole || requiredRole === role));
    if (!allowedSlots.length) return [];
    return [{assetId, allowedSlots, stepCode:item.stepCode, title:String(item.title || '原件'),
      origin:[model.definition(item.stepCode).name,item.versionLabel].filter(Boolean).join(' · ')}];
  });
}

function permitted(page) {
  return page._visible && page.alive() && page.selectedCode === 'QUOTATION' && page.data.step?.canWrite
    && page.data.workflow?.supportsQuotationFileCandidates === true;
}

function current(page, request) {
  return !!request && page._quoteOriginalRequest === request && permitted(page) && page.alive(request.scope)
    && page.customerId === request.customerId && page.data.workflow.revision === request.revision;
}

function collides(page, slot, assetId) {
  const fields = page.data.form.fields;
  if (slot === 'designFile') return model.id(fields.quoteFileAssetId) === assetId;
  if (fields.designFileAssetId) return model.id(fields.designFileAssetId) === assetId;
  return model.reusableDesign(page.data.workflow).some(file => file.assetId === assetId);
}

function visibleChoices(page, request, slot) {
  return request.items.filter(item => item.allowedSlots.includes(slot)).map(item =>
    ({...item, conflicts:collides(page, slot, item.assetId)}));
}

async function preview(page, request, item, visible) {
  const token = page._previewRequest = {};
  const alive = () => current(page, request) && page._previewRequest === token && visible();
  const failed = text => {
    if (alive()) page.setData(page.data.quoteDialog === 'originals' ? {quoteOriginalMessage:text} : {error:text});
  };
  try {
    const ticket = await api.download(request.customerId, item.stepCode, item.assetId);
    if (!alive()) return;
    const document = await downloadTicketFile({http, downloadUrl:ticket.downloadUrl, alive, label:'已有原件'});
    if (!alive()) return;
    const fail = () => failed('原件暂时无法预览，请重试');
    if (/^image\//i.test(document.contentType)) wx.previewImage({urls:[document.tempFilePath],fail});
    else wx.openDocument({filePath:document.tempFilePath,showMenu:true,fail});
  } catch (error) {
    failed(model.errorText(error));
  }
}

const actions = {
  loadQuoteOriginals() {
    if (!permitted(this) && !this._quoteOriginalRequest) return;
    this._quoteOriginalRequest = null;
    this.setData({quoteOriginalCounts:{designFile:0,quoteFile:0},quoteOriginalItems:[],quoteOriginalError:'',quoteOriginalMessage:'',quoteOriginalLoading:false,quoteOriginalHasMore:false});
    if (!permitted(this)) return;
    const request = this._quoteOriginalRequest = {
      customerId:this.customerId, scope:this._scope, revision:this.data.workflow.revision, items:[], pageNo:0
    };
    return this.readQuoteOriginalPage(request,1);
  },

  moreQuoteOriginals() {
    const request = this._quoteOriginalRequest;
    if (this.data.quoteDialog === 'originals' && current(this,request) && this.data.quoteOriginalHasMore
        && !this.data.quoteOriginalLoading) return this.readQuoteOriginalPage(request,request.pageNo+1);
  },

  async readQuoteOriginalPage(request,pageNo) {
    this.setData({quoteOriginalLoading:true,quoteOriginalError:''});
    try {
      const path = '/franchise/customers/'+encodeURIComponent(request.customerId)+'/workflow/quotation-file-candidates';
      const response = await http.get(path+(pageNo===1?'':'?pageNo='+pageNo));
      if (!current(this,request)) return;
      if (response?.customerId != null && model.id(response.customerId) !== request.customerId) throw Error('原件与当前客户不匹配');
      const known = new Set(request.items.map(item=>item.assetId));
      request.items = request.items.concat(choices(response).filter(item=>!known.has(item.assetId)));
      request.pageNo = pageNo;
      const count = slot => request.items.filter(item => item.allowedSlots.includes(slot)).length;
      this.setData({quoteOriginalLoading:false,quoteOriginalHasMore:response.hasMore===true,quoteOriginalCounts:{designFile:count('designFile'),quoteFile:count('quoteFile')},
        quoteOriginalItems:visibleChoices(this,request,this.data.quoteOriginalSlot)});
    } catch (error) {
      if (current(this,request)) this.setData({quoteOriginalLoading:false,quoteOriginalError:model.errorText(error)});
    }
  },

  openQuoteOriginals(event) {
    const slot = event.currentTarget.dataset.slot, request = this._quoteOriginalRequest;
    if (this.data.showHistory || !roles.includes(slot) || !current(this,request) || !this.editable() || this.journeyLocked()) return;
    this.setData({quoteDialog:'originals',quoteOriginalSlot:slot,quoteOriginalItems:visibleChoices(this,request,slot),quoteOriginalMessage:''});
    if (this.data.quoteOriginalError && !request.pageNo) return this.loadQuoteOriginals();
  },

  assignQuoteOriginal(event) {
    const request = this._quoteOriginalRequest, slot = this.data.quoteOriginalSlot;
    if (this.data.showHistory || this.data.quoteDialog !== 'originals' || !current(this,request) || !this.editable() || this.journeyLocked()) return;
    const item = request.items.find(row => row.assetId === model.id(event.currentTarget.dataset.id) && row.allowedSlots.includes(slot));
    if (!item) return;
    if (collides(this,slot,item.assetId)) return this.setData({quoteOriginalMessage:'设计文件和报价文件须使用不同原件'});
    const target = model.SLOTS[slot], form = this.data.form;
    const updated = {...form,fields:{...form.fields,[target.asset]:item.assetId,[target.name]:item.title}};
    if (slot === 'quoteFile') updated.clearQuoteFile = false;
    this.change(updated);
    this.setData({quoteDialog:''});
  },

  previewQuoteOriginal(event) {
    const request = this._quoteOriginalRequest, slot = this.data.quoteOriginalSlot;
    if (this.data.showHistory || this.data.quoteDialog !== 'originals' || !current(this,request)) return;
    const item = request.items.find(row => row.assetId === model.id(event.currentTarget.dataset.id) && row.allowedSlots.includes(slot));
    if (item) return preview(this,request,item,() => !this.data.showHistory && this.data.quoteDialog === 'originals' && this.data.quoteOriginalSlot === slot);
  },

  previewAssignedOriginal(event) {
    const assetId = model.id(event.currentTarget.dataset.id), request = this._quoteOriginalRequest;
    const slot = roles.find(key => assetId && this.data.form?.fields[model.SLOTS[key].asset] === assetId);
    const item = slot && current(this,request) && request.items.find(row => row.assetId === assetId && row.allowedSlots.includes(slot));
    if (!item || this.data.step.fields?.[model.SLOTS[slot].asset] === assetId) return this.previewFile(event);
    return preview(this,request,item,() => !this.data.showHistory && this.data.form?.fields[model.SLOTS[slot].asset] === assetId);
  }
};

module.exports = {actions};
