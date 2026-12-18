import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CreationQuestionCard } from "../src/components/assistant/assistant-question-card";
import { CreationQuestionGroup, questionGroupMessage } from "../src/components/assistant/assistant-question-group";
import type { CreationQuestion } from "../src/services/api/agent-assistant";

const question: CreationQuestion = { id: "question", question: "采用什么尺寸？", workItemId: "work", revision: 3, options: [{ id: "portrait", label: "竖版", recommended: true }, { id: "landscape", label: "横版" }], reason: "尺寸会影响构图" };
const render = (props: Partial<Parameters<typeof CreationQuestionCard>[0]> = {}) => renderToStaticMarkup(<CreationQuestionCard question={question} turnId="origin" disabled={false} expired={false} onAnswer={async () => {}} {...props} />);

test("clarification recommendations are inline and remain unselected", () => {
    const html = render();
    expect(html).toContain("尺寸会影响构图");
    expect(html).toContain('class="creation-question-option-label">竖版（推荐）</span>');
    expect(html).not.toContain("横版（推荐）");
    expect(render({ question: { ...question, options: question.options.map(option => ({ ...option, recommended: false })) } })).not.toContain("（推荐）");
    // 选项是单选语义，初始没有选中项；Tab 停在第一项。
    expect(html).toContain('role="radiogroup"');
    expect(html.match(/role="radio"/g)).toHaveLength(2);
    expect(html).not.toContain('aria-checked="true"');
    expect(html).toContain('aria-label="补充创作要求"');
    expect(html).toContain("发送回答");
    // 普通澄清不产生费用，不显示付费说明；调用方需要时自己传入。
    expect(html).not.toContain("付费生成仍需单独确认");
    expect(render({ hint: "回答会保留并继续当前任务；付费生成仍需单独确认。" })).toContain("付费生成仍需单独确认");
    const freeText = render({ question: { ...question, options: [] } });
    expect(freeText).toContain("你的回答");
    expect(freeText).not.toContain("用默认");
});

test("a clarification that starts generation states parameters and how the answer is used", () => {
    const html = render({ question: { ...question, options: [] }, hint: "回答后直接开始生成：模型 · 1:1 · 1 张，按所选渠道计费。", note: "回答只用来判断参考素材和修改对象，不会改动原提示词；要改画面内容请重新发送。", submitLabel: "回答并生成图片" });
    expect(html).toContain("模型 · 1:1 · 1 张");
    expect(html).toContain("不会改动原提示词");
    expect(html).toContain("回答并生成图片");
    expect(html).not.toContain('role="radiogroup"');
});

test("clarification receipts distinguish a recorded answer from an adopted constraint", () => {
    const answer = { turnId: "origin", questionId: question.id, text: "竖版9:16" };
    const recorded = render({ answer });
    expect(recorded).toContain(question.question);
    expect(recorded).toContain("已回答：竖版9:16");
    expect(recorded).not.toContain("回答已记录");
    expect(recorded).not.toContain("已按此回答更新");
    const adopted = render({ answer, question: { ...question, decision: { constraintIds: ["ratio"], turnId: "resume" } } });
    expect(adopted).toContain("已按此回答更新当前任务的要求");
    expect(adopted).not.toContain("<button");
});

const second: CreationQuestion = { id: "subject", question: "画面主体是什么？", workItemId: "work", revision: 3, options: [] };
const group = (props: Partial<Parameters<typeof CreationQuestionGroup>[0]> = {}) => renderToStaticMarkup(<CreationQuestionGroup questions={[question, second]} turnId="origin" answers={[undefined, undefined]} disabled={false} expired={() => false} onAnswer={async () => {}} onAnswerGroup={async () => {}} {...props} />);

test("a question group opens on the first question with progress and icon navigation in the header", () => {
    const html = group();
    const header = html.match(/<header>(.*?)<\/header>/)?.[1];
    expect(html).toContain("采用什么尺寸？");
    expect(html).not.toContain("画面主体是什么？");
    expect(header).toContain('aria-label="第 1 题，共 2 题"');
    expect(header).toMatch(/<button(?=[^>]*disabled="")(?=[^>]*aria-label="上一题")[^>]*><span[^>]*><svg/);
    expect(header).toMatch(/<button(?=[^>]*disabled="")(?=[^>]*aria-label="下一题")[^>]*><span[^>]*><svg/);
    expect(html.match(/<footer>(.*?)<\/footer>/)?.[1]).toMatch(/<button[^>]*disabled=""[^>]*><span>确定<\/span>/);
    expect(html).not.toContain("发送回答");
    expect(html).not.toContain("由助手决定");
    expect(html).not.toContain("自行填写");
    expect(html).toMatch(/<textarea(?=[^>]*aria-label="你的回答")(?=[^>]*placeholder="或直接输入答案")/);
    expect(html.match(/aria-label="创作澄清问题"/g)).toHaveLength(1);
    expect(html).not.toContain("付费生成仍需单独确认");
    // 只剩一题时回到单卡，不出现进度。
    const last = group({ answers: [{ turnId: "origin", questionId: question.id, text: "竖版" }, undefined] });
    expect(last).toContain("画面主体是什么？"); expect(last).not.toContain("下一题"); expect(last).toContain("已回答：竖版");
});

test("answered groups are summarised together and the message pairs each question", () => {
    const answers = [{ turnId: "origin", questionId: question.id, text: "竖版" }, { turnId: "origin", questionId: second.id, text: "一只猫" }];
    const html = group({ answers });
    expect(html).toContain("已回答 2 个问题"); expect(html).toContain("一只猫"); expect(html).not.toContain("<button");
    expect(group({ answers, collapseAnswers: true })).toContain('<details class="creation-question-history-group"><summary>已回答 2 个问题');
    expect(questionGroupMessage([{ question, answer: answers[0] }, { question: second, answer: answers[1] }])).toBe("采用什么尺寸？\n竖版\n\n画面主体是什么？\n一只猫");
    expect(questionGroupMessage([{ question, answer: answers[0] }])).toBe("竖版");
});

test("expired questions remain readable without answer controls", () => {
    const html = render({ expired: true });
    expect(html).toContain(question.question);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<textarea");
});

test("pending questions can be cancelled once per group and keep a read-only receipt", () => {
    const first = { ...question, groupId: "group" };
    const last = { ...second, groupId: "group" };
    const onCancel = async () => {};
    expect(render({ question: first, disabled: true, onCancel })).toMatch(/<button[^>]*class="[^"]*btn-text[^"]*"[^>]*><span>取消追问<\/span>/);
    expect(group({ questions: [first, last], onCancel }).match(/取消追问/g)).toHaveLength(1);

    const html = group({ questions: [{ ...first, status: "cancelled" }, { ...last, status: "cancelled" }], onCancel });
    expect(html).toContain("已取消追问");
    expect(html).toContain(last.question);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<textarea");

    const mixed = group({ questions: [first, { ...last, status: "cancelled" }], answers: [{ turnId: "origin", questionId: first.id, text: "竖版" }, undefined], onCancel });
    expect(mixed).toContain("已回答：竖版");
    expect(mixed).toContain("已取消追问");
    expect(mixed).not.toContain("<button");
});
