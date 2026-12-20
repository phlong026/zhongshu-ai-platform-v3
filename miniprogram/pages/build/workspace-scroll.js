// Native page scrolling throughout. Measure once per list layout, not on every frame.
// These small, page-local bookmarks are never persisted or shared across roles.
const scope = require('./workspace-scope');
const selector = view => view === 'projects' ? '.eng-project-anchor'
  : view === 'materials' ? '.material-supply' : '';

function measure(page, done) {
  const target = selector(page.data.workspaceView);
  if (!target || !wx.createSelectorQuery) return done(null, []);
  const q = page.createSelectorQuery?.() || wx.createSelectorQuery();
  q.selectViewport().scrollOffset();
  q.selectAll(target).boundingClientRect();
  q.exec(([viewport, rows]) => done(viewport?.scrollTop, rows || []));
}

// Rows are in vertical document order. Reuse their absolute positions while
// the layout is unchanged, even when the user scrolls and immediately leaves.
function pin(layout) {
  const {rows, latest} = layout;
  if (!rows) return;
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].bottom <= latest.top) lo = mid + 1;
    else hi = mid;
  }
  const anchor = rows[lo];
  if (!anchor) return;
  latest.id = anchor.id;
  latest.offset = anchor.top - latest.top;
  if (layout.pages) latest.pages = layout.pages;
}

module.exports = {
  onResize() { this.__anchorLayout = null; },
  workspaceKey() {
    const d = this.data;
    if (d.workspaceView === 'projects')
      return JSON.stringify(['projects', d.filter, d.keyword.trim(), d.mode, d.destination, d.creating]);
    if (d.workspaceView === 'materials')
      return JSON.stringify(['materials', d.materialState, d.materialKeyword, d.materialProjectFilter]);
    return d.workspaceView==='profile'?'profile':'home';
  },
  interruptWorkspaceScroll() {
    this.markProjectInteraction?.();
    // A new touch wins over a late layout callback. This is a passive event,
    // not catchtouchmove: native scrolling and back gestures stay enabled.
    this.__scrollTouch = (this.__scrollTouch || 0) + 1;
    if (this.__restoringScroll) this.cancelWorkspaceScroll();
  },
  cancelWorkspaceScroll() {
    this.__anchorLayout = null;
    this.__scrollRevision = (this.__scrollRevision || 0) + 1;
    this.__restoringScroll = false;
  },
  onPageScroll({scrollTop}) {
    if (this.data.workspaceView === 'projects') this.markProjectInteraction?.();
    if (!this.__workspaceVisible || this.__restoringScroll) return;
    const d = this.data;
    if ((d.workspaceView === 'projects' && d.projectRequestPending && !d.visibleCards.length)
      || (d.workspaceView === 'materials' && d.materialLoading && !d.materialRows.length)) return;
    const key = this.workspaceKey();
    const positions = this.__workspaceScroll;
    const top = Math.max(0, scrollTop || 0);
    const position = {top, view:d.workspaceView, expanded:d.expandedProjects};
    if (!positions[key] && Object.keys(positions).length >= 12) delete positions[Object.keys(positions)[0]];
    positions[key] = position;
    if (!top || !selector(d.workspaceView) || !wx.createSelectorQuery) return;
    const projects = d.workspaceView === 'projects';
    const field = projects ? 'visibleCards' : 'materialRows';
    const items = d[field];
    const error = projects ? d.error : d.materialError;
    const cached = this.__anchorLayout;
    if (cached && cached.key === key && cached.items === items && cached.error === error) {
      cached.latest = position;
      return pin(cached);
    }
    const visit = this.__workspaceVisit;
    const layout = {key, items, error, latest:position, pages:projects ? this.__projectPage : d.materialPage};
    this.__anchorLayout = layout;
    // A late measurement after an intra-page Tab switch may only complete the
    // original bookmark. It never scrolls, and cannot cross hide/show or roles.
    measure(this, (current, rows) => {
      const active = this.__anchorLayout === layout;
      if (active) this.__anchorLayout = null;
      if (!this.__workspaceVisible || visit !== this.__workspaceVisit
        || positions !== this.__workspaceScroll || positions[key] !== layout.latest
        || this.data[field] !== items || this.__workspaceScope !== scope()
        || !Number.isFinite(current)) return;
      layout.rows = rows.filter(row => row.dataset?.id != null && row.bottom > row.top)
        .map(row => ({id:String(row.dataset.id),top:current + row.top,bottom:current + row.bottom}));
      if (!layout.rows.length) return;
      if (active) this.__anchorLayout = layout;
      pin(layout);
    });
  },
  restoreWorkspaceScroll(afterRows = false) {
    const key = this.workspaceKey();
    let mark = this.__workspaceScroll?.[key];
    if (afterRows && !mark?.id) return;
    this.cancelWorkspaceScroll();
    const revision = this.__scrollRevision;
    const current = () => this.__workspaceVisible && revision === this.__scrollRevision
      && this.workspaceKey() === key && this.__workspaceScope === scope();
    // Until the requested filter is rendered, ignore a native clamp-to-zero from
    // the previous list disappearing. Never reuse the previous filter's rows.
    const d = this.data;
    if (mark?.id && !afterRows && (d.workspaceView === 'projects' && d.projectRequestPending && !d.visibleCards.length
      || d.workspaceView === 'materials' && !d.materialPage)) {
      return;
    }
    if (afterRows && mark?.id) {
      const projects = d.workspaceView === 'projects';
      const list = projects ? d.visibleCards : d.materialRows;
      if (!list.some(row => String(projects ? row.id : row.supplyId) === mark.id)) {
        // A removed/out-of-range row is not the item now at the same offset.
        delete this.__workspaceScroll[key];
        mark = null;
      }
    }
    this.__restoringScroll = true;
    wx.nextTick(() => {
      const stillActive = () => {
        if (current()) return true;
        if (revision === this.__scrollRevision) this.__restoringScroll = false;
        return false;
      };
      if (!stillActive()) return;
      const apply = (top, rows) => {
        if (!stillActive()) return;
        const anchor = mark?.id && rows.find(row => String(row.dataset?.id) === mark.id);
        const target = anchor && Number.isFinite(top)
          ? Math.max(0, top + anchor.top - mark.offset) : mark?.top || 0;
        this.__restoringScroll = false;
        if (!Number.isFinite(top) || Math.abs(target - top) > 0.5)
          wx.pageScrollTo({scrollTop:target, duration:0});
      };
      if (mark?.id) measure(this, apply);
      else apply(null, []);
    });
  }
};
