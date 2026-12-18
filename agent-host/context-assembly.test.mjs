import { test, expect } from 'bun:test';
import { assembleContext, projectCanvasHistory, taskContext, usageDifference } from './context-assembly.mjs';
import { compileContext, contextDigest } from './context-compile.mjs';
import { SYSTEM_PROMPT } from './system-prompt.mjs';
import { CREATION_SYSTEM_PROMPT } from './creation-system-prompt.mjs';
import { GENERATION_CONTEXT_RULES, GENERATION_POLISH_RULES, GENERATION_POLISH_SKILL_RULE } from './conversation-context.mjs';
import { runDurableNodeCases } from './durable-node-test-runner.mjs';

test('the canvas request keeps latest dynamic sections and current reads without rewriting history', () => {
  const read = { role: 'toolResult', toolName: 'canvas_get', toolCallId: 'read', content: [{ type: 'text',
    text: JSON.stringify({ result: { canvasId: 'board', revision: 9, value: '原稿'.repeat(9000) } }) }] };
  const messages = [
    { role: 'system', content: '', sections: { instructions: '固定规则', vetra_task_context: '过期摘要', vetra_continuity: '约束' }, toolsAdded: [{ name: 'canvas_get' }] },
    { role: 'user', content: '上一轮' }, read,
    { role: 'user', content: '本轮' }, { role: 'system', content: '', sections: { vetra_task_context: '新版' } },
    { ...read, toolCallId: 'fresh' }, { role: 'user', content: '追加' },
  ];
  const result = projectCanvasHistory(messages, '本轮');
  expect(result[0].sections).toEqual({ instructions: '固定规则' });
  expect(result[0].toolsAdded).toEqual(messages[0].toolsAdded);
  expect(result.at(-1)).toBe(messages.at(-1));
  expect(result[result.indexOf(messages[3]) - 1].sections).toEqual({ vetra_continuity: '约束', vetra_task_context: '新版' });
  expect(result.find(item => item.toolCallId === 'read').content[0].text.length).toBeLessThan(150);
  expect(result.find(item => item.toolCallId === 'fresh').content).toBe(read.content);
  expect(messages[0].sections.vetra_task_context).toBe('过期摘要');
});

test('canvas progress carries targets and step budget without draft or error bodies', () => {
  const active = { effects: { canvasId: 'a', createdNodeIds: ['first'] }, log: [
    { tool: 'canvas.node.update', args: { canvasId: 'a', nodeId: 'second', patch: { content: 'private draft' } }, readOnly: false },
    { tool: 'skill.file', args: { skillId: 'chosen', path: 'references/scene.md' }, readOnly: true },
    { tool: 'canvas.node.update', args: { nodeId: 'third', patch: { title: 'private title' } }, isError: true, error: 'private error', errorReason: 'revision_conflict' },
    { tool: 'canvas.nodes.update', args: { canvasId: 'a', updates: [{ nodeId: 'fourth', content: 'private copy' }] }, readOnly: false },
    { tool: 'canvas.nodes.update', args: { canvasId: 'a', updates: [{ nodeId: 'fifth', seconds: '8' }] }, isError: true, errorReason: 'revision_conflict' },
  ] };
  const { text } = taskContext({ active, budget: { toolSteps: 38, maxToolSteps: 40 } });
  expect(text).toContain('"stepsLeft":2');
  expect(text).toContain('second');
  expect(text).toContain('third');
  expect(text).toContain('fourth');
  expect(text).toContain('fifth');
  expect(text).toContain('references/scene.md');
  expect(text).not.toContain('private');
});

test('turn context retains the complete configured identity and profile rules', () => {
  for (const [profile, prompt] of [['creation', CREATION_SYSTEM_PROMPT], ['canvas', SYSTEM_PROMPT]]) {
    for (const permissionMode of ['read-only', 'canvas', 'full-access']) {
      const result = assembleContext({ profile, permissionMode });
      const identity = prompt.split('\n')[0];
      expect(result.instructions.startsWith(identity + '\n')).toBe(true);
      expect(result.instructions.split(identity)).toHaveLength(2);
      for (const rule of prompt.split('\n')) expect(result.instructions).toContain(rule);
      expect(result.sources.reduce((sum, section) => sum + section.bytes, result.sources.length - 1))
        .toBe(Buffer.byteLength(result.instructions, 'utf8'));
    }
  }
});

