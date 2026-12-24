const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('node:http');
const CRM = require('../miniprogram/utils/platform-crm');
const { render } = require('./role-page-runtime.cjs');
const root = path.resolve(__dirname, '..');
const copy = value => JSON.parse(JSON.stringify(value));
const address = {province:'湖北省',city:'武汉市',district:'江夏区',town:'纸坊街道',village:'某社区',regionCode:'420115001001',addressDetail:'一组12号'};
const workflowTemplate = path.join(root,'miniprogram/pages/workflow/index.wxml');
const addressTemplate = path.join(root,'miniprogram/components/customer-address/index.wxml');
const flatten = nodes => nodes.flatMap(node=>[node,...flatten(node.children)]);
const textOf = node => (node.text||'')+node.children.map(textOf).join('');
const sourcePicker = page => flatten(render(workflowTemplate,page.data)).find(node=>node.tag==='picker'&&node.attrs['data-key']==='source');

test('跟进工作区显示已存设计与报价原件；文件入口共用06且精确定位槽位，保留当前客户回程',()=>{
 const files=require('../miniprogram/utils/customer-quote-files');
 const plan={code:'HOUSE_SELECTION',status:'COMPLETED',fields:{confirmed:true},attachments:[{assetId:'100',title:'已确认户型.pdf'}]};
 const quote={code:'QUOTATION',canWrite:true,fields:{},attachments:[{assetId:'110',title:'原报价.pdf'}]};
 const view={steps:[plan,quote]};
 assert.deepEqual(files.documentSummary(view),{designFile:'已确认户型.pdf',quoteFile:'原报价.pdf'});
 quote.fields={designFileAssetId:'210',designFileName:'设计V2.pdf',quoteFileAssetId:'310',quoteFileName:'正式报价V2.pdf'};
 assert.deepEqual(files.documentSummary(view),{designFile:'设计V2.pdf',quoteFile:'正式报价V2.pdf'});
 quote.fields={quoteId:'5'};assert.equal(files.documentSummary(view).quoteFile,'待上传');
 const urls=[],{page}=pageHarness({},urls);page.id='39';page.data.customer={id:'39'};
 const visibleTools=data=>{
  return flatten(render(workflowTemplate,{
   ...page.data,view:'customer',activeCustomerTab:1,customerFiles:files.documentSummary(view),...data
  })).filter(n=>n.attrs?.bindtap==='openDesignTool').map(n=>n.attrs['data-tool']);
 };
 assert.deepEqual(visibleTools({canDesign:false,saleWrite:false}),['designFile','quoteFile']);
 assert.deepEqual(visibleTools({canDesign:true,saleWrite:true}),['inspiration','budget','designFile','quoteFile']);
 for(const tool of ['designFile','quoteFile','budget','inspiration'])page.openDesignTool({currentTarget:{dataset:{tool}}});
 assert.deepEqual(urls,['/pages/customer-flow/index?customerId=39&step=QUOTATION&fileSlot=designFile&fromCustomer=39','/pages/customer-flow/index?customerId=39&step=QUOTATION&fileSlot=quoteFile&fromCustomer=39']);
 page.data.canDesign=true;page.data.saleWrite=true;
 for(const tool of ['budget','inspiration'])page.openDesignTool({currentTarget:{dataset:{tool}}});
 assert.deepEqual(urls.slice(2),['/design-migration/pages/budget/quick?customerId=39','/design-migration/pages/library/index?customerId=39']);
});
function instance(definition) {
  return {...definition,data:copy(definition.data),setData(values,done){
    for(const [key,value] of Object.entries(values)){
      const parts=key.split('.');let target=this.data;
      while(parts.length>1){const part=parts.shift();target=target[part]||(target[part]={});}
      target[parts[0]]=copy(value);
    }
    if(done)done();
  }};
}
function pageHarness(http = {}, navigations = [], orgStaff = async()=>[]) {
  let definition,windowHeight=800,listener,unsubscribed=false;
  const post={postId:'sales',roleCode:'sales'};
  vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/pages/workflow/index.js'),'utf8'),{
    Page(value){definition=value;},Date,Math,Promise,
    wx:{getWindowInfo:()=>({windowHeight}),onKeyboardHeightChange(fn){listener=fn;},offKeyboardHeightChange(fn){unsubscribed=fn===listener;},hideKeyboard(){},showToast(){}},
    require(id){
      if(id.endsWith('/platform-crm'))return CRM;
      if(id.endsWith('/view-container'))return {routeValue:value=>value,fail(){}};
      if(id==='./views')return {titles:{}};
      if(id.endsWith('/http'))return http;
      if(id.endsWith('/api/auth'))return {currentApiPost:()=>post};
      if(id.endsWith('/api/org'))return {orgStaff};
      if(id.endsWith('/organization'))return {roles:{sales:'销售'}};
      if(id.endsWith('/page-navigation'))return {open(url){navigations.push(url);}};
      if(id.endsWith('/api/franchise/content'))return {growth:{customerSources:()=>Promise.resolve([])}};
      if(id==='./customer-follow')return require('../miniprogram/pages/workflow/customer-follow');
      throw Error('Unexpected dependency '+id);
    }
  });
  const page=instance(definition),requests=[];
  page.__http={sessionGeneration:()=>1};page.__postKey='sales';page.__pageSession=1;
  page.platformSession=()=>post;
  page.__crmApi={leads:{capture(payload){requests.push(payload);return Promise.resolve({result:'CREATED',customerId:'77'});}}};
  page.openView=(view,replace,id)=>{page.destination={view,id};};
  return {page,requests,setWindowHeight(value){windowHeight=value;},emitKeyboard(height){listener({height});},unsubscribed:()=>unsubscribed};
}

