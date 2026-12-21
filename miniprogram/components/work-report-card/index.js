const { TYPE_TABS } = require('../../utils/work-reports');
const nav = require('../../utils/page-navigation');

Component({
  properties: {
    report: { type: Object, value: null },
    title: { type: String, value: '' }
  },
  data: { tabs: TYPE_TABS },
  methods: {
    switchType(e) {
      const type = e.currentTarget.dataset.type;
      if (!type || type === this.properties.report?.reportType) return;
      this.triggerEvent('typechange', { type });
    },
    retry() {
      this.triggerEvent('retry');
    },
    openDetail() {
      const url = this.properties.report?.card?.detailUrl;
      if (url) nav.open(url);
    },
    openAlert() {
      const url = this.properties.report?.card?.topAlert?.url || this.properties.report?.card?.detailUrl;
      if (url) nav.open(url);
    }
  }
});
