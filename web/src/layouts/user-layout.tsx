import { useLayoutEffect, useMemo, type ReactNode } from "react";
import { useLocation } from "react-router";
import { ConfigProvider } from "antd";

import { AppWorkspaceShell } from "@/components/layout/app-top-nav";
import { cn } from "@/lib/utils";
import { getWorkspaceAntThemeConfig } from "@/lib/app-theme";
import "@/styles/workspace-product.css";
import { isCanvasEditorPath } from "@/constants/routes";
import { useAppearanceStore } from "@/stores/use-appearance-store";

export default function UserLayout({ children }: { children: ReactNode }) {
    const { pathname } = useLocation();
    const skin = useAppearanceStore(state => state.appearance.activeSkin);
    const workspaceTheme = useMemo(() => getWorkspaceAntThemeConfig(skin), [skin]);
    // 画布编辑器有自己的外壳与主题；其余路由都属于用户工作台。
    const productWorkspace = !isCanvasEditorPath(pathname);
    const spatialWorkbench = productWorkspace;

    useLayoutEffect(() => {
        // Ant Design 浮层挂载在 body，必须用路由级标记隔离用户工作台与画布编辑器、运营后台。
        document.body.classList.add("app-user-overlays");
        document.body.classList.toggle("app-spatial-overlays", spatialWorkbench);
        document.body.classList.toggle("app-product-overlays", productWorkspace);
        return () => {
            document.body.classList.remove("app-user-overlays");
            document.body.classList.remove("app-spatial-overlays");
            document.body.classList.remove("app-product-overlays");
        };
    }, [spatialWorkbench, productWorkspace]);

    return (
        <ConfigProvider theme={productWorkspace ? workspaceTheme : undefined}>
            {/* 桌面自定义标题栏是 fixed 浮层，工作区从它下方开始；浏览器中 --app-titlebar-height 为 0。 */}
            <div className={cn("app-user-workspace mt-[var(--app-titlebar-height)] h-[calc(100dvh-var(--app-titlebar-height))] overflow-hidden text-foreground", spatialWorkbench && "app-spatial-workspace", productWorkspace && "app-product-workspace")}>
                <AppWorkspaceShell>{children}</AppWorkspaceShell>
            </div>
        </ConfigProvider>
    );
}
