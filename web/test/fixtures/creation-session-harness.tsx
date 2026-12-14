import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useAssistantSession } from "@/pages/create/use-assistant-session";
import { setupAssistantModel } from "./assistant-model-config";

await setupAssistantModel();

function Harness() {
    const [id, setId] = useState("creation-A");
    const [admissions, setAdmissions] = useState(0);
    const [prepared, setPrepared] = useState(0);
    const session = useAssistantSession({ kind: "creation", id });
    return <main>
        <button disabled={session.loading || session.busy} onClick={() => void session.send("hello", {}, () => setAdmissions(value => value + 1)).catch(() => {})}>发送</button>
        <button disabled={session.loading || session.busy} onClick={() => void session.send("生成一张图", { clientRequestId: "context:generation", generationPreparation: "image" }, undefined, turn => { if (turn.generationContext?.status === "ready") setPrepared(value => value + 1); }).catch(() => {})}>准备生成</button>
        <button onClick={() => void session.refresh().catch(() => {})}>读取</button>
        <button disabled={session.loading || session.busy} onClick={() => { const turn = session.turns.find(item => item.error); if (turn) void session.send(turn.userText, { retryOfTurnId: turn.turnId, attachments: turn.attachments, skills: turn.skills }).catch(() => {}); }}>重试</button>
        <button disabled={!session.busy || session.connection !== "connected"} onClick={() => void session.supplement("original supplement", { clientRequestId: "supplement-request" }).catch(() => {})}>补充</button>
        <button onClick={() => void session.stop().catch(() => {})}>停止</button>
        <button onClick={() => setId("creation-B")}>切换</button>
        <output data-testid="loading">{String(session.loading)}</output>
        <output data-testid="busy">{String(session.busy)}</output>
        <output data-testid="connection">{session.connection}</output>
        <output data-testid="active-id">{session.activeTurnId}</output>
        <output data-testid="error">{session.error}</output>
        <output data-testid="reply">{session.turns.map(turn => turn.reply).join("|")}</output>
        <output data-testid="ids">{session.turns.map(turn => turn.turnId).join("|")}</output>
        <output data-testid="count">{session.turns.length}</output>
        <output data-testid="logical-ids">{session.turns.map(turn => turn.logicalTurnId || turn.turnId).join("|")}</output>
        <output data-testid="supplement-turns">{session.turns.filter(turn => turn.supplementInputs?.length).map(turn => turn.turnId).join("|")}</output>
        <output data-testid="pending">{session.pendingTurn?.userText || ""}</output>
        <output data-testid="admissions">{admissions}</output>
        <output data-testid="prepared">{prepared}</output>
    </main>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
