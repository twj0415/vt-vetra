// React 19 开发版每次提交都写入 User Timing，浏览器会保留这些记录直到页面关闭。
export function installReactTimingCleanup() {
    if (typeof PerformanceObserver === "undefined" || !PerformanceObserver.supportedEntryTypes.includes("measure")) return;

    const observer = new PerformanceObserver((list) => {
        const names = new Set<string>();
        for (const entry of list.getEntries()) {
            if (names.has(entry.name)) continue;
            const track = (entry as PerformanceMeasure).detail?.devtools;
            if (track?.track === "Components ⚛" || track?.trackGroup === "Scheduler ⚛") names.add(entry.name);
        }
        for (const name of names) performance.clearMeasures(name);
    });
    observer.observe({ type: "measure", buffered: true });
    return () => observer.disconnect();
}
