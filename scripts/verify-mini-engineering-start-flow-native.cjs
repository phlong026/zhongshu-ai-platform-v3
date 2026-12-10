// Run only in a separate signed-out DevTools copy configured for this loopback API.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const automator = require('miniprogram-automator');

const [phase, directory] = process.argv.slice(2);
assert.ok(['before', 'after'].includes(phase) && directory, 'Usage: node scripts/verify-mini-engineering-start-flow-native.cjs before|after evidence-directory');
const output = path.resolve(directory);
const projectId = '990060', customerId = '990058', stageId = '2127605582055719060';
const engineering = '/franchise/engineering/', projectPath = engineering + projectId;
const customerPath = '/franchise/customers/' + customerId;
const handoverPath = customerPath + '/engineering-handover', entrustPath = customerPath + '/external-entrust';
const record = '/pages/build/record/index?id=' + projectId + '&view=';
const post = { userId: '60', postId: '160', orgId: '260', tenantId: '1', roleCode: 'engineer', orgType: 'store',
  permissions: phase==='before'?['franchise:engineering:query','franchise:engineering:write']:[] };
const sales = { ...post, userId: '58', postId: '158', roleCode: 'sales', permissions: ['franchise:customer:write'] };
const readonly = { ...post, postId: '161', permissions: ['franchise:engineering:query'] };
const nodes = ['正式开工','主材确认','基础工程','1层主体','2层主体','主体封顶','屋面工程','外墙施工','门窗安装','水电施工','装饰施工','竣工验收']
  .map((name, i) => ({ id: String(600+i), nodeIndex: i, name, status: 'PENDING', milestone: i===0?'START':i===5?'TOPPING':null }));
const project = { id: projectId, name: '合成案例 · 武汉乡墅', customer: '合成客户 60', city: '武汉市', area: 225, floors: 2,
  managerUserId: post.userId, managerName: '合成工程员', status: 'PENDING_START', preparedAt: null, actualStartAt: null, nodes };
const stage = { id: stageId, key: 'STAGE_'+stageId, label: '开工前款', trigger: 'BEFORE_START', sequence: 1, amountCents: 11286000 };
const response = { paymentPlan: { contractId: '960', version: 1, totalCents: stage.amountCents, stages: [stage] },
  preparedVersion: null, needsRefresh: true, contractChanged: false };
const balance = { stage: stage.key, stageId, planVersion: 1, trigger: stage.trigger, label: stage.label,
  expectedCents: stage.amountCents, confirmedCents: 0, remainingCents: stage.amountCents };
const design = { stepCode:'HOUSE_SELECTION', title:'合成设计.pdf', assetId:'6001' };
const quote = { stepCode:'QUOTATION', title:'合成报价.pdf', assetId:'6002',
  originStepCode:'QUOTATION', originSource:'QUOTE_FILE' };
const packet = { mode:'DIRECT', customerId, customerName:'合成客户 58', status:'READY', revision:0, canSubmit:true, canDecide:false,
  missing:[], currentPacket:null, packets:[], designFiles:[design], quoteFiles:[quote],
  businessMaterials:{versionToken:'fixture-60',sections:[
    {code:'HOUSE_SELECTION',title:'户型选择',status:'COMPLETED',files:[design],entries:[]},
    {code:'QUOTATION',title:'别墅报价',status:'COMPLETED',files:[quote],entries:[]},
    {code:'CONTRACT',recordId:'960',title:'正式施工合同',status:'COMPLETED',files:[],entries:[]}
  ]},
  paymentPlan:{customerId,companyId:sales.orgId,source:'CONTRACT',revision:1,totalCents:stage.amountCents,
    contractId:'960',contractPlanVersion:1,stages:[stage]} };
