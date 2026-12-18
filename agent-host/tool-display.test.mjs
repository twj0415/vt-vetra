import { test, expect } from 'bun:test';
import { toolSubject } from './tool-display.mjs';

test('subjects come only from whitelisted fields and stay short', () => {
  expect(toolSubject('document.read', { name: '第一集剧本', resourceId: 'r' })).toBe('《第一集剧本》');
  expect(toolSubject('document_read', { name: '长'.repeat(80) })).toHaveLength(34);
  expect(toolSubject('media_inspect', { mode: 'audio', resourceId: 'r' })).toBe('音频片段');
  expect(toolSubject('creation_draft_upsert', { kind: 'image', count: 4, prompt: 'private prompt' })).toBe('图片草稿 · 4 张');
  expect(toolSubject('creation.draft.upsert', { kind: 'video', count: 1 })).toBe('视频草稿');
  expect(toolSubject('canvas_nodes_create', { nodes: [{}, {}, {}] })).toBe('3 个节点');
  expect(toolSubject('canvas_nodes_create', { nodes: [{}, 'title'] })).toBe('');
  expect(toolSubject('canvas_node_create', { title: '创作简报', prompt: 'private prompt' })).toBe('《创作简报》');
  expect(toolSubject('skill_load', { id: 'x' }, { skillName: () => '镜头语言' })).toBe('《镜头语言》');
});

test('unknown tools, partial arguments and unnamed skills yield no subject', () => {
  expect(toolSubject('canvas_node_update', { patch: { prompt: 'secret' } })).toBe('');
  expect(toolSubject('document_read', undefined)).toBe('');
  expect(toolSubject('document_read', '{"name":')).toBe('');
  expect(toolSubject('skill_load', { id: 'x' })).toBe('');
  expect(toolSubject('media_inspect', { mode: 'other' })).toBe('');
});

test('tool outcome exposes only whitelisted counts', async () => {
  const { toolOutcome } = await import('./tool-display.mjs');
  const result = data => ({ role: 'toolResult', isError: false, content: [{ type: 'text', text: JSON.stringify({ result: data }) }] });
  expect(toolOutcome('skill_catalog', result({ skills: [{ name: 'a', description: 'secret body' }], total: 3 }))).toBe('找到 3 个技能');
  expect(toolOutcome('skill_catalog', result({ skills: [], total: 0 }))).toBe('没有找到可用技能');
  expect(toolOutcome('document_read', result({ text: '正文', truncated: true }))).toBe('内容较长，只读取了前一部分');
  expect(toolOutcome('document_read', result({ text: '正文' }))).toBe('');
  expect(toolOutcome('skill_catalog', { ...result({ total: 2 }), isError: true })).toBe('');
  expect(toolOutcome('canvas_get', result({ nodes: [] }))).toBe('');
  expect(toolOutcome('canvas_assets_import', result({ created:[{id:'private'}], reusedNodeIds:['a','b'] }))).toBe('1 个节点已创建，2 个节点已复用');
  const error = reason => ({isError:true, content:[{type:'text', text:`${reason}: private`}]});
  expect(toolOutcome('canvas_node_delete', error('node_in_use'))).toContain('解除引用');
  expect(toolOutcome('canvas_node_create', error('duplicate_node_title'))).toContain('名称');
  expect(toolOutcome('canvas_assets_import', error('ops_timeout'))).toContain('超时');
  expect(toolOutcome('skill_catalog', { role: 'toolResult', content: [{ type: 'text', text: 'not json' }] })).toBe('');
});

test('failed skill load explains a missing skill with a fixed sentence only', async () => {
  const { toolOutcome } = await import('./tool-display.mjs');
  const failed = text => ({ role: 'toolResult', isError: true, content: [{ type: 'text', text }] });
  expect(toolOutcome('skill_load', failed('skill_unavailable: 该技能不在当前可用目录中 /secret/path'))).toBe('当前可用技能中没有找到这个技能');
  expect(toolOutcome('skill_load', failed('network timeout'))).toBe('');
  expect(toolOutcome('document_read', failed('skill_unavailable'))).toBe('');
});

test('failed tool results distinguish write conflicts and ambiguous media without exposing details', async () => {
  const { toolOutcome } = await import('./tool-display.mjs');
  const failed = reason => ({ isError: true, content: [{ type: 'text', text: `<harness>\n[error] ${reason}: /private/path\n</harness>` }] });
  expect(toolOutcome('canvas_node_configure', failed('revision_conflict'))).toBe('画布已有其他修改，已保留当前内容');
  expect(toolOutcome('canvas_get', { isError: true, content: [{ type: 'text', text: '<harness>\n[error] canvas_read_field_missing\n</harness>' }] })).toBe('找不到指定的字段');
  expect(toolOutcome('canvas_node_configure', failed('node_field_conflict_already_reported'))).toBe('该字段已有冲突，本轮跳过重复写入');
  expect(toolOutcome('canvas_nodes_create', failed('unsupported_node_type'))).toBe('当前画布不支持直接创建这种节点');
  expect(toolOutcome('canvas_nodes_create', failed('Validation failed for tool "canvas_nodes_create"'))).toBe('节点参数格式有误，本次未写入');
  expect(toolOutcome('media_inspect', failed('media_resource_required'))).toBe('找到多个素材，需要先确定要读取哪一个');
  expect(toolOutcome('media_inspect', failed('internal_error'))).toBe('');
});
