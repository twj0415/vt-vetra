import { test, expect } from 'bun:test';
import { createDurableContentView, durableContentParts, durableLifecycleEvent, durableThinkingParts } from './durable-event-view.mjs';

const assistant = (id, content) => ({ id, model: [{ role: 'assistant', content }] });
const text = value => ({ type: 'text', text: value });
const call = { type: 'toolCall', id: 'call-1', name: 'document_read', arguments: { secret: 'private-argument' } };
const entries = [assistant(1, [text('上一轮')]), assistant(3, [text('先读取资料'), { type: 'thinking', thinking: 'private-thinking' }, call]),
  { id: 4, model: [{ role: 'toolResult', toolCallId: 'call-1', content: [text('private-result')] }] }, assistant(5, [text('读取完成')]), assistant(8, [text('下一轮')])];

test('thinking retrieval preserves history block identities and excludes text and tool results', () => {
  expect(durableThinkingParts(entries)).toEqual({ parts: [{ id: 'entry:3:0:1', text: 'private-thinking' }], truncated: false });
  expect(durableThinkingParts([assistant(1, [{ type: 'thinking', thinking: '  ' }])])).toEqual({ parts: [], truncated: false });
});

test('thinking byte ceiling counts escaped JSON and preserves Unicode code points', () => {
  const value = '画面😀\n\"'.repeat(100);
  const result = durableThinkingParts([assistant(1, [{ type: 'thinking', thinking: value }])], 250);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(250);
  expect(result.truncated).toBe(true);
  expect(result.parts[0].text.length).toBeGreaterThan(0);
  expect(value.startsWith(result.parts[0].text)).toBe(true);
  expect(result.parts[0].text).not.toMatch(/[\uD800-\uDBFF]$/u);
});

test('official blocks retain text/tool/text order, stable identity and turn boundaries', () => {
  const parts = durableContentParts(entries, { after: 2, before: 7, terminal: true });
  expect(parts.map(part => part.type)).toEqual(['text', 'thinking', 'tool', 'text']);
  expect(parts.map(part => part.id)).toEqual(['entry:3:0:0', 'entry:3:0:1', 'entry:3:0:2', 'entry:5:0:0']);
  expect(parts[1]).toEqual({ type: 'thinking', id: 'entry:3:0:1', length: 'private-thinking'.length });
  expect(parts[2].state).toBe('completed');
  expect(JSON.stringify(parts)).not.toMatch(/private-|上一轮|下一轮/);
});

test('live projection replaces partial blocks with committed entries without duplication', () => {
  const view = createDurableContentView({ after: 2 });
  view.update({ type: 'snapshot', entries: [] });
  view.update({ type: 'message_start', message: { role: 'assistant', content: [] } });
  view.update({ type: 'message_update', changes: [{ type: 'text_delta', contentIndex: 0, delta: '先读取资料' }, { type: 'toolcall_start', contentIndex: 2, block: call }] });
  expect(view.parts().map(part => part.type)).toEqual(['text', 'tool']);
  view.update({ type: 'message_end', entry: entries[1] });
  view.update({ type: 'entry_appended', entry: entries[1] });
  view.update({ type: 'tool_execution_start', toolCallId: 'call-1' });
  expect(view.parts().find(part => part.type === 'tool').state).toBe('running');
  view.update({ type: 'tool_execution_end', toolCallId: 'call-1', entry: entries[2] });
  view.update({ type: 'message_end', entry: entries[3] });
  expect(view.parts()).toEqual(durableContentParts(entries.slice(1, 4), { after: 2 }));
});

