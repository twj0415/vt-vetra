// 助手过程区的唯一文案表：创作页和画布助手共用，状态措辞统一在这里改。
// subject 是宿主按白名单字段生成的对象（《第一集剧本》、3 个节点），缺省时退回通用对象。
import { formatGenerationElapsed } from "@/lib/generation-task-display";

export type AssistantActivityState = "pending" | "running" | "completed" | "failed" | "interrupted";

// {x} 替换为对象；没有对象时用 noun。合并文案只用于同类连续完成的多次调用。
// 中断默认由进行时文案去掉“正在”再接“时中断”；进行时不以“正在”开头的条目单独写 interrupted。
// tag 是带对象标签时的动作标题（原型写法：“查看图片 [a.png] [b.png]”），对象不再拼进句子。
type ToolCopy = { preparing?: string; running: string; done: string; failed: string; noun: string; group?: string; interrupted?: string; tag?: { running: string; done: string; failed: string } };

const toolKey = (name: string) => name.replace(/[._-]/g, "").toLowerCase();

const COPY: Array<[test: (key: string) => boolean, copy: ToolCopy]> = [
    [key => key.includes("creationdraftupsert"), { running: "正在写{x}", done: "保存{x}", failed: "未能保存{x}", noun: "生成草稿" }],
    [key => key.includes("creationdraftget"), { running: "正在核对{x}", done: "核对{x}", failed: "未能读取{x}", noun: "生成草稿" }],
    [key => key.includes("creationquestion"), { running: "有一点想先跟你确认", done: "向你提问", failed: "未能发出问题", interrupted: "提问时中断", noun: "" }],
    [key => key.includes("creationplan"), { running: "正在安排步骤", done: "安排步骤", failed: "未能更新步骤", noun: "" }],
    [key => key.includes("skilluse"), { running: "正在记录技能用法", done: "记录技能用法", failed: "未能记录技能用法", noun: "" }],
    [key => key.includes("skillsearch") || key.includes("skilllist") || key.includes("skillcatalog"), { running: "正在查找技能", done: "查找技能", failed: "未能查找技能", noun: "" }],
    [key => key.includes("skillfile"), { running: "正在读取技能参考文件{x}", done: "读取技能参考文件{x}", failed: "未能读取技能参考文件{x}", noun: "", group: "skill-file",
        tag: { running: "正在读取技能参考文件", done: "读取技能参考文件", failed: "未能读取技能参考文件" } }],
    [key => key.includes("skillload") || key.includes("skillget") || key.includes("professionalload"), { running: "正在读取技能{x}", done: "读取技能{x}", failed: "未能读取技能{x}", noun: "", group: "skill",
        tag: { running: "正在读取技能", done: "读取技能", failed: "未能读取技能" } }],
    [key => key.includes("catalog"), { running: "正在确认可用模型", done: "确认可用模型", failed: "未能读取可用模型", noun: "" }],
    [key => key.includes("documentskip"), { running: "未展开{x}", done: "未展开文件{x}", failed: "未展开文件{x}", noun: "文件",
        tag: { running: "未展开文件", done: "未展开文件", failed: "未展开文件" } }],
    [key => key.includes("videoattach"), { running: "附带{x}", done: "附带视频{x}", failed: "未能附带视频{x}", noun: "视频",
        tag: { running: "附带视频", done: "附带视频", failed: "未能附带视频" } }],
    [key => key.includes("audioattach"), { running: "附带{x}", done: "附带音频{x}", failed: "未能附带音频{x}", noun: "音频",
        tag: { running: "附带音频", done: "附带音频", failed: "未能附带音频" } }],
    [key => key.includes("imageread"), { running: "正在查看{x}", done: "查看图片{x}", failed: "未能查看{x}", noun: "图片", group: "media",
        tag: { running: "正在查看图片", done: "查看图片", failed: "未能查看图片" } }],
    [key => key.includes("documentread"), { running: "正在读取{x}", done: "读取文件{x}", failed: "未能读取{x}", noun: "参考文档", group: "document",
        tag: { running: "正在读取文件", done: "读取文件", failed: "未能读取文件" } }],
    [key => key.includes("mediaoverview"), { running: "正在盘点{x}", done: "盘点{x}", failed: "未能读取{x}", noun: "素材", group: "media" }],
    [key => key.includes("mediainspect"), { running: "正在查看{x}", done: "查看{x}", failed: "未能查看{x}", noun: "参考素材", group: "media" }],
    [key => key.includes("mediacheck"), { running: "正在检查{x}的画面和声音", done: "检查{x}的画面和声音", failed: "未能检查{x}", noun: "素材", group: "media" }],
    [key => key.includes("contextreadsource") || key.includes("contextreadreply"), { running: "正在回看前文资料", done: "回看前文资料", failed: "未能读取前文资料", noun: "" }],
    [key => key.includes("taskget"), { running: "正在查看{x}进度", done: "查看{x}进度", failed: "未能读取{x}进度", noun: "生成任务" }],
    [key => key.includes("contextupdate"), { running: "正在记下要点", done: "记下要点", failed: "未能记录要点", noun: "" }],
    [key => key.includes("generationcontext"), { running: "正在整理提示词和参数", done: "整理提示词和参数", failed: "未能整理生成要求", noun: "" }],
    [key => key === "generationpropose", { running: "正在整理{x}方案", done: "给出{x}方案", failed: "未能给出{x}方案", noun: "生成" }],
    [key => key.includes("canvasget") || key.includes("canvassearch"), { running: "正在查看画布", done: "查看画布", failed: "未能读取画布", noun: "", group: "canvas-read" }],
    [key => key === "canvasdocumentscreate", { running: "正在创建{x}", done: "创建{x}", failed: "未能创建{x}", noun: "文档", group: "canvas" }],
    [key => key === "canvasstoryboardgroupcreate", { running: "正在创建图片分镜组", done: "创建图片分镜组", failed: "未能创建图片分镜组", noun: "", group: "canvas" }],
    [key => key === "canvasassetsimport", { running: "正在导入素材", done: "导入画布素材", failed: "未能导入画布素材", noun: "", group: "canvas" }],
    [key => key === "canvasnodesarrange", { running: "正在整理节点", done: "整理节点", failed: "未能整理节点", noun: "", group: "canvas" }],
    [key => key === "canvasedgescreate", { preparing: "正在准备节点连线", running: "正在批量连接节点", done: "批量连接节点", failed: "未能批量连接节点", noun: "", group: "canvas" }],
    [key => key === "canvascharactersave", { running: "正在保存角色卡", done: "保存角色卡", failed: "未能保存角色卡", noun: "", group: "canvas" }],
    [key => key === "canvasscriptcreate", { running: "正在创建分镜脚本", done: "创建分镜脚本", failed: "未能创建分镜脚本", noun: "", group: "canvas" }],
    [key => key === "canvasbatchrowsappend", { running: "正在填写批量表", done: "填写批量表", failed: "未能填写批量表", noun: "", group: "canvas" }],
    [key => key.includes("canvasnodescreate") || key.includes("canvasnodecreate"), { preparing: "正在准备新节点", running: "正在添加{x}", done: "添加{x}", failed: "未能添加{x}", noun: "节点", group: "canvas" }],
    [key => key.includes("canvasnodeconfigure") || key === "canvasnodesconfigure", { running: "正在设置生成参数", done: "设置生成参数", failed: "未能设置生成参数", noun: "", group: "canvas" }],
    [key => key.includes("canvasnodeupdate") || key === "canvasnodesupdate", { preparing: "正在准备节点修改内容", running: "正在修改{x}", done: "修改{x}", failed: "未能修改{x}", noun: "节点", group: "canvas" }],
    [key => key === "canvasnodebindasset", { running: "正在将素材放入节点", done: "将素材放入节点", failed: "未能将素材放入节点", noun: "", group: "canvas" }],
    [key => key === "canvastaskbind", { running: "正在关联生成结果", done: "关联生成结果", failed: "未能关联生成结果", noun: "", group: "canvas" }],
    [key => key === "canvasdocumentcommit", { running: "正在保存画布内容", done: "保存画布内容", failed: "未能保存画布内容", noun: "", group: "canvas" }],
    [key => key.includes("canvasnodemove"), { running: "正在调整节点位置", done: "调整节点位置", failed: "未能调整节点位置", noun: "", group: "canvas" }],
    [key => key.includes("canvasnodedelete") || key.includes("canvasedgedelete"), { running: "正在删除画布内容", done: "删除画布内容", failed: "未能删除画布内容", noun: "", group: "canvas" }],
    [key => key.includes("canvasedgecreate"), { running: "正在连接节点", done: "连接节点", failed: "未能连接节点", noun: "", group: "canvas" }],
    [key => key.includes("canvasscript"), { running: "正在写入{x}", done: "写入{x}", failed: "未能写入{x}", noun: "分镜表", group: "canvas" }],
    [key => key.includes("canvastimeline"), { running: "正在编辑时间线", done: "编辑时间线", failed: "未能编辑时间线", noun: "", group: "canvas" }],
    [key => key.includes("canvasgenerationpropose"), { running: "正在准备生成建议", done: "给出生成建议", failed: "未能给出生成建议", noun: "" }],
    [key => key.includes("canvas"), { running: "正在修改画布", done: "修改画布", failed: "未能修改画布", noun: "", group: "canvas" }],
    [key => key.includes("asset") || key.includes("search") || key.includes("list"), { running: "正在找相关素材", done: "查找相关素材", failed: "未能查找素材", noun: "" }],
];
const FALLBACK: ToolCopy = { running: "正在处理", done: "完成一步处理", failed: "有一步没有完成", interrupted: "处理时中断", noun: "" };

