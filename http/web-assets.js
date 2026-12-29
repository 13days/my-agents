// Explicitly separate files served to browsers from files ONLY used by browsers.
// The daemon also imports conversation-state.js and feishu-help.js.
const files = new Set([
  'panel/superagent-search.js', 'panel/superagent.js', 'panel/split-workspace.js', 'panel/reply-notifications.js', 'panel/session-tags.js', 'panel/conversation-search.js',
  'panel/collaboration.js', 'panel/collaboration.css',
  'remote/access-ui.js', 'toolbox-ui.mjs', 'panel-wallpaper.js', 'reports-ui.js',
  'session-library.js', 'schedules-ui.js', 'directory-browser.js', 'heartflow-ui.js',
  'health-ui.js', 'feishu-help.js', 'wecom-ui.js', 'conversation-state.js',
  'mermaid-ui.js', 'vendor/mermaid/mermaid.tiny.js', 'vendor/highlight/highlight.min.js',
  'vendor/qr.js', 'feishu-ui.js', 'assets/my-agents.png', 'panel.css',
  'chat-actions.css', 'chat-actions.js', 'chat-code.js', 'chat-code-worker.js', 'chat-drafts.js',
  'chat-insights.css', 'chat-insights.js', 'chat-timeline.css', 'chat-timeline.js',
  'chat-window.css', 'chat-window.js',
]);
const webOnly = new Set([...files, 'index.html', 'http/panel-access.html', 'http/panel-themes.js', 'http/web-worker.js']);
webOnly.delete('conversation-state.js');
webOnly.delete('feishu-help.js');
function webChange(file) {
  return webOnly.has(file) || /^themes\/(?:[\w-]+\.(?:css|json)|[\w-]+\/[\w.-]+\.webp)$/.test(file);
}
function isAsset(pathname) {
  return files.has(pathname.slice(1)) || pathname.startsWith('/themes/');
}
module.exports = { files, isAsset, webChange };
