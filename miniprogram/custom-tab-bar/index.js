const nav=require('../utils/workbench-nav');
const Workspace=require('../utils/workspace-navigation');
Component({
 properties:{activeIndex:{type:Number,value:-1,observer(){this.refresh();}},nested:{type:Boolean,value:false}},
 data:{selected:0,hidden:false,tabs:[],ownerFooter:false},
 lifetimes:{attached(){Workspace.show(this);this.refresh();},detached(){Workspace.hide(this);}},
 pageLifetimes:{show(){Workspace.show(this);this.refresh();},hide(){Workspace.hide(this);}},
 methods:{
  refresh(){if(this.__workspaceHidden)return;const {tabs,ownerFooter}=nav(),pages=getCurrentPages(),route='/'+(pages[pages.length-1]?.route||''),current=tabs.find(t=>t.url===route),selected=this.properties.activeIndex>=0?this.properties.activeIndex:current?current.index:0;
   // 每个页面 onShow 都会走到这里：只提交变化项，不整表重设 tabs，底栏不做无谓重绘。
   const patch={};
   if(JSON.stringify(tabs)!==JSON.stringify(this.data.tabs))patch.tabs=tabs;
   if(selected!==this.data.selected)patch.selected=selected;
   // 老板的原生「我的」需和分包专属栏一致；嵌套原单/项目账保持原样。
   const showOwnerFooter=!!ownerFooter&&!this.properties.nested&&current?.key==='owner-profile';
   if(showOwnerFooter!==this.data.ownerFooter)patch.ownerFooter=showOwnerFooter;
   if(Object.keys(patch).length)this.setData(patch);},
  go(e){return this.switchTab(e);},
  switchTab(e){return Workspace.select(Number(e.currentTarget.dataset.index),this.properties.nested,this.data.selected,this);}
 }
});
