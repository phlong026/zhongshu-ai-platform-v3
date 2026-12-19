// Exercise the current projection, component and routing rather than the retired demo workbench.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const todos=require('../miniprogram/utils/platform-todos'),hub=require('../miniprogram/pages/build/project-home');
function component(defs,source,extra={}){vm.runInNewContext(fs.readFileSync(source,'utf8'),{require:()=>({}),Component:v=>Object.assign(defs,v),...extra});return defs.methods;}
test('催收、原单待核和不可办理分开；可看待核不增加待办数，点击不会触发现金登记',()=>{
 const ctx={postKey:'staff:11',sessionGen:2,loadGen:1},path='/pages/build/record/index?id=11&view=collection&stage=TOPPING&installmentId=51';
 const items=[
  {key:'eng-collect:11:TOPPING',title:'封顶到期待催收',actionable:true,appPath:path,amountCents:500000},
  {key:'eng-collect:11:START',title:'原到账待核',actionable:false,appPath:path+'&todoReadOnly=1'},
  {key:'someone:wait:51',title:'由他人办理',actionable:false,appPath:'/pages/home/index'}];
 const {state}=todos.applyResponse(todos.initialState(),{items,failedDomains:[],actionableCount:1},ctx,ctx);
 assert.equal(state.count,1);assert.equal(state.warning,'');assert.deepEqual(state.rows.map(r=>r.clickable),[true,true,false]);
 const links=[],routes={open:x=>links.push(x)},module={exports:{}};
 vm.runInNewContext(fs.readFileSync('miniprogram/utils/platform-todos-page.js','utf8'),{module,require:id=>id.endsWith('/platform-nav')?routes:id.endsWith('/page-navigation')?routes:{}});
 const methods=component({},'miniprogram/components/todo-preview/index.js');
 for(let i=0;i<items.length;i++)methods.activate.call({__renderRows:state.rows,triggerEvent:(name,detail)=>module.exports.open({}, {detail})},{currentTarget:{dataset:{index:i}}});
 assert.deepEqual(links,[path,path+'&todoReadOnly=1']);
});
test('精确原单必须是同一合同、计划版本和期次；等待财务只能看原单',()=>{
 const opts={stage:'TOPPING',installmentId:'51',contractId:'71',installmentVersion:'2',metricOriginal:'1'};
 const bundle={detail:{saleContractId:'71'},collections:{stages:[{stage:'TOPPING',stageId:'51',planVersion:2,expectedCents:500000,confirmedCents:0,remainingCents:500000}]}};
 assert.equal(hub.item(opts,'collection',bundle).readOnly,false);
 assert.equal(hub.item({...opts,todoReadOnly:'1'},'collection',bundle).readOnly,true);
 for(const changed of [{installmentId:'52'},{installmentVersion:'1'},{contractId:'72'}])assert.throws(()=>hub.item({...opts,...changed},'collection',bundle));
});
