'use strict';
// Keep old links working without restoring the retired drawing form.
// protectedPage runs its redirect from an existing lifecycle handler.
const { protectedPage } = require('../../utils/access');
protectedPage({
  data: {},
  onLoad() {},
});
