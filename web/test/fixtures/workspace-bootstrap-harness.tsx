import { createRoot } from "react-dom/client";
import { StrictMode } from "react";
import { WorkspaceBootstrapHydrator } from "@/components/workspace/workspace-bootstrap-hydrator";
const root = createRoot(document.getElementById("root")!);
function render() {
    const content = <WorkspaceBootstrapHydrator><button>开始创作</button></WorkspaceBootstrapHydrator>;
    root.render(location.search.includes("replay") ? <StrictMode>{content}</StrictMode> : content);
}
Object.assign(window, { render });
render();
