import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { getCanvasHydrationHealth,subscribeCanvasHydrationHealth } from "@/services/canvas-hydration-health";
import { useNavigate, useSearchParams } from "react-router";
import { App, Button, Dropdown, Input } from "antd";
import { AppDialog } from "@/components/ui/product/app-modal";
import { Download, Folder, FolderPlus, MoreHorizontal, Pencil, Plus, Trash2, Upload } from "lucide-react";

import { CollectionCount, CollectionPage, CollectionSearch } from "@/components/layout/collection-page";
import { CollectionToolbar } from "@/components/layout/collection-toolbar";
import { CollectionGrid } from "@/components/layout/workspace-page";
import { WorkspaceLoadingState, WorkspaceState } from "@/components/layout/workspace-state";
import { Callout } from "@/components/ui/product/callout";

import { CanvasLibraryEntry } from "@/components/canvas/canvas-library-entry";
import { CanvasDeleteConfirmation } from "@/components/canvas/canvas-delete-confirmation";
import { RecycleBinDialog } from "@/components/canvas/recycle-bin-dialog";
import { WorkspaceEntryCard } from "@/components/canvas/workspace-entry-card";
import { flushCanvasStorePersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { restoreCanvasArchive } from "@/lib/canvas/canvas-archive-restore";
import { createCanvasLibraryFolder, deleteCanvasLibraryFolder, hydrateCanvasLibraryFolders, persistCanvasFolderCover, renameCanvasLibraryFolder } from "@/lib/canvas/canvas-folder-storage";
import { reportOwnedMediaSave } from "@/services/desktop-media-save";
import { loadCanvasProjectForEditing } from "@/services/local-workspace-sync";
import { usesBrowserLocalResourceStore } from "@/services/workspace-resource-storage";
import { beginLocalCanvasProject, deleteLocalCanvasProjects, hydrateLocalCanvasProjectsFromBackend, syncLocalCanvasProjectToBackend } from "@/services/local-workspace-repository";
import { createWorkspaceCanvasProject } from "@/services/workspace-project-repository";
import type { CanvasLibrarySummary } from "@/services/api/workspace-data";
import { loadCanvasProjectPage } from "@/lib/workspace-route-modules";
import { useSyncProgressStore } from "@/stores/use-sync-progress-store";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { cn } from "@/lib/utils";
import { captureUserScope, type CapturedUserScope } from "@/lib/user-scope-guard";
import { canvasIdsForWorkspaceProjects, canvasWorkspaceProjectId, listCanvasWorkspaceProjectCanvases, listCanvasWorkspaceProjectRoots, previewNodesForWorkspaceProject } from "@/lib/canvas/canvas-workspace-project";
import { getErrorMessage } from "@/lib/errors";
import { DEFAULT_NAMES } from "@/constants/default-names";
import { canvasPath } from "@/constants/routes";

const CanvasDeleteProjectsDialog = lazy(() => import("@/components/canvas/canvas-delete-projects-dialog").then((module) => ({ default: module.CanvasDeleteProjectsDialog })));

export default function CanvasPage() {
    const canvasHealth = useSyncExternalStore(subscribeCanvasHydrationHealth,getCanvasHydrationHealth);
    const { message } = App.useApp();
    const brandName = useAppearanceStore((state) => state.appearance.brandName);
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const inputRef = useRef<HTMLInputElement>(null);
    const autoOpenRef = useRef(false);
    const [keyword, setKeyword] = useState("");
    // 打开的文件夹写在地址里：刷新、浏览器前进后退都回到同一层。
    const folderFilter = searchParams.get("folder") || "all";
    const setFolderFilter = useCallback((id: string) => {
        setSearchParams((current) => {
            const next = new URLSearchParams(current);
            if (id === "all") next.delete("folder");
            else next.set("folder", id);
            return next;
        });
    }, [setSearchParams]);
    const [foldersReady, setFoldersReady] = useState(false);
    const [folderDialogOpen, setFolderDialogOpen] = useState(false);
    const [folderName, setFolderName] = useState("");
    const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
    const [deletingFolder, setDeletingFolder] = useState<{ id: string; name: string; scope: CapturedUserScope } | null>(null);
    const loadMoreRef = useRef<HTMLDivElement>(null);
    const [loadedProjectCount, setLoadedProjectCount] = useState(50);
    const [creationError, setCreationError] = useState(false);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const localProjects = useCanvasStore((state) => state.projects);
    const folders = useCanvasStore((state) => state.folders);
    const moveProjectsToFolder = useCanvasStore((state) => state.moveProjectsToFolder);
    useEffect(() => {
        if (!hydrated) return;
        void hydrateLocalCanvasProjectsFromBackend();
        void hydrateCanvasLibraryFolders().then(() => setFoldersReady(true)).catch((error) => {
            message.error(getErrorMessage(error, "文件夹列表读取失败"));
        });
    }, [hydrated, message]);
    const projects = useMemo<CanvasLibrarySummary[]>(() => listCanvasWorkspaceProjectRoots(localProjects).map((project) => ({
        ...project,
        nodeCount: project.nodes.length,
        previewNodes: previewNodesForWorkspaceProject(localProjects, canvasWorkspaceProjectId(project)),
    })), [localProjects]);
    const selectedIds = useCanvasUiStore((state) => state.selectedProjectIds);
    const deleteDialogOpen = useCanvasUiStore((state) => state.deleteProjectIds.length > 0);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const deleteSelectedProjects = () => {
        setDeleteIds(selectedCanvasIds);
    };
    const [historyOpen, setHistoryOpen] = useState(() => searchParams.get("history") === "all" || searchParams.get("history") === "deleted");

    const mode = searchParams.get("mode");
    const agentMode = mode === "new" || mode === "recent" || mode === "choose";
    const handoffMode = mode === "handoff";
    const forwardedQuery = agentMode || handoffMode || searchParams.get("agent") === "1" ? `?${(() => { const forwarded = new URLSearchParams(searchParams); forwarded.delete("folder"); return forwarded.toString(); })()}` : "";
    const preloadProject = useCallback(() => {
        void loadCanvasProjectPage();
    }, []);
    // new/recent/handoff 只是打开画布前的过渡页：替换这条历史，返回时不会再新建一张画布或重复添加作品。
    const transitionalOpen = mode === "new" || mode === "recent" || handoffMode;
    // 转入作品且已有项目：项目库作为选择页，选中的项目（或新建的项目）接收作品。
    const handoffPicker = handoffMode && hydrated && !canvasHealth.loading && !canvasHealth.error && projects.length > 0;
    const enterProject = useCallback(
        (id: string) => {
            preloadProject();
            navigate(canvasPath(id, forwardedQuery), { replace: transitionalOpen });
        },
        [forwardedQuery, navigate, preloadProject, transitionalOpen],
    );
    const createAndEnter = () => {
        setCreationError(false);
        const { id, saved } = beginLocalCanvasProject(DEFAULT_NAMES.project);
        void saved.then(() => {
            // Only enter after the desktop repository has accepted the new canvas.
            if (searchParams.get("stay") !== "1") enterProject(id);
        }).catch((error) => {
            setCreationError(true);
            message.error(getErrorMessage(error, "创建作品失败，请重试"));
        });
    };
    const duplicateCanvasProject = useCallback(async (project: CanvasLibrarySummary) => {
        const sourceCanvases = listCanvasWorkspaceProjectCanvases(localProjects, project.id);
        let copiedWorkspaceProjectId: string | undefined;
        for (const [index, source] of sourceCanvases.entries()) {
            const copy = await createWorkspaceCanvasProject(index === 0 ? `${project.title || DEFAULT_NAMES.project} 副本` : source.title, source.projectId, {
                nodes: source.nodes,
                connections: source.connections,
                chatSessions: source.chatSessions,
                activeChatId: source.activeChatId,
            }, copiedWorkspaceProjectId);
            copiedWorkspaceProjectId ||= copy.id;
        }
        if (!copiedWorkspaceProjectId) throw new Error("作品不存在");
        message.success(`作品副本已创建，共 ${sourceCanvases.length} 张画布`);
        enterProject(copiedWorkspaceProjectId);
    }, [enterProject, localProjects, message]);
    const filteredProjects = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        // The root library represents uncategorized work alongside folder tiles.
        // Categorized projects must disappear from the root after being moved and
        // only reappear when their folder is opened. A search from the root looks
        // inside folders too, otherwise a project moved into a folder cannot be found.
        const scoped = projects.filter((project) => folderFilter === "all" ? Boolean(query) || !project.folderId : project.folderId === folderFilter);
        const values = query ? scoped.filter((project) => project.title.toLowerCase().includes(query)) : scoped;
        values.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
        return values;
    }, [folderFilter, keyword, projects]);
    const visibleProjects = filteredProjects.slice(0, loadedProjectCount);
    const hasMore = visibleProjects.length < filteredProjects.length;
    const selectedCanvasIds = canvasIdsForWorkspaceProjects(localProjects, selectedIds);
    // Folder tiles belong to the root library only. Once a folder is opened,
    // the grid represents that folder's contents; rendering the active folder
    // tile again makes an empty folder look like it contains itself.
    const visibleFolders = folderFilter === "all" ? folders : [];
    const activeFolder = folderFilter === "all" ? undefined : folders.find((folder) => folder.id === folderFilter);
    const closeFolderDialog = () => {
        setFolderName("");
        setEditingFolderId(null);
        setFolderDialogOpen(false);
    };
    const saveFolderRename = () => {
        const nextName = folderName.trim() || DEFAULT_NAMES.folder;
        const id = editingFolderId;
        closeFolderDialog();
        if (!id) return;
        void renameCanvasLibraryFolder(id, nextName).catch((error) => {
            message.error(getErrorMessage(error, "文件夹没有保存成功"));
        });
    };
    useEffect(() => {
        setLoadedProjectCount(50);
    }, [folderFilter, keyword]);
    useEffect(() => {
        // 地址里的文件夹已删除或不属于当前账号：回到全部项目，不停在没有标题的空页面。
        if (!foldersReady || folderFilter === "all" || folders.some((folder) => folder.id === folderFilter)) return;
        setSearchParams((current) => {
            const next = new URLSearchParams(current);
            next.delete("folder");
            return next;
        }, { replace: true });
    }, [folderFilter, folders, foldersReady, setSearchParams]);
    // 根目录统计全部项目（含文件夹内的）；进入文件夹或搜索时统计当前列出的结果。
    const projectCount = !activeFolder && !keyword.trim() ? projects.length : filteredProjects.length;
    useEffect(() => {
        const node = loadMoreRef.current;
        if (!node || !hasMore) return;
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (!entry?.isIntersecting) return;
                setLoadedProjectCount((count) => Math.min(count + 50, filteredProjects.length));
            },
            { rootMargin: "600px" },
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [filteredProjects.length, visibleProjects.length, hasMore]);
    const exportSelected = async () => {
        try {
            const selected = [];
            for (const id of selectedCanvasIds) {
                const project = await loadCanvasProjectForEditing(id);
                if (!project) throw new Error("画布不存在，无法导出");
                selected.push(project);
            }
            await reportOwnedMediaSave(message, exportCanvasProjects(selected, `${brandName}画布-${selected.length}个画布`, { folders }));
        } catch (error) { message.error(getErrorMessage(error, "导出失败")); }
    };
    const importCanvas = async (file?: File) => {
        if (!file) return;
        const hideLoading = message.loading({ content: "正在解压并准备导入画布...", duration: 0 });
        try {
            const result = await restoreCanvasArchive(file, {
                onProjectProgress: (projectId, progress) => {
                    useSyncProgressStore.getState().setProjectProgress(projectId, progress);
                },
            });
            hideLoading();
            message.success(result.storage === "backend"
                ? `已导入 ${result.count} 个画布`
                : `已导入 ${result.count} 个画布并保存到本地`);
        } catch (error) {
            hideLoading();
            console.error("导入画布失败", error);
            message.error(`导入失败：${getErrorMessage(error, "请检查画布压缩包是否有效")}`);
        } finally {
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    useEffect(() => {
        if (!hydrated || autoOpenRef.current || (mode !== "new" && mode !== "recent" && mode !== "handoff")) return;
        // A new local canvas can be created while older projects are still
        // hydrating. Waiting for every historical canvas leaves this route on
        // the loading screen when one large project or cache write is slow.
        if (mode !== "new" && (canvasHealth.loading || canvasHealth.error)) return;
        // 已有项目时由用户选择把作品放进哪个项目，没有项目才直接新建，避免每次都多出一个“未命名项目”。
        if (handoffPicker) return;
        autoOpenRef.current = true;
        if (mode === "recent" && projects[0]?.id) {
            enterProject(projects[0].id);
            return;
        }
        const { id, saved } = beginLocalCanvasProject(DEFAULT_NAMES.project);
        void saved.then(() => enterProject(id)).catch((error) => {
            setCreationError(true);
            message.error(getErrorMessage(error, "创建作品失败，请重试"));
        });
    }, [hydrated, message, mode, projects, canvasHealth, handoffPicker, enterProject]);

    if (!creationError && !canvasHealth.error && !handoffPicker && (mode === "new" || mode === "recent" || mode === "handoff")) return <main className="flex h-full items-center justify-center bg-background text-sm text-stone-500">正在打开画布...</main>;

    return (
        <CollectionPage
            className="studio-collection-page canvas-library-page"
            title={activeFolder?.name || "全部作品"}
            meta={<CollectionCount value={projectCount} unit="个作品" />}
            leading={activeFolder ? <button type="button" className="workspace-breadcrumb-link" onClick={() => setFolderFilter("all")}>全部作品 /</button> : undefined}
            actions={(
                <>
                    <Button icon={<Upload />} disabled={!hydrated} onClick={() => inputRef.current?.click()}>导入画布</Button>
                    <Button icon={<Trash2 />} onClick={() => setHistoryOpen(true)}>回收站</Button>
                    <Button icon={<FolderPlus />} disabled={!hydrated} onClick={() => {
                        void createCanvasLibraryFolder(DEFAULT_NAMES.folder).then((id) => {
                            // 新建后直接起名，沿用文件夹重命名弹窗。
                            setFolderName(DEFAULT_NAMES.folder);
                            setEditingFolderId(id);
                            setFolderDialogOpen(true);
                        }).catch((error) => {
                            message.error(getErrorMessage(error, "文件夹没有保存成功"));
                        });
                    }}>新建文件夹</Button>
                </>
            )}
            toolbar={<CollectionToolbar label="作品筛选"><CollectionSearch value={keyword} onChange={setKeyword} placeholder="搜索作品" /></CollectionToolbar>}
        >

            <div className="collection-content">
                {handoffPicker ? (
                    <Callout tone="info" className="mb-4" title="将创作结果添加到哪个作品？" action={<Button size="small" onClick={() => navigate(-1)}>取消</Button>}>
                        点击作品即可添加到它的画布；也可以点「开始创作」新建作品。
                    </Callout>
                ) : null}
                {selectedIds.length ? (
                    <div className="collection-selection-bar">
                        <strong className="mr-auto font-medium">已选 {selectedIds.length} 个作品</strong>
                        <Button size="small" disabled={!hydrated} icon={<Download className="size-3.5" />} onClick={() => void exportSelected()}>
                            导出
                        </Button>
                        <Button size="small" danger disabled={!hydrated} onClick={deleteSelectedProjects}>
                            删除
                        </Button>
                    </div>
                ) : null}

                {canvasHealth.error ? <Callout tone="error" role="alert" className="mb-4" title={canvasHealth.error} action={<Button size="small" loading={canvasHealth.loading} onClick={() => void hydrateLocalCanvasProjectsFromBackend()}>重试加载</Button>} /> : null}
                {!hydrated ? (
                    <WorkspaceLoadingState label="正在恢复画布" detail="读取本地缓存与账号同步状态" />
                ) : visibleProjects.length || !keyword ? (
                    <CollectionGrid className="canvas-collection-grid">
                        <div className="canvas-create-project-entry">
                            <article className="canvas-create-project-card" role="button" tabIndex={0} onClick={createAndEnter} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); createAndEnter(); } }}>
                                <div className="canvas-create-project-icon"><Plus /></div>
                                <strong>开始创作</strong>
                            </article>
                        </div>
                        {visibleFolders.map((folder) => <CanvasLibraryFolderTile key={folder.id} folder={folder} onOpen={() => setFolderFilter(folder.id)} onRename={() => { setFolderName(folder.name); setEditingFolderId(folder.id); setFolderDialogOpen(true); }} onDelete={() => setDeletingFolder({ id: folder.id, name: folder.name, scope: captureUserScope() })} onCoverChange={(dataUrl) => {
                            void persistCanvasFolderCover(folder.id, dataUrl).then(() => {
                                message.success("文件夹封面已更新");
                            }).catch((error) => {
                                message.error(getErrorMessage(error, "封面没有保存成功"));
                            });
                        }} />)}
                        {visibleProjects.map((project) => (
                            <CanvasLibraryEntry
                                key={project.id}
                                project={project}
                                projectName={project.projectId ? "未同步作品" : undefined}
                                folders={folders}
                                onMoveToFolder={async (folderId) => {
                                    try {
                                        // Keep the menu action transactional: validate the selected
                                        // folder, update the local store, then verify the in-memory
                                        // relation before reporting success. This prevents a stale
                                        // menu/list state from making a failed move look successful.
                                        if (folderId && !folders.some((folder) => folder.id === folderId)) {
                                            throw new Error("目标文件夹不存在");
                                        }
                                        const projectCanvasIds = canvasIdsForWorkspaceProjects(localProjects, [project.id]);
                                        moveProjectsToFolder(projectCanvasIds, folderId);
                                        await flushCanvasStorePersistence();
                                        const movedProject = useCanvasStore.getState().projects.find((item) => item.id === project.id);
                                        if (!movedProject || (movedProject.folderId || undefined) !== (folderId || undefined)) {
                                            throw new Error("作品移动未完成，请重试");
                                        }
                                        if (!usesBrowserLocalResourceStore()) {
                                            await Promise.all(projectCanvasIds.map((id) => syncLocalCanvasProjectToBackend(id)));
                                        }
                                        message.success(folderId ? "已移动到文件夹" : "已移出文件夹");
                                    } catch (error) {
                                        message.error(getErrorMessage(error, "移动作品失败"));
                                    }
                                }}
                                onDuplicate={() => duplicateCanvasProject(project)}
                                onDelete={() => {
                                    setDeleteIds([project.id]);
                                }}
                                onClick={() => enterProject(project.id)}
                                onPrefetch={preloadProject}
                            />
                        ))}
                    </CollectionGrid>
                ) : (
                    <WorkspaceState icon="canvas" title={canvasHealth.error ? "作品暂时无法加载" : "没有匹配的作品"} description={canvasHealth.error || "换一个名称或重置筛选条件。"} action={canvasHealth.error ? <Button loading={canvasHealth.loading} onClick={() => void hydrateLocalCanvasProjectsFromBackend()}>重试加载</Button> : undefined} />
                )}
                {hydrated && visibleProjects.length > 0 && hasMore ? (
                    <div ref={loadMoreRef} className="library-load-more" aria-live="polite">
                        继续下滑加载更多
                    </div>
                ) : null}
            </div>

            <input ref={inputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importCanvas(event.target.files?.[0])} />
            <AppDialog
                size="compact"
                title="重命名文件夹"
                open={folderDialogOpen}
                onClose={closeFolderDialog}
                footer={<>
                    <Button onClick={closeFolderDialog}>取消</Button>
                    <Button type="primary" onClick={saveFolderRename}>保存</Button>
                </>}
            >
                <Input autoFocus aria-label="文件夹名称" value={folderName} placeholder="例如：短片作品" onFocus={(event) => event.currentTarget.select()} onChange={(event) => setFolderName(event.target.value)} onPressEnter={saveFolderRename} />
            </AppDialog>
            <RecycleBinDialog open={historyOpen} onClose={() => setHistoryOpen(false)} />
            {deletingFolder ? <CanvasDeleteConfirmation scope={deletingFolder.scope} title={`删除文件夹「${deletingFolder.name}」？`}
                description={`将删除此文件夹及其中 ${localProjects.filter((project) => project.folderId === deletingFolder.id).length} 个画布，画布里的节点和连线也会一起移除。`}
                onCancel={() => setDeletingFolder(null)} onConfirm={async (assertCurrent) => {
                    const folderId = deletingFolder.id;
                    const ids = useCanvasStore.getState().projects.filter((project) => project.folderId === folderId).map((project) => project.id);
                    if (ids.length) await deleteLocalCanvasProjects(ids);
                    assertCurrent();
                    await deleteCanvasLibraryFolder(folderId);
                    assertCurrent();
                    message.success(ids.length ? `已删除文件夹及其中 ${ids.length} 个画布` : "文件夹已删除");
                }} /> : null}
            {deleteDialogOpen ? <Suspense fallback={null}><CanvasDeleteProjectsDialog /></Suspense> : null}
        </CollectionPage>
    );
}

