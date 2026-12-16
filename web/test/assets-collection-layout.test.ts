import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("asset library category sidebar", () => {
    test("keeps type, business and folder filters in the product asset workspace", () => {
        const page = readFileSync(resolve(import.meta.dir, "../src/pages/assets/index.tsx"), "utf8");
        const css = readFileSync(resolve(import.meta.dir, "../src/styles/workspace-product.css"), "utf8");
        expect(page).toContain("<CollectionAside>");
        expect(page).toContain('aria-label="素材筛选"');
        expect(page).toContain("builtinFolderCounts");
        expect(page).toContain('aria-label="新建分类"');
        expect(page).not.toContain('title="默认标签"');
        expect(page).not.toContain('title="标签与分类"');
        expect(page).toContain('className="collection-filter-label">分类</span>');
        expect(page).toContain('"character", "environment", "prop"');
        expect(page).toContain("folders.map((folder) => (");
        expect(page).not.toContain("全部自定义分类");
        expect(css).toContain(".assets-library-source-rail");
        expect(css).toContain(".assets-library-source-rail");
    });
});

describe("asset upload entry points", () => {
    test("empty state opens the native image/video picker and uploads without an intermediate modal", () => {
        const page = readFileSync(resolve(import.meta.dir, "../src/pages/assets/index.tsx"), "utf8");
        const handler = readFileSync(resolve(import.meta.dir, "../src/services/workspace-asset-upload.ts"), "utf8");
        expect(page).toContain('onClick={() => assetUploadInputRef.current?.click()}>上传资产</Button>');
        expect(page).toContain('accept="image/*,video/*"');
        expect(page).toContain("await uploadWorkspaceAssetFiles(files, folderId, entryScope)");
        expect(page).toContain('label: "上传资产"');
        expect(handler).toContain("uploadMediaFile(file, \"video\"");
        expect(handler).toContain("请选择图片或视频文件");
        expect(page).not.toContain("AssetBatchUploadModal");
        expect(page).not.toContain("batchUploadOpen");
    });

    test("keeps asset upload and folder creation in the new menu", () => {
        const page = readFileSync(resolve(import.meta.dir, "../src/pages/assets/index.tsx"), "utf8");
        expect(page).toContain('label: "上传资产"');
        expect(page).toContain('label: "新建文件夹"');
        expect(page).not.toContain('label: "新建文本素材"');
    });
});

describe("project card actions", () => {
    test("keeps canvas actions, cover limits and recovery ordering", () => {
        const read = (path: string) => readFileSync(resolve(import.meta.dir, "../src/" + path), "utf8");
        const canvasCard = read("components/canvas/canvas-library-entry.tsx");
        for (const label of ["打开", "重命名", "移动至文件夹", "创建副本", "修改封面", "删除作品"]) {
            expect(canvasCard).toContain(`label: "${label}"`);
        }
        expect(canvasCard).toContain("STORAGE_KEY_PREFIXES.projectCover");
        expect(canvasCard).toContain('toDataURL("image/jpeg", 0.84)');
        const canvasPage = read("pages/canvas/index.tsx");
        expect(canvasPage).toContain("maxSize = 1280");
        expect(canvasPage).toContain("封面图片不能超过 12MB");
        expect(canvasPage).toContain("封面请选择图片文件");
        expect(canvasPage).toContain("onOpen={() => setFolderFilter(folder.id)}");
        expect(canvasPage).toContain('label: "更换封面"');
        expect(canvasPage).toContain('label: "删除文件夹"');
        const recycleBin = read("components/canvas/recycle-bin-dialog.tsx");
        expect(recycleBin.indexOf("await restoreWorkspaceCanvasProject(item.project)"))
            .toBeLessThan(recycleBin.indexOf("removeDeletedItem(id)"));
        expect(recycleBin).toContain("failed.push(id)");
        expect(recycleBin).toContain("setSelectedDeleted(failed)");
        expect(recycleBin).toContain("删除后无法恢复");
    });
});

describe("asset card actions", () => {
    test("asset overflow menu supports rename, categorization, download and deletion", () => {
        const page = readFileSync(resolve(import.meta.dir, "../src/pages/assets/index.tsx"), "utf8");
        expect(page).toContain('label: "重命名"');
        expect(page).toContain('label: "移动到分类"');
        expect(page).toContain('label: "下载"');
        expect(page).toContain("永久删除");
        expect(page).not.toContain('label: "编辑标签"');
        expect(page).not.toContain('label: asset.metadata?.favorite === true ? "取消收藏" : "收藏"');
    });

    test("asset overflow trigger behaves as an isolated menu control", () => {
        const page = readFileSync(resolve(import.meta.dir, "../src/pages/assets/index.tsx"), "utf8");
        expect(page).toContain('aria-haspopup="menu"');
        expect(page).toContain('onClick={(event) => event.stopPropagation()}');
    });
});

describe("generation history card actions", () => {
    test("keeps download and permanent-delete controls available on history cards", () => {
        const page = readFileSync(resolve(import.meta.dir, "../src/pages/assets/index.tsx"), "utf8");
        const css = readFileSync(resolve(import.meta.dir, "../src/styles/assets-reference-baseline.css"), "utf8");
        expect(page).toContain('aria-label="生成结果操作"');
        expect(page).toContain('aria-label={`下载 ${asset.title}`}');
        expect(page).toContain('aria-label={`永久删除 ${asset.title}`}');
        expect(page).toContain("setPendingDelete([asset])");
        expect(page).toContain("setPendingDelete(selectedHistoryAssets)");
        expect(page).toContain("const result = await onDelete(asset);");
        expect(page).toContain("onClick={() => void confirmHistoryDelete()}");
        expect(page).not.toContain("selectedHistoryAssets.forEach(onDelete)");
        expect(page).not.toContain('aria-label={`移入回收站 ${asset.title}`}');
        expect(css).toContain(".generation-history-hover-actions");
        expect(css).toContain(".generation-history-card:hover .generation-history-hover-actions");
    });

    test("supports selecting history cards for batch actions", () => {
        const page = readFileSync(resolve(import.meta.dir, "../src/pages/assets/index.tsx"), "utf8");
        const css = readFileSync(resolve(import.meta.dir, "../src/styles/assets-reference-baseline.css"), "utf8");
        expect(page).toContain('aria-label={`选择 ${asset.title}`}');
        expect(page).toContain('aria-label="生成历史批量操作"');
        expect(page).toContain("已选择");
        expect(page).toContain("selectedHistoryIds");
        expect(css).toContain(".generation-history-select");
        expect(css).toContain(".generation-history-batch-bar");
    });
});
