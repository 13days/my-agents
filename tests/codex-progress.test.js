const test = require('node:test');
const assert = require('node:assert/strict');
const {streamProgress} = require('../engines/codex/stream-progress');

const event = (type,delta) => 'data: ' + JSON.stringify({type,delta}) + '\n\n';
const delta = text => event('response.output_text.delta',text);

test('Codex progress is rate limited and counts only output deltas, never tool or reasoning bytes', () => {
  const counts = [];
  let now = 0;
  const read = streamProgress(n=>counts.push(n),()=>now);
  const feed = data => read(Buffer.from(data));
  feed(': ping\n\ndata: bad\n\n' + event('response.function_call_arguments.delta','private') +
    event('response.reasoning_summary_text.delta','private') + event('response.output_text.done','private'));
  assert.deepEqual(counts,[]);
  feed(event('response.created') + event('response.in_progress') + delta('🙂') + delta('好').repeat(2000));
  assert.deepEqual(counts,[0,1]);
  now = 1000;
  feed(delta('a') + delta('b') + event('response.completed') + delta('late'));
  assert.deepEqual(counts,[0,1,2002,2003]);
});

test('Codex progress drops oversized frames across chunk boundaries and accepts the next SSE event', () => {
  const counts = [];
  const read = streamProgress(n=>counts.push(n));
  for (const part of ['data: ' + 'x'.repeat(100000),'\n', delta('skip'), 'event: text\r\n',
    'data: {"type":"response.output_text.delta",\r\n','data: "delta":"ok"}\r','\n\r','\n']) read(Buffer.from(part));
  assert.deepEqual(counts,[2]);
});

test('Codex progress ignores data after a failed or truncated response', () => {
  for (const type of ['error','response.failed','response.incomplete','response.completed']) {
    const counts = [];
    const read = streamProgress(n=>counts.push(n));
    read(Buffer.from(event(type) + delta('ignored')));
    assert.deepEqual(counts,[]);
  }
});