const MANY: Record<string, (count: number, subjects: string[]) => string> = {
    "skill-file": (count, subjects) => new Set(subjects).size === count ? `读取 ${count} 个技能参考文件` : `读取技能参考文件 ${count} 次`,
    skill: (count, subjects) => subjects.length === count ? `读取 ${new Set(subjects).size} 个技能：${[...new Set(subjects)].map(plain).join("、")}` : `读取技能 ${count} 次`,
    document: (count, subjects) => subjects.length === count ? `读取 ${new Set(subjects).size} 个文件：${[...new Set(subjects)].map(plain).join("、")}` : `读取文件 ${count} 次`,
    media: count => `查看 ${count} 个素材`,
    "canvas-read": count => `查看画布 ${count} 次`,
    canvas: count => `画布操作 ${count} 次`,
};

function plain(subject: string) {
    return subject.replace(/^《|》$/g, "");
}

function copyFor(toolName: string) {
    const key = toolKey(toolName);
    return COPY.find(([test]) => test(key))?.[1] ?? FALLBACK;
}

function fill(template: string, subject: string | undefined, noun: string) {
    const value = subject ? (/^\d/.test(subject) ? ` ${subject} ` : subject) : noun;
    return template.replace("{x}", value).replace(/\s{2,}/g, " ").trim();
}

