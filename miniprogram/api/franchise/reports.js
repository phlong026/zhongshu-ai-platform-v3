/** 加盟协同域 · 三线工作报告（日/周/月）接入层，对应 /franchise/reports/**。 */
const http = require('../http');
const base = '/franchise/reports';
const idem = (key, id) => ({ 'Idempotency-Key': key || ('wrr-' + id + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6)) });
const pick = obj => Object.fromEntries(Object.entries(obj).filter(([, v]) => v != null && v !== ''));

module.exports = {
  card: (line, reportType, periodKey) => http.get(base + '/card', pick({ line, reportType, periodKey }), { includeHttpStatus: true }),
  overview: (reportType, periodKey) => http.get(base + '/overview', pick({ reportType, periodKey }), { includeHttpStatus: true }),
  getById: id => http.get(base + '/' + encodeURIComponent(id), undefined, { includeHttpStatus: true }),
  detail: (line, reportType, periodKey) => http.get(base + '/detail', pick({ line, reportType, periodKey }), { includeHttpStatus: true }),
  periods: (line, reportType, limit = 12) => http.get(base + '/periods', pick({ line, reportType, limit }), { includeHttpStatus: true }),
  markRead: (id, key) => http.post(base + '/' + encodeURIComponent(id) + '/read', {}, idem(key, id), { includeHttpStatus: true })
};
