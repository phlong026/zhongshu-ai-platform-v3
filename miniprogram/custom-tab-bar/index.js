const nav=require('../utils/workbench-nav');
const Workspace=require('../utils/workspace-navigation');
Component({
 properties:{activeIndex:{type:Number,value:-1,observer(){this.refresh();}},nested:{type:Boolean,value:false}},
 data:{selected:0,hidden:false,tabs:[]},
 lifetimes:{attached(){Workspace.show(this);this.refresh();},detached(){Workspace.hide(this);}},
 pageLifetimes:{show(){Workspace.show(this);this.refresh();},hide(){Workspace.hide(this);}},
 methods:{
  refresh(){if(this.__workspaceHidden)return;const tabs=nav().tabs,pages=getCurrentPages(),route='/'+(pages[pages.length-1]?.route||''),current=tabs.find(t=>t.url===route),selected=this.properties.activeIndex>=0?this.properties.activeIndex:current?current.index:0;
   // 每个页面 onShow 都会走到这里：只提交变化项，不整表重设 tabs，底栏不做无谓重绘。
   const patch={};
   if(JSON.stringify(tabs)!==JSON.stringify(this.data.tabs))patch.tabs=tabs;
   if(selected!==this.data.selected)patch.selected=selected;
   if(Object.keys(patch).length)this.setData(patch);},
  switchTab(e){return Workspace.select(Number(e.currentTarget.dataset.index),this.properties.nested,this.data.selected,this);}
 }
});