test('generation preparation keeps its dedicated output contract without text-mode identity', () => {
  const result = assembleContext({ profile: 'creation', permissionMode: 'read-only', generationPreparation: true });
  expect(result.instructions.startsWith(GENERATION_CONTEXT_RULES + '\n')).toBe(true);
  expect(result.instructions).not.toContain(CREATION_SYSTEM_PROMPT.split('\n')[0]);
  expect(result.instructions).not.toContain(SYSTEM_PROMPT.split('\n')[0]);
  expect(result.sources.some(section => section.source === 'media-production')).toBe(false);
});

test('creation rules prioritize intent and selected mode before model capabilities', () => {
  const prompt = assembleContext({ profile: 'creation', permissionMode: 'read-only' }).instructions;
  expect(prompt).toContain('询问媒体或参数时直接解释；要求写提示词时只交付提示词；明确要求生成或修改媒体时按现有媒介流程处理');
  expect(prompt).toContain('不能提交另一媒介的方案或伪装成当前媒介');
  expect(prompt).toContain('不能推翻用户明确要求的媒介');
  expect(GENERATION_CONTEXT_RULES).toContain('普通提问、能力询问和聊天用 not_generation');
  expect(GENERATION_CONTEXT_RULES).toContain('status=profile-resolved');
});

test('capability context distinguishes resolved profiles from unknown and unselected modes', () => {
  const text = taskContext({ active: { turnId: 't', creationModelCapabilities: {
    image: { status: 'profile-resolved', config: { aspectRatios: ['1:1'] } },
    video: { status: 'unknown' }, audio: { status: 'not-selected' },
  } } }).text;
  expect(text).toContain('profile-resolved');
  expect(text).toContain('unknown');
  expect(text).toContain('not-selected');
  expect(text).toContain('不代表已实时验证上游');
});

test('official Durable sends the configured profile prompt on every turn and after reopen', async () => {
  expect(await runDurableNodeCases('./context-assembly-cases.mjs')).toContain('fail 0');
}, 70000);

test('only selected, still-authorized professionals load, and selections do not cross tasks', () => {
  const plugins = { professionals: [{ id: 'design', name: '平面设计', pluginId: 'p', version: '1', features: ['design'], instructions: '设计规则正文' },
    { id: 'drama', name: '短剧', pluginId: 'q', version: '1', features: ['drama'], instructions: '短剧规则正文' }] };
  const active = { turnId: 't', professionals: [{ id: 'design', pluginId: 'p', version: '1' }] };
  expect(taskContext({ plugins, active }).text).toContain('设计规则正文');
  expect(taskContext({ plugins, active }).text).not.toContain('短剧规则正文');
  expect(taskContext({ plugins, active: { turnId: 'next' } }).text).not.toContain('设计规则正文');
  expect(() => taskContext({ plugins: { professionals: [] }, active })).toThrow();
  expect(usageDifference({ models: { m: { input: 10 } } }, { models: { m: { input: 17, output: 2 } } })).toEqual({ models: { m: { input: 7, output: 2 } } });
});
test('unified canvas context includes media workflow and permission rules', () => {
  const result = assembleContext({ profile: 'canvas', permissionMode: 'canvas' });
  expect(result.instructions).toContain('时间线');
  expect(result.instructions).toContain('付费生成');
  expect(result.sources.map(source => source.source)).toEqual(['entry', 'conversation-continuity', 'media-production', 'permission']);
  expect(result.sources.every(source => source.bytes > 0)).toBe(true);
});

function taskMaterials(context) {
  return JSON.parse(context.text.split('[task-materials]\n')[1].split('\n[skill-pins]')[0]);
}

test('short task materials preserve complete text and structured targets', () => {
  const active = { turnId: 't', userText: '只改标题', effects: { plan: [{ step: '保留背景' }] },
    references: [{ id: 'source', versionId: 'v2' }], selectedNodeIds: ['title'],
    attachments: [{ resourceId: 'image', kind: 'image', name: '参考图', mimeType: 'image/png', purpose: 'reference', width: 1200, height: 800, url: 'not-context-metadata' }] };
  expect(taskMaterials(taskContext({ active }))).toEqual({ task: active.userText, plan: active.effects.plan,
    references: active.references, selectedNodeIds: active.selectedNodeIds,
    attachments: [{ resourceId: 'image', kind: 'image', name: '参考图', mimeType: 'image/png', purpose: 'reference', width: 1200, height: 800 }] });
});

