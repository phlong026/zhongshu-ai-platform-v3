const crm = require('../../api/franchise/crm');
const http = require('../../api/http');
const LEVELS = [
  {key:'province',label:'省／自治区',placeholder:'请选择省／自治区',length:2},
  {key:'city',label:'市',placeholder:'请先选择省',length:4},
  {key:'district',label:'区／县',placeholder:'请先选择市',length:6},
  {key:'town',label:'乡镇／街道',placeholder:'请先选择区／县',length:9},
  {key:'village',label:'村／社区',placeholder:'请先选择乡镇／街道',length:12}
];
function signature(value) {
  return JSON.stringify(LEVELS.map(level=>value[level.key]||'').concat(value.regionCode||''));
}
Component({
  properties:{value:{type:Object,value:{},observer:'syncValue'},disabled:Boolean,required:Boolean,invalidKey:String},
  data:{rows:[],error:'',manualVillage:false},
  lifetimes:{
    attached(){this._ready=true;this._cache={};this.syncValue(this.data.value);},
    detached(){this._ready=false;this._generation=(this._generation||0)+1;}
  },
  methods:{
    syncValue(value){
      if(!this._ready||signature(value||{})===this._signature)return;
      this._signature=signature(value||{});this.load(value||{});
    },
    async load(value){
      const generation=this._generation=(this._generation||0)+1;
      const session=http.sessionGeneration();
      const alive=()=>this._ready&&generation===this._generation&&session===http.sessionGeneration();
      const rows=LEVELS.map(level=>({...level,options:[],index:0,selected:value[level.key]||'',disabled:true,loading:false}));
      this.setData({rows,error:'',manualVillage:false});
      let parentCode='';
      try{
        for(let index=0;index<rows.length;index++){
          rows[index].loading=true;this.setData({rows});
          const options=this._cache[parentCode]||await crm.regions.children(parentCode);
          if(!alive())return;
          this._cache[parentCode]=options;
          const row=rows[index];row.loading=false;row.options=options;row.disabled=!options.length;
          row.placeholder='请选择'+row.label;
          const code=String(value.regionCode||'').slice(0,row.length);
          let selected=options.findIndex(option=>String(option.code)===code);
          if(selected<0)selected=options.findIndex(option=>option.name===value[row.key]);
          if(selected>=0)row.selected=options[selected].name;
          row.index=Math.max(0,selected);
          this.setData({rows,manualVillage:index===4&&!options.length});
          if(selected<0)break;
          parentCode=String(options[selected].code);
        }
      }catch(error){
        if(alive()){rows.forEach(row=>{row.loading=false;});this.setData({rows,error:error.message||'地址选项加载失败，请重试'});}
      }
    },
    choose(event){
      if(this.data.disabled)return;
      const index=Number(event.currentTarget.dataset.level),row=this.data.rows[index];
      const option=row&&row.options[Number(event.detail.value)];if(!option)return;
      const value={...this.data.value,regionCode:String(option.code)};
      LEVELS.forEach((level,i)=>{value[level.key]=i<index?this.data.rows[i].selected:i===index?option.name:'';});
      this._signature=signature(value);this.triggerEvent('change',{value});this.load(value);
    },
    manual(event){
      const value={...this.data.value,village:event.detail.value};
      this._signature=signature(value);this.triggerEvent('change',{value});
    },
    valueForSave(value){
      const code=String(value.regionCode||'');
      if(!/^(?:\d{9}|\d{12})$/.test(code))return value;
      const {rows,manualVillage}=this.data;
      if(!rows.length||rows.some(row=>row.loading))return null;
      const resolved=code.length===9&&manualVillage?rows.slice(0,-1):rows;
      if(resolved.some(row=>String(row.options[row.index]?.code||'')!==code.slice(0,row.length)))return value;
      // 只同步同一码下已经回显的名称，保留用户编辑的详细地址及手填村名。
      return {...value,...Object.fromEntries(resolved.map(row=>[row.key,row.selected]))};
    },
    focus(){this.triggerEvent('fieldfocus',{manual:true});},
    blur(){this.triggerEvent('fieldblur');},
    measureManualField(callback){this.createSelectorQuery().select('.address-manual').boundingClientRect(callback).exec();},
    measureRequiredField(key,callback){this.createSelectorQuery().select('#address-required-'+(key==='village'&&this.data.manualVillage?'manual':key)).boundingClientRect(callback).exec();},
    retry(){this.load(this.data.value||{});}
  }
});
