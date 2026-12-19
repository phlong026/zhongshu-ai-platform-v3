const assert=require('node:assert/strict'),test=require('node:test'),vm=require('node:vm'),fs=require('node:fs');
const P=require('../miniprogram/utils/platform-content');
const src=fs.readFileSync(require.resolve('../miniprogram/pages/studio/index'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const tap=(index,id)=>({currentTarget:{dataset:{index,id}}});
const ids=(p,field)=>JSON.parse(JSON.stringify(p.data[field].map(row=>row.id)));
const task=(id,status='QUEUED')=>({id:String(id),status,kind:'digital',title:'项目故事'});
const record=(id,status='publishing')=>({id:String(id),status,title:'项目故事'});
function harness({ taskRows=[], records=[], created=task('101'), save }={}) {
  let generation=1,scope='sales',tenantId='1',taskList=()=>Promise.resolve(taskRows),recordList=()=>Promise.resolve(records);
  let definition;
  const past={},store=new Map(),polls=[],saves=[],routes=[],toasts=[],idsRead=[];
  const counts={tasks:0,records:0,create:0,detail:0,bytes:0};
  const state={title:'冻结标题',script:'试验文案',original:'试验文案',publishDrafts:{},rewriteHistory:[]};
  const studio={
    guard:()=>true,allowed:()=>true,scope:()=>scope,write:s=>Object.assign(state,s),read:()=>({...state}),scopedKey:k=>scope+':'+k,
    kindLabel:k=>({ai:'AI视频',digital:'数字人口播',remix:'参考作品'})[k],
    formatTime:value=>value?'time:'+value:'时间未记录'
  };
  const http={token:()=>true,sessionGeneration:()=>generation,tenantId:()=>tenantId,requestGuard(domain){
    const g=generation,n=past[domain]=(past[domain]||0)+1;return()=>generation===g&&past[domain]===n;
  }};
  const api={
    tasks:{ page(){counts.tasks++;return taskList();},create:async()=>{counts.create++;return created;},
      saveWork:async(id,title,key)=>{saves.push({id,title,key});return save?save(id,title,key):{workId:'900'};}
    },
    publications:{page(){counts.records++;return recordList();},async get(id,publishedOnly){
       counts.detail++;const row=(await recordList()).find(r=>r.id===String(id)&&(!publishedOnly||r.status==='published'));
       if(!row)throw {code:1114000005,message:'找不到原单'};counts.bytes+=Buffer.byteLength(JSON.stringify(row));return row;
    }},
    personas:{page:async()=>[]},clones:{list:async()=>[]},
    drafts:{works:async()=>{idsRead.push('works');return [];},work:async id=>{idsRead.push(id);throw Error('single API has no type');}}
  };
  const wx={getStorageSync:k=>store.get(k),setStorageSync:(k,v)=>store.set(k,structuredClone(v)),removeStorageSync:k=>store.delete(k),
    showLoading(){},hideLoading(){},showToast:o=>toasts.push(o.title),showModal:o=>routes.push(o.content),redirectTo:o=>routes.push(o.url)};
  const modules={
    '../../utils/studio':studio,'../../api/http':http,'../../api/franchise/crm':{},
    '../../api/auth':{currentApiPost:()=>({orgId:'1',postId:'42',userId:'5',roleCode:scope})},
    '../../utils/page-navigation':{open:route=>routes.push(route)},
    '../../utils/creation-keyboard':{stop(){}},'../../utils/creation-text-resize':{data:{},handlers:{}},
    './material-library':{data:{},handlers:{}},
    './task-display':require('../miniprogram/pages/studio/task-display'),
    './content-task-result':require('../miniprogram/pages/studio/content-task-result'),
    '../../utils/platform-content':{...P,api,pollTask(id,{onTick}){
      const d=deferred(),s={id,cancelled:0,tick:onTick,done(row){onTick?.(row);d.resolve(row);}};
      s.promise=d.promise;s.promise.cancel=()=>{s.cancelled++;d.reject({cancelled:true});};polls.push(s);
      return d.promise;
    }}
  };
  vm.runInNewContext(src,{Page:value=>definition=value,wx,require:name=>{
    if(name in modules)return modules[name];throw Error('unexpected module '+name);
  },setTimeout,clearTimeout});
  function open(view,extra={}){
    const page={...definition,data:structuredClone(definition.data),
      setData(patch){for(const [key,value] of Object.entries(patch)){
        const match=key.match(/^tasks\[(\d+)\](?:\.(.+))?$/);
        if(match){const row=Number(match[1]);if(match[2])this.data.tasks[row][match[2]]=value;else this.data.tasks[row]=value;}
        else this.data[key]=value;
      }}
    };
    page.onLoad({view,...extra});page.onShow();
    return page;
  }
  return {open,counts,polls,saves,routes,toasts,idsRead,
    tasksWith:next=>{taskList=next;},recordsWith:next=>{recordList=next;},
    changeTenant:()=>{tenantId='2';generation++;}};
}
for(const view of ['tasks','records'])test(view+' A→B→A preserves the last confirmed rows during delayed reload and timeout',async()=>{
  const isTask=view==='tasks',row=isTask?task:record,change=isTask?'changeTaskFilter':'changeRecordFilter';
  const f=harness({[isTask?'taskRows':'records']:[row('101'),row('102',isTask?'FAILED':'failed')]});
  const page=f.open(view);await tick();assert.deepEqual(ids(page,view),['101','102']);
  const pending=deferred();f[isTask?'tasksWith':'recordsWith'](()=>pending.promise);page.refreshData();
  page[change](tap(3));assert.deepEqual(ids(page,view),['102']);
  page[change](tap(0));assert.deepEqual(ids(page,view),['101','102']);
  pending.reject(Error('网络暂不可用'));await tick();
  assert.deepEqual(ids(page,view),['101','102']);assert.equal(page.data[view+'Loaded'],true);
  assert.equal(f.counts[view],2,'one initial load and one explicit refresh');
});

test('a coalesced list response renders the current filter and permission failure discards the cached rows',async()=>{
  const f=harness({taskRows:[task('101','QUEUED')]}),p=f.open('tasks');await tick();
  const pending=deferred();f.tasksWith(()=>pending.promise);p.refreshData();p.changeTaskFilter(tap(2));p.changeTaskFilter(tap(3));p.changeTaskFilter(tap(2));
  pending.resolve([task('101','SUCCEEDED'),task('102','FAILED')]);await tick();
  assert.deepEqual(ids(p,'tasks'),['101']);assert.equal(p.data.tasks[0].status,'completed');assert.equal(f.counts.tasks,2);
  f.tasksWith(()=>Promise.reject({code:403,message:'工作权限已变化'}));await p.refreshData();
  assert.equal(p.data.tasksLoaded,false);assert.deepEqual(ids(p,'tasks'),[]);
});

test('digital submit hands tracking to the live task-center page, saves once, and never polls the creator',async()=>{
  const f=harness({taskRows:[task('101')]}),creator=f.open('digital');await tick();
  creator.digitalSelectionCurrent=()=>true;
  creator.setData({script:'测试文案',avatarCloneId:'23',voiceCloneId:'24',digitalLoading:false,digitalPersonaId:'22'});
  const pending=creator.generateDigitalOnline();await tick();
  assert.equal(f.counts.create,1);assert.equal(f.polls.length,0,'hidden origin must not poll');
  assert.match(f.routes.at(-1),/view=tasks&follow=101$/);
  creator.onHide();
  const p=f.open('tasks',{follow:'101'});await tick();assert.equal(f.polls.length,1);
  assert.equal(p.data.tasks[0].status,'generating');
  f.polls[0].tick(task('101','RUNNING'));assert.equal(p.data.tasks[0].stageLabel,'正在处理');
  f.polls[0].done(task('101','SUCCEEDED'));await tick();await pending;
  assert.equal(p.data.tasks[0].status,'completed');
  assert.deepEqual(f.saves.map(s=>[s.id,s.title]),[['101','数字人口播｜冻结标题']]);
  p.onHide();p.onShow();await tick();
  assert.equal(f.saves.length,1);
});

test('task progress stops on hide; return reads once and an older pending list cannot roll back success',async()=>{
  const f=harness({taskRows:[task('101'),task('102')]}),p=f.open('tasks',{follow:'101'});await tick();
  assert.equal(f.polls.length,1);p.onHide();assert.equal(f.polls[0].cancelled,1);
  f.polls[0].tick(task('101','FAILED'));assert.equal(p.data.tasks[0].status,'generating');
  const slow=deferred();f.tasksWith(()=>slow.promise);p.onShow();await tick();
  assert.equal(f.polls.length,2);p.taskAction(tap(0,'101'));assert.equal(f.polls.length,2);
  f.polls[1].done(task('101','SUCCEEDED'));await tick();slow.resolve([task('101'),task('102')]);await tick();
  assert.equal(p.data.tasks.find(t=>t.id==='101').status,'completed');assert.deepEqual(ids(p,'tasks'),['101','102']);
  assert.equal(f.saves.length,0,'a mere deep link does not create or save a work');
});

test('a task ID absent from the permitted list is never polled; old-tenant poll callbacks cannot write or save',async()=>{
  const f=harness({taskRows:[task('101')]}),p=f.open('tasks',{follow:'missing'});await tick();
  assert.equal(f.polls.length,0);p.taskAction(tap(0,'101'));assert.equal(f.polls.length,1);
  f.changeTenant();f.polls[0].done(task('101','SUCCEEDED'));await tick();
  assert.equal(p.data.tasks[0].status,'generating');
  p.onShow();assert.deepEqual(ids(p,'tasks'),[]);assert.equal(f.saves.length,0);
});

test('creation, historical plan and registration timestamps retain their distinct meanings, without inferring missing values',async()=>{
  const raw={...record('101','published'),kind:'ai_video',createTime:'10:00',scheduledAt:'13:00',publishedAt:'15:00'};
  const f=harness({records:[raw]}),p=f.open('detail',{record:'101'});await tick();
  assert.equal(p.data.detail.kindLabel,'AI视频');
  assert.equal(p.data.timeline[0].time,'time:10:00');
  assert.equal(p.data.timeline.find(x=>x.label==='计划发布时间').time,'time:13:00');
  assert.equal(p.data.timeline.find(x=>x.label==='已登记发布链接').time,'time:15:00');
  assert.equal(p.data.detail.timeLabel,'登记时间');
  const unknown=p.mapApiPublication({...raw,kind:null,publishedAt:null});
  assert.equal(unknown.kindLabel,'作品类型待核');
  assert.equal(unknown.displayTime,'时间未记录');assert.equal(unknown.time,'time:10:00');
  const receipt=f.open('receipt',{record:'101'});await tick();assert.equal(receipt.data.detail.kindLabel,p.data.detail.kindLabel);
  assert.equal(f.idsRead.length,0,'no extra work calls just to infer a missing record type');
  f.recordsWith(()=>Promise.resolve([{...raw,status:undefined}]));
  const invalid=f.open('receipt',{record:'101'});await tick();
  assert.equal(invalid.data.detail.status,'');
  assert.match(invalid.receiptWriteError(),/尚未加载完成/,'missing status does not unlock receipt writes');
});

test('the usual entry resumes a same-actor handoff after leaving tasks, but a stale detail cannot reverse confirmed completion',async()=>{
  const f=harness({taskRows:[task('101')]}),creator=f.open('digital');await tick();
  creator.digitalSelectionCurrent=()=>true;
  creator.setData({script:'测试文案',avatarCloneId:'23',voiceCloneId:'24',digitalLoading:false,digitalPersonaId:'22'});
  const submitting=creator.generateDigitalOnline();await tick();
  assert.equal(f.polls.length,0,'return tracking must not depend on the hidden creator');
  await submitting;creator.onHide();
  const first=f.open('tasks');await tick();assert.equal(f.polls.length,1);
  first.onHide();assert.equal(f.polls[0].cancelled,1);
  const next=f.open('tasks');await tick();assert.equal(f.polls.length,2);
  f.tasksWith(()=>Promise.resolve([task('101','SUCCEEDED')]));await next.refreshData();
  assert.equal(next.data.tasks[0].status,'completed');
  f.polls[1].tick(task('101','RUNNING'));
  assert.equal(next.data.tasks[0].status,'completed');
  f.polls[1].done(task('101','SUCCEEDED'));await tick();assert.equal(f.saves.length,1);
});

test('1,000 条发布只取指定原单；旧图文、未发布及未知原单不回退到全店列表',async()=>{
  const records=Array.from({length:1000},(_,i)=>record(String(i+1),i===999?'published':'publishing'));
  const f=harness({records});const p=f.open('detail',{record:'1000',published:'1'});await tick();
  assert.equal(p.data.detail.id,'1000');assert.equal(f.counts.records,0);assert.equal(f.counts.detail,1);
  assert.equal(f.counts.bytes,Buffer.byteLength(JSON.stringify(records[999])));
  assert.ok(f.counts.bytes<Buffer.byteLength(JSON.stringify(records))/900);
  const own=f.open('detail',{record:'999'});await tick();assert.equal(own.data.detail.id,'999');
  const inactive=f.open('detail',{record:'999',published:'1'});await tick();assert.equal(inactive.data.detail,null);
  const absent=f.open('detail',{record:'1001'});await tick();assert.equal(absent.data.detail,null);
  assert.equal(f.counts.records,0);
});

test('已核原单切岗重进保留 published=1；缺少或无效编号不加载任何发布',async()=>{
  const f=harness({records:[record('1','published')]}),p=f.open('detail',{record:'1',published:'1'});await tick();
  f.changeTenant();p.onShow();assert.match(f.routes.at(-1),/view=detail&record=1&published=1$/);
  for(const recordId of ['', 'invalid']){const invalid=f.open('detail',{record:recordId});await tick();assert.equal(invalid.data.detail,null);assert.ok(invalid.data.invalidMessage);}
  assert.equal(f.counts.records,0);assert.equal(f.counts.detail,1);
});
