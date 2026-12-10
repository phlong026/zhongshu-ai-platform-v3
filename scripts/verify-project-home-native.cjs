// Run against a dedicated, signed-out WeChat DevTools simulator.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {setTimeout: sleep} = require('node:timers/promises');
const automator = require('miniprogram-automator');
const id = '9007199254740993';
const post = {userId:'17', postId:'101', orgId:'8', tenantId:'1', roleCode:'engineer', orgType:'store',
  permissions:['franchise:engineering:query','franchise:engineering:write']};
const project = {id, name:'刘某某 · 鄂州乡墅', city:'鄂州市', floors:2, area:256, managerUserId:'17', managerName:'李飞龙',
  documents:[{name:'现场交底说明',fileRef:{text:'本工程原交底记录'}}],
  status:'IN_PROGRESS', preparedAt:'2026-12-08', actualStartAt:'2026-12-09',
  nodes:[{id:'801',name:'实际开工',status:'DONE',milestone:'START'},
    {id:'802',name:'开工准备',status:'IN_PROGRESS',deviationDays:1},
    ...['基础施工','主体一层','主体二层','屋面施工','门窗安装','给排水','电气预埋','室内抹灰','外立面','防水验收','自检整改','竣工验收']
      .map((name,index)=>({id:String(803+index), name,status:'PENDING'}))]};
