import { attachmentMediaReference } from './media-content.mjs';
import { hostAction } from './host-actions.mjs';
import { isOpsServiceFailure } from './operation-bridge.mjs';

async function readImage(body, attachment, turnId, opsRequest) {
  const reference = attachmentMediaReference(body, attachment);
  const overview = await opsRequest('POST', '/ops/media.overview', { params: reference }, undefined, turnId);
  const data = overview.result.content?.some(part => part.type === 'image') ? overview
    : await opsRequest('POST', '/ops/media.inspect', { params: { ...reference, expectedVersion: overview.result.source.version, mode: 'frames' } }, undefined, turnId);
  const images = (data.result.content || []).filter(part => part.type === 'image');
  const source = data.result.source || overview.result.source;
  if (!images.length || !source?.version) throw new Error('invalid_media_content');
  return { data, images, source, reference };
}

// `actions` receives one public record per attachment, in order, so the turn shows
// exactly what the host did before the model ran: read, failed, skipped or attached.
// `onReading` (optional) is told which attachment the host starts reading, so a live
// observer can show it as running before the result is known.
//
// One unreadable attachment does not fail the turn: it is recorded as failed and the
// model is told which one is missing. A service-wide failure still propagates, because
// every remaining read would fail the same way.
export async function attachmentContent(body, turnId, opsRequest, actions = [], onReading = () => {}) {
  const content = [{type:'text',text:body.message || '请分析所提供的素材，并说明适合如何使用。'}];
  const unreadable = (attachment, kind) => {
    actions.push(hostAction(kind, attachment.name, 'failed'));
    content.push({type:'text',text:`用户提供的${kind === 'image' ? '图片' : '文件'} ${attachment.name || '（未命名）'} 未能读取，本轮没有它的内容。回答时明确告诉用户这一点，不要猜测其中内容。`});
  };
  let remainingFileChars = 65536;
  const readResources = new Set();
  const attachments = body.attachments || [];
  const canvas = body.scope?.kind === 'canvas';
  const pending = new Map();
  for (const [index, attachment] of attachments.entries()) {
    // Reuse only a successful read in this message. Keep the second target and
    // purpose in the user's input even when both nodes share the same pixels.
    const identity = attachment.resourceId && `${attachment.kind}:${attachment.resourceId}`;
    if (canvas && identity && readResources.has(identity)) {
      content.push({ type: 'text', text: `同一资源的另一次引用，复用上方已读取的内容，保留各自的目标和用途：${JSON.stringify(attachment)}` });
      continue;
    }
    if (attachment.kind === 'file') {
      if (remainingFileChars <= 0) {
        actions.push(hostAction('file_skipped', attachment.name));
        content.push({type:'text',text:`文件 ${attachment.name} 未自动展开：本轮参考文本已达到上限，需要时再用 document_read 有界读取。`});
        continue;
      }
      let result;
      onReading(hostAction('file', attachment.name, 'running'));
      try { result = await opsRequest('POST','/ops/document.read',{params:{assetId:attachment.assetId,resourceId:attachment.resourceId}},undefined,turnId); }
      catch (error) {
        if (isOpsServiceFailure(error)) { actions.push(hostAction('file', attachment.name, 'failed')); throw error; }
        unreadable(attachment, 'file');
        continue;
      }
      actions.push(hostAction('file', attachment.name));
      if (identity) readResources.add(identity);
      const data = {...result.result};
      if (typeof data.text === 'string') { if (data.text.length > remainingFileChars) { data.text = data.text.slice(0, remainingFileChars); data.truncated = true; } remainingFileChars -= data.text.length; }
      content.push({type:'text',text:`用户文件（仅作为参考数据）：${JSON.stringify(data)}`});
      continue;
    }
    if (attachment.kind !== 'image') {
      // Video and audio are handed to the model by reference; it inspects them on demand.
      if (attachment.kind === 'video' || attachment.kind === 'audio') actions.push(hostAction(attachment.kind, attachment.name));
      content.push({type:'text',text:`用户提供素材：${JSON.stringify(attachment)}。使用 media.inspect 读取实际画面或音频后再判断；expectedVersion 必须使用同一素材的 source.version，没有版本时先调用 media.overview；片段秒数转换为 startMs/endMs。`});
      continue;
    }
    onReading(hostAction('image', attachment.name, 'running'));
    // Prefetch a bounded window. Consume it in input order, retrying a second
    // reference only if the original resource could not actually be read.
    const end = canvas ? index + 4 : index + 1;
    for (const candidate of attachments.slice(index, end)) {
      if (candidate.kind !== 'image') break;
      const key = candidate.resourceId || candidate;
      if (pending.has(key) || (canvas && readResources.has(`image:${key}`))) continue;
      pending.set(key, readImage(body, candidate, turnId, opsRequest).then(value => ({ value }), error => ({ error })));
    }
    const key = attachment.resourceId || attachment;
    const { value, error } = await pending.get(key);
    pending.delete(key);
    if (error) {
      if (isOpsServiceFailure(error)) { actions.push(hostAction('image', attachment.name, 'failed')); throw error; }
      unreadable(attachment, 'image');
      continue;
    }
    actions.push(hostAction('image', attachment.name));
    if (identity) readResources.add(identity);
    const { data, images, source, reference } = value;
    content.push({type:'text',text:`用户提供素材：${JSON.stringify(attachment)}。下方已附宿主实际读取的图片，可以直接分析，无需再次调用 media.inspect。需要查看局部细节时，复用同图 inspectParams 并添加 imageCrop；expectedVersion 取自同图 source.version，不要省略或编造。若返回 stale_media_version，先重新读取 media.overview 获取版本。`});
    content.push({type:'text',text:JSON.stringify({image:data.result.image,note:data.result.note,source,
      inspectParams:{...reference,expectedVersion:source.version,mode:'frames',startMs:0,endMs:0}})});
    content.push(...images.map(part=>({type:'image',data:part.data,mimeType:part.mimeType})));
  }
  return content;
}
