/**
 * 工作台路由路径。路由表、页面跳转和链接都从这里取，组件里不手写路径字符串。
 * 后端接口路径属于 services/api，不在这里。
 */
export const ROUTES = {
    home: "/",
    create: "/create",
    /** 作品，即画布项目库。 */
    library: "/canvas",
    tasks: "/tasks",
    assets: "/assets",
    skills: "/skills",
    settings: "/settings",
    logs: "/logs",
} as const;

/** 设置页分区；models、agent 显示在基础设置里。 */
export const SETTINGS_SECTIONS = ["basic", "channels", "models", "agent", "storage", "mcp", "diagnostics"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export function isSettingsSection(value: string | null): value is SettingsSection {
    return SETTINGS_SECTIONS.includes(value as SettingsSection);
}

type Query = Record<string, string | undefined>;

function withQuery(path: string, query: Query = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
    const search = params.toString();
    return search ? `${path}?${search}` : path;
}

/** 画布编辑器；search 原样拼接，需带前导 `?`。 */
export function canvasPath(id: string, search = "") {
    return `${ROUTES.library}/${id}${search}`;
}

/** 画布编辑器路径中的画布 ID；画布库本身返回 undefined。 */
export function canvasIdFromPath(pathname: string) {
    return /^\/canvas\/([^/]+)/.exec(pathname)?.[1];
}

export function isCanvasEditorPath(pathname: string) {
    return Boolean(canvasIdFromPath(pathname));
}

export function libraryPath(query?: Query) {
    return withQuery(ROUTES.library, query);
}

export function assetsPath(tab?: "personal" | "history") {
    return withQuery(ROUTES.assets, { tab });
}

export function logsPath(recordId?: string) {
    return withQuery(ROUTES.logs, { q: recordId });
}

export function tasksPath(status?: string) {
    return withQuery(ROUTES.tasks, { status });
}

export function settingsPath(section: SettingsSection = "channels", options: { continueCreation?: boolean; taskId?: string; projectId?: string; channelId?: string } = {}) {
    return withQuery(ROUTES.settings, { section, continue: options.continueCreation ? "1" : undefined, taskId: options.taskId, projectId: options.projectId, channelId: options.channelId });
}