const prefix = '/franchise/engineering/';
const routes = {
  [prefix+'projects']:[project], [prefix+'projects/contract-filing']:true, [prefix+id]:project,
  [prefix+id+'/materials/summary']:{projectId:id,plans:[{materialPlanId:60,arrival:'已取消',
    lines:[{materialId:61,supplyId:62,nodeId:'802',name:'已取消的瓦片',quantity:2,received:0,remaining:0,cancelled:true,termsLocked:false}]}]}, [prefix+id+'/collections']:{stages:[],records:[]},
  [prefix+id+'/settle-summary']:{}, [prefix+id+'/followups']:[], [prefix+id+'/progress/handlers']:[],
  [prefix+id+'/payment-plan']:{paymentPlan:null,needsRefresh:false,contractChanged:false},
  ['/franchise/finance/projects/'+id+'/ledger/manager']:{projectName:project.name, sections:[],
    summary:{receivedCents:12345,receivableCents:67890},entries:{list:[],total:0}}
};
async function main() {
  const out = path.resolve(process.argv[2] || '/tmp/engineering-project-home-native');
  const touched = [];
  const server = http.createServer((req,res)=>{
    const route = new URL(req.url,'http://localhost').pathname;
    const ok = req.method==='GET' && String(req.headers['x-post-id'])===post.postId && Object.hasOwn(routes, route);
    touched.push({method:req.method,route,ok});
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(ok ? {code:0,data:routes[route]} : {code:403,msg:'当前工程不可查阅'}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let app, installed=false, phase='连接开发者工具';
  const keys=['zs-api-base','zs-api-post-v1','zs-api-token-v1','zs-api-posts-v1'];
  try {
    await fs.mkdir(out,{recursive:true});
    app=await automator.connect({wsEndpoint:process.env.PROJECT_HOME_WS || 'ws://127.0.0.1:9961'});
    const origin='http://127.0.0.1:'+server.address().port;
    assert.equal(await app.evaluate(keys=>keys.some(key=>wx.getStorageInfoSync().keys.includes(key)),keys),false,'请使用没有登录数据的隔离模拟器');
    installed=true;
    await app.evaluate(({origin,post})=>{
      wx.setStorageSync('zs-api-base',origin); wx.setStorageSync('zs-api-token-v1','local-hub-fixture');
      wx.setStorageSync('zs-api-post-v1',post.postId); wx.setStorageSync('zs-api-posts-v1',[post]);
    },{origin,post});
    async function wait(selector,view) {
      for(let end=Date.now()+15000;Date.now()<end;){
        try {
          const page=await app.currentPage(), el=await page.$(selector);
          if(el&&(!view||await page.data('view')===view))return el;
          const error=await page.data('error');if(error)throw Error(error);
        }catch(error){if(!error.message.includes('not on top of page stack'))throw error;}
        await sleep(150);
      }
      const state=await (await app.currentPage()).data();
      throw Error('未出现 '+selector+' '+JSON.stringify({view:state.view,project:state.p?.id,node:state.node?.id,error:state.error,actions:state.actions}));
    }
    await app.reLaunch('/pages/build/projects/index');
    await (await wait('.eng-project-open')).tap();
    phase='打开项目主页';
    await wait('.hub-action');
    const home=await app.currentPage();
    assert.equal(home.path,'pages/build/record/index');
    const state=await home.data();
    assert.equal(state.p.id,id);assert.equal(state.hub.action.title,'记现场');
    const entries=await home.$$('.hub-entry');
    assert.deepEqual(await Promise.all(entries.map(entry=>entry.text())),['项目资料','项目材料','项目账本','交付与结算']);
    assert.equal(await (await home.$('.hub-progress-count')).text(),'已完成 1 / 14 个节点');
    const info=await app.systemInfo();
    assert(info.windowWidth<=375,'请选择宽度不超过 375 的窄屏设备');
    const bounds=await app.evaluate(()=>new Promise(resolve=>{
      const q=wx.createSelectorQuery();
      q.selectAll('.hub-entry').boundingClientRect();
      q.select('#project-bar >>> .tabbar').boundingClientRect();
      q.selectViewport().scrollOffset();
      q.exec(resolve);
    }));
    assert.equal(bounds[0].length,4);assert.equal(bounds[2].scrollTop,0);
    assert(bounds[1]?.height>0,'工程底栏应可见');
    const barTop=bounds[1].top;
    for(const rect of bounds[0])assert(rect.top>=0&&rect.bottom<=barTop&&rect.right<=info.windowWidth&&rect.left>=0);
    const [documentsTile,materialsTile,ledgerTile,closureTile]=bounds[0];
    assert.equal(documentsTile.top,materialsTile.top);
    assert.equal(ledgerTile.top,closureTile.top);
    assert(ledgerTile.top>=documentsTile.bottom);
    assert.equal(documentsTile.left,ledgerTile.left);
    assert.equal(materialsTile.left,closureTile.left);
    assert(materialsTile.left>=documentsTile.right);
    await app.screenshot({path:path.join(out,'project-home.png')});
    phase='打开原节点现场表单';
    await (await wait('.hub-action')).tap();
    await wait('.site-form textarea[data-key="note"]','node');
    const form=await (await app.currentPage()).data();
    assert.equal(form.p.id,id);assert.equal(form.node.id,'802');assert.equal(form.actions[0].action,'site');
    await sleep(300);
    await app.screenshot({path:path.join(out,'field-record.png')});
    phase='查阅本工程资料';
    await app.reLaunch('/pages/build/projects/index');
    await (await wait('.eng-project-open')).tap();
    await (await wait('.hub-entry[data-url*="view=documents"]','overview')).tap();
    await wait('button.eng-row','documents');
    const documents=await (await app.currentPage()).data();
    assert.equal(documents.view,'documents');assert.equal(documents.p.id,id);
    assert.equal(documents.docs[0].file.text,'本工程原交底记录');
    await (await wait('button.eng-row')).tap();
    await (await app.currentPage()).waitFor(async()=>!!await (await app.currentPage()).data('samplePreview'));
    const preview=await (await app.currentPage()).data('samplePreview');
    assert.equal(preview.text,'本工程原交底记录');
    const overview='/pages/build/record/index?view=overview&id='+id;
    for (const [selector,view] of [
      ['.hub-progress-card','project'], ['.hub-delay-link','delay'],
      ['.hub-entry[data-key="funds"]','materials'], ['.hub-entry[data-key="closure"]','closure']
    ]){
      phase='项目主页跳转 '+view;
      await app.reLaunch(overview);
      await (await wait(selector,'overview')).tap();
      await wait('.eng-section',view);
      const target=await (await app.currentPage()).data();
      assert.equal(target.p.id,id);
      if(view==='delay')assert.equal(target.node.id,'802');
    }
    phase='项目账本入口';
    await app.reLaunch(overview);
    await (await wait('.hub-entry[data-key="ledger"]','overview')).tap();
    for(let end=Date.now()+5000;Date.now()<end;){
      if((await app.currentPage()).path==='pages/admin/finance-desk/index')break;
      await sleep(150);
    }
    const ledger=await app.evaluate(()=>{
      const page=getCurrentPages().at(-1);
      return {path:page.route,id:page.options.id,view:page.data.view};
    });
    assert.deepEqual(ledger,{path:'pages/admin/finance-desk/index',id,view:'project'});
    const metrics=await wait('.book-metrics','project');
    assert.match(await metrics.text(),/净实收\s*¥\s*123\.45/);
    assert.match(await metrics.text(),/剩余应收\s*¥\s*678\.90/);
    assert.equal(await (await app.currentPage()).data('ledgerProjectError'),'');
    phase='项目列表验收';
    await app.reLaunch('/pages/build/projects/index');
    await wait('.eng-project-tool');
    const projectTools=await (await app.currentPage()).$$('.eng-project-tool');
    await projectTools[3].tap();
    await wait('.node-context','node');
    const inspection=await (await app.currentPage()).data();
    assert.equal(inspection.p.id,id);assert.equal(inspection.node.id,'802');
    assert.ok(inspection.actions.some(action=>action.action==='node'));
    phase='已取消计划只读历史';
    await app.reLaunch('/pages/build/projects/index');
    await wait('.eng-project-tool');
    const materialTools=await (await app.currentPage()).$$('.eng-project-tool');
    await materialTools[1].tap();
    await wait('button.eng-row','materials');
    await (await wait('.eng-row[data-url*="history=1"]')).tap();
    await wait('.eng-section','material');
    const history=await (await app.currentPage()).data();
    assert.equal(history.plan.id,'60');
    assert.equal(history.plan.cancelled,true);
    assert.match(history.routeNotice,/历史，仅供查阅/);
    assert.deepEqual(history.actions,[]);
    phase='不带历史参数的旧链接退回项目材料清单';
    await app.reLaunch('/pages/build/record/index?view=material&id='+id+'&planId=60');
    const deadline=Date.now()+15000;
    let recovered;
    while(Date.now()<deadline){
      recovered=await app.evaluate(()=>{
        const pages=getCurrentPages(),data=pages[pages.length-1].data;
        return {view:data.view,p:data.p&&{id:data.p.id},routeNotice:data.routeNotice,actions:data.actions};
      });
      if(recovered.view==='materials'&&recovered.p?.id===id&&recovered.routeNotice)break;
      await sleep(200);
    }
    assert.equal(recovered.p?.id,id);assert.equal(recovered.view,'materials');
    assert.match(recovered.routeNotice,/材料/);assert.deepEqual(recovered.actions,[]);
    const result={model:info.model,width:info.windowWidth,height:info.windowHeight,sdk:info.SDKVersion,
      runtime:info.platform,fixture:origin,role:post.roleCode,projectId:id,home:home.path,fieldForm:state.hub.action.url,
      entries:state.hub.entries.map(({label},i)=>({label,top:bounds[0][i].top,bottom:bounds[0][i].bottom})),barTop,
      documents:{projectId:documents.p.id,view:documents.view,preview:preview.text},ledger,
      inspection:{projectId:inspection.p.id,nodeId:inspection.node.id},cancelledPlan:{projectId:recovered.p.id,view:recovered.view,notice:recovered.routeNotice},routes:touched};
    await fs.writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result));
  } catch(error) {
    throw new Error(phase+'：'+error.message,{cause:error});
  } finally {
    try {
      if(installed)await app.evaluate(keys=>keys.forEach(key=>wx.removeStorageSync(key)),keys);
    } finally {
      await app?.disconnect();
      server.close();
      server.closeAllConnections();
    }
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
