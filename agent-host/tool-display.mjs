// Deterministic, display-only subjects for tool rows ("《第一集剧本》", "3 个节点").
// Only whitelisted, short fields leave the host; raw arguments never do.

const clip = (value, max = 32) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const titled = value => { const text = clip(value); return text ? `《${text}》` : ''; };
const count = (value, unit) => Array.isArray(value) && value.length ? `${value.length} ${unit}` : '';
const key = name => String(name || '').replace(/[._-]/g, '').toLowerCase();

const MEDIA_MODE = { frames: '画面截图', video: '视频片段', audio: '音频片段' };

/**
 * @param {string} name official tool name
 * @param {unknown} args possibly partial while the call streams
 * @param {{ skillName?: (id: string) => string | undefined }} [context]
 */
export function toolSubject(name, args, context = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  const tool = key(name);
  if (tool === 'skillload' || tool === 'skilluse') {
    const id = typeof args.id === 'string' ? args.id : '';
    return id ? titled(context.skillName?.(id) || '') : '';
  }
  if (tool === 'professionalload') return '';
  if (tool === 'skillfile' && typeof args.path === 'string') {
    const segments = args.path.split('/');
    if (segments[0] === 'references' && segments.every(segment => segment && segment !== '.' && segment !== '..' && !/[:\\]/.test(segment))) {
      return clip(segments.slice(-2).join('/'), 64);
    }
  }
  if (tool === 'documentread') return titled(args.name);
  if (tool === 'mediainspect') return MEDIA_MODE[args.mode] || '';
  if (tool === 'creationdraftupsert') {
    const kind = args.kind === 'video' ? '视频' : args.kind === 'image' ? '图片' : '';
    if (!kind) return '';
    const total = Number.isInteger(args.count) && args.count > 1 ? ` · ${args.count} ${kind === '视频' ? '条' : '张'}` : '';
    return `${kind}草稿${total}`;
  }
  if (tool === 'generationpropose') return args.kind === 'video' ? '视频' : args.kind === 'image' ? '图片' : '';
  if (tool === 'canvasnodecreate') return typeof args.title === 'string' ? titled(args.title) : '';
  if (tool === 'canvasdocumentscreate') return count(args.documents, '份文档');
  if (tool === 'canvasassetsimport') return count(args.items, '份素材');
  if (tool === 'canvasstoryboardgroupcreate') return count(args.images, '张图片');
  if (tool === 'canvasnodesarrange' || tool === 'canvasnodesconfigure') return count(args.nodeIds, '个节点');
  if (tool === 'canvasnodesupdate') return count(args.updates, '个节点');
  if (tool === 'canvasedgescreate') return count(args.edges, '条连线');
  if (tool === 'canvascharactersave') return titled(args.name);
  if (tool === 'canvasbatchrowsappend') return count(args.rows, '行');
  if (tool === 'canvasscriptcreate') return count(args.rows, '行分镜');
  if (tool === 'canvasnodescreate' && Array.isArray(args.nodes) &&
      args.nodes.every(node => node && typeof node === 'object' && !Array.isArray(node))) {
    return count(args.nodes, '个节点');
  }
  if (tool === 'canvasscriptrowsappend') return count(args.rows, '行分镜');
  if (tool === 'canvasgenerationpropose') return count(args.nodeIds, '个节点');
  return '';
}

// One short, whitelisted outcome line under a finished tool row ("找到 3 个技能").
// Reads only counts/flags from the backend envelope; result bodies never leave the host.
function envelope(message) {
  const text = message?.content?.find?.(part => part?.type === 'text')?.text;
  if (typeof text !== 'string' || text.length > 512 * 1024) return null;
  try { const data = JSON.parse(text); return data && typeof data === 'object' ? data.result ?? null : null; } catch { return null; }
}

