// The native tab and finance workspace share the same profile content and actions.
const A = require('../../utils/account');
const O = require('../../utils/organization');
const M = require('../../utils/platform-messages');
const http = require('../../api/http');
const auth = require('../../api/auth');
const announcements = require('../../api/announcements');
const Learning = require('../../utils/learning-catalog');
const Profile = require('../../utils/platform-profile');
const apiScope = require('../../utils/api-scope');
const { canViewAllStores } = require('../../utils/store-map-access');

const TEAM = { 'sales-lead': ['业务团队', 'business-team'], 'project-manager': ['工程团队', 'engineering-team'], 'finance-lead': ['财务管理', 'finance-team'], owner: ['门店团队与交接', 'staff'] };
const account = (view, extra = '') => '/pages/account/index?view=' + view + extra;
const ACTIONS = {
  login: () => account('login'), profile: () => account('profile'), messages: () => account('messages'),
  settings: () => '/pages/account/settings/index',
  announcements: () => '/pages/account/announcements/index',
  performance: (engineering, id, owner) => '/pages/admin/tasks/index?view=' + (owner ? 'team' : 'mine'),
  identity: () => account('identity'), help: () => account('help'), privacy: () => account('privacy'), policy: () => account('policy'), agreement: () => account('agreement'),
  services: () => account('services'), selection: () => account('selection'),
  storeMap: () => '/pages/account/store-map/index',
  academy: () => account('learning', '&entry=academy'),
  learning: eng => account('learning', eng ? '&category=' + encodeURIComponent('工程') : ''),
  resources: eng => account('learning', '&tab=' + encodeURIComponent('资料') + (eng ? '&category=' + encodeURIComponent('工程') : '')),
  course: (eng, id) => account('course', id ? '&id=' + encodeURIComponent(id) : '')
};
// actions that need a signed-in account
const LOGIN_ONLY = ['profile','messages','announcements','performance','services','selection','storeMap','academy','learning','resources','course'];
const ADMIN_LINKS = { '公告管理':'/platform-announcements', '加盟商名录':'/platform-org/onboard', '账号与岗位':'/platform-org/onboard' };
const ADMIN_GUIDANCE = {
  '公告管理': '请在浏览器登录平台管理台办理公告发布和下架。',
  '加盟商名录': '请在浏览器使用有加盟商名录权限的管理台账号登录，再打开「加盟商名录」标签。',
  '账号与岗位': '请在浏览器使用已授权的管理台账号登录，在「已开通组织 → 详情 → 成员与岗位」查看账号与任职。可办理的操作以管理台权限为准。'
};
const emptyCourse = () => ({ courseId: '', courseTitle: '', courseSummary: '', courseImage: '', progress: { completed: 0, total: 0, percent: 0 } });
const denied = error => error && (error.postInvalid || [401,403].includes(Number(error.code)));
const profileScope = () => {
  const key = apiScope();
  return key && JSON.stringify([key, auth.currentApiPost()?.brandId]);
};
const emptyPrivate = () => ({ ...emptyCourse(), name: '', avatar: Profile.emptyProfile().avatar, unread: 0, role: '', company: '',
  identityOrganization: '', identityRole: '', announcementTitle: '', entries: [], managementEntries: [], profileLoading: false, learningLoading: false,
  showAdminMap:false, showStoreMap:false, headquartersProfile:false });

