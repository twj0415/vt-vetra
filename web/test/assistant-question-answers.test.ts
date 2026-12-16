import { expect, test } from "bun:test";
import { assistantAnswerEchoed } from "../src/lib/assistant-question-answers";
import type { AssistantTurn } from "../src/services/api/agent-assistant";

const turn = (fields: Partial<AssistantTurn>) => ({ turnId: "t", userText: "", selectedNodeIds: [], reply: "", toolCalls: [], createdAt: "2026-11-05T00:00:00Z", ...fields }) as AssistantTurn;
const cat = { resourceId: "cat", kind: "image" as const, name: "猫.png", mimeType: "image/png", bytes: 1, purpose: "analysis" as const };

test("回答媒体准备的澄清问题后，按原文重新准备的那一轮不再重复显示原提示词", () => {
    const original = turn({ turnId: "prepare", userText: "把它的背景换成白色", generationPreparation: "image", attachments: [cat] });
    const answered = turn({ turnId: "again", userText: "把它的背景换成白色", generationPreparation: "image", attachments: [cat],
        generationClarification: { question: "要改哪一张？", answer: "第三张", fromTurnId: "prepare" } });
    expect(assistantAnswerEchoed(answered, [original, answered])).toBe(true);
    // 原轮次不在当前页，或这一轮另写了内容时照常显示。
    expect(assistantAnswerEchoed(answered, [answered])).toBe(false);
    expect(assistantAnswerEchoed({ ...answered, userText: "另写的要求" }, [original, answered])).toBe(false);
});

test("普通消息和带附件的回答仍然显示", () => {
    const plain = turn({ turnId: "plain", userText: "你好" });
    expect(assistantAnswerEchoed(plain, [plain])).toBe(false);
    const withAttachment = turn({ turnId: "answer", userText: "竖版", attachments: [cat], questionAnswer: { turnId: "ask", questionId: "q", optionId: "1", text: "竖版" } });
    expect(assistantAnswerEchoed(withAttachment, [withAttachment])).toBe(false);
});

test("回答中的继承附件、自由输入和整组确认只在原问题显示，补充要求和新附件保留", () => {
    const ask = turn({ turnId: "ask", attachments: [cat], questions: [
        { id: "length", question: "时长？", options: [] }, { id: "style", question: "光影？", options: [] },
    ] });
    const length = { turnId: "ask", questionId: "length", text: "按镜头决定" };
    const style = { turnId: "ask", questionId: "style", text: "自动匹配" };
    const single = turn({ turnId: "one", userText: length.text, questionAnswer: length, attachments: [cat] });
    const group = turn({ turnId: "both", userText: "时长？\n按镜头决定\n\n光影？\n自动匹配", questionAnswers: [length, style], attachments: [cat] });
    expect(assistantAnswerEchoed(single, [ask, single])).toBe(true);
    expect(assistantAnswerEchoed(group, [ask, group])).toBe(true);
    expect(assistantAnswerEchoed(group, [group])).toBe(false);
    expect(assistantAnswerEchoed({ ...group, userText: "另加一段结尾" }, [ask])).toBe(false);
    expect(assistantAnswerEchoed({ ...single, attachments: [{ ...cat, resourceId: "another" }] }, [ask])).toBe(false);
});
