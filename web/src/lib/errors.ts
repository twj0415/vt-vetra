/**
 * 取出可展示的错误文案，避免将浏览器的完整脚本策略复制到提示框。
 * 业务失败的类型判断用 ApiError.reason / code，不要解析这里的文案。
 */
export function getErrorMessage<T = string>(error: unknown, fallback: T): string | T {
    if (error instanceof EvalError) return fallback;
    return error instanceof Error && error.message ? error.message : fallback;
}
