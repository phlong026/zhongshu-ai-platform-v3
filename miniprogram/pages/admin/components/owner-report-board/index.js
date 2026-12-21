const { TYPE_TABS } = require('../../../../utils/work-reports');
const nav = require('../../../../utils/page-navigation');

Component({
  properties: {
    report: { type: Object, value: null }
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
    openLine(e) {
      const url = e.currentTarget.dataset.url;
      if (url) nav.open(url);
    }
  }
});