const routes = {
  '/platform/auth/login-policy': { agreementVersion:'fixture-60', privacyVersion:'fixture-60' },
  [handoverPath]: packet, [handoverPath+'/receivers']:[{userId:post.userId,name:project.managerName}],
  [entrustPath]:{customerId,commissionId:null,mode:'EXTERNAL',status:'NOT_REGISTERED',revision:0},
  [engineering+'projects']:[project], [engineering+'projects/contract-filing']:true, [projectPath]:project,
  [projectPath+'/payment-plan']:response, [projectPath+'/collections']:{stages:[balance],records:[],declarations:[]},
  [projectPath+'/materials/summary']:{projectId,plans:[]}, [projectPath+'/settle-summary']:{}, [projectPath+'/followups']:[]
};
const token = 'local-start-flow-fixture';
const keys = ['zs-api-token-v1', 'zs-api-post-v1', 'zs-api-posts-v1', 'zs-api-base'];
const requests = [];
const port = Number(process.env.MINI_START_FLOW_API_PORT || 19600);
let step = '连接独立小程序副本';

async function main() {
  const server = http.createServer((req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    const actor = req.headers['x-post-id'];
    const allowed = req.method==='GET' && Object.hasOwn(routes,route) &&
      (route!==engineering+'projects/contract-filing'||actor===post.postId) &&
      (route.startsWith(customerPath+'/') ? actor===sales.postId : !route.startsWith(engineering) || [post.postId,readonly.postId].includes(actor));
    requests.push({method:req.method,route,allowed});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(allowed ? {code:0,data:routes[route]} : {code:403,msg:'隔离夹具未开放此操作'}));
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
  let app, installed=false;
  try {
    await fs.mkdir(output,{recursive:true});
    app = await automator.connect({wsEndpoint:process.env.MINI_START_FLOW_WS || 'ws://127.0.0.1:19601'});
    assert.deepEqual(await app.evaluate(keys=>({
      env:wx.getAccountInfoSync().miniProgram.envVersion, hasAuth:keys.some(key=>wx.getStorageInfoSync().keys.includes(key))
    }),keys),{env:'develop',hasAuth:false},'请使用未登录的独立开发者工具副本');
    await app.reLaunch('/pages/account/index?view=login');
    const login=await app.currentPage();
    await login.waitFor(async()=> (await login.data('loginPolicy'))?.agreementVersion==='fixture-60');
    const setPost = actor => app.evaluate(({actor,token})=>{
      wx.setStorageSync('zs-api-token-v1',token);
      wx.setStorageSync('zs-api-post-v1',actor.postId);
      wx.setStorageSync('zs-api-posts-v1',[actor]);
    },{actor,token});
    installed=true;
    const lostReply = error => /timeout waiting for automator response|not on top of page stack/.test(error.message);
    async function find(selector, view) {
      for(let deadline=Date.now()+18000;Date.now()<deadline;) {
        try {
          const page=await app.currentPage();
          if (!view || await page.data('view')===view) {
            const element=await page.$(selector);
            if(element) return element;
          }
        } catch(error) {
          if(!lostReply(error)) throw error;
        }
        await wait(150);
      }
      throw Error('未出现 '+selector+'，目标页面 '+(view||'移交'));
    }
    const shot = async name => { await wait(350); await app.screenshot({path:path.join(output,name+'.png')}); };
    async function tap(element) {
      try { await element.tap(); }
      catch(error) {
        if (!lostReply(error)) throw error;
        // Navigation can replace the previous page before the DevTools reply. The caller verifies the destination.
      }
    }
    step = '读取移交原件与业务资料';
    await setPost(sales);
    await app.reLaunch('/pages/external-handover/index?customerId='+customerId);
    await find('.direct-page [data-action="submit"]');
    const handover=await app.currentPage();
    const draft=await handover.data('direct');
    assert.equal(draft.paymentPlan.version,1);
    assert.equal(draft.designFiles[0].assetId,design.assetId);
    assert.equal(draft.quoteFiles[0].assetId,quote.assetId);
    if(phase==='after') assert.equal((await handover.$$('.direct-source-badge')).length,2);
    await shot('handover');
    await (await find('[data-tab="materials"]')).trigger('tap');
    await find('[data-source="group"]');

    await setPost(post);
    step = '从工程项目列表打开项目主页';
    await app.reLaunch('/pages/build/projects/index');
    await tap(await find('.eng-project-open'));
    step = '读取工程主页四入口';
    await find('.hub-action','overview');
    const home=await app.currentPage();
    const hub=await home.data('hub');
    assert.equal(hub.entries.length,4);
    if(phase==='after') assert.equal(hub.action.title,'去完善开工准备');
    await shot('project');
    step = '从项目首页打开开工准备和日期行';
    await tap(await find('.hub-action','overview'));
    await find('.record-actions [data-action="prepare"]','prepare');
    await shot('preparation');
    if(phase==='before') {
      const links=await (await app.currentPage()).$$('.eng-link');
      const toggle=(await Promise.all(links.map(async link=>[await link.text(),link]))).find(([label])=>label==='查看或调整');
      await toggle[1].trigger('tap');
      await (await find('.schedule-summary')).trigger('tap');
    }
    const picker=await find('.schedule-editor picker[data-key="start"]','prepare');
    const preparation=await app.currentPage();
    assert.equal((await preparation.data('form')).nodes.length,nodes.length);
    if(phase==='after') {
      assert.deepEqual(await preparation.data('prepareFunds'),{expected:'¥ 112,860',net:'¥ 0',balance:'¥ 112,860'});
      assert.equal(await preparation.$('.schedule-hint'),null);
    }
    await picker.trigger('change',{value:'2026-12-12'});
    await preparation.waitFor(async()=> (await preparation.data('form')).nodes[0].start==='2026-12-12');
    assert.equal((await preparation.data('form')).nodes[0].end,'2026-12-12');

    if(phase==='after') {
      const selectors={progress:'.eng-section',funds:'.material-empty-card,.material-stats',documents:'.eng-section',closure:'.eng-section'};
      const entries=[{key:'progress',label:'施工进度与现场',url:hub.progressUrl},...hub.entries.filter(entry=>entry.url)];
      for(const entry of entries) {
        const target=new URL(entry.url,'http://localhost').searchParams.get('view');
        step = '原项目入口 '+entry.label;
        await app.reLaunch(record+'overview');
        const entryClass=entry.key==='progress'?'hub-progress-card':'hub-entry';
        await tap(await find('.'+entryClass+'[data-url*="view='+target+'"]'));
        const view={progress:'project',funds:'materials'}[target]||target;
        await find(selectors[target],view);
        assert.equal((await (await app.currentPage()).data('p')).id,projectId);
      }
      await setPost(readonly);
      step = '查阅岗开工要求和禁用日期';
      await app.reLaunch(record+'overview');
      await tap(await find('.hub-action','overview'));
      await find('.start-readiness','start');
      assert.deepEqual(await (await app.currentPage()).data('actions'),[]);
      await app.reLaunch(record+'prepare');
      await find('.schedule-date[disabled]','prepare');
      assert.deepEqual(await (await app.currentPage()).data('actions'),[]);
      await shot('preparation-readonly');
      await setPost(post);
      project.preparedAt='2026-12-08';
      nodes[0].startDate=nodes[0].endDate='2026-12-12';
      response.preparedVersion=1; response.needsRefresh=false;
      balance.confirmedCents=balance.expectedCents; balance.remainingCents=0;
      step = '已准备的项目直达正式开工';
      await app.reLaunch(record+'overview');
      await tap(await find('.hub-action','overview'));
      await find('.record-actions [data-action="start"]','start');
      await shot('formal-start');
    }
    assert.ok(requests.every(request=>request.method==='GET'),'对照截图只读取夹具数据');
    const {windowWidth,width,windowHeight,SDKVersion}=await app.systemInfo();
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({phase,projectId,stageId,windowWidth:windowWidth||width,windowHeight,SDKVersion,requests},null,2)+'\n');
  } finally {
    try {
      if(installed) await app.evaluate(keys=>keys.forEach(key=>wx.removeStorageSync(key)),keys);
      await app?.disconnect();
    } finally { server.close(); }
  }
}

main().catch(error=>{ console.error(step,error); process.exitCode=1; });
