// Native page scrolling throughout. Measure a settled viewport, not every scroll event.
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

module.exports = {
  workspaceKey() {
    const d = this.data;
    if (d.workspaceView === 'projects')
      return JSON.stringify(['projects', d.filter, d.keyword.trim(), d.mode, d.destination, d.creating]);
    if (d.workspaceView === 'materials')
      return JSON.stringify(['materials', d.materialState, d.materialKeyword, d.materialProjectFilter]);
    return 'home';
  },
  interruptWorkspaceScroll() {
    // A new touch wins over a late layout callback. This is a passive event,
    // not catchtouchmove: native scrolling and back gestures stay enabled.
    if (this.__restoringScroll) this.cancelWorkspaceScroll();
  },
  cancelWorkspaceScroll() {
    clearTimeout(this.__anchorTimer);
    this.__scrollRevision = (this.__scrollRevision || 0) + 1;
    this.__restoringScroll = false;
  },
  onPageScroll({scrollTop}) {
    if (!this.__workspaceVisible || this.__restoringScroll) return;
    const d = this.data;
    if ((d.workspaceView === 'projects' && d.projectRequestPending && !d.visibleCards.length)
      || (d.workspaceView === 'materials' && d.materialLoading && !d.materialRows.length)) return;
    const key = this.workspaceKey();
    const positions = this.__workspaceScroll;
    const top = Math.max(0, scrollTop || 0);
    const position = {top, expanded:this.data.expandedProjects};
    if (!positions[key] && Object.keys(positions).length >= 12) delete positions[Object.keys(positions)[0]];
    positions[key] = position;
    clearTimeout(this.__anchorTimer);
    if (!top || !selector(this.data.workspaceView) || !wx.createSelectorQuery) return;
    const revision = this.__scrollRevision;
    const valid = () => revision === this.__scrollRevision && this.__workspaceVisible
      && positions === this.__workspaceScroll && positions[key] === position
      && key === this.workspaceKey() && this.__workspaceScope === scope();
    this.__anchorTimer = setTimeout(() => {
      if (!valid()) return;
      measure(this, (current, rows) => {
        if (!valid()) return;
        const anchor = rows.find(row => row.bottom > 0 && row.dataset?.id != null);
        if (!anchor) return;
        if (Number.isFinite(current)) position.top = current;
        position.id = String(anchor.dataset.id);
        if (this.data.workspaceView === 'projects') position.pages = this.__projectPage;
        position.offset = anchor.top;
      });
    }, 90);
  },
  restoreWorkspaceScroll(afterRows = false) {
    const key = this.workspaceKey();
    const mark = this.__workspaceScroll?.[key];
    if (afterRows && !mark?.id) return;
    this.cancelWorkspaceScroll();
    const revision = this.__scrollRevision;
    const current = () => this.__workspaceVisible && revision === this.__scrollRevision
      && this.workspaceKey() === key && this.__workspaceScope === scope();
    // Until the requested filter is rendered, ignore a native clamp-to-zero from
    // the previous list disappearing. Never reuse the previous filter's rows.
    const d = this.data;
    if (mark?.id && !afterRows && (d.workspaceView === 'projects' && d.projectRequestPending && !d.visibleCards.length
      || d.workspaceView === 'materials' && d.materialLoading && !d.materialRows.length)) {
      return;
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
