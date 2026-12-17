// Markdown already contains readable, escaped code. Enhance only visible, complete fences.
globalThis.ChatCode = (() => {
  const queue = new Set(), cache = new Map();
  let worker, active, timeout, idle;
  const observer = typeof IntersectionObserver === 'function' && new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting && target.isConnected) continue;
      observer.unobserve(target);
      if (target.isConnected) queue.add(target);
    }
    next();
  }, { rootMargin:'300px' });

  function paint(node, source, result) {
    const code = node.querySelector('code');
    if (!result.html || !code || !node.isConnected || code.textContent !== source) return;
    code.innerHTML = result.html;
    const toolbar = node.windowExpandButton?.parentElement;
    if (toolbar && !node.dataset.language && result.language) toolbar.dataset.language = result.language;
  }
  function terminate() {
    worker?.terminate();
    worker = null;
  }
  function finish(result) {
    clearTimeout(timeout);
    const { node, source, key } = active;
    active = null;
    if (cache.size >= 24) cache.delete(cache.keys().next().value);
    cache.set(key, result);
    paint(node, source, result);
    next();
  }
  function next() {
    if (active) return;
    clearTimeout(idle);
    for (const node of queue) {
      queue.delete(node);
      if (!node.isConnected) continue;
      const source = node.querySelector('code').textContent, language = node.dataset.language;
      if (!source || source.length > 48000) continue;
      const key = language + '\n' + source;
      if (cache.has(key)) { paint(node, source, cache.get(key)); continue; }
      try {
        worker ||= new Worker('/chat-code-worker.js');
        active = { node, source, key };
        worker.onmessage = event => finish(event.data);
        worker.onerror = () => { terminate(); finish({}); };
        timeout = setTimeout(() => { terminate(); finish({}); }, 4000);
        worker.postMessage({ source, language });
        return;
      } catch {
        clearTimeout(timeout);
        terminate();
        active = null;
      }
    }
    idle = setTimeout(terminate, 30000);
  }
  function observe(node) {
    if (node.hasAttribute('data-incomplete') || /^(text|txt|plaintext|plain|log|mermaid)$/.test(node.dataset.language)) return;
    if (observer) observer.observe(node);
    else { queue.add(node); next(); }
  }
  return { observe };
})();
