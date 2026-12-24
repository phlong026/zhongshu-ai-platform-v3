const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const { createRequire }=require('node:module');
const { render }=require('./role-page-runtime.cjs');
const root=path.join(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function picker(source,needle) {
  const at=source.indexOf(needle);
  if(at<0)return undefined;
  const start=source.lastIndexOf('<picker',at),end=source.indexOf('>',at);
  return start>=0&&end>at?source.slice(start,end+1):undefined;
}

test('成员交接来源 picker 直接映射真实成员，并覆盖加载、空名单和历史来源',()=>{
  const wxml=read('miniprogram/pages/account/index.wxml');
  const js=read('miniprogram/pages/account/index.js');
  const tag=picker(wxml,'bindchange="pickHandoverLeaver"');
  assert.ok(tag);
  assert.match(tag,/range="\{\{apiLeavers\}\}"/);
  assert.match(tag,/value="\{\{handoverLeaverIndex\}\}"/);
  assert.match(tag,/disabled="\{\{apiMembersBusy\|\|!apiLeavers\.length\}\}"/);
  assert.match(wxml,/handoverSource\?handoverSource\.name:apiMembersBusy\?'正在读取成员…':apiLeavers\.length\?'请选择':'暂无可选成员'/);
  assert.doesNotMatch(wxml,/wx:if="\{\{apiLeavers\.length\|\|handoverSource\}\}" class="card"/);
  assert.match(js,/apiLeavers:\[\],handoverLeaverIndex:0/);
  assert.doesNotMatch(js,/handoverLeaverChoices/);
  assert.match(js,/const handoverLeaverIndex=Math\.max\(0,leavers\.findIndex\([^\n]+source\.userId\)\)\);/);
  assert.match(js,/apiLeavers\[Number\(e\.detail\.value\)\]/);
});

