// Production registration route, customer list and server-side search (no demo seed).
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const file=path.resolve('miniprogram/pages/workflow/index.js'),real=require('node:module').createRequire(file);
function fixture(){
 let store='A',generation=1,page,previous;const routes=[],requests=[];
 const post=()=>({tenantId:'1',orgId:store,orgType:'store',roleCode:'sales',postId:store,userId:'1'});
 const http={token:()=>true,sessionGeneration:()=>generation},nav={open:url=>routes.push(url),scope:()=>store+'/'+generation};
 const wx={navigateBack:({delta})=>routes.push('back:'+delta),navigateTo:({url})=>routes.push(url)};
 const crm={customers:{page:async(no,size,keyword)=>{
    requests.push([store,no,size,keyword]);const matching=rows.filter(x=>x.store===store&&(!keyword||x.name.includes(keyword)||x.phone.includes(keyword)));
    return {list:matching.slice((no-1)*size,no*size),total:matching.length};
 }}},rows=[];
 function resolve(id){if(id.endsWith('/api/http'))return http;if(id.endsWith('/api/auth'))return {currentApiPost:post};
    if(id.endsWith('/page-navigation'))return nav;if(id.endsWith('/franchise/crm'))return crm;return real(id);}
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{require:resolve,Page:d=>page=d,wx,getCurrentPages:()=>previous?[previous,page]:[page]});
 page.data=structuredClone(page.data);page.setData=d=>Object.assign(page.data,d);
 const src=path.resolve('miniprogram/utils/sales-customers-page.js'),mod={exports:{}},canonicalRequire=require('node:module').createRequire(src);
 vm.runInNewContext(fs.readFileSync(src,'utf8'),{module:mod,require:id=>id.startsWith('../api/')?resolve(id):canonicalRequire(id),wx,Promise,setTimeout,clearTimeout});
 const list=mod.exports();list.setData=d=>Object.assign(list.data,d);
 return {rows,page,list,routes,requests,change(){store='B';generation++;},showList(){previous=Object.assign(list,{route:'pages/management/index',__nativeScope:nav.scope()});return list.onShow();}};
}
test('登记打开只加载表单，取消返回同一客户原生 Tab 并保留原筛选；换店不得返回旧页',async()=>{
 const f=fixture();await f.showList();f.list.data.keyword='李';f.list.data.tab='visited';f.list.data.intent='documents';
 f.list.register();assert.deepEqual(f.routes,['/pages/workflow/index?view=customers&modal=register']);
 f.page.onLoad({view:'customers',modal:'register'});f.page.onShow();assert.equal(f.page.data.modal,'register');
 const before=f.requests.length;f.page.closeModal();assert.equal(f.routes.at(-1),'back:1');
 assert.equal(before,1);assert.deepEqual([f.list.data.keyword,f.list.data.tab,f.list.data.intent],['李','visited','documents']);
 f.page.onLoad({view:'customers',modal:'register'});f.change();f.page.onShow();assert.equal(f.page.data.modal,'');
 f.page.go({currentTarget:{dataset:{view:'customers'}}});assert.equal(f.routes.at(-1),'/pages/customers/index');
});
test('登记冷启动关闭、旧客户列表深链均去正式名单，不读本地截断名单',()=>{
 for(const modal of [undefined,'register']){const f=fixture();f.page.onLoad({view:'customers',modal});f.page.onShow();
  if(modal)f.page.closeModal();assert.deepEqual(f.routes,['/pages/customers/index']);assert.deepEqual(f.requests,[]);}
});
for(const count of [0,50,51,101])test('客户列表 '+count+' 人，两店服务端按姓名或手机号检索并跳精确原单',async()=>{
 const f=fixture();for(const store of ['A','B'])for(let n=1;n<=count;n++)f.rows.push({store,id:String((store==='A'?0:1000)+n),name:store+'客户'+n,phone:'139'+String(n).padStart(8,'0'),workflow:{currentStepCode:'LEAD',completedCount:0},status:'FOLLOWING'});
 for(const store of ['A','B']){if(store==='B')f.change();await f.showList();
   assert.equal(f.list.data.keyword,'');assert.equal(f.list.data.customers.length,Math.min(50,count));
   if(count>50){await f.list.loadPlatformList(true);assert.equal(f.list.data.customers.length,Math.min(100,count));}
   for(const term of [store+'客户'+count,'139'+String(count).padStart(8,'0')]){
    f.list.search({detail:{value:term}});f.list.cancelSearch();await f.list.loadPlatformList();
    assert.equal(f.requests.at(-1)[3],term);const hits=f.list.data.visibleCustomers;
    assert.equal(hits.length,count?1:0);if(!count)continue;
    const id=String((store==='A'?0:1000)+count);assert.equal(String(hits[0].id),id);
    f.list.open({currentTarget:{dataset:{id}}});assert.equal(f.routes.at(-1),'/pages/workflow/index?view=customer&id='+id);
   }
 }
});
