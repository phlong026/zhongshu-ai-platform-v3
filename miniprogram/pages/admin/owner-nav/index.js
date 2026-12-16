const N=require('../../../utils/workbench-nav');
const Workspace=require('../../../utils/workspace-navigation');
Component({properties:{active:{type:String,value:'',observer(){this.refresh();}}},data:{tabs:[],compactOwnerFooter:false},lifetimes:{attached(){Workspace.show(this);this.refresh();},detached(){Workspace.hide(this);}},
 pageLifetimes:{show(){Workspace.show(this);this.refresh();},hide(){Workspace.hide(this);}},methods:{
 // 每个页面 onShow 都会走到这里：tabs 不变时不重设，底栏不做无谓重绘。
 refresh(){if(this.__workspaceHidden)return;const nav=N(),tabs=nav.tabs.filter(t=>t.key.startsWith('owner-')).map(t=>({page:t.key.slice(6),...t})),compactOwnerFooter=!!nav.compactOwnerFooter;const patch={};if(JSON.stringify(tabs)!==JSON.stringify(this.data.tabs))patch.tabs=tabs;if(compactOwnerFooter!==this.data.compactOwnerFooter)patch.compactOwnerFooter=compactOwnerFooter;if(Object.keys(patch).length)this.setData(patch);},
 go(e){if(!this.data.tabs.length)this.refresh();const t=this.data.tabs.find(t=>t.page===e.currentTarget.dataset.page);if(t)return Workspace.select(t.index,true,this.data.tabs.find(item=>item.page===this.properties.active)?.index,this);}
}});
