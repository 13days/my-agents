// Builds a structured merge payload so one conversation (source) can be merged into
// another (target) across machines and engines without mutating raw transcripts.
// Within maxChars, the full source transcript is included verbatim; above maxChars,
// a three-part window preserves opening context, a middle turn index, and the newest
// turns in full, plus a pointer back to the source session for on-demand lookup.

const DEFAULT_MAX_CHARS = 36000;

function clip(text, max) {
  const s = String(text || '').trim();
  if (!s || s.length <= max) return s;
  return s.slice(0, max) + `…（省略 ${s.length - max} 字）`;
}

function summarizeTools(tools) {
  if (!Array.isArray(tools) || !tools.length) return '';
  const names = [];
  const paths = new Set();
  for (const t of tools) {
    if (!t) continue;
    if (t.name) names.push(t.name);
    const inp = t.input && typeof t.input === 'object' ? t.input : null;
    for (const key of ['file_path', 'path', 'notebook_path', 'url']) {
      if (typeof inp?.[key] === 'string' && inp[key].trim()) paths.add(inp[key].trim());
    }
  }
  const parts = [];
  if (names.length) parts.push(`工具：${[...new Set(names)].slice(0, 8).join(', ')}（共 ${names.length} 次）`);
  if (paths.size) parts.push(`涉及：${[...paths].slice(0, 6).join('、')}`);
  return parts.length ? `[${parts.join('；')}]` : '';
}

function formatMessageFull(m, index, perMsgCap = 4500) {
  const role = m.role === 'user' ? '用户' : '助手';
  const body = clip(m.text || '', perMsgCap);
  const tools = summarizeTools(m.tools);
  const imgNote = m.images?.length ? `[附带 ${m.images.length} 张图片]` : '';
  const pieces = [body, imgNote, tools].filter(Boolean);
  if (!pieces.length) return '';
  return `【#${index + 1} ${role}】\n${pieces.join('\n')}`;
}

function formatMessageIndex(m, index) {
  const role = m.role === 'user' ? '用户' : '助手';
  const firstLine = String(m.text || '').replace(/\s+/g, ' ').trim();
  const tools = summarizeTools(m.tools);
  const summary = clip(firstLine, 140);
  if (!summary && !tools) return '';
  return `- #${index + 1} ${role}：${summary || '（仅工具调用）'}${tools ? ' ' + tools : ''}`;
}