test('long duplicated task text is bounded UTF-8 JSON without losing references or selection', () => {
  const active = { turnId: 't', userText: '按参考图改标题🙂\n"保留颜色"\\'.repeat(2000),
    effects: { plan: [{ step: '只更新选中标题' }] }, references: [{ id: 'source', versionId: 'v2' }],
    selectedNodeIds: ['title'], attachments: [{ resourceId: 'image', kind: 'image', name: '参考图🙂', mimeType: 'image/png' }] };
  const original = structuredClone(active);
  const context = taskContext({ active });
  const materials = taskMaterials(context);
  expect(context.sources.find(item => item.source === 'task-materials').bytes).toBeLessThanOrEqual(16000);
  expect(materials.task.length).toBeLessThan(active.userText.length);
  expect(active.userText.startsWith(materials.task)).toBe(true);
  expect(materials.task.isWellFormed()).toBe(true);
  expect(materials.truncation.task).toEqual({ originalBytes: Buffer.byteLength(active.userText, 'utf8'),
    retainedBytes: Buffer.byteLength(materials.task, 'utf8'), source: 'current-user-message' });
  expect(materials.plan).toEqual(active.effects.plan);
  expect(materials.references).toEqual(active.references);
  expect(materials.selectedNodeIds).toEqual(active.selectedNodeIds);
  expect(materials.attachments).toEqual(active.attachments);
  expect(active).toEqual(original);
});

test('essential task materials exceeding the section budget fail explicitly', () => {
  const active = { turnId: 't', userText: '看这些引用', references: [{ id: 'source', excerpt: '完整材料'.repeat(2000) }] };
  let error;
  try { taskContext({ active }); } catch (caught) { error = caught; }
  expect(error?.reason).toBe('context_materials_too_large');
  expect(error?.message).toContain('减少本轮材料');
});

test('润色 follows an explicitly chosen skill; auto routing, 直出 and video never do', () => {
  const pinned = [{ skillId: 'storyboard', versionId: 'v1', contentHash: 'c'.repeat(64), name: '短剧分镜', turnId: 'prep' }];
  const base = { turnId: 'prep', userText: '雨夜街头', generationPreparation: 'image', generationPreferences: { promptStyle: 'polish' } };
  const style = (active, loadedSkills = pinned) => taskContext({ active, loadedSkills }).text;
  const explicit = style({ ...base, skillMode: 'explicit' });
  expect(explicit).toContain(GENERATION_POLISH_RULES);
  expect(explicit).toContain(GENERATION_POLISH_SKILL_RULE);
  // A skill pinned on another turn, or auto routing, does not steer this polish.
  expect(style({ ...base, skillMode: 'explicit' }, pinned.map(item => ({ ...item, turnId: 'older' })))).not.toContain(GENERATION_POLISH_SKILL_RULE);
  expect(style({ ...base, skillMode: 'default' })).not.toContain(GENERATION_POLISH_SKILL_RULE);
  expect(style({ ...base, skillMode: 'default' })).toContain(GENERATION_POLISH_RULES);
  for (const active of [{ ...base, skillMode: 'explicit', generationPreferences: { promptStyle: 'direct' } }, { ...base, skillMode: 'explicit', generationPreparation: 'video' }]) {
    expect(style(active)).not.toContain(GENERATION_POLISH_RULES);
    expect(style(active)).not.toContain(GENERATION_POLISH_SKILL_RULE);
  }
});

test('a session without an active turn omits task materials', () => {
  expect(taskContext({}).sources.some(item => item.source === 'task-materials')).toBe(false);
});

test('context compilation is deterministic and commits every source and intent epoch', () => {
  const input = {
    profile: 'creation', permissionMode: 'read-only',
    sections: [{ source: 'entry', content: 'creation entry' }, { source: 'permission', content: 'read only' }],
  };
  const first = compileContext(input);
  expect(compileContext(input)).toEqual(first);
  expect(first.manifest.instructionsDigest).toBe(contextDigest(first.instructions));
  expect(contextDigest({ b: 2, a: 1 })).toBe(contextDigest({ a: 1, b: 2 }));
  expect(compileContext({ ...input, intentEpoch: 1 }).manifest.digest).not.toBe(first.manifest.digest);
  expect(compileContext({ ...input, sections: [input.sections[0], { source: 'permission', content: 'changed' }] }).manifest.digest).not.toBe(first.manifest.digest);
});

test('context compilation rejects missing, empty and duplicated required sources', () => {
  const input = { profile: 'creation', permissionMode: 'read-only' };
  for (const sections of [[], [{ source: 'entry', content: 'entry' }], [{ source: 'entry', content: ' ' }, { source: 'permission', content: 'permission' }]]) {
    expect(() => compileContext({ ...input, sections })).toThrow();
  }
  expect(() => compileContext({ ...input, sections: [{ source: 'entry', content: 'entry' }, { source: 'entry', content: 'duplicate' }] })).toThrow();
  expect(() => compileContext({ ...input, permissionMode: 'unrestricted', sections: [] })).toThrow();
});
