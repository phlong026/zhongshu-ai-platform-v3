const auth = require('../../api/auth');
const { projects } = require('../../api/franchise/engineering');
const url = '/pages/build/projects/index?mode=filing';

async function available() {
  if (!['boss', 'owner'].includes(auth.currentApiPost()?.roleCode)) return false;
  try {
    return await projects.supportsContractFiling() === true;
  } catch (error) {
    if (error?.postInvalid || [error?.code, error?.statusCode, error?.status].some(code => [401, 1103000002].includes(Number(code)))) throw error;
    return false;
  }
}

module.exports = { available, url };