test('registration requires address before making a request and submits a full trimmed snapshot',async()=>{
  const {page,requests}=pageHarness();
  page.data.form={name:' 张客户 ',phone:'13800000000',source:'朋友介绍',summary:'三层自建房'};
  page.platformSubmitRegister();assert.match(page.data.error,/乡镇/);assert.equal(requests.length,0);
  Object.assign(page.data.form,address);page.platformSubmitRegister();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,1);assert.equal(requests[0].name,'张客户');
  for(const [key,value] of Object.entries(address))assert.equal(requests[0][key],value);
  assert.equal(page.destination.id,'77');
});

test('登记客户可点击保存并依页面顺序定位首个缺项',()=>{
  const {page,requests}=pageHarness();page.openModal('register');
  const save=flatten(render(workflowTemplate,page.data)).find(node=>node.attrs?.bindtap==='saveModal');
  assert.equal(Boolean(save.attrs.disabled),false);
  for(const [field,value,target] of [['name','','name'],['name','罗先生','phone'],['phone','13800000000','source'],['source','朋友介绍','address']]){
    page.data.form[field]=value;page.platformSubmitRegister();
    assert.equal(page.data.sheetFocusTarget,'customer-'+target+'-field');
    assert.equal(requests.length,0);
  }
  Object.assign(page.data.form,address);page.platformSubmitRegister();
  assert.equal(page.data.sheetFocusTarget,'customer-summary-field');assert.equal(requests.length,0);
});

test('登记地址逐级定位到首个缺失的地区控件',()=>{
  const {page,requests}=pageHarness();page.openModal('register');
  Object.assign(page.data.form,{name:'罗先生',phone:'13800000000',source:'朋友介绍',province:'湖北省',city:'武汉市'});
  page.selectComponent=()=>({measureRequiredField(key,callback){assert.equal(key,'district');callback({top:380});}});
  page.createSelectorQuery=()=>({select(){return this;},fields(options,callback){assert.ok(options.scrollOffset);callback({top:100,scrollTop:20});return this;},exec(){}});
  page.platformSubmitRegister();assert.equal(page.data.sheetScrollTop,288);assert.equal(page.data.invalidAddressKey,'district');assert.equal(requests.length,0);
});

test('details and edit preserve all address levels, and village keywords remain searchable',()=>{
  const model=CRM.detailView({customer:{id:'42',name:'客户',...address},follows:[],schemes:[]},{canWrite:true});
  assert.match(model.customer.address,/纸坊街道 某社区 一组12号/);
  const payload=CRM.updatePayload(model.customer,4);
  for(const key of Object.keys(address))assert.equal(payload[key],address[key]);
  assert.match(CRM.customerRow({id:'42',name:'客户',...address},{}).searchText,/某社区/);
});

test('keyboard keeps the sheet above both overlay and resized keyboards and reveals the focused field',()=>{
  const h=pageHarness(),page=h.page;page.initFormKeyboard();page.openModal('register');
  page.formFieldFocus({currentTarget:{dataset:{field:'customer-summary-field'}}});
  h.emitKeyboard(320);assert.equal(page.data.keyboardInset,320);assert.equal(page.data.sheetHeight,468);
  assert.equal(page.data.sheetFocusTarget,'customer-summary-field');
  h.setWindowHeight(480);h.emitKeyboard(320);assert.equal(page.data.keyboardInset,0);assert.equal(page.data.sheetHeight,468);
  h.setWindowHeight(800);h.emitKeyboard(0);assert.equal(page.data.sheetHeight,720);
  page.onUnload();assert.equal(h.unsubscribed(),true);
});

test('busy registration cannot be dismissed or replaced',()=>{
  const {page}=pageHarness();page.openModal('register');page.setData({busy:true});
  page.closeModal();page.openModal('edit');assert.equal(page.data.modal,'register');
});

test('registration source uses the native picker as the whole row and obeys write locking',()=>{
  const {page}=pageHarness();
  page.openModal('register');
  const picker=sourcePicker(page);
  assert.ok(picker);
  assert.doesNotMatch(picker.parent.attrs.class||'',/\bzs-select-row\b/);
  const row=picker.children.find(node=>node.attrs?.class?.split(' ').includes('input-row'));
  assert.ok(row,'The native picker must contain the full row');
  assert.ok(row.children.some(node=>node.tag==='text'&&textOf(node).includes('来源')));
  assert.ok(row.children.some(node=>node.attrs?.class?.includes('zs-select-trigger')&&textOf(node)==='请选择客户来源'));
  assert.equal(Boolean(picker.attrs.disabled),false);
  page.setData({busy:true});
  assert.equal(Boolean(sourcePicker(page).attrs.disabled),true);
  page.setData({busy:false,customerRetry:'confirm'});
  assert.equal(Boolean(sourcePicker(page).attrs.disabled),true);
});

