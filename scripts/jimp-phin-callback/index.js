// Jimp 0.6 等待 Node 风格的回调，phin 3 的默认入口只返回 Promise。
module.exports = require('phin-client').unpromisified;
