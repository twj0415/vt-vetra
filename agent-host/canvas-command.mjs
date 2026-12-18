// Only match a complete instruction with a closed set of already-authorized targets.
// Ambiguous counts, subsets, creative work and follow-up requirements need the model.
const layouts = new Map([
  ['横排', 'row'], ['横向排列', 'row'], ['排成一行', 'row'], ['水平排列', 'row'],
  ['竖排', 'column'], ['纵向排列', 'column'], ['排成一列', 'column'], ['垂直排列', 'column'],
  ['网格排列', 'grid'], ['宫格排列', 'grid'], ['排成网格', 'grid'],
  ['编组', 'group'], ['打组', 'group'], ['分组', 'group'], ['编成一组', 'group'], ['合成一组', 'group'],
]);
const counts = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六'];
const media = { 图片: 'image', 图: 'image', 照片: 'image', 视频: 'video', 音频: 'audio', 文件: 'file' };

// Match the entire command before normalizing whitespace. Spaces and newlines
// inside quoted literals belong to the document, including leading spaces.
function selectedTextEdit(raw, ids, target) {
  if (ids.length > 32) return;
  const prefix = /^(?:请)?(?:帮我)?(?:把|将)?(?:当前)?(?:选中|所选)(?:的)?(?:这些)?(?:节点|对象)?(?:的)?(?:提示词|正文)(?:[中里]的?)?(?:全部|都|统一)?\s*/u;
  const instruction = raw.trim().replace(/[。！!]$/, '');
  if (!prefix.test(instruction)) return;
  const action = instruction.replace(prefix, '');
  const replace = /^(?:把|将)?“([^“”]+)”\s*(?:全部|都|统一)?(?:替换为|替换成|改成|改为)\s*“([^“”]+)”$/u.exec(action)
    ?? /^(?:把|将)?"([^"]+)"\s*(?:全部|都|统一)?(?:替换为|替换成|改成|改为)\s*"([^"]+)"$/u.exec(action);
  const append = /^(?:在)?(?:末尾|结尾)?(?:追加|加上)\s*“([^“”]+)”$/u.exec(action)
    ?? /^(?:在)?(?:末尾|结尾)?(?:追加|加上)\s*"([^"]+)"$/u.exec(action);
  if (!replace && !append) return;
  const edit = replace ? { mode: 'replaceAll', match: replace[1], text: replace[2] } : { mode: 'append', text: append[1] };
  return { name: 'canvas_nodes_update', args: { ...target, updates: ids.map(nodeId => ({ nodeId })), edit } };
}

function attachmentCommand(text, items, references) {
  if (items.length > 16 || items.some(item => !item.assetId || !item.resourceId || item.nodeId || item.start != null || item.end != null ||
    !['image', 'video', 'audio', 'file'].includes(item.kind) ||
    item.kind === 'file' && !/\.(txt|md|markdown)$/i.test(item.name))) return;
  if (references?.some(ref => ref.kind !== 'asset' || !items.some(item => item.assetId === ref.id))) return;
  const group = /(?:组成|创建为|建成)(?:一个)?(?:图片)?分镜组$/.test(text);
  const verbFirst = /^(?:添加|导入|插入|放入)(.+?)(?:到|至|进)(?:当前|这个)?画布[里上中]?$/.exec(text);
  const subject = group ? text.replace(/(?:组成|创建为|建成)(?:一个)?(?:图片)?分镜组$/, '')
    : verbFirst?.[1] ?? text.replace(/(?:添加|加|放|放入|放在|导入|插入|拖入|加入)(?:到|至|进)?(?:当前|这个)?画布[里上中]?$/, '');
  if (subject === text) return;
  const match = /^(?:把|将)?(?:这几|这些|这|所有|全部|上传的|我上传的)?(\d+|[一二两三四五六七八九十]+)?[张个份段]?((?:附件|素材|图片|图|照片|视频|音频|文件))?(?:都|全部|一起|原样)?$/.exec(subject);
  if (!match || (!match[2] && subject && !['把这些', '将这些', '全部', '都'].includes(subject))) return;
  const [, count, kind] = match;
  if (count && Number(count) !== items.length && counts[items.length] !== count && !(count === '两' && items.length === 2)) return;
  if (media[kind] && items.some(item => item.kind !== media[kind])) return;
  if (group && (items.length < 2 || items.some(item => item.kind !== 'image'))) return;
  const countExpected = group ? items.length : new Set(items.map(item => JSON.stringify([item.assetId, item.resourceId]))).size;
  return { name: group ? 'canvas_storyboard_group_create' : 'canvas_assets_import', args: {}, countExpected };
}

