// Compatibility for integrations using the original favorites store.
const { createSessionFolders } = require('./session-folders');
function createSessionFavorites(dir) {
  const { favorites, snapshot, edit } = createSessionFolders(dir);
  return { ...favorites, snapshot, edit };
}
module.exports = { createSessionFavorites };