function buildMergePayload({ source = {}, target = {}, messages = [], links = [], note = '', maxChars = DEFAULT_MAX_CHARS } = {}) {
  const budget = Math.max(4000, Math.min(44000, Number(maxChars) || DEFAULT_MAX_CHARS));
  const cleanMessages = (Array.isArray(messages) ? messages : []).filter(m => m && (String(m.text || '').trim() || (m.tools && m.tools.length) || (m.images && m.images.length)));

  const headerLines = [
    '[my-agents 会话合入上下文]',
    '用户请求将以下另一个会话的讨论上下文合入当前会话。请将其视为当前会话的已知背景，不要重复执行源会话中已经完成的写操作或外部提交，除非用户明确要求。',
    `源会话标题：${source.title || source.name || source.id || '未命名会话'}`,
    `源会话 ID：${source.id || ''}`,
    [
      source.engine ? `引擎：${source.engine}` : '',
      source.machineId ? `机器：${source.machineId}` : '',
      source.cwd ? `目录：${source.cwd}` : '',
      source.gitBranch ? `分支：${source.gitBranch}` : '',
    ].filter(Boolean).join(' · '),
  ].filter(Boolean);

  const linkLines = (Array.isArray(links) ? links : [])
    .slice(0, 12)
    .map(l => `- ${l.label || l.title || l.kind || '链接'}：${l.url || l.path || ''}`)
    .filter(line => !line.endsWith('：'));
  const linksBlock = linkLines.length ? `\n[源会话关联产物与链接]\n${linkLines.join('\n')}\n` : '';
  const footer = `\n[合入说明] 若需要查阅源会话更早的原始细节，可查看源会话 ID ${source.id || ''}（跨机可用 my-agents remote sessions messages ${source.id || ''}）。\n[/my-agents 会话合入上下文]`;

  const overhead = headerLines.join('\n').length + linksBlock.length + footer.length + 64;
  const bodyBudget = Math.max(2000, budget - overhead);

  const fullBlocks = cleanMessages.map((m, i) => formatMessageFull(m, i)).filter(Boolean);
  const fullJoined = fullBlocks.join('\n\n');

  let body = '';
  let mode = 'full';
  let includedFull = cleanMessages.length;
  let omittedMiddle = 0;

  if (fullJoined.length <= bodyBudget) {
    body = fullJoined || '（源会话暂无文字对话内容）';
  } else {
    mode = 'windowed';
    // 1) Keep opening turns (up to 2 messages or ~20% of budget) so original goal stays intact.
    const headBudget = Math.floor(bodyBudget * 0.2);
    const tailBudget = Math.floor(bodyBudget * 0.62);
    const midBudget = Math.max(800, bodyBudget - headBudget - tailBudget - 160);

    const headBlocks = [];
    let headUsed = 0, headEnd = 0;
    for (let i = 0; i < Math.min(2, cleanMessages.length); i++) {
      const b = formatMessageFull(cleanMessages[i], i, 3000);
      if (!b) continue;
      if (headUsed + b.length > headBudget && headBlocks.length) break;
      headBlocks.push(b); headUsed += b.length + 2; headEnd = i + 1;
    }

    // 2) Keep newest turns in full from the end backwards.
    const tailBlocks = [];
    let tailUsed = 0, tailStart = cleanMessages.length;
    for (let i = cleanMessages.length - 1; i >= headEnd; i--) {
      const b = formatMessageFull(cleanMessages[i], i, 4000);
      if (!b) continue;
      if (tailUsed + b.length > tailBudget && tailBlocks.length) break;
      tailBlocks.unshift(b); tailUsed += b.length + 2; tailStart = i;
    }

    // 3) Summarize middle turns as a compact index.
    const midLines = [];
    let midUsed = 0;
    omittedMiddle = Math.max(0, tailStart - headEnd);
    for (let i = headEnd; i < tailStart; i++) {
      const line = formatMessageIndex(cleanMessages[i], i);
      if (!line) continue;
      if (midUsed + line.length + 1 > midBudget) {
        midLines.push(`- …（另有 ${tailStart - i} 条中间消息因窗口预算省略）`);
        break;
      }
      midLines.push(line);
      midUsed += line.length + 1;
    }

    includedFull = headBlocks.length + tailBlocks.length;
    const sections = [];
    if (headBlocks.length) sections.push('### 源会话开场背景\n' + headBlocks.join('\n\n'));
    if (midLines.length) sections.push(`### 中间过程索引（共 ${omittedMiddle} 条，已压缩）\n` + midLines.join('\n'));
    if (tailBlocks.length) sections.push('### 源会话最近完整对话\n' + tailBlocks.join('\n\n'));
    body = sections.join('\n\n');
  }

  const context = `${headerLines.join('\n')}${linksBlock}\n${body}${footer}`.slice(0, budget);
  const trimmedNote = String(note || '').trim();
  const title = source.title || source.name || (source.id ? source.id.slice(0, 8) : '另一会话');
  const prompt = trimmedNote
    ? `我已将另一个会话「${title}」（${source.id || ''}）的上下文合入当前会话。请先吸收上方合入的上下文，然后按以下要求继续：\n\n${trimmedNote}`
    : `我已将另一个会话「${title}」（${source.id || ''}）的上下文合入当前会话。请先完整吸收上方合入的上下文，简明确认你已掌握的核心结论、待办或与当前会话的关联点，等待我下一步指令。`;

  return {
    context,
    prompt,
    stats: {
      totalMessages: cleanMessages.length,
      includedFull,
      omittedMiddle,
      totalChars: fullJoined.length,
      mergedChars: context.length,
      maxChars: budget,
      mode,
    },
  };
}

module.exports = { buildMergePayload, DEFAULT_MAX_CHARS };
