// 澄清问题的回答在创作页和画布助手里的展示规则：回答已经显示在原问题卡上时，
// 下一轮不再重复一条内容相同的用户消息。
import type { AssistantTurn, CreationQuestionAnswer } from "@/services/api/agent-assistant";

export function markAssistantQuestionsAnswered(turns: AssistantTurn[], source: Pick<AssistantTurn, "questionAnswer" | "questionAnswers">): AssistantTurn[] {
    const answers = source.questionAnswers?.length ? source.questionAnswers : source.questionAnswer ? [source.questionAnswer] : [];
    if (!answers.length) return turns;
    return turns.map(turn => {
        if (!turn.questions || !answers.some(answer => answer.turnId === turn.turnId)) return turn;
        const questions = turn.questions.map(question => {
            const answer = answers.find(item => item.turnId === turn.turnId && item.questionId === question.id);
            return answer ? { ...question, status: "answered" as const, answer } : question;
        });
        return { ...turn, questions };
    });
}

export function markAssistantQuestionsCancelled(turns: AssistantTurn[], turnId: string, questionIds: string[]): AssistantTurn[] {
    return turns.map(turn => turn.turnId === turnId && turn.questions ? {
        ...turn,
        questions: turn.questions.map(question => questionIds.includes(question.id) ? { ...question, status: "cancelled" } : question),
    } : turn);
}

export function preserveAssistantQuestionCancellations(turn: AssistantTurn, previous: AssistantTurn | undefined): AssistantTurn {
    if (!turn.questions || previous?.turnId !== turn.turnId) return turn;
    const cancelledIds = new Set(previous.questions?.filter(question => question.status === "cancelled").map(question => question.id));
    if (!cancelledIds.size) return turn;
    return {
        ...turn,
        questions: turn.questions.map(question => question.status === "waiting_user" && cancelledIds.has(question.id) ? { ...question, status: "cancelled" } : question),
    };
}

/** 回答可能单独提交，也可能随一组一起提交；两种回执都能对回原问题。 */
export function assistantRecordedAnswer(turns: AssistantTurn[], turnId: string, questionId: string): CreationQuestionAnswer | undefined {
    return turns.flatMap(item => item.questionAnswers || (item.questionAnswer ? [item.questionAnswer] : [])).find(answer => answer.turnId === turnId && answer.questionId === questionId);
}

/** 这一轮的用户消息只是复述了问题卡上已经显示的回答。带附件或另写了内容时仍显示。 */
export function assistantAnswerEchoed(turn: AssistantTurn, turns: AssistantTurn[]): boolean {
    // 回答媒体准备的澄清问题会按原文和原素材重新准备：原文已显示在原轮次，回答显示在问题卡上。
    const clarified = turn.generationClarification && turns.find(item => item.turnId === turn.generationClarification!.fromTurnId);
    if (clarified && clarified.userText.trim() === turn.userText.trim()) return true;
    const answers = turn.questionAnswers?.length ? turn.questionAnswers : turn.questionAnswer ? [turn.questionAnswer] : [];
    if (!answers.length) return false;
    const source = turns.find(item => item.turnId === answers[0].turnId);
    if (!source?.questions?.length || source.error || source.cancelled) return false;
    // 提交回答后，宿主会把原问题的参考素材带到下一轮。新增的附件仍需要展示。
    if (turn.attachments?.some(item => !source.attachments?.some(original => original.resourceId === item.resourceId
        && original.nodeId === item.nodeId && original.purpose === item.purpose && original.start === item.start && original.end === item.end))) return false;
    const lines = [];
    for (const answer of answers) {
        const question = source.questions.find(item => item.id === answer.questionId);
        if (answer.turnId !== source.turnId || !question) return false;
        lines.push(answers.length > 1 ? `${question.question}\n${answer.text}` : answer.text);
    }
    return turn.userText.trim() === lines.join("\n\n").trim();
}
