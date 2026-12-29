// A sandbox delivery link is backed by this session’s files on its executor.
const { validId } = require('./session-links');

function deliveryDirectory(id) {
  return validId(id) ? 'artifacts/' + id : '';
}

module.exports = { deliveryDirectory };
