const http = require('../../api/http');
const base = id => '/franchise/commissions/' + encodeURIComponent(id) + '/external-handover';
const direct = id => '/franchise/customers/' + encodeURIComponent(id) + '/engineering-handover';
module.exports = {
  directGet: id => http.get(direct(id)),
  directReceivers: id => http.get(direct(id) + '/receivers'),
  directAction: (id, action, body, key) => http.post(direct(id) + '/' + action, body, { 'Idempotency-Key': key }),
  directDownload: (id, version, step, asset) => http.post(direct(id) + '/versions/' + version + '/materials/' + encodeURIComponent(step) + '/assets/' + encodeURIComponent(asset) + '/download-tickets', {}),
  get: id => http.get(base(id)),
  receivers: id => http.get('/franchise/commissions/' + encodeURIComponent(id) + '/handover-receivers'),
  source: id => http.get('/franchise/customers/' + encodeURIComponent(id) + '/external-entrust'),
  submit: (id, body, key) => http.post(base(id), body, { 'Idempotency-Key': key }),
  return: (id, body, key) => http.post(base(id) + '/return', body, { 'Idempotency-Key': key }),
  receive: (id, body, key) => http.post(base(id) + '/receive', body, { 'Idempotency-Key': key }),
  download: (id, version, slot) => http.post(base(id) + '/versions/' + version + '/assets/' + encodeURIComponent(slot) + '/download-tickets'),
  businessDownload: (id, version, stepCode, assetId) => http.post(base(id) + '/versions/' + version + '/business-materials/' + encodeURIComponent(stepCode) + '/' + encodeURIComponent(assetId) + '/download-tickets'),
  workflowDownload: (id, code, assetId) => http.post('/franchise/customers/' + encodeURIComponent(id) + '/workflow/steps/' + encodeURIComponent(code) + '/assets/' + encodeURIComponent(assetId) + '/download-tickets', {}),
  sourceDownload: (id, version, assetId) => http.post('/franchise/customers/' + encodeURIComponent(id) + '/external-entrust/results/' + version + '/assets/' + encodeURIComponent(assetId) + '/download-tickets')
};
