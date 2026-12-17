import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { appQueryClient } from "@/lib/query-client";
import { useCanvasActiveTasks } from "@/pages/canvas/use-canvas-active-tasks";
import { installReactTimingCleanup } from "@/services/diagnostics/react-timing";

let renders = 0;

function TaskCount({ count }: { count: number }) {
    return <output data-renders={renders}>{count}</output>;
}

function Canvas() {
    const { tasks } = useCanvasActiveTasks("idle", true);
    renders++;
    return <TaskCount count={tasks.length} />;
}

performance.measure("workspace-start");
installReactTimingCleanup();
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={appQueryClient}><Canvas /></QueryClientProvider>);
