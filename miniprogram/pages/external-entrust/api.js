const http = require('../../api/http');
const base = id => '/franchise/customers/' + encodeURIComponent(id) + '/external-entrust';
module.exports = {
  get: id => http.get(base(id)),
  /** 八步视图：成果登记默认引用 06 步已传的设计文件，避免同一文件重复上传。 */
  workflowFile: (id, assetId) => http.post('/franchise/customers/' + encodeURIComponent(id) + '/workflow/steps/QUOTATION/assets/' + encodeURIComponent(assetId) + '/download-tickets', {}),
  workflow: id => http.get('/franchise/customers/' + encodeURIComponent(id) + '/workflow'),
  measurements: (id, before) => http.get(base(id) + '/measurements?pageSize=20' + (before ? '&before=' + encodeURIComponent(before) : '')),
  resolve: id => http.get('/franchise/commissions/' + encodeURIComponent(id)),
  register: (id, body, key) => http.post(base(id), body, { 'Idempotency-Key': key }),
  convert: (id, body, key) => http.post(base(id) + '/convert-legacy', body, { 'Idempotency-Key': key }),
  results: (id, body, key) => http.post(base(id) + '/results', body, { 'Idempotency-Key': key }),
  download: (id, kind, version, assetId) => http.post(base(id) + '/' + kind + '/' + version + '/assets/' + encodeURIComponent(assetId) + '/download-tickets')
};