/** 计划工具是过程骨架，运行与成功记录不单独占一行；失败和中断仍然展示。 */
export function isPlanTool(toolName: string) {
    return toolKey(toolName) === "creationplan";
}

function interruptedTemplate(copy: ToolCopy) {
    if (copy.interrupted) return copy.interrupted;
    return copy.running.startsWith("正在") ? `${copy.running.slice(2)}时中断` : copy.failed;
}

export function assistantActivityLabel(toolName: string, state: AssistantActivityState, subject?: string) {
    const copy = copyFor(toolName);
    if (state === "pending" && copy.preparing) return copy.preparing;
    if (state === "interrupted") return fill(interruptedTemplate(copy), subject, copy.noun).replace(/\s+时中断$/, "时中断");
    const template = state === "running" || state === "pending" ? copy.running : state === "completed" ? copy.done : copy.failed;
    return fill(template, subject, copy.noun);
}

export function assistantActivityGroup(toolName: string) {
    return copyFor(toolName).group;
}

/** 同类连续完成的多次调用合成一句；没有合并文案的组返回 undefined。 */
export function assistantActivityMany(group: string, count: number, subjects: string[], toolName?: string) {
    if (toolName) {
        const key = toolKey(toolName);
        if (key === "hostimageread") return `查看了 ${count} 张图片`;
        if (key === "hostdocumentread") return `读取了 ${count} 份文件`;
        if (key === "canvasnodecreate") return `添加了 ${count} 个节点`;
        if (key === "canvasnodescreate" && subjects.length === count && subjects.every(subject => /^\d+ 个节点$/.test(subject))) {
            return `添加了 ${subjects.reduce((sum, subject) => sum + parseInt(subject, 10), 0)} 个节点`;
        }
        if (group === "canvas" || group === "media") return `${assistantActivityLabel(toolName, "completed")} ${count} 次`;
    }
    return MANY[group]?.(count, subjects);
}

export function assistantStateText(state: AssistantActivityState) {
    if (state === "completed") return "完成";
    if (state === "failed") return "失败";
    if (state === "interrupted") return "已中断";
    if (state === "running") return "进行中";
    return "等待中";
}

/** 与生成耗时同一种写法；不足 1 秒按 1 秒，避免显示“用时 0 秒”。 */
export function assistantElapsedText(ms: number) {
    return formatGenerationElapsed(Math.max(1000, ms));
}

/** 带对象标签展示时只取动作部分（“查看了”“参考了技能”），对象由标签单独呈现。 */
export function assistantActivityAction(toolName: string, state: AssistantActivityState) {
    const copy = copyFor(toolName);
    if (state === "pending" && copy.preparing) return copy.preparing;
    if (state === "interrupted") return fill(interruptedTemplate(copy.tag ? { ...copy, ...copy.tag } : copy), "", "").replace(/\s+时中断$/, "时中断");
    const source = copy.tag || copy;
    const template = state === "running" || state === "pending" ? source.running : state === "completed" ? source.done : source.failed;
    return fill(template, "", "");
}
