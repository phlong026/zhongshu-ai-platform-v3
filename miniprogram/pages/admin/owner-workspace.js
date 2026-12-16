const auth = require('../../api/auth');
const apiScope = require('../../utils/api-scope');

const tabIndexes = { home:10, business:11, engineering:12, profile:4 };
function scope() {
  const post = auth.currentApiPost();
  return post?.orgType === 'store' && ['boss', 'owner'].includes(post.roleCode) ? apiScope() : '';
}
const hasOwnerPost = () => ['boss','owner'].includes(auth.currentApiPost()?.roleCode)&&!!apiScope();
const areaOf = value => Object.hasOwn(tabIndexes, value) ? value : 'home';

// Keep each panel's original controller state and requests on its own instance.
function panel(controller) {
  const { data, onLoad, onShow, onHide, onUnload, switchWorkspaceTab, ...actions } = controller;
  const methods = Object.fromEntries(Object.entries(actions).map(([key, action]) => [key, function(...args) {
    if (!this.__ownerPaneVisible)return;
    if (this.__ownerPaneScope!==scope()) {this.syncOwnerPane();return;}
    return action.apply(this,args);
  }]));
  return {
    options:{styleIsolation:'apply-shared'},
    properties:{area:String,active:{type:Boolean,value:false,observer(){ this.syncOwnerPane(); }}},
    data:{...data,ownerPaneReady:false},
    lifetimes:{
      attached(){this.__ownerPaneAttached=true;this.__ownerPaneOnPage=true;this.__ownerPaneScope=scope();this.syncOwnerPane();},
      detached(){this.__ownerPaneAttached=false;this.syncOwnerPane();}
    },
    pageLifetimes:{
      show(){this.__ownerPaneOnPage=true;this.syncOwnerPane();},
      hide(){this.__ownerPaneOnPage=false;this.syncOwnerPane();}
    },
    methods:{
      ...methods,
      syncOwnerPane(){
        const sameScope=!!this.__ownerPaneScope&&this.__ownerPaneScope===scope();
        const visible=!!(this.__ownerPaneAttached&&this.__ownerPaneOnPage&&this.properties.active&&sameScope);
        if (this.__ownerPaneAttached&&!sameScope&&this.data.ownerPaneReady) this.setData({ownerPaneReady:false});
        if (visible===this.__ownerPaneVisible) return;
        const wasVisible=this.__ownerPaneVisible;
        this.__ownerPaneVisible=visible;
        if (!visible) {
          if (wasVisible) onHide?.call(this);
          return;
        }
        if (!this.__ownerPaneLoaded) {
          this.__ownerPaneLoaded=true;
          onLoad?.call(this,{area:this.properties.area});
        }
        onShow?.call(this);
        if (!this.data.ownerPaneReady) this.setData({ownerPaneReady:true});
      }
    }
  };
}

module.exports={tabIndexes,areaOf,scope,hasOwnerPost,panel};