// Logged-in, guest and identity-gated are distinct. Never render guest or old role
// menus while recovering an assignment; all profile hosts pass loggedIn to the template.
function profileBar(page) { return page.getTabBar?.() || page.selectComponent?.('#finance-desk-nav'); }
function showProfileGate(page, loading, message, hideBar=true) {
  page.__profileFlight=null;
  page.__profileKey='';
  page.__courseCover='';
  page.apiUnread=0;
  const bar=profileBar(page);
  if(!hideBar)bar?.refresh?.();
  bar?.setData({hidden:hideBar,selected:4});
  page.setData({ ...emptyPrivate(), loggedIn:null, profileLoading:loading, profileError:message,
    ownerProfile:false, engineeringProfile:false, showStoreServices:false, learningAvailable:false });
}
function enterRecoveredProfileWorkspace(page, recovery) {
  if(page.__profileHidden)return;
  const scope=profileScope();
  // 详情期间若用户另行换岗或换号，不把已失效的恢复结果当成新导航意图。
  if(!scope||scope!==recovery.targetScope){
    page.__profileRecovery=null;
    return page.onShow();
  }
  if(recovery.landing)return;
  const post=http.token()&&auth.currentApiPost();
  if(!post||String(post.postId)!==String(http.currentPostId())||String(post.postId)===recovery.id)
    return showProfileGate(page,false,'请核对工作身份后重试');
  const target=O.navigation(O.apiContext(post)).tabs[0];
  if(target.native&&target.url==='/'+page.route){
    page.__profileRecovery=null;
    return page.onShow();
  }
  const landing=recovery.landing={};
  const current=()=>page.__profileRecovery===recovery&&recovery.landing===landing&&profileScope()===scope;
  const options={url:target.url,success(){
    if(current())page.__profileRecovery=null;
  },fail(){
    if(!current())return;
    recovery.landing=null;
    if(!page.__profileHidden)showProfileGate(page,false,'新工作台打开失败，请重新进入');
  }};
  try { return target.native?wx.switchTab(options):wx.reLaunch(options); }
  catch (_) { options.fail(); }
}
function handleProfilePostRecovery({phase,status,invalidPostId,visible}) {
  const id=String(invalidPostId||'');
  if(phase==='begin'){
    if(!id||this.__profileHidden||!http.token()||String(http.currentPostId())!==id)return;
    this.__profileRecovery={id,status:'pending',originalScope:profileScope()};
    showProfileGate(this,true,'正在确认工作身份…');
    return;
  }
  const recovery=this.__profileRecovery;
  if(!recovery||recovery.id!==id)return;
  recovery.status=status;
  if(status==='switched')recovery.targetScope=profileScope();
  if(!visible||this.__profileHidden)return;
  if(status==='switched')return enterRecoveredProfileWorkspace(this,recovery);
  showProfileGate(this,false,status==='retry'?'身份暂未核实，请重试':'当前工作身份已变化，请重新进入');
}
function retryProfileWorkspace(page) {
  const recovery=page.__profileRecovery;
  if(page.data.profileLoading||recovery?.landing)return;
  if(!http.token())return require('../../utils/page-navigation').open(account('login'));
  if(recovery?.status==='retry'&&recovery.originalScope===profileScope()&&recovery.id===String(http.currentPostId()))
    return auth.recoverPostInvalid(recovery.id).catch(()=>{});
  if(recovery?.status==='switched')return enterRecoveredProfileWorkspace(page,recovery);
  return require('../../utils/page-navigation').open(account('identity'));
}

function managementEntries(a) {
  if (!a.active) return [];
  if (a.api && a.orgType === 'headquarters' && a.role === 'hq-admin') return [
    { text:'加盟商管理', admin:'加盟商名录', icon:'/assets/account-shop.jpg' },
    { text:'账号与岗位', admin:'账号与岗位', icon:'/assets/icons/profile-users.svg' },
    { text:'品牌地图', action:'storeMap', icon:'/assets/icons/map-pin.svg' },
    { text:'公告管理', admin:'公告管理', icon:'/assets/icons/profile-file-text.svg' }
  ];
  const X = require('../../utils/access');
  if (X.isBoss(a)) {
    if (a.api) {
      const items = [{ text: '成员与权限', url: account('api-members'), icon: '/assets/icons/profile-users.svg' }];
      if (a.orgType === 'store' && a.role === 'boss') {
        items.unshift({ text: '加盟商资料', url: '/pages/account/store-profile/index', icon: '/assets/account-shop.jpg' });
        items.unshift({ text: '提成规则', url: '/pages/admin/commission/index?from=owner-profile', icon:'/assets/management-receipt.jpg' });
      }
      return items;
    }
    // [2026-12-01 收敛，审计 raw/05 D-37] 本地（非 API）老板身份的管理入口已随平台化收口退役：
    // 审批设置/我的规矩/门店资料/操作记录在 owner-page 均为「暂未接入平台」降级桩（且旧落点曾
    // 错位到财务台），成员与权限需 API 会话。组织管理入口以 API 岗位分支为准（上方 a.api 分支）。
    return [];
  }
  return [];
}