function CanvasLibraryFolderTile({ folder, onOpen, onRename, onDelete, onCoverChange }: { folder: { id: string; name: string; updatedAt: string; coverDataUrl?: string; unsaved?: boolean; saveError?: string }; onOpen: () => void; onRename: () => void; onDelete: () => void; onCoverChange: (dataUrl: string) => void }) {
    const { message } = App.useApp();
    const coverInputRef = useRef<HTMLInputElement>(null);
    const chooseCover = (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        if (!file.type.startsWith("image/")) { message.error("封面请选择图片文件"); return; }
        if (file.size > 12 * 1024 * 1024) { message.error("封面图片不能超过 12MB"); return; }
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result !== "string") return;
            const image = new Image();
            image.onload = () => {
                const maxSize = 1280;
                const scale = Math.min(1, maxSize / Math.max(image.naturalWidth, image.naturalHeight));
                const canvas = document.createElement("canvas");
                canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
                canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
                canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
                onCoverChange(canvas.toDataURL("image/jpeg", 0.84));
            };
            image.src = reader.result;
        };
        reader.readAsDataURL(file);
        event.target.value = "";
    };
    return (
        <WorkspaceEntryCard
            ariaLabel={`打开文件夹 ${folder.name}`}
            className="workspace-folder-entry"
            updatedAt={folder.updatedAt}
            onOpen={onOpen}
            title={folder.saveError ? `${folder.name} · 保存失败` : folder.unsaved ? `${folder.name} · 未保存` : folder.name}
            cover={<div className={cn("workspace-folder-cover", folder.coverDataUrl && "has-custom-cover")} style={folder.coverDataUrl ? { backgroundImage: `url(${folder.coverDataUrl})`, backgroundSize: "cover", backgroundPosition: "center" } : undefined}>{!folder.coverDataUrl ? <Folder aria-hidden="true" /> : null}</div>}
            actions={<>
                <button type="button" className="product-icon-button" aria-label={`重命名 ${folder.name}`} onClick={onRename}><Pencil /></button>
                <Dropdown
                trigger={["click"]}
                placement="bottomRight"
                classNames={{ root: "project-library-menu folder-library-menu" }}
                menu={{
                    onClick: ({ domEvent }) => domEvent.stopPropagation(),
                    items: [
                        { key: "open", label: "打开", onClick: onOpen },
                        { key: "rename", label: "重命名", onClick: onRename },
                        { key: "cover", label: "更换封面", onClick: () => coverInputRef.current?.click() },
                        { type: "divider" },
                        { key: "delete", danger: true, label: "删除文件夹", onClick: onDelete },
                    ],
                }}
                >
                    <button type="button" className="product-icon-button" aria-label={`${folder.name} 文件夹操作`} title="更多操作" onClick={(event) => event.stopPropagation()}><MoreHorizontal /></button>
                </Dropdown>
                <input ref={coverInputRef} type="file" accept="image/*" className="hidden" onChange={chooseCover} />
            </>}
        />
    );
}
