import { toolOutcome, toolSubject } from './tool-display.mjs';

// Thinking is shown only while a turn runs; the tail keeps live frames small.
const THINKING_TAIL = 600;

// Project public execution state, never tool arguments or raw result bodies.
// Only a compaction the reply waits for is announced; a background one does
// not hold anything up. `announced` (one per session) remembers which were
// announced, so only their end clears the notice.
export function durableLifecycleEvent(event, announced = new Set()) {
  if (event.type === 'snapshot') {
    // A reconnecting observer learns about a running compaction, or misses an end, here.
    const live = new Set((event.compactions || []).filter(item => item.blocking).map(item => String(item.taskId)));
    const ended = [...announced].filter(id => !live.has(id)), started = [...live].filter(id => !announced.has(id));
    for (const id of ended) announced.delete(id);
    for (const id of started) announced.add(id);
    return started.length ? { type: 'lifecycle', phase: 'compaction' } : ended.length ? { type: 'lifecycle', phase: 'compaction_end' } : null;
  }
  if (event.type === 'compaction_start') {
    if (!event.blocking) return null;
    announced.add(String(event.taskId));
    return { type: 'lifecycle', phase: 'compaction' };
  }
  if (event.type === 'compaction_end') {
    if (!announced.delete(String(event.taskId))) return null;
    return { type: 'lifecycle', phase: 'compaction_end', success: !event.error };
  }
  if (!['tool_execution_start', 'tool_execution_end'].includes(event.type)) return null;
  const ended = event.type === 'tool_execution_end';
  const result = event.entry?.model?.find(message => message.role === 'toolResult') || event.result;
  return { type: 'lifecycle', phase: ended ? 'tool_end' : 'tool', toolName: event.toolName,
    toolCallId: event.toolCallId, ...(ended && result ? { success: result.isError !== true } : {}) };
}

function publicBlock(block, context) {
  if (block?.type === 'text') return { type: 'text', text: String(block.text || '') };
  if (block?.type === 'thinking') return { type: 'thinking', text: String(block.thinking || '') };
  if (block?.type === 'toolCall') {
    const subject = toolSubject(block.name, block.arguments, context);
    return { type: 'toolCall', id: block.id, name: block.name, ...(subject ? { subject } : {}) };
  }
  return null;
}
function publicMessage(message, context) {
  if (message?.role === 'assistant') return { role: 'assistant', content: (message.content || []).map(block => publicBlock(block, context)) };
  if (message?.role === 'toolResult') {
    const note = toolOutcome(message.toolName, message);
    return { role: 'toolResult', toolCallId: message.toolCallId, isError: message.isError === true, ...(note ? { note } : {}) };
  }
  return null;
}

