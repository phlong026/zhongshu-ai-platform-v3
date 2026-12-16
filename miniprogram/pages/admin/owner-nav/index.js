const N=require('../../../utils/workbench-nav');
const Workspace=require('../../../utils/workspace-navigation');
// 老板底栏的常态/选中两态图：[常态, 选中]。两态都常驻、只用透明度切换，不换 src，切页时图标不闪。
const ART={home:['/assets/tab-home','/assets/tab-home-active'],profile:['/assets/tab-profile','/assets/tab-profile-active'],business:['/pages/admin/owner-nav/art/business','/pages/admin/owner-nav/art/business-active'],engineering:['/assets/tab-engineering','/assets/tab-engineering-active']};
const art=page=>{const pair=ART[page];if(pair)return {image:pair[0]+'.png',activeImage:pair[1]+'.png'};return {image:page==='finance'?'/assets/money.png':'/pages/admin/assets/chart.png',activeImage:''};};
Component({properties:{active:{type:String,value:'',observer(){this.refresh();}}},data:{tabs:[]},lifetimes:{attached(){Workspace.show(this);this.refresh();},detached(){Workspace.hide(this);}},
 pageLifetimes:{show(){Workspace.show(this);this.refresh();},hide(){Workspace.hide(this);}},methods:{
 // 每个页面 onShow 都会走到这里：tabs 不变时不重设，底栏不做无谓重绘。
 refresh(){if(this.__workspaceHidden)return;const tabs=N().tabs.filter(t=>t.key.startsWith('owner-')).map(t=>({page:t.key.slice(6),...t,...art(t.key.slice(6))}));if(JSON.stringify(tabs)!==JSON.stringify(this.data.tabs))this.setData({tabs});},
 go(e){if(!this.data.tabs.length)this.refresh();const t=this.data.tabs.find(t=>t.page===e.currentTarget.dataset.page);if(t)return Workspace.select(t.index,true,this.data.tabs.find(item=>item.page===this.properties.active)?.index,this);}
}});