/** @param {string} name official tool name @param {any} message toolResult message */
export function toolOutcome(name, message) {
  if (!message) return '';
  const tool = key(name);
  if (message.isError === true) {
    // Only a fixed sentence for a known reason; the error text itself never leaves the host.
    const text = message.content?.find?.(part => part?.type === 'text')?.text;
    if (typeof text !== 'string') return '';
    if ((tool === 'skillload' || tool === 'skillget') && /\bskill_(unavailable|not_common)\b/.test(text)) return '当前可用技能中没有找到这个技能';
    const reason = /^(?:\[error\] )?([a-z_]+)(?::|$)/m.exec(text)?.[1];
    if (tool.startsWith('canvas')) {
      if ((tool === 'canvasnodecreate' || tool === 'canvasnodescreate') &&
          /^(?:\[error\] )?Validation failed for tool "canvas_nodes?_create":/m.test(text)) {
        return '节点参数格式有误，本次未写入';
      }
      if (tool === 'canvasdocumentscreate' &&
          /Validation failed for tool "canvas_documents_create"|份文档正文为空/.test(text)) {
        return '请检查文档正文是否为空';
      }
      if (reason === 'revision_conflict' || reason === 'stale_revision') return '画布已有其他修改，已保留当前内容';
      if (reason === 'canvas_read_node_missing') return '当前画布里找不到该节点';
      if (reason === 'canvas_read_field_missing') return '找不到指定的字段';
      if (reason === 'text_match_missing') return '有节点找不到指定原文，整批未修改';
      if (reason === 'text_match_ambiguous') return '插入位置不唯一，请提供更长的原文';
      if (reason === 'empty_text_source') return '原文为空，已停止复制';
      if (reason === 'turn_intent_changed') return '已收到补充要求，本次修改暂缓';
      if (reason === 'canvas_draft_expired') return '修改草稿已过期，请核对当前画布';
      if (reason === 'node_kind_mismatch') return '节点类型与操作不匹配';
      if (reason === 'duplicate_node_title') return '节点名称已使用，请换一个名称';
      if (reason === 'node_locked') return '目标或组内节点已锁定';
      if (reason === 'node_in_use') return '分镜、批量表或时间线仍有引用，请先解除引用';
      if (reason === 'invalid_script') return '请检查脚本标题、镜头内容和对应的图片数量';
      if (reason === 'ops_timeout') return '等待本机服务超时，请核对画布中的实际结果';
      if (reason === 'scope_denied') return '操作超出本轮可用范围，请检查画布和素材引用';
      if (reason === 'asset_resource_mismatch') return '素材与文件不匹配，请重新引用素材';
      if (reason === 'invalid_attachment_selection') return '请选择要完整导入的素材';
      if (reason === 'unsupported_document' || reason === 'invalid_document') return '请使用 256 KiB 以内的 UTF-8 TXT 或 Markdown 文件';
      if (reason === 'node_field_conflict_already_reported') return '该字段已有冲突，本轮跳过重复写入';
      if (reason === 'unsupported_node_type') return '当前画布不支持直接创建这种节点';
    }
    if (tool === 'mediainspect' && reason === 'media_resource_required') return '找到多个素材，需要先确定要读取哪一个';
    if (tool === 'mediainspect' && reason === 'media_input_unsupported') return '当前模型连接不支持原生音视频';
    return '';
  }
  const result = envelope(message);
  if (!result || typeof result !== 'object') return '';
  if (tool === 'canvasnodesupdate' || tool === 'canvasnodesupdateresume' || tool === 'canvasnodesconfigure') return count(result.updatedNodeIds, '个节点已更新');
  if (tool === 'canvasnodescreate') return [count(result.created, '个节点已创建'), count(result.createdEdgeIds, '条连线已添加')].filter(Boolean).join('，');
  if (['canvasassetsimport', 'canvasstoryboardgroupcreate', 'canvasscriptcreate'].includes(tool)) {
    return [count(result.created, '个节点已创建'), count(result.reusedNodeIds, '个节点已复用')].filter(Boolean).join('，');
  }
  if (tool === 'skillcatalog') {
    const total = Number.isSafeInteger(result.total) ? result.total : Array.isArray(result.skills) ? result.skills.length : -1;
    if (total < 0) return '';
    return total ? `找到 ${total} 个技能` : '没有找到可用技能';
  }
  if (tool === 'documentread' && result.truncated === true) return '内容较长，只读取了前一部分';
  return '';
}
