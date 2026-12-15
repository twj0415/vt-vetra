import { Button, Input } from "antd";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";

const PDF_ASSET_PATH = "/pdf-preview/";
const MAX_PREVIEW_EDGE = 2048;

export function AssistantPdfPreview({ file, name }: { file: Blob; name: string }) {
    const [pdf, setPdf] = useState<PDFDocumentProxy>();
    const [page, setPage] = useState(1);
    const [failed, setFailed] = useState(false);
    const [password, setPassword] = useState("");
    const [passwordRequest, setPasswordRequest] = useState<{ submit: (value: string) => void; incorrect: boolean }>();

    useEffect(() => {
        let active = true;
        let task: PDFDocumentLoadingTask | undefined;
        async function load() {
            const [pdfjs, data] = await Promise.all([import("pdfjs-dist"), file.arrayBuffer()]);
            if (!active) return;
            pdfjs.GlobalWorkerOptions.workerSrc = `${PDF_ASSET_PATH}pdf.worker.js`;
            task = pdfjs.getDocument({
                data,
                cMapUrl: `${PDF_ASSET_PATH}cmaps/`,
                standardFontDataUrl: `${PDF_ASSET_PATH}standard_fonts/`,
                iccUrl: `${PDF_ASSET_PATH}iccs/`,
                wasmUrl: `${PDF_ASSET_PATH}wasm/`,
            });
            task.onPassword = (submit: (value: string) => void, reason: number) => {
                if (active) setPasswordRequest({ submit, incorrect: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD });
            };
            const document = await task.promise;
            if (active) setPdf(document);
        }
        void load().catch(() => { if (active) setFailed(true); });
        return () => {
            active = false;
            void task?.destroy().catch(() => undefined);
        };
    }, [file]);

    if (failed) return <p role="alert">PDF 无法预览，可下载原文件后查看。</p>;
    if (passwordRequest) return <form className="assistant-message-pdf-controls" onSubmit={(event) => {
        event.preventDefault();
        passwordRequest.submit(password);
        setPassword("");
        setPasswordRequest(undefined);
    }}>
        <Input.Password value={password} onChange={(event) => setPassword(event.target.value)} aria-label="PDF 密码" placeholder={passwordRequest.incorrect ? "密码不正确，请重试" : "输入 PDF 密码"} autoFocus />
        <Button htmlType="submit" disabled={!password}>解锁</Button>
    </form>;
    if (!pdf) return <p role="status">正在读取 PDF…</p>;

    return <section className="assistant-message-pdf" aria-label={`预览 ${name}`}>
        <div className="assistant-message-pdf-page thin-scrollbar"><PdfPage key={page} pdf={pdf} page={page} /></div>
        {pdf.numPages > 1 ? <div className="assistant-message-pdf-controls">
            <Button type="text" aria-label="上一页 PDF" icon={<ChevronLeft size={16} />} disabled={page === 1} onClick={() => setPage(page - 1)} />
            <span aria-live="polite">{page} / {pdf.numPages}</span>
            <Button type="text" aria-label="下一页 PDF" icon={<ChevronRight size={16} />} disabled={page === pdf.numPages} onClick={() => setPage(page + 1)} />
        </div> : null}
    </section>;
}

function PdfPage({ pdf, page }: { pdf: PDFDocumentProxy; page: number }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
    useEffect(() => {
        let active = true;
        let render: RenderTask | undefined;
        async function draw() {
            const source = await pdf.getPage(page);
            const canvas = canvasRef.current;
            if (!active || !canvas) return;
            const size = source.getViewport({ scale: 1 });
            const viewport = source.getViewport({ scale: Math.min(2, MAX_PREVIEW_EDGE / Math.max(size.width, size.height)) });
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            render = source.render({ canvas, viewport });
            await render.promise;
            if (active) setStatus("ready");
        }
        void draw().catch(() => { if (active) setStatus("error"); });
        return () => {
            active = false;
            render?.cancel();
        };
    }, [pdf, page]);
    return <>
        {status === "loading" ? <p role="status">正在渲染第 {page} 页…</p> : null}
        {status === "error" ? <p role="alert">此页无法预览，可下载 PDF 后查看。</p> : null}
        <canvas ref={canvasRef} hidden={status !== "ready"} role="img" aria-label={`PDF 第 ${page} 页`} />
    </>;
}