test('已下线的取消核实、admin 聚合表单和职责分工不伪造成可保存 picker',()=>{
  const account=read('miniprogram/pages/account/index.js');
  const admin=read('miniprogram/pages/admin/index.js');
  const owner=read('miniprogram/pages/admin/owner-page.js');
  assert.match(account,/order:'services'.*cancel:'services'/s);
  assert.match(admin,/旧聚合页已下线/);
  assert.doesNotMatch(admin,/\bpick\s*\(/);
  assert.match(owner,/assignmentChange\(\)[\s\S]*职责分工暂未接入平台，请到「成员与权限」办理岗位指派/);
});

test('兼容需求表单的两个照片按钮在取消及失败时保留草稿，重选后可保存并读回',async()=>{
  const store=new Map(),notices=[],navigations=[];
  let chooser;
  const wx={
    chooseMedia:options=>chooser=options,
    saveFile:options=>options.success({savedFilePath:'/saved'+options.tempFilePath}),
    getStorageSync:key=>store.get(key),
    setStorageSync:(key,value)=>store.set(key,structuredClone(value)),
    showToast:options=>notices.push(options.title),
    redirectTo:options=>navigations.push(options.url)
  };
  const http={sessionGuard:()=>()=>true,token:()=>''};
  function load(file,modules,globals={}){
    const absolute=path.join(root,file),real=createRequire(absolute),module={exports:{}};
    vm.runInNewContext(read(file),{module,wx,require:name=>modules[name]||real(name),...globals},{filename:absolute});
    return module.exports;
  }
  const account=load('miniprogram/utils/account.js',{'../api/http':http,'./access':{
    context:s=>({active:s.session.loggedIn,role:s.session.role}),rawBook:()=>null
  }});
  const state=account.load();
  state.session={...state.session,loggedIn:true,companyId:'synthetic-store',userId:'synthetic-agent',role:'sales'};
  state.companies=[{id:state.session.companyId,store:'隔离门店'}];
  account.save(state);
  let definition;
  load('miniprogram/pages/account/index.js',{'../../api/http':http,'../../utils/account':account,
    '../../utils/view-container':load('miniprogram/utils/view-container.js',{})},{
    Page:value=>definition=value,getApp:()=>({globalData:{windowInfo:{statusBarHeight:20}}})
  });
  const page={...definition,data:structuredClone(definition.data),refresh(){},setData(patch){
    for(const [key,value] of Object.entries(patch)){
      const [parent,child]=key.split('.');
      if(child)this.data[parent][child]=value;
      else this.data[parent]=value;
    }
  }};
  page.onLoad({view:'request'});
  assert.equal(page.data.view,'services','正式路径保持现行展示页口径');
  page.setData({view:'request',service:account.services[0],company:state.companies[0],form:{
    service:'store',address:'隔离地址',contact:'隔离经办',phone:'10000000000',photos:[],sizePhotos:[]
  }});
  const flat=nodes=>nodes.flatMap(node=>[node,...flat(node.children||[])]);
  const control=(binding,key)=>flat(render(path.join(root,'miniprogram/pages/account/index.wxml'),page.data))
    .find(node=>node.attrs?.bindtap===binding&&(!key||node.attrs['data-key']===key));
  for(const key of ['photos','sizePhotos']){
    const pick=()=>{
      const button=control('photo',key);
      assert.ok(button);
      page[button.attrs.bindtap]({currentTarget:{dataset:{key:button.attrs['data-key']}}});
      assert.deepEqual(Array.from(chooser.mediaType),['image']);
      return chooser;
    };
    await pick().success({tempFiles:[{tempFilePath:'/first-'+key+'.png'}]});
    const prior=JSON.stringify(page.data.form[key]);
    const before=notices.length;
    pick().fail({errMsg:'chooseMedia:fail cancel'});
    assert.equal(notices.length,before);
    pick().fail({errMsg:'chooseMedia:fail auth deny'});
    assert.match(notices.at(-1),/检查相册或相机权限/);
    assert.equal(JSON.stringify(page.data.form[key]),prior);
    await pick().success({tempFiles:[{tempFilePath:'/second-'+key+'.png'}]});
    assert.equal(page.data.error,'');
    assert.equal(account.load().drafts[account.draftKey(state,'store')][key].length,2);
  }
  const submit=control('submitRequest');
  assert.ok(submit);
  page[submit.attrs.bindtap]();
  const order=account.load().orders[0];
  assert.equal(order.request.photos[1],'/saved/second-photos.png');
  assert.equal(order.request.sizePhotos[1],'/saved/second-sizePhotos.png');
  assert.ok(navigations.at(-1).endsWith(encodeURIComponent(order.id)));
});

test('绩效任务的真实 picker 全部绑定当前值',()=>{
  const index=read('miniprogram/pages/admin/tasks/index.wxml'),cycle=read('miniprogram/pages/admin/tasks/cycle.wxml');
  const tags=[picker(index,'bindchange="month"'),picker(index,'bindchange="selectAssignee"'),picker(index,'bindchange="field"'),
    picker(index,'name="assigneeIndex"'),picker(cycle,'bindchange="month"'),picker(cycle,'bindchange="selectVersion"')];
  tags.forEach(tag=>{assert.ok(tag);assert.match(tag,/\bvalue="\{\{[^}]+\}\}"/,tag);});
});

test('绩效任务按钮是带编号的动作菜单，选择结果落入表单而非伪造 picker value',()=>{
  const wxml=read('miniprogram/pages/admin/tasks/index.wxml'),js=read('miniprogram/pages/admin/tasks/index.js');
  assert.match(wxml,/wx:for="\{\{taskOptions\}\}"[^>]+data-id="\{\{item\.id\}\}"[^>]+bindtap="selectTaskOption"/);
  assert.match(wxml,/form\.type!==\s*'manual'[\s\S]*types\[typeIndex\]\.label/);
  assert.match(js,/selectTaskOption\(event\)[\s\S]*'form\.type': option\.type, 'form\.title': option\.label/);
});

test('普通与直连工程移交都按接收人编号恢复 value，无效历史人员保持空状态',()=>{
  const normalWxml=read('miniprogram/pages/external-handover/index.wxml');
  const normalJs=read('miniprogram/pages/external-handover/index.js');
  const directWxml=read('miniprogram/pages/external-handover/direct.wxml');
  const directJs=read('miniprogram/pages/external-handover/direct.js');
  assert.match(picker(normalWxml,'bindchange="pickReceiver"'),/value="\{\{receiverIndex\+1\}\}"/);
  assert.match(normalJs,/receivers\.findIndex\(person => person\.userId === form\.managerUserId\)/);
  assert.match(normalJs,/if \(receiverIndex < 0\) form\.managerUserId = ''/);
  assert.match(picker(directWxml,'bindchange="directPickReceiver"'),/value="\{\{directReceiverIndex\+1\}\}"/);
  assert.match(directJs,/receivers\.findIndex\(person=>person\.userId===selected\)/);
  assert.match(directJs,/directReceiverOptions:\['请选择',\.\.\.receivers\.map/);
});