function entries(a) {
  if (!a.active) return [];
  if (a.api) {
    if (O.headquartersReader(a)) return [];
    if (require('../../utils/access').isBoss(a)) return [];
    if (a.role === 'sales-lead') return [{ text:'客户与责任转交', url:'/pages/customers/index', icon:'/assets/icons/profile-users.svg' }];
  }
  if (require('../../utils/access').isBoss(a)) return [{ text: '我的团队', url: '/pages/admin/detail/index?view=team' }];
  if (a.role === 'hq-design-admin' && a.orgType === 'headquarters') return [{ text: '历史设计计价规则', url: '/pages/workflow/commission/index?view=pricing' }];
  const team = a.api ? null : TEAM[a.role];
  if (a.api && a.orgType==='store' && ['finance','finance-lead'].includes(a.role)) return [
    { text:'薪酬核算',url:'/pages/admin/payroll/index',icon:'/pages/admin/assets/finance-payroll.png' }
  ];
  if (['finance','finance-lead'].includes(a.role)) return (team ? [{ text: team[0], url: '/pages/admin/index?view=' + team[1] }] : []).concat([{ text:'项目回款提成', url:'/pages/admin/commission/index?from=finance-profile', icon:'/assets/management-receipt.jpg' }]);
  // the business lead also hands customers over between salespeople (single or batch) from here
  return team ? [{ text: team[0], url: '/pages/admin/index?view=' + team[1] }].concat(a.role === 'sales-lead' ? [{ text: '责任转交', url: '/pages/workflow/index?view=transfer' }] : []) : [];
}

