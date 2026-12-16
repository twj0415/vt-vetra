import { useEffect, useState } from "react";
import { Button, Tooltip } from "antd";
import copy from "copy-to-clipboard";
import { Check, Copy } from "lucide-react";

export function AssistantCopyButton({ text, label = "复制回复", tooltip, failureMessage, className }: { text: string; label?: string; tooltip?: string; failureMessage?: string; className?: string }) {
    const [result, setResult] = useState<"copied" | "failed" | null>(null);
    useEffect(() => {
        if (!result) return;
        const timer = window.setTimeout(() => setResult(null), result === "failed" ? 5000 : 2000);
        return () => window.clearTimeout(timer);
    }, [result]);
    if (!text.trim()) return null;
    const feedback = result === "copied" ? "已复制" : result === "failed" ? failureMessage || (label === "复制记录编号" ? "复制未成功，请选择编号后复制" : "复制未成功，请选择正文后复制") : tooltip || label;
    return <><Tooltip title={feedback} open={result === "failed" ? true : undefined}>
        <Button className={["creation-copy-button", className].filter(Boolean).join(" ")} type="text" shape="circle" aria-label={label}
            icon={result === "copied" ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />} onClick={async () => {
                try { setResult(await copy(text) ? "copied" : "failed"); }
                catch { setResult("failed"); }
            }} />
    </Tooltip><span className="sr-only" role="status">{result ? feedback : ""}</span></>;
}
