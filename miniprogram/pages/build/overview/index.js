const Period=require('../engineering-period');
const Home=require('../../../utils/home-metrics');
const Nav=require('../../../utils/page-navigation');

Component({
 properties:{active:{type:Boolean,value:false,observer(value){
  if(!this.__attached)return;
  if(value&&!this.__hidden)this.refresh();
  else this.invalidate();
 }}},
 data:{choices:Period.choices,range:'month',dateLabel:'',current:Period.currentTiles(),metrics:Period.unknownTiles(),
  loading:false,currentLoading:false,error:'',currentError:''},
 lifetimes:{
  attached(){this.__attached=true;this.__hidden=false;this.refresh();},
  detached(){this.__attached=false;this.invalidate();}
 },
 pageLifetimes:{
  show(){this.__hidden=false;this.refresh();},
  hide(){this.__hidden=true;this.invalidate();}
 },
 methods:{
  invalidate(){this.__periodRead=null;this.__currentRead=null;this.__window=null;this.__currentDay='';},
  clear(denied=false){
   this.invalidate();
   this.setData({dateLabel:'',current:Period.currentTiles(),metrics:Period.unknownTiles(),loading:false,
    currentLoading:false,error:denied?'当前岗位无法查看工程数据':'',currentError:''});
  },
  scoped(){
   if(!this.__attached||this.__hidden||!this.properties.active)return null;
   const ctx=Period.context();
   if(ctx?.key!==this.__scope){
    this.__scope=ctx?.key;
    this.setData({range:'month'});
    this.clear();
   }
   return ctx;
  },
  alive(ctx,kind,read){
   if(this[kind]!==read||!this.__attached||this.__hidden||!this.properties.active)return false;
   if(ctx.key===Period.context()?.key)return true;
   this.scoped();
   return false;
  },
  refresh(){
   const ctx=this.scoped();if(!ctx)return;
   this.loadCurrent(ctx);return this.loadPeriod(ctx);
  },
  loadCurrent(ctx){
   if(this.__currentRead)return this.__currentRead.promise;
   const read={};this.__currentRead=read;
   const alive=()=>this.alive(ctx,'__currentRead',read);
   this.setData({currentLoading:true,currentError:''});
   read.promise=(async()=>{
    try {
     let result;
     try{result=Period.currentResult(await Period.current(),ctx);}
     catch(e){
      // Old backends still prove the same three live counts. Never use their period/estimate indicators.
      if(!alive()||!Period.unavailable(e))throw e;
      const period=Home.currentPeriod();
      const old=await Home.load('engineering',period);
      const current={};
      for(const key of ['building','preparing','receiving']){
       const value=old?.metrics?.[key]?.total;
       if(!Number.isSafeInteger(value)||value<0)throw Error('当前工程状态响应不完整');
       current[key]=value;
      }
      if(old?.role!=='engineering'||old.period!==period||!Period.calendar(old.asOf))throw Error('当前工程状态不符');
      result={today:old.asOf,tiles:Period.currentTiles(current)};
     }
     if(alive()){this.__currentDay=result.today;this.setData({current:result.tiles,currentLoading:false});}
    }catch(e){if(alive()){
     if(Period.denied(e))this.clear(true);
     else this.setData({current:Period.currentTiles(),currentLoading:false,currentError:'当前工程状态暂不可用'});
    }}finally{if(this.__currentRead===read)this.__currentRead=null;}
   })();
   return read.promise;
  },
  loadPeriod(ctx){
   const range=this.data.range;
   if(this.__periodRead?.range===range)return this.__periodRead.promise;
   const read={range};this.__periodRead=read;this.__window=null;
   const alive=()=>this.alive(ctx,'__periodRead',read)&&this.data.range===range;
   this.setData({dateLabel:'',metrics:Period.unknownTiles(),loading:true,error:''});
   read.promise=(async()=>{
    try{
     const raw=await Period.load(range);if(!alive())return;
     const {window,tiles}=Period.periodResult(raw,ctx,range);
     this.__window=window;
     this.setData({dateLabel:Period.dateLabel(window),metrics:tiles,loading:false,error:''});
    }catch(e){if(alive()){
     if(Period.denied(e))this.clear(true);
     else this.setData({loading:false,error:Period.unavailable(e)?'当前服务暂不支持期间统计':'工程指标暂不可用'});
    }}finally{if(this.__periodRead===read)this.__periodRead=null;}
   })();
   return read.promise;
  },
  select(e){
   const ctx=this.scoped(),range=e.currentTarget.dataset.range;
   if(!ctx||!Period.validRange(range)||range===this.data.range)return;
   this.setData({range});return this.loadPeriod(ctx);
  },
  retry(){return this.refresh();},
  openCurrent(e){
   const ctx=this.scoped(),key=e.currentTarget.dataset.key;
   if(ctx&&this.__currentDay&&!this.data.currentLoading&&this.data.current.some(tile=>tile.key===key&&tile.enabled))
    Nav.open(Home.detailUrl('engineering',key,this.__currentDay.slice(0,7)));
  },
  openPeriod(e){
   const ctx=this.scoped(),key=e.currentTarget.dataset.key,window=this.__window;
   if(ctx&&window&&window.range===this.data.range&&Period.detailKey(key)&&this.data.metrics.some(tile=>tile.key===key&&tile.enabled))
    Nav.open(Period.detailUrl(ctx,key,window));
  }
 }
});