test('建房地址各级标签和详细地址保持单行，为长地名保留换行空间',()=>{
  const addressStyles=fs.readFileSync(path.join(root,'miniprogram/components/customer-address/index.wxss'),'utf8');
  const workflowStyles=fs.readFileSync(path.join(root,'miniprogram/pages/workflow/index.wxss'),'utf8');
  assert.match(addressStyles,/\.address-label\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(addressStyles,/\.address-label\s*\{[^}]*min-width:\s*[\d.]+em/);
  assert.match(workflowStyles,/#customer-address-detail-field\s*>\s*\.label\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(addressStyles,/\.address-value\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

function componentHarness(resolver) {
  let definition,generation=1;
  vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/components/customer-address/index.js'),'utf8'),{
    Component(value){definition=value;},
    require(id){if(id.endsWith('/crm'))return {regions:{children:resolver}};if(id.endsWith('/http'))return {sessionGeneration:()=>generation};throw Error(id);}
  },{filename:'miniprogram/components/customer-address/index.js'});
  const component=instance({...definition.methods,data:{...definition.data,value:{},disabled:false}}),events=[];
  component.triggerEvent=(name,detail)=>{events.push({name,detail});if(name==='change')component.data.value=detail.value;};
  component._ready=true;component._cache={};
  return {component,events,changeSession(){generation++;}};
}
const regions={'':[{code:'42',name:'湖北省'},{code:'44',name:'广东省'}],42:[{code:'4201',name:'武汉市'}],4201:[{code:'420115',name:'江夏区'}],420115:[{code:'420115001',name:'纸坊街道'}],420115001:[{code:'420115001001',name:'某社区'}],44:[{code:'4401',name:'广州市'}]};

test('cascading selectors restore saved addresses and clear downstream selections on province change',async()=>{
  const {component,events}=componentHarness(async parent=>regions[parent]||[]);
  component.data.value=copy(address);await component.load(address);
  assert.equal(component.data.rows[4].selected,'某社区');
  component.choose({currentTarget:{dataset:{level:0}},detail:{value:'1'}});
  await new Promise(resolve=>setImmediate(resolve));
  const value=events.find(event=>event.name==='change').detail.value;
  assert.equal(value.province,'广东省');assert.equal(value.regionCode,'44');assert.equal(value.town,'');assert.equal(value.village,'');
  assert.equal(component.data.rows[1].options[0].name,'广州市');
});

test('saved region codes restore canonical names even when the old name matches another option',async()=>{
  const {component,events}=componentHarness(async parent=>regions[parent]||[]);
  component.data.value={province:'湖北省',regionCode:'4401'};
  await component.load(component.data.value);
  assert.equal(component.data.rows[0].selected,'广东省');
  assert.equal(component.data.rows[1].selected,'广州市');
  component.choose({currentTarget:{dataset:{level:1}},detail:{value:'0'}});
  const value=events.find(event=>event.name==='change').detail.value;
  assert.equal(value.province,'广东省');
  assert.equal(value.city,'广州市');
});

test('late address options cannot overwrite a newer selection or a new session',async()=>{
  let resolve;const pending=new Promise(done=>{resolve=done;});
  const h=componentHarness(parent=>parent==='42'?pending:Promise.resolve(regions[parent]||[]));
  const old=h.component.load({province:'湖北省',regionCode:'42'});
  await new Promise(done=>setImmediate(done));
  await h.component.load({province:'广东省',regionCode:'44'});
  resolve(regions[42]);await old;
  assert.equal(h.component.data.rows[1].options[0].name,'广州市');
  let resolveRoot;const next=componentHarness(()=>new Promise(done=>{resolveRoot=done;}));
  const request=next.component.load({});next.changeSession();resolveRoot(regions['']);await request;
  assert.equal(next.component.data.rows[0].options.length,0);
});

test('missing village data allows explicit manual entry, while fetch errors remain retryable',async()=>{
  const h=componentHarness(async parent=>parent==='420115001'?[]:regions[parent]||[]);
  h.component.data.value={...address,village:'',regionCode:'420115001'};
  await h.component.load(h.component.data.value);assert.equal(h.component.data.manualVillage,true);
  h.component.manual({detail:{value:'新建村'}});assert.equal(h.events[0].detail.value.village,'新建村');
  const failure=componentHarness(async()=>{throw Error('网络异常');});
  await failure.component.load({});assert.equal(failure.component.data.error,'网络异常');
  assert.equal(failure.component.data.rows[0].loading,false);
});

test('address save resolves only complete matching codes and preserves manual villages and typed detail',async()=>{
  const {component}=componentHarness(async parent=>parent==='420115001'?[]:regions[parent]||[]);
  const manual={...address,town:'纸坊镇旧称',village:'手填村名',regionCode:'420115001'};
  await component.load(manual);
  assert.equal(component.data.manualVillage,true);
  assert.deepEqual({...component.valueForSave(manual)},{...manual,town:'纸坊街道'});
  const incomplete={...manual,regionCode:'420115'};
  assert.equal(component.valueForSave(incomplete),incomplete);
  const retired={...manual,regionCode:'420115001999'};
  assert.equal(component.valueForSave(retired),retired);
});

test('registration retries invalid region data and saves and rereads the same isolated customer via CRM HTTP',async t=>{
  const customerId='77';
  const village={code:'420115001001',name:'宁安社区居委会'};
  const catalog={...regions,420115001:[village]};
  const renamedVillage='宁安社区';
  let resumeVillageRead;
  const pendingVillageRead=new Promise(resolve=>{resumeVillageRead=resolve;});
  let pauseVillageRead=false;
  let rootReads=0, cityReads=0, villageReads=0, saved;
  const paths=[];
  const server=createServer(async (request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1');
    paths.push([request.method,url.pathname]);
    let body={code:0,msg:'',data:null};
    if(request.method==='GET'&&url.pathname==='/franchise/crm/regions'){
      const parent=url.searchParams.get('parentCode')||'';
      if(!parent&&++rootReads===1)body.data={list:[],total:0};
      else if(parent==='42'&&++cityReads===1)body.data=catalog['44'];
      else if(parent==='420115001'&&++villageReads===1)body.data=[null];
      else{
        if(parent==='420115001'&&pauseVillageRead)await pendingVillageRead;
        body.data=catalog[parent]||[];
      }
    }else if(request.method==='POST'&&url.pathname==='/franchise/leads'&&!saved){
      let requestBody='';
      for await(const chunk of request)requestBody+=chunk;
      saved={...JSON.parse(requestBody),id:customerId,revision:1};
      body.data={result:'CREATED',customerId};
    }else if(request.method==='GET'&&url.pathname==='/franchise/customers/'+customerId&&saved){
      body.data={customer:saved,follows:[],schemes:[]};
    }else if(request.method==='PUT'&&url.pathname==='/franchise/customers/'+customerId&&saved){
      let requestBody='';
      for await(const chunk of request)requestBody+=chunk;
      const data=JSON.parse(requestBody);
      if(data.regionCode!==village.code||data.village!==renamedVillage){
        body={code:400,msg:'地址层级不匹配，请重新选择',data:null};
      }else{
        saved={...saved,...data,revision:saved.revision+1};
        body.data={customer:saved,follows:[],schemes:[]};
      }
    }else{
      response.statusCode=404;
      body={code:404,msg:'未定义的隔离测试路径',data:null};
    }
    response.setHeader('Content-Type','application/json');
    response.end(JSON.stringify(body));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const previousWx=global.wx;
  t.after(()=>{global.wx=previousWx;});
  const navigations=[];
  const storage={'zs-api-base':base,'zs-api-token-v1':'isolated-test','zs-api-post-v1':'sales'};
  global.wx={
    getDeviceInfo:()=>({platform:'devtools'}),
    getStorageSync:key=>storage[key],
    navigateTo:({url})=>navigations.push(url),
    request(options){
      const url=new URL(options.url);
      assert.equal(url.origin,base);
      for(const [key,value] of Object.entries(options.method==='GET'?options.data||{}:{}))url.searchParams.set(key,value);
      fetch(url,{method:options.method,body:options.method==='GET'?undefined:JSON.stringify(options.data)})
        .then(async response=>options.success({statusCode:response.status,data:await response.json()}))
        .catch(error=>options.fail({errMsg:error.message}));
    }
  };
  const http=require('../miniprogram/api/http');
  const api=require('../miniprogram/api/franchise/crm');
  const {createDashboard}=require('../miniprogram/utils/dashboard');
  createDashboard(1).openAction({currentTarget:{dataset:{action:'customer'}}});
  assert.deepEqual(navigations,['/pages/workflow/index?view=customers&modal=register']);
  const entry=Object.fromEntries(new URL(navigations[0],base).searchParams);
  const {page}=pageHarness(http);
  page.__crmApi=api;
  page.onLoad(entry);
  assert.equal(sourcePicker(page).attrs.value,0);
  const pickSource=value=>{
    const picker=sourcePicker(page);
    page[picker.attrs.bindchange]({currentTarget:{dataset:{key:picker.attrs['data-key'],options:picker.attrs['data-options']}},detail:{value}});
  };
  pickSource('0');
  assert.equal(page.data.form.source,'视频号咨询');
  assert.match(textOf(sourcePicker(page)),/视频号咨询/);
  page.closeModal();
  page.onLoad(entry);
  assert.equal(page.data.form.source,'');
  pickSource('2');
  assert.equal(sourcePicker(page).attrs.value,2);
  assert.equal(page.data.form.source,'朋友介绍');
  assert.match(textOf(sourcePicker(page)),/朋友介绍/);
  const {component}=componentHarness(api.regions.children);
  let pending;
  const load=component.load.bind(component);
  component.load=value=>pending=load(value);
  component.triggerEvent=(name,detail)=>{page.customerAddressChanged({detail});component.data.value=page.data.form;};
  component.data.value=page.data.form;
  await component.load(component.data.value);
  assert.equal(component.data.error,'地址选项返回格式异常，请重试');
  assert.deepEqual(component.data.rows[0].options,[]);
  component.retry();await pending;
  assert.equal(rootReads,2,'Retry must fetch the invalid range again');
  assert.equal(component.data.error,'');
  const choose=async(level,value)=>{
    const controls=flatten(render(addressTemplate,component.data));
    const picker=controls.find(node=>node.tag==='picker'&&node.attrs['data-level']===level);
    assert.equal(picker.attrs.disabled,false);
    assert.equal(picker.attrs['range-key'],'name');
    assert.ok(picker.children.some(node=>node.attrs?.class?.split(' ').includes('address-row')));
    component[picker.attrs.bindchange]({currentTarget:{dataset:{level}},detail:{value}});
    await pending;
  };
  await choose(0,'1');
  assert.equal(component.data.rows[1].options[0].name,'广州市');
  await choose(0,'0');
  assert.equal(page.data.form.regionCode,'42');
  assert.equal(component.data.error,'地址选项返回格式异常，请重试');
  assert.deepEqual(component.data.rows[1].options,[]);
  component.retry();await pending;
  assert.equal(cityReads,2,'Retry must fetch the wrong-parent response again');
  assert.equal(component.data.error,'');
  assert.equal(component.data.rows[1].options[0].name,'武汉市');
  await choose(1,'0');await choose(2,'0');await choose(3,'0');
  assert.equal(component.data.error,'地址选项返回格式异常，请重试');
  assert.equal(component.data.manualVillage,false);
  assert.equal(page.data.form.regionCode,'420115001');
  component.retry();await pending;
  assert.equal(villageReads,2);
  assert.equal(component.data.error,'');
  await choose(4,'0');
  page.setData({'form.name':'隔离登记测试','form.phone':'13800000000','form.summary':'测试建房需求','form.addressDetail':address.addressDetail});
  await page.saveModal();
  assert.equal(page.destination.id,customerId);
  const detail=await api.customers.get(customerId);
  page.applyDetail(detail);
  page.openModal('edit');
  assert.equal(sourcePicker(page),undefined);
  assert.equal(page.data.form.source,'朋友介绍');
  assert.deepEqual(CRM.addressPayload(page.data.form),{...address,village:village.name});
  const reopened=componentHarness(api.regions.children).component;
  await reopened.load(page.data.form);
  assert.deepEqual(reopened.data.rows.map(row=>row.selected),[address.province,address.city,address.district,address.town,village.name]);
  assert.deepEqual(paths.filter(([method,route])=>method==='POST'||route.startsWith('/franchise/customers/')),[
    ['POST','/franchise/leads'],['GET','/franchise/customers/'+customerId]
  ]);
  t.diagnostic('回环服务同一脱敏客户 #77：来源「朋友介绍」，区域码 420115001001，登记后详情和编辑重读均通过。');

  catalog['420115001']=[{...village,name:renamedVillage}];
  const editAddress=componentHarness(api.regions.children).component;
  page.id=customerId;
  page.selectComponent=()=>editAddress;
  pauseVillageRead=true;
  const resolvedEditAddress=editAddress.load(page.data.form);
  page.setData({'form.name':'隔离登记测试（改名）','form.addressDetail':'加载期间编辑的详细地址'});
  try{
    await page.saveModal();
    assert.match(page.data.error,/建房地址正在核对/);
    assert.equal(paths.filter(([method])=>method==='PUT').length,0);
  }finally{
    resumeVillageRead();
    await resolvedEditAddress;
  }
  assert.equal(editAddress.data.rows[4].selected,renamedVillage);
  assert.equal(page.data.form.village,village.name,'Opening and resolving a form does not persist a rename');
  assert.equal(paths.filter(([method])=>method==='PUT').length,0);
  await page.saveModal();
  const updated=await api.customers.get(customerId);
  assert.equal(updated.customer.name,'隔离登记测试（改名）');
  assert.equal(updated.customer.source,'朋友介绍');
  assert.deepEqual(CRM.addressPayload(updated.customer),{...address,village:renamedVillage,addressDetail:'加载期间编辑的详细地址'});
  assert.equal(paths.filter(([method])=>method==='PUT').length,1);
  t.diagnostic('回环客户 #77：同码村更名，加载期间不写入，主动保存后姓名、现村名与加载期间编辑的详细地址均已读回。');
});

function followupHarness(customerView = {}) {
  const http={sessionGeneration:()=>1}, navigations=[], requests=[];
  // 约定两天后跟进：未逾期。
  const planned=CRM.toDate(Date.now()+2*86400000);
  const {page}=pageHarness(http, navigations);
  const customer={id:'42',name:'钱女士',revision:4,ownerUserId:'11',status:'FOLLOWING',
    workflow:{status:'ACTIVE',completedCount:2,totalSteps:8,progressPercent:25,currentStepCode:'HOUSE_SELECTION',currentStepName:'户型选择',nextStepCode:'SITE_VISIT',nextFollowOn:planned}};
  const stepNames={INVITATION:'邀约进店',INTRODUCTION:'店面讲解',HOUSE_SELECTION:'户型选择',SITE_VISIT:'带看工地',MEASUREMENT:'现场测量',QUOTATION:'别墅报价',CONTRACT:'合同签约',START:'开工大吉'};
  // 步骤名称来自服务端八步视图（Step.label），工作区不自己翻译步骤编码。
  const steps=Object.keys(stepNames).map((code,index)=>({code,name:stepNames[code],order:index+1,
    status:index<2?'COMPLETED':'TODO',revision:index<2?1:0,occurredOn:null,note:'',fields:{},attachments:[],completedAt:null,canWrite:false,canComplete:false,canReopen:false,completionErrors:[],source:'MANUAL'}));
  const entry={id:'9',stepCode:'INTRODUCTION',type:'CONSULT',occurredOn:null,note:'想了解两层的报价',createdAt:Date.now(),actorUserId:'11',actorName:'李业务',revision:5,fields:{},attachments:[]};
  const timeline=(pageNo,total)=>({list:pageNo===1?[entry,{...entry,id:'8',type:'COMPLETE',stepCode:'INTRODUCTION',note:'已到店'}]:[{...entry,id:'7',type:'LEGACY',stepCode:null}],total});
  page.id='42';page.__http=http;page.__pf=CRM;page.__post={postId:'sales',roleCode:'sales'};page.__postKey='sales';page.__pageSession=1;
  page.platformSession=()=>({postId:'sales',roleCode:'sales'});
  page.__crmApi={customers:{
    get:id=>{requests.push(['get',id]);return Promise.resolve({customer,follows:[],schemes:[]});},
    workflow:id=>{requests.push(['workflow',id]);return Promise.resolve({...customerView,workflowId:'5',customerId:'42',status:'ACTIVE',revision:3,completedCount:2,totalSteps:8,progressPercent:25,
      currentStepCode:'HOUSE_SELECTION',nextStepCode:'SITE_VISIT',canWrite:true,steps,events:[],hasMoreEvents:false,nextFollowOn:planned,canChangeStatus:customerView.canChangeStatus!==false});},
    timeline:(id,pageNo)=>{requests.push(['timeline',id,pageNo]);return Promise.resolve(timeline(pageNo,pageNo===1?3:0));}
  }};
  page.setData({platformMode:true,view:'customer',customer:{id:'42'},canFollow:true});
  return {page,navigations,requests,customer};
}

test('the workspace reads the eight-step view and the merged follow-up timeline, and never posts a follow-up',async()=>{
  const {page,requests}=followupHarness();
  assert.equal(CRM.followPayload,undefined,'the old follow payload builder is gone');
  page.loadPlatformDetail('customer');
  for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests.map(row=>row[0]),['get','workflow','timeline']);
  assert.equal(page.data.flow.status,'ACTIVE');
  assert.deepEqual(page.data.rail.filter(row=>row.active).map(row=>row.code),['HOUSE_SELECTION']);
  assert.equal(page.data.currentStepName,'户型选择');
  assert.equal(page.data.canChange,true);assert.equal(page.data.nextFollowLate,false);
  assert.equal(page.data.timelineTotal,3);assert.equal(page.data.timelineMore,true);
  assert.deepEqual(page.data.timeline.map(row=>row.title),['店面讲解 · 再次咨询','店面讲解 · 完成步骤']);
  page.moreTimeline();
  for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests.at(-1),['timeline','42',2]);
  assert.equal(page.data.timeline.length,3);assert.equal(page.data.timelineMore,false);assert.equal(page.data.timeline[2].title,'跟进记录');
});

test('an overdue appointment and a read-only boss are shown from the eight-step view',async()=>{
  const overdue=followupHarness();overdue.page.__crmApi.customers.workflow=()=>Promise.resolve({...overdue.page.data.flow,nextFollowOn:CRM.dateToArray(CRM.toDate(Date.now()-86400000))});
  overdue.page.loadPlatformDetail('customer');
  for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(overdue.page.data.nextFollowLate,true);assert.match(overdue.page.data.nextFollowText,/逾期 1 天/);
  const boss=followupHarness({canChangeStatus:false});
  boss.page.loadPlatformDetail('customer');
  for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(boss.page.data.canChange,false);
  boss.page.openStatus({currentTarget:{dataset:{kind:'lost'}}});
  assert.deepEqual(boss.navigations,[],'a read-only viewer cannot open the status sheet');
});

test('status actions and the retired follow entry open the eight-step page instead of a follow form',()=>{
  const {page,navigations}=followupHarness();
  page.setData({canChange:true});
  for(const kind of ['paused','lost','resume']) {
    page.openStatus({currentTarget:{dataset:{kind}}});
    assert.equal(navigations.at(-1),'/pages/customer-flow/index?customerId=42&status='+kind);
  }
  page.openCustomerFlow();assert.equal(navigations.at(-1),'/pages/customer-flow/index?customerId=42');
  // 旧版待办深链仍可能带 modal=follow：改为进入八步页，不再弹出“记录跟进”
  page.openModal('follow');
  assert.equal(navigations.at(-1),'/pages/customer-flow/index?customerId=42');
  assert.equal(page.data.modal,'');page.saveModal();
  assert.equal(page.data.error,'');
});

test('the workspace template exposes status actions, the timeline and no follow-up sheet',()=>{
  const template=fs.readFileSync(path.join(root,'miniprogram/pages/workflow/index.wxml'),'utf8');
  assert.doesNotMatch(template,/modal==='follow'|customer\.follows/);
  for(const kind of ['paused','lost','resume'])assert.match(template,new RegExp('data-kind="'+kind+'"[^>]*bindtap="openStatus"|bindtap="openStatus"[^>]*data-kind="'+kind+'"'));
  assert.match(template,/bindtap="moreTimeline"/);assert.match(template,/bindtap="openCustomerFlow"/);
});

function customerWriteHarness(action) {
  let generation=1, post={postId:'sales',roleCode:'sales'}, loads=0;
  const http={sessionGeneration:()=>generation,token:()=>post?'token':''};
  const {page}=pageHarness(http);
  const calls=[], effects=new Map(), reads=[];
  const customer={id:'77',name:'陈客户',revision:4,ownerUserId:'11'};
  const detail={customer:{...customer,name:'已修改',revision:5},follows:[],schemes:[]};
  function delayed(calls,extra) {
    let resolve,reject;
    const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
    calls.push({...extra,resolve,reject});
    return promise;
  }
  function send(id,payload,key) {
    return delayed(calls,{id,payload,key,commit() {
      if(effects.has(key)) assert.deepEqual(effects.get(key),{id,payload});
      effects.set(key,{id,payload});
    },ack(receipt) {
      this.commit();
      this.resolve(receipt|| (action==='capture'?{result:'CREATED',customerId:'99'}:detail));
    }});
  }
  page.id=action==='capture'?'':'77';
  page.__pageSession=generation;
  page.__http=http;
  page.platformSession=()=>post;
  page.loadPlatformDetail=page.loadPlatformList=()=>{loads++;};
  page.__crmApi={leads:{capture:(payload,key)=>send('',payload,key)},customers:{update:send,transfer:send,get:id=>delayed(reads,{id})}};
  page.setData({customer,platformMode:true,view:{capture:'customers',update:'customer',transfer:'transfer'}[action]});
  if(action==='capture'){
    page.openModal('register');
    page.setData({form:{name:'陈客户',phone:'13800000000',summary:'两层自建房',source:'到店咨询',...address}});
  }else if(action==='update'){
    page.openModal('edit');
    page.setData({'form.name':'已修改'});
  }else{
    page.__transferCandidates=[{label:'同名 · 一组',userId:'101'},{label:'同名 · 二组',userId:'102'}];
    page.setData({form:{transferReason:'调整分工'}});
    page.pickTransferOwner({detail:{value:'1'}});
  }
  return {page,calls,reads,effects,loads:()=>loads,send:()=>action==='transfer'?page.submit():page.saveModal(),
    switchTo(next){generation++;post=next;}};
}

test('transfer submits the selected user ID when names and departments are identical',async()=>{
  const h=customerWriteHarness('transfer'),{page,calls}=h;
  page.__transferCandidates=[{label:'张三 · 一组',userId:'101'},{label:'张三 · 一组',userId:'202'}];
  page.pickTransferOwner({detail:{value:'1'}});
  const saving=h.send();
  assert.equal(calls[0].payload.targetUserId,'202');
  page.pickTransferOwner({detail:{value:'0'}});
  assert.equal(page.data.form.newOwnerUserId,'202','an in-flight write keeps its original recipient');
  calls[0].ack();await saving;
});

test('refreshed transfer candidates keep the selected identity through reorder and clear revoked targets',async()=>{
  const employee=id=>({userId:id,name:'张三',teamName:'一组',roleCode:'sales',active:true,mobile:'13800000'+id});
  let rows=[employee('101'),employee('202')];
  const {page}=pageHarness({},[],async()=>rows);
  page.__post={orgId:'1',roleCode:'sales-lead'};page.__pf=CRM;
  page.id='88';
  page.__http.get=async(url,o)=>{
    assert.equal(url,'/franchise/customers/transfer-options');
    assert.equal(o.customerId,'88');
    return [...rows.map(({mobile,...row})=>({...row,tail:mobile.slice(-4),currentOwner:false})),
      {currentOwner:true,userId:'900',name:'当前负责人',active:true,roleCode:'sales'}];
  };
  await page.loadTransferTargets(1);
  assert.deepEqual(copy(page.data.ownerOptions),['张三 · 一组 · 手机尾号 0101','张三 · 一组 · 手机尾号 0202']);
  assert(!JSON.stringify(page.data).includes(employee('202').mobile));
  page.pickTransferOwner({detail:{value:'1'}});
  assert.match(page.data.form.newOwner,/0202$/);
  rows=[employee('202'),employee('101')];
  await page.loadTransferTargets(1);
  assert.equal(page.data.form.newOwnerUserId,'202');
  assert.equal(page.data.form.newOwnerIndex,0);
  rows=[employee('101'),{...employee('202'),active:false}];
  await page.loadTransferTargets(1);
  assert.equal(page.data.form.newOwnerUserId,'');
  assert.equal(page.data.form.newOwner,'');
  page.platformSubmitTransfer();assert.match(page.data.error,/请选择接手人/);
});

test('indistinguishable names with missing or matching phone hints cannot be submitted',async()=>{
  const employee=(id,mobile,name='张三')=>({userId:id,name,teamName:'一组',roleCode:'sales',active:true,mobile});
  const rows=[employee('101','13812341234'),employee('202','13945671234'),employee('303',''),employee('404','13800000404','李四')];
  const {page}=pageHarness({},[],async()=>rows);
  page.__post={orgId:'1',roleCode:'sales-lead'};page.__pf=CRM;
  page.id='88';
  page.__http.get=async(url,o)=>{
    assert.equal(url,'/franchise/customers/transfer-options');
    assert.equal(o.customerId,'88');
    return [...rows.map(({mobile,...row})=>({...row,tail:mobile.slice(-4),currentOwner:false})),
      {currentOwner:true,userId:'900',name:'当前负责人',active:true,roleCode:'sales'}];
  };
  await page.loadTransferTargets(1);
  assert.deepEqual(copy(page.data.ownerOptions), [
    '张三 · 一组 · 手机尾号 1234 · 需核对身份',
    '张三 · 一组 · 手机尾号 1234 · 需核对身份',
    '张三 · 一组 · 需核对身份','李四 · 一组'
  ]);
  for(const value of ['0','1','2']){
    page.pickTransferOwner({detail:{value}});
    assert.equal(page.data.form.newOwnerUserId,'');
    assert.match(page.data.error,/请核对员工资料/);
  }
  page.platformSubmitTransfer();
  assert.match(page.data.error,/请选择接手人/);
  page.pickTransferOwner({detail:{value:'3'}});
  assert.equal(page.data.form.newOwnerUserId,'404');
});

test('transfer cannot use a display label or an invalid picker index as an identity',()=>{
  const {page}=customerWriteHarness('transfer');
  page.setData({form:{newOwner:'同名 · 二组',transferReason:'调整分工'}});
  page.platformSubmitTransfer();assert.match(page.data.error,/请选择接手人/);
  for(const value of ['-1','999','1.5','NaN']){
    page.pickTransferOwner({detail:{value}});
    assert.equal(page.data.form.newOwnerUserId,'');
  }
  page.data.sourceOptions=['朋友介绍','到店咨询'];
  page.pick({currentTarget:{dataset:{key:'source',options:'sourceOptions'}},detail:{value:'1'}});
  assert.equal(page.data.form.source,'到店咨询','unrelated pickers retain their original behavior');
});

for(const action of ['capture','update','transfer']){
  for(const commitBeforeTimeout of [false,true]){
    test(action+' retries once after resume when the first request '+(commitBeforeTimeout?'committed':'did not commit'),async()=>{
      const h=customerWriteHarness(action),{page,calls,effects}=h;
      const original=copy(page.data.form);
      const saving=h.send();
      page.onHide();
      if(commitBeforeTimeout)calls[0].commit();
      if(!commitBeforeTimeout)page.onShow();
      h.send();
      assert.equal(calls.length,1);
      calls[0].reject({code:commitBeforeTimeout?504:-1});
      await saving;
      if(commitBeforeTimeout)page.onShow();
      assert.equal(h.loads(),0);
      assert.equal(page.data.busy,false);
      assert.equal(page.data.customerRetry,'confirm');
      page.input({currentTarget:{dataset:{key:'name'}},detail:{value:'迟到的输入事件'}});
      assert.deepEqual(page.data.form,original);
      assert.equal(effects.size,commitBeforeTimeout?1:0);
      const retry=h.send();
      assert.equal(calls.length,2);
      assert.equal(calls[1].key,calls[0].key);
      assert.deepEqual(calls[1].payload,calls[0].payload);
      if(action!=='capture')assert.equal(calls[1].payload.revision,4);
      if(action==='transfer')assert.equal(calls[1].payload.targetUserId,'102');
      calls[1].ack();
      await retry;
      assert.equal(effects.size,1);
      assert.equal(page.data.busy,false);
      assert.equal(page.data.modal,'');
      if(action==='update')assert.equal(page.data.customer.name,'已修改');
      else assert.equal(page.destination.view,action==='capture'?'flow':'customer');
    });
  }
  for(const replyWhileHidden of [true,false]){
    test(action+' presents success once when the reply arrives '+(replyWhileHidden?'while hidden':'after resume'),async()=>{
      const h=customerWriteHarness(action),{page,calls}=h;
      const results=[];
      page.openView=(...args)=>results.push(args);
      const apply=page.applyDetail;
      page.applyDetail=function(d){results.push(d);return apply.call(this,d);};
      const saving=h.send();page.onHide();
      if(!replyWhileHidden)page.onShow();
      assert.equal(h.loads(),0);
      calls[0].ack();await saving;
      if(replyWhileHidden){ assert.equal(results.length,0);page.onShow(); }
      page.onShow();assert.equal(results.length,1);assert.equal(page.data.busy,false);assert.equal(calls.length,1);
    });
  }
  for(const accountOnly of [false,true]){
    test(action+' drops the draft and late response on '+(accountOnly?'account':'post')+' switch',async()=>{
      const h=customerWriteHarness(action),{page,calls}=h;
      const saving=h.send();page.onHide();
      h.switchTo({postId:accountOnly?'sales':'new-post',roleCode:'sales'});
      page.onShow();
      assert.equal(page.data.busy,false);assert.equal(page.data.modal,'');assert.deepEqual(page.data.form,{});
      page.setData({form:{name:'新会话草稿'}});
      if(accountOnly)calls[0].ack();else calls[0].reject({code:401});
      await saving;
      assert.equal(page.destination,undefined);assert.equal(page.data.error,'');
      assert.equal(page.data.form.name,'新会话草稿');assert.equal(page.data.customer,null);
    });
  }
}

test('a saved linked registration retries only the detail read and navigates after returning',async()=>{
  const h=customerWriteHarness('capture'),{page,calls,reads}=h;
  const first=h.send();
  calls[0].ack({result:'LINKED',customerId:'99'});
  await new Promise(done=>setImmediate(done));
  page.onHide();page.onShow();
  reads[0].reject({code:-1});await first;
  assert.equal(page.data.customerRetry,'view');
  const retry=h.send();page.onHide();
  reads[1].resolve({});await retry;
  assert.equal(page.destination,undefined);
  page.onShow();assert.deepEqual(page.destination,{view:'flow',id:'99'});
  assert.equal(calls.length,1);assert.equal(reads.length,2);
});

test('confirmed registration with pending association or restricted detail closes the write form',async()=>{
  for(const result of ['LINK_REQUIRED','LINKED']){
    const h=customerWriteHarness('capture'),{page,calls,reads}=h;
    const first=h.send();
    calls[0].ack({result,customerId:'99'});await new Promise(done=>setImmediate(done));
    if(result==='LINKED')reads[0].reject({code:403});
    await first;
    assert.equal(page.data.modal,'');assert.match(page.data.error,/已登记/);assert.equal(page.data.busy,false);
    h.send();assert.equal(calls.length,1);
  }
});

for(const action of ['update','transfer']){
  test(action+' reloads an actual version conflict and waits for an explicit new submission',async()=>{
    const h=customerWriteHarness(action),{page,calls}=h;
    const original=copy(page.data.form);
    const first=h.send();calls[0].reject({code:1099000001});await first;
    assert.match(page.data.error,/刷新/);assert.equal(h.loads(),1);assert.equal(calls.length,1);
    assert.equal(page.data.busy,false);assert.deepEqual(page.data.form,original);
    page.setData({'customer.revision':7});
    const next=h.send();
    assert.equal(calls[1].payload.revision,7);assert.notEqual(calls[1].key,calls[0].key);
    calls[1].ack();await next;
  });
}

test('customer reminders open the matching customer follow-up tab on a cold entry',()=>{
  const id='90071992547409971', post={postId:'sales',roleCode:'sales'};
  const http={sessionGeneration:()=>1};
  for(const [options,expected] of [
    [{view:'customer',id,tab:'1'},1],[{view:'customer',id},0],
    [{view:'customer',id,tab:'2'},0],[{view:'customers',tab:'1'},0]
  ]){
    const {page}=pageHarness(http);
    page.platformLoad(options,post);
    assert.equal(page.data.activeCustomerTab,expected);
    if(options.id)assert.equal(page.id,id);
  }
});


test('最后一个待办和八步完成来自服务端，不把 nextStepCode 为空当作完成',()=>{
  const {page}=followupHarness();
  page.applyFlow({status:'ACTIVE',completedCount:7,currentStepCode:'START',nextStepCode:null,steps:[]});
  assert.equal(page.data.currentStepName,'开工大吉');
  page.applyFlow({status:'COMPLETED',completedCount:8,currentStepCode:null,nextStepCode:null,steps:[]});
  assert.equal(page.data.currentStepName,'业务八步完成');
});
