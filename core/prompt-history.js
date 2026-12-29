const fs = require('node:fs');
const { updateJsonLines } = require('./incremental-jsonl');

// The directory needs every prompt in file order. Opening a single session
// needs only its own records. Both indexes point at the same parsed objects.
function createPromptHistory(file) {
  let state;
  function append(index, row) {
    index.entries.push(row);
    if (!row.sessionId) return;
    let rows = index.bySession.get(row.sessionId);
    if (!rows) index.bySession.set(row.sessionId,rows=[]);
    rows.push(row);
  }
  return function readHistory(id) {
    try {
      const st = fs.statSync(file,{throwIfNoEntry:false});
      if (!st) state = null;
      else if (!state || st.ino !== state.ino || st.dev !== state.dev || st.size !== state.offset ||
               st.mtimeMs !== state.mtime || st.ctimeMs !== state.ctime) {
        state = updateJsonLines(file,state,()=>({entries:[],bySession:new Map()}),append,{verifyAppend:true});
      }
    } catch { state = null; }
    return (id === undefined ? state?.entries : state?.bySession.get(id)) || [];
  };
}
module.exports = { createPromptHistory };
