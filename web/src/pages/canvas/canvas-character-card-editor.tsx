import { useRef, useState } from "react";
import { Alert, Button, Form, Input } from "antd";
import { ImagePlus, Trash2 } from "lucide-react";

import { AppDialog } from "@/components/ui/product/app-modal";
import { getErrorMessage } from "@/lib/errors";
import type { CanvasNodeData } from "@/types/canvas";

export type CanvasCharacterCardFields = { name: string; appearance: string; personality: string };

export function CanvasCharacterCardEditor({ node, onClose, onSave }: {
    node?: CanvasNodeData;
    onClose: () => void;
    onSave: (fields: CanvasCharacterCardFields, image: File | null | undefined) => Promise<void>;
}) {
    const [form] = Form.useForm<CanvasCharacterCardFields>();
    const fileInput = useRef<HTMLInputElement>(null);
    const saving = useRef(false);
    const [busy, setBusy] = useState(false);
    const [image, setImage] = useState<File | null>();
    const [error, setError] = useState("");
    const definition = node?.metadata?.characterDefinition;
    const hasImage = Boolean(image || (image === undefined && node?.metadata?.characterImage));

    const save = async (fields: CanvasCharacterCardFields) => {
        if (saving.current) return;
        saving.current = true;
        setBusy(true);
        setError("");
        try {
            await onSave({
                name: fields.name.trim(),
                appearance: fields.appearance?.trim() || "",
                personality: fields.personality?.trim() || "",
            }, image);
        } catch (failure) {
            setError(getErrorMessage(failure, "角色卡保存失败"));
        } finally {
            saving.current = false;
            setBusy(false);
        }
    };

    return (
        <AppDialog open size="compact" title={node ? "编辑角色卡" : "添加角色卡"} busy={busy} onClose={onClose} footer={<>
            <Button onClick={onClose} disabled={busy}>取消</Button>
            <Button type="primary" loading={busy} onClick={() => form.submit()}>{node ? "保存" : "添加到画布"}</Button>
        </>}>
            <Form form={form} layout="vertical" disabled={busy} onFinish={save} initialValues={{
                name: node?.title,
                appearance: definition?.appearance,
                personality: definition?.personality,
            }}>
                {error ? <Alert type="error" message={error} className="mb-4" /> : null}
                <Form.Item name="name" label="角色名称" rules={[{ required: true, whitespace: true, message: "请输入角色名称" }]}>
                    <Input autoFocus maxLength={100} />
                </Form.Item>
                <Form.Item name="appearance" label="外貌设定">
                    <Input.TextArea rows={3} placeholder="外貌、服装或标志性道具" />
                </Form.Item>
                <Form.Item name="personality" label="性格设定">
                    <Input.TextArea rows={2} placeholder="性格、气质或说话方式" />
                </Form.Item>
                <div className="flex flex-wrap items-center gap-2">
                    <input ref={fileInput} type="file" accept="image/*" hidden onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        if (file) setImage(file);
                        event.currentTarget.value = "";
                    }} />
                    <Button icon={<ImagePlus size={16} />} onClick={() => fileInput.current?.click()}>{hasImage ? "更换参考图" : "添加参考图"}</Button>
                    {hasImage ? <Button type="text" aria-label="移除参考图" icon={<Trash2 size={16} />} onClick={() => setImage(null)} /> : null}
                    {hasImage ? <span className="max-w-full truncate text-[var(--fs-caption)] text-foreground/60">{image?.name || "已绑定参考图"}</span> : null}
                </div>
            </Form>
        </AppDialog>
    );
}