test('thinking streams while running and terminal projection keeps only its location and length', () => {
  const view = createDurableContentView({ after: 2 });
  view.update({ type: 'snapshot', entries: [] });
  view.update({ type: 'message_start', message: { role: 'assistant', content: [] } });
  view.update({ type: 'message_update', changes: [{ type: 'thinking_start', contentIndex: 0, block: { type: 'thinking', thinking: '' } }, { type: 'thinking_delta', contentIndex: 0, delta: '先看参考图' }] });
  expect(view.parts()).toEqual([{ type: 'thinking', id: 'pending:1:0', text: '先看参考图' }]);
  view.update({ type: 'message_update', changes: [{ type: 'thinking_delta', contentIndex: 0, delta: 'x'.repeat(2000) }] });
  expect(view.parts()[0].text.length).toBeLessThanOrEqual(600);
  view.update({ type: 'message_end', entry: entries[1] });
  expect(view.parts().map(part => part.type)).toEqual(['text', 'thinking', 'tool']);
  expect(view.parts({ terminal: true })[1]).toEqual({ type: 'thinking', id: 'entry:3:0:1', length: 'private-thinking'.length });
  expect(JSON.stringify(view.parts({ terminal: true }))).not.toContain('private-thinking');
});

test('canvas streams public actions and skips private thinking deltas', () => {
  const view = createDurableContentView({ after: 2, liveThinking: false });
  expect(view.update({ type: 'message_update', changes: [{ type: 'thinking_delta', contentIndex: 0, delta: 'private' }] })).toBeNull();
  const parts = view.update({ type: 'message_end', entry: entries[1] });
  expect(parts.map(part => part.type)).toEqual(['text', 'tool']);
  expect(view.parts({ terminal: true })[1].length).toBe('private-thinking'.length);
});

test('tool rows carry a whitelisted subject and never raw arguments', () => {
  const read = { type: 'toolCall', id: 'r', name: 'document_read', arguments: { assetId: 'a', resourceId: 'secret-resource', name: '第一集剧本' } };
  const load = { type: 'toolCall', id: 's', name: 'skill_load', arguments: { id: 'sk-1', reason: 'private-reason' } };
  const parts = durableContentParts([assistant(3, [read, load])], { after: 2, terminal: true, skillName: id => id === 'sk-1' ? '短剧分镜' : undefined });
  expect(parts.map(part => part.subject)).toEqual(['《第一集剧本》', '《短剧分镜》']);
  expect(JSON.stringify(parts)).not.toMatch(/secret-resource|private-reason|sk-1/);
  const unnamed = durableContentParts([assistant(3, [load])], { after: 2, terminal: true });
  expect(unnamed[0]).not.toHaveProperty('subject');
});

test('missing results stay interrupted and never become successful completions', () => {
  expect(durableContentParts([entries[1]], { after: 2, terminal: true }).find(part => part.type === 'tool').state).toBe('interrupted');
  expect(durableLifecycleEvent({ type: 'tool_execution_end', toolName: 'x', toolCallId: 'call-1' })).not.toHaveProperty('success');
  expect(durableContentParts(entries, {})).toEqual([]);
});

test('only a compaction the reply waits for is announced, and only its end clears the notice', () => {
  const announced = new Set();
  expect(durableLifecycleEvent({ type: 'compaction_start', taskId: 7, reason: 'threshold', blocking: false }, announced)).toBeNull();
  expect(durableLifecycleEvent({ type: 'compaction_end', taskId: 7, reason: 'threshold' }, announced)).toBeNull();
  expect(durableLifecycleEvent({ type: 'compaction_start', taskId: 8, reason: 'threshold', blocking: true }, announced)).toEqual({ type: 'lifecycle', phase: 'compaction' });
  expect(durableLifecycleEvent({ type: 'compaction_end', taskId: 8, reason: 'threshold', error: 'Summarization failed: upstream' }, announced))
    .toEqual({ type: 'lifecycle', phase: 'compaction_end', success: false });
  // A reconnecting observer learns about a running blocking compaction, and its missed end, from snapshots.
  expect(durableLifecycleEvent({ type: 'snapshot', compactions: [{ taskId: 9, reason: 'overflow', blocking: true, attempt: 1 }] }, announced)).toEqual({ type: 'lifecycle', phase: 'compaction' });
  expect(durableLifecycleEvent({ type: 'snapshot', compactions: [{ taskId: 9, reason: 'overflow', blocking: true, attempt: 2 }] }, announced)).toBeNull();
  expect(durableLifecycleEvent({ type: 'snapshot', compactions: [] }, announced)).toEqual({ type: 'lifecycle', phase: 'compaction_end' });
  expect(announced.size).toBe(0);
});
