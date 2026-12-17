// Offline common-language build from @highlightjs/cdn-assets. Keep parsing off the UI thread.
importScripts('/vendor/highlight/highlight.min.js');

// Go's built-in grammar marks declarations only. Mark selector calls in snippets too.
hljs.getLanguage('go').contains.push({ scope:'title.function', match:/\.[A-Za-z_]\w*(?=\()/ });

const candidates = ['go','typescript','javascript','python','java','rust','cpp','bash','sql','json','xml','css','diff','yaml'];
const aliases = new Map([['golang','go'],['sh','bash'],['zsh','bash'],['shell','bash'],['tsx','typescript'],['jsx','javascript'],['vue','xml'],['html','xml']]);
self.onmessage = ({ data: { source, language } }) => {
  let result;
  try {
    const name = aliases.get(language) || language;
    if (name && hljs.getLanguage(name)) result = hljs.highlight(source, { language:name, ignoreIllegals:true });
    else if (!name) {
      // Limit the cost of trying many grammars. Plain text is preferable to a weak guess.
      const guess = hljs.highlightAuto(source.slice(0, 3000), candidates);
      if (guess.language && guess.relevance >= 2) {
        result = source.length <= 3000 ? guess : hljs.highlight(source, { language:guess.language, ignoreIllegals:true });
      }
    }
  } catch { /* Keep the escaped fallback. */ }
  self.postMessage({ html:result?.value, language:result?.language });
};
