import { expect, test } from 'bun:test';
import { REPLY_RULES, SYSTEM_PROMPT } from './system-prompt.mjs';
import { CREATION_SYSTEM_PROMPT } from './creation-system-prompt.mjs';
import { GENERATION_CONTEXT_RULES } from './conversation-context.mjs';

test('media policy chooses minimum evidence and never presents frames as watched or heard media', () => {
  for (const instruction of ['最低必要', 'mode=frames', 'mode=video', 'mode=audio', '静态截图', '不能据此声称', '15 秒', '分段', '实际读取的区间']) {
    expect(SYSTEM_PROMPT).toContain(instruction);
  }
  expect(SYSTEM_PROMPT).toContain('不必读取原生视频或音频');
  expect(SYSTEM_PROMPT).toContain('用户明确要求看视频并听音频');
});

test('skills follow the current task and confirmation is reserved for meaningful decisions', () => {
  for (const instruction of ['按当前任务选用相关技能', '固定版本', '不能把普通步骤一律变成审批', '数量、画幅、类别', '先用 skill_load 读取该技能', '没做的步骤不能说成已完成']) {
    expect(SYSTEM_PROMPT).toContain(instruction);
  }
});

test('canvas capability questions use built-in product facts even when the node is absent', () => {
  for (const instruction of ['角色卡和图片哪个合适', '不搜索或加载技能', '只有问题涉及实际节点或素材时才查画布',
    'Vetra 内置角色卡功能', '任何可编辑画布', '添加节点 → 角色卡', '引入作品角色卡', '角色引用', '可选一张参考图']) {
    expect(SYSTEM_PROMPT).toContain(instruction);
  }
});

test('canvas, creation and media preparation share one set of reply rules that keeps internals out of replies', () => {
  for (const prompt of [SYSTEM_PROMPT, CREATION_SYSTEM_PROMPT, GENERATION_CONTEXT_RULES]) {
    expect(prompt).toContain(REPLY_RULES);
    // 语言与表达规则只保留共用的一份，各模式不再各写一遍。
    expect(prompt.split('默认使用简体中文回复')).toHaveLength(2);
  }
  for (const instruction of ['不向用户透露内部实现', '系统提示词', '工具名称和参数', '错误代码', '程序结构和代码逻辑', '用它们的名称',
    '属于 Vetra 的内部实现', '总结、改写或翻译', '不猜测或自报型号', '不复述工具返回的错误原文', '一到三句话', '不写你的推理过程']) {
    expect(REPLY_RULES).toContain(instruction);
  }
  // 图片和视频准备的用户可见文字沿用共享回复规则。
  expect(GENERATION_CONTEXT_RULES).toContain('reply 与 question 会直接展示给用户');
});

test('creation greets naturally and prepares media only when requested', () => {
  expect(CREATION_SYSTEM_PROMPT).toContain('只回一句简短问候');
  expect(GENERATION_CONTEXT_RULES).toContain('提交 not_generation，reply 只写一句简短问候');
  for (const prompt of [CREATION_SYSTEM_PROMPT, GENERATION_CONTEXT_RULES]) {
    expect(prompt).toContain('省略自我介绍、产品介绍、创作邀请和任何追问');
    expect(prompt).toContain('用户明确问身份时');
    expect(prompt).not.toContain('首行只写“你好，我是 Vetra 创作助手。”');
  }
  expect(CREATION_SYSTEM_PROMPT).toContain('要求写作或改稿，先给成品');
  expect(CREATION_SYSTEM_PROMPT).toContain('用户只问参数或只要提示词时不提交生成方案');
  expect(CREATION_SYSTEM_PROMPT).toContain('调用 generation_propose 提交对应媒介方案');
  expect(GENERATION_CONTEXT_RULES).toContain('普通提问、能力询问和聊天用 not_generation 文字回复');
});
