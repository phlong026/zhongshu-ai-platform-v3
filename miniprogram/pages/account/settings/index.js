const auth = require('../../../api/auth');
const http = require('../../../api/http');
const apiScope = require('../../../utils/api-scope');
const navigation = require('../../../utils/page-navigation');

Page({
  data: { allowed: false },
  onLoad() { this.openingScope = apiScope(); },
  onShow() { this.checkAccess(); },
  checkAccess() {
    const post = auth.currentApiPost();
    const allowed = !!(this.openingScope && this.openingScope === apiScope()
      && post?.orgType === 'headquarters' && post.roleCode === 'hq-admin'
      && String(post.postId) === String(http.currentPostId()) && String(post.userId) === http.currentUserId()
      && (post.tenantId == null || String(post.tenantId) === String(http.tenantId())));
    this.setData({ allowed });
    if (!allowed) wx.switchTab({ url: '/pages/profile/index' });
    return allowed;
  },
  openPrivacy() {
    if (this.checkAccess()) navigation.open('/pages/account/index?view=privacy');
  }
});
