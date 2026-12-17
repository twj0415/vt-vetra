import React from "react";
import { createRoot } from "react-dom/client";
import "antd/dist/reset.css";
import "./styles/globals.css";
import "./styles/vetra-local-overrides.css";
// 集合型页面骨架的几何唯一来源，放在 globals 之后、页面样式之前。
import "./styles/collection-page.css";
// 全局自举内置插件注册（editor-shell 等预设以模块副作用注册编辑器插槽）：
// 冷启动直达编辑器时素材/时间线等插槽不再为空。
import "@/lib/plugins/builtin";
import { RouterProvider } from "react-router";

import { AppProviders } from "@/components/layout/app-providers";
import { DesktopCloseDialog } from "@/components/layout/desktop-close-dialog";
import { DesktopConnectionNotice } from "@/components/layout/desktop-connection-notice";
import { installBackspaceNavigationGuard } from "@/lib/backspace-navigation-guard";
import { router } from "@/router";
import { installReactTimingCleanup } from "@/services/diagnostics/react-timing";

installBackspaceNavigationGuard();
if (import.meta.env.DEV) {
    const stop = installReactTimingCleanup();
    if (stop) import.meta.hot?.dispose(stop);
}

document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <AppProviders>
            <DesktopCloseDialog />
            <DesktopConnectionNotice />
            <RouterProvider router={router} />
        </AppProviders>
    </React.StrictMode>,
);
