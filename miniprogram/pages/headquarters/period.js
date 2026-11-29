const { day } = require('../../utils/finance-date');

const latestPeriod = () => day(Date.now()).slice(0, 7);
const validPeriod = (value, latest) => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
  && value >= '1900-01' && value <= latest;

module.exports = { latestPeriod, validPeriod };
