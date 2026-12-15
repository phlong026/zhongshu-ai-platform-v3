const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const model = require('../miniprogram/pages/customer-flow/model');
const {render} = require('./role-page-runtime.cjs');
const area = path.join(__dirname,'../miniprogram/pages/customer-flow');
const original = (assetId,stepCode,source,title,allowedSlots) => ({assetId,stepCode,source,title,allowedSlots,versionLabel:'V1'});
const design = original('900719925474099999','HOUSE_SELECTION','SCHEME_FILE','乡墅方案.pdf',['designFile']);
const survey = original('320','MEASUREMENT','MEASUREMENT_FILE','实测附件.pdf',['designFile','quoteFile']);
const quote = original('321','QUOTATION','QUOTE_FILE','正式预算.pdf',['quoteFile']);
const event = dataset => ({currentTarget:{dataset}});

function setup(items=[design,survey,quote]) {
  const fixture={items,urls:[],tickets:[],previews:[],fallback:[],savedForms:[],canEdit:true};
  const modules={'./model':model,'../../utils/business-document':require('../miniprogram/utils/business-document'),'../../api/http':{get:async url=>{
    fixture.urls.push(url);return fixture.read?fixture.read(url):{customerId:'42',items:fixture.items};
  }},'./api':{download:async (...args)=>{fixture.tickets.push(args);return {downloadUrl:'/approved/ticket'};}},
  '../../utils/b-asset-download':{downloadTicketFile:async args=>fixture.download?fixture.download(args):
    {tempFilePath:'/approved.pdf',contentType:'application/pdf'}}};
  const module={exports:{}};
  const wx={openDocument:args=>fixture.previews.push(args.filePath),previewImage:args=>fixture.previews.push(args.urls),
    showModal:args=>fixture.modal=args,shareFileMessage:args=>fixture.shared=args};
  vm.runInNewContext(fs.readFileSync(path.join(area,'quote-originals.js'),'utf8'),{module,require:id=>modules[id],wx});
  const step={code:'QUOTATION',status:'DRAFT',canWrite:true,fields:{}};
  const page=fixture.page={...module.exports.actions,selectedCode:'QUOTATION',customerId:'42',_scope:'sales-1',_visible:true,
    data:{step,form:model.form(step),workflow:{customerId:'42',revision:1,supportsQuotationFileCandidates:true,steps:[]},quoteDialog:'',
      showHistory:false,busy:false,uploading:false,uploadFailed:false,uncertain:false,conflict:false},
    alive(scope){return scope==null||scope===this._scope;}, editable(){return this.data.step.canWrite && fixture.canEdit;},
    journeyLocked(){return false;},setData(patch){Object.assign(this.data,patch);},
    change(form){this.data.form=form;fixture.savedForms.push(form);},previewFile(e){fixture.fallback.push(e.currentTarget.dataset.id);}};
  fixture.open=slot=>page.openQuoteOriginals(event({slot}));
  fixture.assign=id=>page.assignQuoteOriginal(event({id}));
  fixture.controls=()=>{
    const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children||[])]);
    return flatten(render(path.join(area,'quote-dialog.wxml'),page.data));
  };
  return fixture;
}

test('可编辑的06从客户专属清单指定两类原件，保留附件和冻结记录，不重新上传',async()=>{
  const h=setup(),p=h.page;
  await p.loadQuoteOriginals();
  assert.deepEqual(h.urls,['/franchise/customers/42/workflow/quotation-file-candidates']);
  h.open('designFile');
  const buttons=h.controls().filter(n=>n.attrs?.bindtap==='assignQuoteOriginal');
  assert.ok(buttons.some(n=>n.attrs['data-id']===design.assetId));
  assert.ok(h.controls().some(n=>n.text?.includes('设为正式设计文件')));
  h.assign(design.assetId);
  assert.equal(p.data.form.fields.designFileAssetId,design.assetId);
  assert.equal(p.data.form.fields.designFileName,design.title);
  assert.deepEqual(p.data.step.fields,{});
  h.open('quoteFile');
  assert.ok(h.controls().some(n=>n.text?.includes('设为正式报价文件')));
  h.assign(design.assetId);assert.equal(h.savedForms.length,1);
  h.assign(quote.assetId);
  assert.equal(p.data.form.fields.quoteFileAssetId,quote.assetId);
  assert.deepEqual(model.payload('QUOTATION',p.data.form,1).attachments,[]);
  assert.equal(model.payload('QUOTATION',p.data.form,1).fields.quoteFileAssetId,quote.assetId);
  assert.equal(h.urls.length,1);assert.equal(h.tickets.length,0);
  await p.previewAssignedOriginal(event({id:design.assetId}));
  assert.deepEqual(h.tickets,[['42','HOUSE_SELECTION',design.assetId]]);
  p.data.step.fields.designFileAssetId=design.assetId;
  await p.previewAssignedOriginal(event({id:design.assetId}));assert.deepEqual(h.fallback,[design.assetId]);
});