// This is a disposable display projection of official entries, not another
// transcript. Entry and content indexes retain the SDK's order and identity.
// Terminal projections retain thinking locations only; text is loaded on demand.
export function createDurableContentView({ after, before = Infinity, skillName, liveThinking = true } = {}) {
  const context = { skillName };
  const entries = new Map(), states = new Map();
  let pending = null, generation = 0;
  function remember(entry) {
    if (!entry || after === undefined || entry.id <= after || entry.id >= before) return;
    entries.set(entry.id, { id: entry.id, model: (entry.model || []).map(message => publicMessage(message, context)).filter(Boolean) });
  }
  function parts({ terminal = false } = {}) {
    const ordered = [...entries.values()].sort((a, b) => a.id - b.id);
    const results = new Map(), notes = new Map();
    for (const entry of ordered) for (const message of entry.model) {
      if (message.role !== 'toolResult') continue;
      results.set(message.toolCallId, message.isError ? 'failed' : 'completed');
      if (message.note) notes.set(message.toolCallId, message.note);
    }
    const output = [];
    function append(message, prefix) {
      if (message.role !== 'assistant') return;
      message.content.forEach((block, index) => {
        if (!block) return;
        const id = `${prefix}:${index}`;
        if (block.type === 'text' && block.text) output.push({ type: 'text', id, text: block.text });
        if (block.type === 'thinking' && (terminal || liveThinking) && block.text.trim()) {
          output.push(terminal
            ? { type: 'thinking', id, length: block.text.trim().length }
            : { type: 'thinking', id, text: block.text.slice(-THINKING_TAIL) });
        }
        if (block.type === 'toolCall' && block.id && block.name) output.push({ type: 'tool', id,
          toolCallId: block.id, toolName: block.name, ...(block.subject ? { subject: block.subject } : {}), ...(notes.has(block.id) ? { note: notes.get(block.id) } : {}),
          state: results.get(block.id) || (terminal ? 'interrupted' : states.get(block.id) || 'pending') });
      });
    }
    for (const entry of ordered) entry.model.forEach((message, index) => append(message, `entry:${entry.id}:${index}`));
    if (pending && !terminal) append(pending, `pending:${generation}`);
    return output;
  }
  function update(event) {
    if (event.type === 'snapshot') {
      entries.clear(); states.clear(); pending = null;
      for (const entry of event.entries || []) remember(entry);
      for (const slot of event.tools || []) states.set(slot.callId,
        slot.status === 'done' ? 'interrupted' : slot.status);
      if (event.generation?.message) {
        generation++;
        pending = publicMessage(event.generation.message, context);
      }
    } else if (event.type === 'message_start' && event.message?.role === 'assistant') {
      generation++;
      pending = publicMessage(event.message, context);
    } else if (event.type === 'message_update') {
      if (!liveThinking && event.changes?.every(change => change.type.startsWith('thinking_'))) return null;
      for (const change of event.changes || []) {
        if (change.type === 'message') { pending = publicMessage(change.message, context); continue; }
        if (!pending) pending = { role: 'assistant', content: [] };
        if (['text_start', 'thinking_start', 'toolcall_start', 'block'].includes(change.type)) pending.content[change.contentIndex] = publicBlock(change.block, context);
        if (change.type === 'text_delta') {
          const block = pending.content[change.contentIndex];
          pending.content[change.contentIndex] = { type: 'text', text: (block?.text || '') + change.delta };
        }
        if (change.type === 'thinking_delta') {
          const block = pending.content[change.contentIndex];
          pending.content[change.contentIndex] = { type: 'thinking', text: ((block?.text || '') + change.delta).slice(-THINKING_TAIL * 2) };
        }
      }
    } else if (event.type === 'message_end' || event.type === 'entry_appended') {
      remember(event.entry);
      if (event.entry?.model?.some(message => message.role === 'assistant')) pending = null;
    } else if (event.type === 'tool_execution_start') {
      states.set(event.toolCallId, 'running');
    } else if (event.type === 'tool_execution_end') {
      remember(event.entry);
      const result = event.entry?.model?.find(message => message.role === 'toolResult') || event.result;
      states.set(event.toolCallId, result ? (result.isError === true ? 'failed' : 'completed') : 'interrupted');
    } else return null;
    return after === undefined ? null : parts();
  }
  return { update, parts };
}

export function durableContentParts(entries, options) {
  const view = createDurableContentView(options);
  view.update({ type: 'snapshot', entries });
  return view.parts(options);
}

/** 与历史投影使用相同的条目/消息/块标识；上限包含 JSON 转义后的 UTF-8 字节。 */
export function durableThinkingParts(entries, maxBytes = 512 * 1024) {
  const parts = [];
  const fits = (part, truncated) => Buffer.byteLength(JSON.stringify({ parts: [...parts, part], truncated })) <= maxBytes;
  for (const item of entries) {
    for (const [messageIndex, message] of (item.model || []).entries()) {
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
      for (const [blockIndex, block] of message.content.entries()) {
        if (block?.type !== 'thinking' || !block.thinking?.trim()) continue;
        const part = { id: `entry:${item.id}:${messageIndex}:${blockIndex}`, text: block.thinking.trim() };
        if (fits(part, false)) { parts.push(part); continue; }
        const characters = [...part.text];
        let low = 0, high = characters.length;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (fits({ ...part, text: characters.slice(0, middle).join('') }, true)) low = middle;
          else high = middle - 1;
        }
        if (low) parts.push({ ...part, text: characters.slice(0, low).join('') });
        return { parts, truncated: true };
      }
    }
  }
  return { parts, truncated: false };
}
