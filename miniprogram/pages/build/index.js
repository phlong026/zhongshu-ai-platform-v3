const Hub=require('./project-home');
const P=require('../../utils/platform-engineering');
// Keep old links, including their original project, installment and evidence context.
Page({
 data:{failed:false},
 onLoad(o={}){this.entry=o;this.openDestination();},
 openDestination(){
  const o=this.entry||{};
  const project=o.id||o.projectId;
  const view=project&&!['material','collection','site','inspection'].includes(o.view)?Hub.view(o):o.view;
  const target=Hub.url(project,view,o);
  const url=P.online()?target:'/pages/account/index?view=login&return='+encodeURIComponent(target);
  this.setData({failed:false});
  wx.redirectTo({url,fail:()=>this.setData({failed:true})});
 },
 home(){require('../../utils/page-navigation').home();}
});
