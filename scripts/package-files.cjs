const fs = require('node:fs');
const path = require('node:path');

// All file names passed to excludedBy are relative to miniprogramRoot, with '/' separators.
module.exports = function packageFiles(projectRoot = path.resolve(__dirname, '..')) {
  const config = JSON.parse(fs.readFileSync(path.join(projectRoot, 'project.config.json'), 'utf8'));
  const root = path.resolve(projectRoot, config.miniprogramRoot);
  const rules = (config.packOptions?.ignore || []).map(({ type, value }, index) => ({
    type,
    name: path.posix.normalize(value.replace(/\\/g, '/').replace(/^\/+/, '')).replace(/\/$/, ''),
    reason: `packOptions.ignore[${index}] ${type} ${value}`
  }));
  function excludedBy(file) {
    return rules.find(rule => rule.type === 'file' ? file === rule.name
      : rule.type === 'folder' && file.startsWith(rule.name + '/'))?.reason;
  }
  return { root, excludedBy };
};