test('已有 CAD 原件不走图片预览，关闭选件面板后不能继续转发',async()=>{
  const h=setup([{...design,title:'现场测绘.dwg'}]),p=h.page;
  h.download=async()=>({tempFilePath:'/approved',contentType:'image/vnd.dwg'});
  await h.open('designFile');
  await p.previewQuoteOriginal(event({id:design.assetId}));
  assert.deepEqual(h.previews,[]);assert.equal(h.shared,undefined);
  p.data.quoteDialog='';
  h.modal.success({confirm:true});assert.equal(h.shared,undefined);
});

test('已有原件按页读取，续页失败后可重试并保留已加载的文件',async()=>{
  const h=setup(), p=h.page;
  h.read=async url=>url.endsWith('pageNo=2')
    ? {items:[quote],hasMore:false} : {items:[design],hasMore:true};
  await p.loadQuoteOriginals();
  h.open('quoteFile');
  assert.ok(h.controls().some(node=>node.attrs?.bindtap==='moreQuoteOriginals'));
  const read = h.read;
  h.read=async()=>{throw Error('暂时无法读取');};
  await p.moreQuoteOriginals();
  assert.match(p.data.quoteOriginalError,/暂时无法读取/);
  h.open('designFile');
  assert.equal(p.data.quoteOriginalItems[0].assetId,design.assetId);
  h.open('quoteFile');
  h.read=read;
  await p.moreQuoteOriginals();
  assert.equal(p.data.quoteOriginalHasMore,false);
  assert.deepEqual(Array.from(p.data.quoteOriginalItems,item=>item.assetId),[quote.assetId]);
  assert.equal(h.urls.filter(url=>url.endsWith('pageNo=2')).length,2);
});

test('已有附件的角色、同一原件两用、外部定制凭据和伪造文件编号均受限制',async()=>{
  const h=setup([survey,design,
    original('27','HOUSE_SELECTION','EXTERNAL_CUSTOM','方向沟通.jpg',['designFile']),
    original('28','MEASUREMENT','SCHEME_FILE','错误来源.pdf',['designFile']),
    original('29','QUOTATION','SUPPLEMENT','附加资料.pdf',['designFile','quoteFile'])]),p=h.page;
  await p.loadQuoteOriginals();h.open('designFile');
  for (const id of ['27','28','29','999']) h.assign(id);
  assert.equal(h.savedForms.length,0);
  h.assign(survey.assetId);h.open('quoteFile');h.assign(survey.assetId);
  assert.equal(h.savedForms.length,1);assert.match(p.data.quoteOriginalMessage,/不同原件/);
  assert.ok(h.controls().find(n=>n.attrs?.bindtap==='assignQuoteOriginal'&&n.attrs['data-id']===survey.assetId).attrs.disabled);
  p.data.step.canWrite=false;h.assign(survey.assetId);assert.equal(h.savedForms.length,1);
});

test('旧服务和只读历史不请求候选，重新填写可选择；切客户时丢弃旧响应和预览',async()=>{
  const h=setup(),p=h.page;
  delete p.data.workflow.supportsQuotationFileCandidates;await p.loadQuoteOriginals();
  p.data.workflow.supportsQuotationFileCandidates=true;p.data.step.canWrite=false;await p.loadQuoteOriginals();
  assert.equal(h.urls.length,0);
  p.data.step.canWrite=true;p.data.step.status='COMPLETED';p.data.correcting=true;
  let release;h.read=()=>new Promise(resolve=>release=resolve);
  const old=p.loadQuoteOriginals();p.customerId='43';release({customerId:'42',items:[survey]});await old;
  assert.equal(p.data.quoteOriginalItems.length,0);
  p.customerId='42';delete h.read;await p.loadQuoteOriginals();h.open('quoteFile');
  let allow;h.download=()=>new Promise(resolve=>allow=resolve);
  const viewing=p.previewQuoteOriginal(event({id:survey.assetId}));await new Promise(resolve=>setImmediate(resolve));
  p._scope='other-user';allow({tempFilePath:'/inactive.pdf',contentType:'application/pdf'});await viewing;
  assert.equal(h.previews.length,0);h.assign(survey.assetId);assert.equal(h.savedForms.length,0);
});

test('点击已有文件才读取，失败可原地重试，成功的空列表有单独提示',async()=>{
  const h=setup([]),p=h.page;
  h.read=async()=>{throw Error('系统异常（编号 test-1234）');};
  assert.equal(h.urls.length,0);
  await h.open('designFile');
  assert.equal(h.urls.length,1);
  assert.ok(h.controls().some(n=>n.text?.includes('已有文件读取失败')));
  assert.ok(!h.controls().some(n=>n.text?.includes('暂无可选原件')));
  const retry=h.controls().find(n=>n.attrs?.bindtap==='loadQuoteOriginals');
  delete h.read;
  await p[retry.attrs.bindtap]();
  assert.equal(h.urls.length,2);
  assert.equal(p.data.quoteOriginalError,'');
  assert.ok(h.controls().some(n=>n.text?.includes('暂无可选原件')));
});