module.exports = function (tabIndex) {
  return {
    data: { loggedIn: false, name: '', role: '', company: '', avatar: '/assets/account-avatar.jpg', profileLoading: false, profileError: '', unread: 0, announcementTitle: '', ...emptyCourse(), learningAvailable: false, learningLoading: false, learningError: '', engineeringProfile: false, ownerProfile: false, headquartersProfile: false, showStoreServices: false, entries: [], managementEntries: [] },
    logout() { return require('../../utils/session-actions').logout(); },
    openHeadquartersQuery() {
      const post = auth.currentApiPost();
      if (!profileScope() || !canViewAllStores(post) || post.roleCode !== 'hq-admin') return;
      return require('../../utils/page-navigation').open('/pages/headquarters/index?section=overview');
    },
    onHide() { this.__profileHidden = true; this.__profileFlight = null; },
    onUnload() { this.onHide(); },
    onShow() {
      this.profilePostRecovery=handleProfilePostRecovery;
      this.__profileHidden=false;
      const apiPost=http.token()?auth.currentApiPost():null, recovery=this.__profileRecovery;
      if(recovery){
        if(recovery.status==='switched'&&http.token())return enterRecoveredProfileWorkspace(this,recovery);
        if(recovery.status==='pending'&&recovery.originalScope===profileScope())return showProfileGate(this,true,'正在确认工作身份…');
        if(recovery.status==='retry'&&recovery.originalScope===profileScope()&&recovery.id===String(http.currentPostId()))
          return showProfileGate(this,false,'身份暂未核实，请重试');
        this.__profileRecovery=null;
      }
      if(apiPost&&!Object.hasOwn(O.roles,apiPost.roleCode))
        return showProfileGate(this,false,'当前岗位工作台暂未开放，可切换其他工作身份',false);
      // 已知历史任职仍有本人资料和原已开放入口（例如旧设计行政的计价查询）。
      const workbenchUnavailable=!!apiPost&&!O.enabled(apiPost.orgType,apiPost.roleCode);
      const s = A.load(), c = A.company(s), a = A.access.context(s);
      const key = profileScope(), sameScope = !!key && key === this.__profileKey;
      if (!sameScope) { this.__profileFlight = null; this.__courseCover = ''; this.apiUnread = 0; this.__profileDenied = false; }
      this.__profileKey = key;
      const bar = this.getTabBar && this.getTabBar();
      if (bar) { bar.refresh && bar.refresh(); bar.setData({ selected: tabIndex, hidden: false }); }
      if (this.__profileFlight) return this.__profileFlight.promise;
      const apiLoggedIn = !!apiPost, loggedIn = s.session.loggedIn || apiLoggedIn;
      const actor = apiLoggedIn ? { ...O.apiContext(apiPost), companyId: apiPost.orgId } : a;
      const storeProfile = actor.orgType === 'store', showAdminMap = canViewAllStores(apiPost);
      const headquartersProfile = !!(actor.active && actor.api && showAdminMap && actor.role === 'hq-admin');
      const engineeringProfile = apiLoggedIn ? ['engineer','project-manager'].includes(apiPost.roleCode) : !!(a.active && O.has(a.role,'engineer'));
      const ownerProfile = apiLoggedIn ? ['boss','owner'].includes(apiPost.roleCode) : !!(a.active && require('../../utils/access').isBoss(a));
      const courses = Learning.coursesFor(actor.active ? actor.role : '');
      const course = apiLoggedIn ? null : loggedIn
        ? (ownerProfile && courses.find(item => item.id === 'management')) || courses[0] || null
        : Learning.courses.find(item => item.id === 'ai-video') || null;
      const company = apiLoggedIn ? (apiPost.orgName || '') : (c ? c.name : '');
      const role = apiLoggedIn ? (O.roles[apiPost.roleCode] || apiPost.roleCode) : (A.roles[s.session.role] || '');
      this.setData({
        identityOrganization: Profile.compactIdentity(company,''), identityRole: headquartersProfile ? '总部管理员' : role === '总部管理员' ? '平台管理员' : role === '工程人员' ? '工程' : role,
        ...(sameScope ? {} : { ...emptyCourse(), announcementTitle: '', courseId: course ? course.id : '',
          courseTitle: course ? course.name : '', courseImage: course ? (loggedIn ? course.image : '/assets/profile-management-course.jpg') : '', progress: { completed: 0, total: course ? course.lessons : 0, percent: 0 } }),
        learningAvailable: storeProfile || apiLoggedIn || !!course, learningLoading: apiLoggedIn, learningError: '',
        engineeringProfile, ownerProfile, headquartersProfile, loggedIn, showStoreServices: !loggedIn || storeProfile || (actor.orgType === 'headquarters' && !showAdminMap),
        showAdminMap, showStoreMap: !loggedIn || storeProfile || showAdminMap,
        entries: entries(actor), managementEntries: workbenchUnavailable?[]:managementEntries(actor), workbenchUnavailable,
        name: this.__profileDenied ? '' : s.profile.name, avatar: this.__profileDenied ? Profile.emptyProfile().avatar : s.profile.avatar, profileLoading: !!http.token(), profileError: '', role,
        company: apiLoggedIn ? (apiPost.orgName || '当前组织') : (c ? require('../../utils/access').rawBook(a.companyId)?.managementSettings?.company?.displayName || c.name : '未选择公司'),
        unread: apiLoggedIn ? (this.apiUnread || 0) : M.totalUnread(A.scoped(s,s.messages).filter(x => !x.read).length,0)
      });
      if (!http.token()) return;
      const flight = this.__profileFlight = {};
      const alive = () => {
        if (this.__profileHidden || this.__profileFlight !== flight) return false;
        if (profileScope() !== key) { this.__profileFlight = null; this.setData({ ...emptyPrivate(), loggedIn: !!http.token() }); return false; }
        return true;
      };
      const profileUserId = http.currentUserId();
      const clearProfile = () => { this.__profileDenied = true; A.mutate(s => { s.profile = Profile.emptyProfile(profileUserId); }); };
      const failed = (error, patch, reset) => {
        if (!alive()) return;
        if (error && error.postInvalid) { clearProfile(); this.__profileFlight = null; this.apiUnread = 0; this.setData(emptyPrivate()); return; }
        this.setData({ ...patch, ...(denied(error) ? reset : {}) });
      };
      const profileRead = http.get('/platform/profile/mine').then(remote => {
        if (!alive()) return;
        const profile = Profile.mergeProfile(A.load().profile,remote,profileUserId);
        A.mutate(s => { s.profile = profile; });
        this.__profileDenied = false;
        this.setData({ name: profile.name, avatar: profile.avatar, profileLoading: false, profileError: '' });
      }).catch(error => {
        if (alive() && denied(error)) clearProfile();
        failed(error, { profileLoading: false, profileError: '资料暂未加载，请进入个人资料重试' }, { name: '', avatar: Profile.emptyProfile().avatar });
      });
      const unreadRead = http.get('/platform/messages/center/summary').then(r => {
        if (!alive()) return;
        this.apiUnread = (r && r.count) || 0;
        this.setData({ unread: this.apiUnread, unreadError: '' });
      }).catch(error => {
        if (alive() && denied(error)) this.apiUnread = 0;
        failed(error, { unreadError: '消息未能加载，请进入消息中心重试' }, { unread: '—' });
      });
      const announcementRead = apiPost && String(apiPost.postId) === String(http.currentPostId() || '')
        ? announcements.page(1, 1).then(result => {
          if (!alive()) return;
          const row = Array.isArray(result?.list) && result.list[0];
          this.setData({ announcementTitle: row?.status === 'PUBLISHED' && typeof row.title === 'string' ? row.title.trim() : '' });
        }).catch(error => failed(error, { announcementTitle: '' }, { announcementTitle: '' }))
        : Promise.resolve();
      const training = require('../../api/training');
      const courseRead = apiPost ? training.courses('').then(rows => {
        if (!alive()) return;
        const available = Array.isArray(rows) ? rows : Array.isArray(rows && rows.list) ? rows.list : [];
        const next = available.find(c => c.completed > 0 && c.percent < 100) || available.find(c => (['boss','owner'].includes(apiPost.roleCode) || headquartersProfile) && c.category === '经营管理') || available[0];
        const cover = next ? JSON.stringify([next.id,next.coverVersionId]) : '';
        const fallback = next?.category === '经营管理' ? '/assets/profile-management-course.jpg' : A.courseImage;
        const image = cover && cover === this.__courseCover ? this.data.courseImage : fallback;
        this.__courseCover = cover;
        this.setData({ learningLoading: false, courseId: next ? next.id : '',
          courseTitle: next ? next.title : '', courseSummary: next ? String(next.summary || next.category || '') : '', courseImage: next ? image : '',
          progress: { completed: next ? next.completed : 0, total: next ? next.lessons : 0, percent: next ? next.percent : 0 } });
        if (next && next.coverVersionId) return training.ticket(next.id,next.coverVersionId,'poster').then(async t => {
          if (!alive()) return;
          const image = await new Promise((resolve,reject) => wx.getImageInfo({ src: training.url(t), success: resolve, fail: reject }));
          if (alive() && image.path) this.setData({ courseImage: image.path });
        }).catch(error => failed(error, {}, { courseImage: '' }));
      }).catch(error => failed(error, { learningLoading: false, learningError: '课程未能加载，请进入课程中心重试' }, emptyCourse())) : Promise.resolve();
      return flight.promise = Promise.all([profileRead,unreadRead,courseRead,announcementRead]).finally(() => { if (this.__profileFlight === flight) this.__profileFlight = null; });
    },
    open(e) {
      const d = e.currentTarget.dataset;
      if (this.data.loggedIn===null) {
        if(d.action==='retryProfileWorkspace')return retryProfileWorkspace(this);
        return;
      }
      if (d.admin) return openAdmin(d.admin);
      // entries carry a ready-made url; everything else is a named action (or, from older callers, a raw account view)
      let target = d.url;
      if (!target) {
        const action = d.action || (ACTIONS[d.view] ? d.view : ''), eng = this.data.engineeringProfile;
        if (action === 'performance' && this.data.workbenchUnavailable) return;
        if (action === 'settings' && (!this.data.headquartersProfile || this.__profileKey !== profileScope())) return;
        if (action === 'storeMap' && !this.data.showStoreMap || action === 'performance' && this.data.showAdminMap) return;
        if (['services','selection','academy'].includes(action) && !this.data.showStoreServices) return;
        target = ACTIONS[action] ? ACTIONS[action](eng, d.id || (action === 'course' ? this.data.courseId : ''), this.data.ownerProfile) : d.view ? account(d.view, d.id ? '&id=' + encodeURIComponent(d.id) : '') : '';
        if (!this.data.loggedIn && (LOGIN_ONLY.includes(action) || ['profile','messages','orders','personal-performance'].includes(d.view))) {
          if (action === 'course' || action === 'learning') target = '/pages/account/training/index';
          if (action === 'academy') target = '/pages/account/training/index?entry=academy';
          target = account('login', '&return=' + encodeURIComponent(target));
        }
      }
      if (target) require('../../utils/page-navigation').open(target);
    }
  };
};

function openAdmin(label) {
  const scope = profileScope(), post = auth.currentApiPost();
  if (!scope || !canViewAllStores(post) || post.roleCode !== 'hq-admin' || !Object.hasOwn(ADMIN_LINKS,label)) return;
  const raw = require('../../config/env').ADMIN_WEB_BASE;
  const parts = typeof raw === 'string' && /^(https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?)((?:\/[A-Za-z0-9_-]+)*)(?:\/)?$/.exec(raw.trim());
  const origin = parts && require('../../utils/fr-web-link').normalizeHost(parts[1]);
  if (!origin) return wx.showToast({title:'管理台地址未配置，请联系平台管理员',icon:'none'});
  const address = origin + parts[2] + ADMIN_LINKS[label];
  wx.showModal({ title:label, content:ADMIN_GUIDANCE[label], confirmText:'复制地址',
    success:res => { if (res.confirm && scope === profileScope()) wx.setClipboardData({data:address}); }
  });
}