export function canvasCommand(input) {
  if (input.scope?.kind !== 'canvas' || input.scope.id !== input.canvasId || !['canvas', 'full-access'].includes(input.permissionMode) ||
      !Number.isSafeInteger(input.revisionBefore) || input.revisionBefore < 1 || input.retryOfTurnId || input.generationPreparation ||
      input.skills?.length || input.professionals?.length || input.questionAnswer || input.questionAnswers?.length || input.supplements?.length) return;
  const text = (input.userText ?? input.message ?? '').trim().replace(/\s+/g, '').replace(/^(?:请)?(?:帮我|麻烦)?/, '').replace(/[。！!]$/, '');
  if (input.attachments?.length) return attachmentCommand(text, input.attachments, input.references);
  const ids = input.selectedNodeIds || [];
  if (!ids.length || ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length || input.references?.length) return;
  const target = { expectedRevision: input.revisionBefore };
  const edit = selectedTextEdit(input.userText ?? input.message ?? '', ids, target);
  if (edit) return edit;
  const action = text.replace(/^(?:把|将)?(?:当前)?(?:选中|所选)(?:的)?(?:这些)?(?:节点|对象|元素|内容)?(?:全部|都)?/, '');
  const mode = layouts.get(action);
  if (mode && ids.length >= 2 && ids.length <= 200) return { name: 'canvas_nodes_arrange', args: { ...target, nodeIds: ids, mode } };
  if (ids.length >= 2 && ids.length <= 65 && /^(?:按选择顺序|按选中顺序)(?:依次)?(?:连线|连接)$/.test(action)) {
    const edges = ids.slice(1).map((toNodeId, index) => ({ fromNodeId: ids[index], toNodeId }));
    return { name: 'canvas_edges_create', args: { ...target, edges } };
  }
  const duration = /^(?:视频(?:节点)?的?)?时长(?:统一)?(?:改为|设为|改成|设置为|调成|调整为)([1-9]\d{0,2})秒$/.exec(action);
  if (duration && ids.length <= 64 && Number(duration[1]) <= 600) {
    const args = { ...target, kind: 'video', patch: { seconds: duration[1] } };
    return ids.length === 1 ? { name: 'canvas_node_configure', args: { ...args, nodeId: ids[0] } }
      : { name: 'canvas_nodes_configure', args: { ...args, nodeIds: ids } };
  }
}

export function commandReply(command, result) {
  function requireReceipt(valid) {
    if (!valid) throw Object.assign(new Error('canvas_receipt_missing'), { reason: 'canvas_receipt_missing' });
  }
  requireReceipt(Number.isSafeInteger(result?.revision) && result.revision > 0);
  const { nodeIds, mode, patch } = command.args;
  switch (command.name) {
    case 'canvas_nodes_update': {
      const ids = command.args.updates.map(update => update.nodeId);
      requireReceipt(Array.isArray(result.updatedNodeIds) && result.updatedNodeIds.length === ids.length && ids.every(id => result.updatedNodeIds.includes(id)));
      return `已更新 ${ids.length} 个节点。`;
    }
    case 'canvas_assets_import': {
      const added = result.created?.length || 0, reused = result.reusedNodeIds?.length || 0;
      requireReceipt(added + reused === command.countExpected && result.created?.every(node => node.id));
      return [added && `已添加 ${added} 份素材`, reused && `复用 ${reused} 个已有节点`].filter(Boolean).join('，') + '。';
    }
    case 'canvas_storyboard_group_create':
      requireReceipt(result.imageNodeIds?.length === command.countExpected &&
        (result.created?.length || result.reusedNodeIds?.length) === command.countExpected + 1);
      return result.created?.length ? '已创建图片分镜组。' : '已复用画布上的分镜组。';
    case 'canvas_nodes_arrange':
      requireReceipt(Array.isArray(result.updatedNodeIds) && (mode !== 'group' || result.createdNodeIds?.length === 1));
      return mode === 'group' ? `已将 ${nodeIds.length} 个节点编成一组。`
        : `已将 ${nodeIds.length} 个节点${{ row: '横向排列', column: '纵向排列', grid: '按网格排列' }[mode]}。`;
    case 'canvas_edges_create': {
      const added = result.createdEdgeIds?.length || 0;
      requireReceipt(added + (result.duplicates ?? 0) === command.args.edges.length);
      return added ? `已添加 ${added} 条连线。` : '这些节点已按顺序连接。';
    }
    case 'canvas_node_configure':
    case 'canvas_nodes_configure':
      requireReceipt(result.draftConfigured === true && (nodeIds ? nodeIds.every(id => result.updatedNodeIds?.includes(id)) : result.nodeId === command.args.nodeId));
      return `已将 ${nodeIds?.length || 1} 个视频节点的生成时长设为 ${patch.seconds} 秒。`;
    default: throw new Error('unknown_canvas_command');
  }
}

// Only a complete, current-canvas receipt can replace the final model call.
export function batchReceiptReply(name, args, content, canvasId) {
  if (args.finishTurn !== true || !canvasId) return;
  let result;
  try { result = JSON.parse(content?.[0]?.text).result; } catch { return; }
  if (result?.canvasId !== canvasId || !Number.isSafeInteger(result.revision) || result.revision < 1) return;
  if (name === 'canvas_nodes_create') {
    const count = args.nodes.length;
    const edges = args.nodes.reduce((total, node) => total + (node.referenceNodeIds?.length || 0), 0);
    if (!count || !Array.isArray(result.created) || result.created.length !== count ||
        !result.created.every(node => node.id) || new Set(result.created.map(node => node.id)).size !== count ||
        (result.createdEdgeIds?.length || 0) !== edges ||
        (edges && (!Array.isArray(result.createdEdgeIds) || !result.createdEdgeIds.every(Boolean) || new Set(result.createdEdgeIds).size !== edges))) return;
    return `已创建 ${count} 个节点${edges ? `，添加 ${edges} 条参考连线` : ''}。`;
  }
  if (name === 'canvas_nodes_update') {
    try { return commandReply({ name, args }, result); } catch { return; }
  }
  if (name === 'canvas_nodes_configure' && result.draftConfigured === true && Array.isArray(result.updatedNodeIds) &&
      result.updatedNodeIds.length === args.nodeIds.length && args.nodeIds.every(id => result.updatedNodeIds.includes(id))) {
    return `已更新 ${args.nodeIds.length} 个节点的生成设置。`;
  }
}
