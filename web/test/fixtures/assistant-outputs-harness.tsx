import { createRoot } from "react-dom/client";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
import { CanvasAssistantOutputs } from "@/pages/canvas/canvas-assistant-outputs";
import { configureApiRuntime } from "./browser-api-runtime";
import { setActiveUserScope } from "@/lib/user-scope";
import { setupAssistantModel } from "./assistant-model-config";
configureApiRuntime(location.origin + "/api", "synthetic-output-desktop");
await setupAssistantModel();
function Harness() {
    const assistant = useCanvasAssistant({ canvasId: "output-canvas" });
    return <main><button onClick={() => setActiveUserScope("other-output-owner")}>切换账号</button>
        <button onClick={() => void assistant.send("合成短片", [])}>发送合成要求</button>
        {assistant.turns.map(turn => <CanvasAssistantOutputs key={turn.turnId} outputs={turn.outputs || []} />)}
    </main>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
