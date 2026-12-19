const http=require('../../../api/http');
const auth=require('../../../api/auth');
const Home=require('../../../utils/home-metrics');
const OwnerPeriod=require('../../../utils/owner-home-period');
const nav=require('../../../utils/page-navigation');
const Dashboard=require('../dashboard');
const apiScope=require('../../../utils/api-scope');
const kinds={business:[['customers','名下客户'],['followups','待跟进'],['visitCustomers','接待客户']],engineering:[['projects','主责在建'],['pending','待处理']]};
const pendingLabels={overdue:'节点逾期',issue:'整改复验',quality:'材料质检'};
const stateNames={PENDING_START:'待开工',IN_PROGRESS:'在建',READY_DELIVER:'待交付'};
const emptyView=()=>({ownerWindow:null,budget:null,summaryReady:false,viewReady:false,periodFrame:null,lastSuccess:'',members:[],focus:[],large:[],small:[],focusTotal:0,focusMore:false,teamOpen:false,focusOpen:false,selected:null,records:[],more:false,focusBusy:false,focusError:'',memberBusy:false,memberError:''});
const scopeOf=page=>JSON.stringify([apiScope(),page.data.period,page.data.ownerRange,page.data.asOf]);
const canUseView=page=>page.data.viewReady&&!!http.token()&&page.__scope===scopeOf(page)&&page.__readyArea===page.data.area;
const readAuthority=(identity,area,asOf)=>JSON.stringify([identity,area,asOf]);
function clearView(page,error){
 page.__scope=null;page.__panelFrame=null;page.__views={};page.__readyArea='';page.__memberReady='';
 page.__resumeMember=false;page.__flight=null;page.version=(page.version||0)+1;page.memberRequest=(page.memberRequest||0)+1;
 page.setData({...emptyView(),busy:false,refreshing:false,error,rowsError:''});
}
function deniedRead(page,e,authority,channel,version,error){
 if(!OwnerPeriod.denied(e))return false;
 const recent=page.__validatedReads?.[channel];
 // Partial view reuse is not permission validation, and team/summary permissions are independent.
 if(page.__ownerPaneAttached!==false&&authority===readAuthority(apiScope(),page.data.area,page.data.asOf)&&
   !(recent?.authority===authority&&recent.version>version))clearView(page,error);
 return true;
}
const sameId=(a,b)=>String(a??'')===String(b??'');
const blankMetrics=(area,period,range)=>{
  const board=Dashboard.metrics(null,period),engineering=area==='engineering';
  const large=engineering?board.engineeringLarge:board.large;
  if(engineering&&range!=='month')large[1].label={day:'今日交付',week:'本周交付',year:'本年交付'}[range];
  return {large,small:engineering?board.engineeringSmall:board.business};
};
const viewRows=({members,focus,focusTotal,focusMore})=>({members,focus,focusTotal,focusMore});
const frameRows=(members,focus,engineering)=>({team:Math.min(4,members.length)*69,focus:Math.min(3,focus.length)*(engineering?138:97)});
module.exports={
  data:{area:'business',ownerRange:'month',ownerWindow:null,period:'',members:[],focus:[],large:[],small:[],more:false,expanded:false,selected:null,records:[],error:'',busy:false,refreshing:false},
  onLoad(o){this.setData({area:o.area==='engineering'?'engineering':'business',period:Dashboard.period(apiScope()),latestPeriod:Home.currentPeriod()});},
  onShow(){
    const asOf=OwnerPeriod.request(this.data.ownerRange).asOf;
    const period=this.data.ownerRange==='month'?Dashboard.period(apiScope()):asOf.slice(0,7);
    this.setData({period,asOf,periodText:Dashboard.monthLabel(period),latestPeriod:Home.currentPeriod()});
    this.reload();
  },
  onHide(){this.__resumeMember=!!this.data.selected;this.version=(this.version||0)+1;this.__flight=null;this.setData({focusBusy:false,memberBusy:false});},onUnload(){this.onHide();},
  clearView(error){clearView(this,error);},
  currentView(version,scope){if(version!==this.version)return false;if(scope===scopeOf(this)&&http.token())return true;this.clearView('身份已变化，请重新加载');return false;},
  rememberView(){if(this.__readyArea!==this.data.area)return;const saved={focusPage:this.focusPage};for(const key of ['viewReady','summaryReady','ownerWindow','lastSuccess','large','small','budget','members','focus','focusTotal','focusMore'])saved[key]=this.data[key];if(this.data.area==='business')saved.large=Dashboard.metrics(null,this.data.period).large;this.__views[this.data.area]=saved;},
  switchWorkspaceTab(tab){
    const area=tab.key==='owner-business'?'business':tab.key==='owner-engineering'?'engineering':'';
    const post=auth.currentApiPost();
    if(!area||!post||post.orgType!=='store'||!['boss','owner'].includes(post.roleCode))return false;
    if(area===this.data.area&&this.__scope===scopeOf(this))return true;
    if(this.__scope===scopeOf(this))this.rememberView();
    this.memberRequest=(this.memberRequest||0)+1;this.reload(area);return true;
  },
  reload(nextArea){
    const post=auth.currentApiPost(),area=['business','engineering'].includes(nextArea)?nextArea:this.data.area,period=this.data.period,scope=scopeOf(this);
    if(!http.token()||!post||!['boss','owner'].includes(post.roleCode)||post.orgType!=='store'){this.clearView('请使用本公司老板岗位查看');return;}
    const identity=apiScope(),asOf=this.data.asOf;
    let keepRows=false;
    if(this.__scope!==scope){
      const prior=this.__panelFrame,same=prior?.identity===identity&&prior.area===area;
      const frame=same?prior.frame:null;
      // 团队和重点原单按月，只有同身份/部门/月的确认值才继续显示。
      const keep=keepRows=!!(same&&prior.rowsReady&&prior.period===period&&prior.asOf===asOf);
      this.__panelFrame={identity,area,period,asOf,frame,rowsReady:keep};
      this.__scope=scope;this.__views={};this.__readyArea=keep?area:'';this.__viewArea=area;this.focusPage=keep?this.focusPage:1;
      this.__memberReady='';this.__resumeMember=false;this.__flight=null;
      this.setData({area,...emptyView(),...blankMetrics(area,period,this.data.ownerRange),
        ...(keep?{...viewRows(this.data),viewReady:true}:{}),periodFrame:frame});
    }
    if(this.__flight?.scope===scope&&this.__flight.area===area)return this.__flight.promise;
    if(this.__viewArea!==area){
      const saved=this.__views[area];this.__viewArea=area;this.__readyArea=saved?area:'';this.__memberReady='';this.__resumeMember=false;this.focusPage=saved?.focusPage||1;
      this.__panelFrame={identity,area,period,asOf,rowsReady:!!saved,frame:saved?frameRows(saved.members,saved.focus,area==='engineering'):null};
      this.setData({area,...emptyView(),...blankMetrics(area,period,this.data.ownerRange),...saved});
    }
    const ready=this.__readyArea===area,lastFocusPage=ready?this.focusPage||1:1,version=this.version=(this.version||0)+1;
    const current=()=>this.currentView(version,scope);
    const authority=readAuthority(identity,area,asOf);
    const deny=(e,channel,message)=>deniedRead(this,e,authority,channel,version,e.msg||e.message||message);
    const verified=channel=>{(this.__validatedReads??={})[channel]={authority,version};};
    const readRow=promise=>promise.catch(e=>{deny(e,'rows','当前身份无法查看团队数据');throw e;});
    this.__resumeMember=!!this.data.selected;
    this.memberRequest=(this.memberRequest||0)+1;
    this.setData({busy:!this.data.summaryReady,refreshing:this.data.summaryReady,error:'',rowsError:'',focusBusy:false,memberBusy:false});
    // 月视图与渠道明细保留历史月份，其余期间截至今天。
    const rangeRequest=this.data.ownerRange==='month'?null:OwnerPeriod.request(this.data.ownerRange,this.data.asOf);
    const flight={scope,area,promise:null};this.__flight=flight;
    const readSummary=async()=>{
     try {
      const home=await (rangeRequest?OwnerPeriod.home(http,{...rangeRequest,department:area},false):Home.load('owner',period,area));
      if(!current())return;
      if(!home?.metrics || home.department!=null&&home.department!==area || home.period!=null&&home.period!==period)throw Error('部门或月份与所选范围不匹配');
      const ownerWindow=rangeRequest?OwnerPeriod.windowOf(home,rangeRequest):null;
      // Only the video KPI uses the verified period endpoint for its monthly original records.
      const videoAnchor=require('../../../utils/business-home-period').anchorForMonth(period,asOf);
      if(!rangeRequest && home.videoAsOf!==videoAnchor && home.metrics.videoPublications)
        throw Error('视频回执不属于所选月份');
      const board=Dashboard.metrics(home,period), engineering=area==='engineering';
      const large=engineering?board.engineeringLarge:board.large,small=engineering?board.engineeringSmall:board.business;
      if(rangeRequest){
        if(!ownerWindow||home.department!==area||[...large,...small].some(({key})=>
          (key!=='videoPublications'||home.metrics[key]!=null)&&(home.metrics[key]?.key!==key||home.metrics[key].monthly!==OwnerPeriod.periodicKey(key))))
          throw Error('统计数据与所选部门或期间不匹配');
        if(engineering)large[1].label={day:'今日交付',week:'本周交付',year:'本年交付'}[rangeRequest.range];
      }
      const lastSuccess=new Date(Date.now()+8*3600000).toISOString().slice(0,16).replace('T',' ');
      verified('summary');
      this.setData({summaryReady:true,lastSuccess,large,small,budget:engineering?null:board.budget,ownerWindow,busy:false,refreshing:false});
     }catch(e){
      if(!deny(e,'summary','当前身份无法查看期间指标')&&current())
       this.setData({busy:false,refreshing:false,error:e.msg||e.message||'期间指标暂时无法读取',
        ...(area==='business'?{large:Dashboard.metrics(null,period).large}:{})});
     }
    };
    const readRows=async()=>{
     try {
      const [members,first]=await Promise.all([readRow(http.get('/franchise/home/team',{area,period})),readRow(Home.teamFocus(area,period))]);
      if(!current())return;
      let focus=first,rows=first.rows,page=1;
      while(focus.more&&page<lastFocusPage){focus=await readRow(Home.teamFocus(area,period,++page));if(!current())return;rows=rows.concat(focus.rows);}
      rows=await readRow(Dashboard.focusStatus(area,rows,period,Home.details));
      if(!current())return;
      if(!Array.isArray(members))throw Error('团队响应不完整');
      const decorated=this.decorate(rows);
      verified('rows');
      this.focusPage=page;this.__readyArea=area;
      this.setData({viewReady:true,periodFrame:null,members,focus:decorated,focusTotal:first.total,focusMore:focus.more});
      this.__panelFrame={identity,area,period,asOf,rowsReady:true,frame:frameRows(members,rows,area==='engineering')};
      const selected=this.data.selected&&members.find(row=>String(row.id)===String(this.data.selected.id));
      if(this.data.selected&&!selected)this.closeMember();
      else if(selected){this.setData({selected});if(this.__resumeMember&&!this.data.memberBusy)this.memberRows(false);}
      this.__resumeMember=false;
     }catch(e){if(!OwnerPeriod.denied(e)&&current()){
      this.setData({rowsError:e.msg||e.message||'团队或重点记录暂时无法读取'});
      if(this.__resumeMember&&this.data.selected&&!this.data.memberBusy)this.memberRows(false);
      this.__resumeMember=false;
     }}
    };
    // Monthly lists don't change on same-month date-range clicks. A slow list no longer gates the period cards.
    flight.promise=Promise.all([readSummary(),...(keepRows?[]:[readRows()])]).then(()=>{
      if(current())this.rememberView();
    }).finally(()=>{if(this.__flight===flight)this.__flight=null;});
    return flight.promise;
  },
  decorate(rows){
    return rows.map(row=>{
      let nodes=[];
      try {
        const timeline=typeof row.timeline==='string'?JSON.parse(row.timeline):row.timeline;
        if(Array.isArray(timeline))nodes=timeline.filter(node=>node&&node.name);
      } catch { /* A missing timeline should not hide the project. */ }
      const next=nodes.findIndex(n=>!n.done);
      const start=next<0?Math.max(0,nodes.length-5):Math.min(Math.max(0,nodes.length-5),Math.max(0,next-2));
      const stages=nodes.slice(start,start+5).map((n,i)=>({...n,tone:n.done?'done':start+i===next?'now':''}));
      const status=this.data.area==='business'?Dashboard.customerStatus(row):Dashboard.status(row.attention_reason,row.note);
      const note=stateNames[row.note]||row.note||'',stage=next>=0?nodes[next].name:'';
      return {...row,status,note,stage,stages,recordKey:row.kind+':'+row.id,
        pendingLabel:pendingLabels[row.kind]||'',focusNote:this.data.area==='business'?note:stage||(note===status.text?'':note)};
    });
  },
  changeOwnerRange(e){
    const range=e.detail?.value??e.currentTarget.dataset.range;
    if(!OwnerPeriod.validRange(range)||range===this.data.ownerRange||!OwnerPeriod.canRead(auth.currentApiPost()))return;
    const {asOf}=OwnerPeriod.request(range);
    const period=range==='month'?Dashboard.period(apiScope()):asOf.slice(0,7);
    this.setData({ownerRange:range,asOf,period,periodText:Dashboard.monthLabel(period)});
    return this.reload();
  },
  month(e){if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(e.detail.value)||e.detail.value===this.data.period)return;const period=Dashboard.period(apiScope(),e.detail.value);this.setData({period,periodText:Dashboard.monthLabel(period)});return this.reload();},
  metric(e){
    if(!this.data.summaryReady||!http.token()||this.__scope!==scopeOf(this)||this.__viewArea!==this.data.area)return;
    const {key}=e.currentTarget.dataset,{ownerWindow,period,ownerRange,large,small}=this.data;
    if(key==='budgets'&&this.data.area==='business'&&this.data.budget?.known){
      nav.open(Home.detailUrl('owner',key,period));return;
    }
    if(![...large,...small].some(item=>item.key===key&&item.known))return;
    if(key==='videoPublications'&&ownerRange==='month'){
      const anchor=require('../../../utils/business-home-period').anchorForMonth(period,this.data.asOf);
      if(anchor)nav.open(OwnerPeriod.detailUrl(key,{range:'month',asOf:anchor}));return;
    }
    if(ownerRange!=='month'&&OwnerPeriod.periodicKey(key)){
      if(ownerWindow)nav.open(OwnerPeriod.detailUrl(key,ownerWindow));
    }else nav.open(Home.detailUrl('owner',key,period));
  },
  openChannels(){if(this.data.summaryReady&&this.data.area==='business'&&this.__scope===scopeOf(this)&&http.token())nav.open('/pages/admin/department/channel?period='+encodeURIComponent(this.data.period));},
  toggleTeam(){if(!canUseView(this))return;this.setData({teamOpen:true,selected:null});},
  showMember(e){if(!canUseView(this))return;const m=this.data.members.find(v=>sameId(v.id,e.currentTarget.dataset.id));if(!m)return;this.setData({selected:m,filters:kinds[this.data.area],kind:kinds[this.data.area][0][0]});this.memberRows(false);},
  selectKind(e){
    const {kind}=e.currentTarget.dataset;
    if(!canUseView(this)||!this.data.selected||!kinds[this.data.area].some(([key])=>key===kind))return;
    this.setData({kind});this.memberRows(false);
  },
  stopTap(){},
  closeMember(){this.memberRequest=(this.memberRequest||0)+1;this.setData({teamOpen:false,focusOpen:false,selected:null,records:[],memberError:'',memberBusy:false});},
  moreRows(){this.memberRows(true);},
  async memberRows(append){
    if(!canUseView(this)||!this.data.selected||append&&(this.data.memberBusy||this.data.busy||this.data.refreshing))return;
    const gen=this.memberRequest=(this.memberRequest||0)+1,alive=http.sessionGuard(),version=this.version,scope=scopeOf(this);
    const {area,period,kind,selected,asOf}=this.data,authority=readAuthority(apiScope(),area,asOf);
    const key=JSON.stringify([scope,area,kind,selected.id]),retain=this.__memberReady===key;
    const first=append?(this.memberPage||0)+1:1,last=append?first:retain?this.memberPage||1:1;
    this.setData({memberBusy:true,memberError:'',...(!append&&!retain?{records:[],more:false}:{})});
    try{
      let rows=[],more=false,page=first;
      for(;page<=last;page++){
        const d=await http.get('/franchise/home/team/'+selected.id,{area,period,kind,page});
        if(gen!==this.memberRequest||!this.currentView(version,scope)||!alive())return;
        rows=rows.concat(d.rows);more=d.more;
        if(!more||page===last)break;
      }
      this.memberPage=page;this.__memberReady=key;this.setData({records:append?this.data.records.concat(this.decorate(rows)):this.decorate(rows),more,memberBusy:false});
    }catch(e){
      if(deniedRead(this,e,authority,'rows',version,e.msg||e.message||'当前身份无法查看'))return;
      if(gen===this.memberRequest&&this.currentView(version,scope)&&alive())this.setData({memberError:e.msg||e.message||'读取失败',memberBusy:false});
    }
  },
  showFocus(){if(!canUseView(this))return;this.setData({focusOpen:true,teamOpen:false,selected:null});},
  async expandFocus(){
    if(!canUseView(this)||!this.data.focusMore||this.data.focusBusy||this.data.busy||this.data.refreshing)return;
    const {area,period,asOf}=this.data,page=this.focusPage+1,version=this.version,alive=http.sessionGuard(),scope=scopeOf(this);
    const authority=readAuthority(apiScope(),area,asOf);
    this.setData({focusBusy:true,focusError:''});
    try{const d=await Home.teamFocus(area,period,page);
      if(this.currentView(version,scope)&&alive()){this.focusPage=page;this.setData({focus:this.data.focus.concat(this.decorate(d.rows)),focusMore:d.more});}
    }catch(e){
      if(deniedRead(this,e,authority,'rows',version,e.msg||e.message||'当前身份无法查看'))return;
      if(this.currentView(version,scope)&&alive())this.setData({focusError:e.msg||e.message});
    }
    finally{if(this.currentView(version,scope)&&alive())this.setData({focusBusy:false});}
  },
  original(e){
    if(!canUseView(this))return;
    const click=e.currentTarget.dataset;
    if(click.id==null||click.id==='')return;
    // Queued events carry the rendered row, not authority to navigate. Only the current list can resolve it.
    const focus=click.source==='focus',row=focus?this.data.focus.find(item=>sameId(item.id,click.id)):
      click.source==='member'&&this.data.selected&&this.data.records.find(item=>sameId(item.id,click.id)
        &&item.recordKey===click.recordKey&&sameId(item.project_id,click.project)&&sameId(item.node_id,click.node));
    if(!row)return;
    const id=encodeURIComponent(String(row.id)),node=!focus&&row.node_id?encodeURIComponent(String(row.node_id)):'';
    const project=!focus&&row.project_id?encodeURIComponent(String(row.project_id)):'',kind=!focus&&row.kind;
    if(kind==='issue'||kind==='quality'){
      const row=kind==='issue'?'issue='+id:'supply='+node+'&receipt='+id;
      return nav.open('/pages/build/issues/index?project='+project+'&'+row);
    }
    nav.open(this.data.area==='business'?'/pages/workflow/index?view=customer&id='+id:'/pages/build/record/index?id='+(project||id)+(node?'&view=node&nodeId='+node:'&view=overview'));
  }
};
