const navigation = require('./page-navigation');

// Match the customer as well as the page. The stack may contain other customers' work.
function returnTo(customerId, handover) {
  if (typeof customerId !== 'string' || !/^[1-9]\d{0,18}$/.test(customerId)) return;
  const route = handover ? 'pages/external-handover/index' : 'pages/workflow/index';
  const query = handover ? '?customerId=' + customerId + '&resumeHandover=' + customerId
    : '?view=customer&id=' + customerId + '&tab=1';
  const fallback = () => navigation.open('/' + route + query, { replace: true });
  const pages = getCurrentPages();
  for (let i = pages.length - 2; i >= 0; i--) {
    const page = pages[i], options = page.options || {};
    if (page.route !== route) continue;
    const matches = handover ? String(page.directId || options.customerId || '') === customerId
      : (page.data?.view || options.view) === 'customer' && String(page.id || options.id || '') === customerId;
    if (matches) return wx.navigateBack({ delta: pages.length - 1 - i, fail: fallback });
  }
  return fallback();
}

module.exports = {
  returnToHandover: customerId => returnTo(customerId, true),
  returnToCustomer: customerId => returnTo(customerId, false)
};
