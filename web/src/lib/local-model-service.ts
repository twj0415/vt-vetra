export function isLocalModelService(baseUrl: string) {
    let host: string;
    try {
        const url = new URL(baseUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") return false;
        host = url.hostname.replace(/\.$/, "");
    } catch {
        return false;
    }
    if (host === "localhost" || /\.(local|lan|home\.arpa)$/.test(host)) return true;
    if (host.startsWith("[")) return host === "[::1]" || /^\[f[cd][\da-f]{2}:/.test(host);
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
    const [first, second] = host.split(".").map(Number);
    return first === 127 || first === 10 || (first === 192 && second === 168)
        || (first === 172 && second >= 16 && second <= 31)
        || (first === 100 && second >= 64 && second <= 127);
}
