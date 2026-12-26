import {
    clearAllManagedCaches,
    clearManagedCache,
    listManagedCaches,
    stopAndClearManagedCache
} from "../../app/cache-management";
import type { CacheClearScope, CacheListItem } from "../../app/cache-management";
import type { LocaleKey } from "../../locale/catalog";
import { subscribeCacheSync } from "../../storage/cache/sync";
import { el, registerElementCleanup, removeElement } from "../dom";
import { log } from "../../ui/log-view";
import { showMessagePopup } from "./message";
import { bindInterfaceText, subscribeInterfaceLocaleChange, t } from "../locale";
import { createCommonHeader, createConfirmationPopup, mountPageWindow, showDecisionDialog } from "./common";

let disposeActiveCacheManagerSynchronizer: (() => void) | null = null;

function showCacheClearFailure(error: unknown): void {
    showMessagePopup({
        tone: "error",
        title: t("cache.failure.title"),
        message: t("cache.failure.message"),
        details: error instanceof Error ? error.message : String(error)
    });
}

function formatTime(timestamp: number): string {
    if (!timestamp) {
        return "-";
    }
    return new Date(timestamp).toLocaleString();
}

function formatProgress(item: CacheListItem): string {
    if (!item.totalChapters) {
        return `${item.progressCount} / ?`;
    }
    return `${item.progressCount} / ${item.totalChapters}`;
}

function getStatusText(item: CacheListItem): string {
    switch (item.status) {
        case "downloading":
            return t("cache.status.downloading");
        case "cancelled":
            return t("cache.status.cancelled");
        case "export-ready":
            return t("cache.status.exportReady");
        default:
            return t(item.isLegacy ? "cache.status.legacy" : "cache.status.cached");
    }
}

function createBadge(text: string, className = ""): HTMLElement {
    return el("span", { className: `esj-cache-badge ${className}`.trim() }, [text]);
}

function createClearButton(key: LocaleKey, onclick: () => Promise<void>) {
    return bindInterfaceText(el("button", { type: "button", className: "esj-danger-outline", onclick }), key);
}

// 确认缓存清理操作，关闭视为取消
function showCacheConfirm(owner: HTMLElement, options: { title: string; message: string }): Promise<boolean> {
    return showDecisionDialog({ dismissed: false, owner }, (finish) =>
        createConfirmationPopup(finish, {
            id: "esj-cache-confirm",
            title: options.title,
            body: [options.message],
            danger: true,
            cancel: { id: "esj-cache-confirm-cancel", text: t("common.cancel") },
            confirm: { id: "esj-cache-confirm-ok", text: t("cache.action.clear") }
        })
    );
}

// 展示活动任务保护或清理结果，等待用户关闭
function showCacheProtectionNotice(owner: HTMLElement, message: string): Promise<void> {
    return showDecisionDialog<void>({ dismissed: undefined, owner }, (finish) =>
        el("div", { id: "esj-cache-protection-notice" }, [
            createCommonHeader(el("span", {}, [t("cache.protection.title")]), () => finish()),
            el("div", { className: "esj-body" }, [message]),
            el("div", { className: "esj-footer" }, [
                el("button", { type: "button", onclick: () => finish() }, [t("common.close")])
            ])
        ])
    );
}

/**
 * 创建缓存管理弹窗
 */
export function createCacheManagerPopup(): void {
    removeElement(document.querySelector("#esj-cache-manager"));
    disposeActiveCacheManagerSynchronizer?.();

    let stopSynchronizing: () => void = () => {};
    let stopLocaleRefresh: () => void = () => {};
    let refreshTimer: number | null = null;
    let disposed = false;

    // 主弹窗统一回收订阅和延迟刷新，重复关闭不影响新实例
    const disposeSynchronizer = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        stopSynchronizing();
        stopLocaleRefresh();
        if (refreshTimer !== null) {
            window.clearTimeout(refreshTimer);
            refreshTimer = null;
        }
        if (disposeActiveCacheManagerSynchronizer === disposeSynchronizer) {
            disposeActiveCacheManagerSynchronizer = null;
        }
    };

    const closeAction = () => {
        removeElement(popup);
    };

    // 卡片列表独立滚动，标题和整页清理操作固定在上下两端
    const listBox = el("div", { className: "esj-cache-list esj-body" });
    const footer = el("div", { className: "esj-footer esj-compact" });
    const header = createCommonHeader("cache.title", closeAction);
    const popup = el("div", { id: "esj-cache-manager" }, [header, listBox, footer]);

    // 应用层先筛出活动书籍，存储事务再复核写入任务；界面按清理结果反馈
    async function clearCaches(includeRuntime: boolean): Promise<void> {
        const confirmed = await showCacheConfirm(popup, {
            title: `🗑️ ${t("cache.action.clear")}${t("common.confirm")}`,
            message: t(includeRuntime ? "cache.confirm.clearAll" : "cache.confirm.clearPersistent")
        });
        if (!confirmed) {
            return;
        }
        let result: Awaited<ReturnType<typeof clearAllManagedCaches>>;
        try {
            result = await clearAllManagedCaches(includeRuntime);
        } catch (error) {
            if (popup.isConnected) {
                showCacheClearFailure(error);
            }
            return;
        }
        if (result.protectedBookIds.length > 0) {
            await showCacheProtectionNotice(
                popup,
                t("cache.protectedCount", { count: result.protectedBookIds.length })
            );
        }
        log(t("cache.log.clearCompleted"));
        await renderList();
    }

    // 重新读取合并后的缓存列表
    async function renderList() {
        const { items, incomplete } = await listManagedCaches();

        // 数据返回时弹窗可能已关闭，旧结果不再更新界面
        if (!popup.isConnected) {
            return;
        }
        listBox.replaceChildren();

        // 首次读取后开放操作，后续刷新保留按钮和键盘焦点
        if (!footer.hasChildNodes()) {
            footer.append(
                bindInterfaceText(
                    el("button", { id: "esj-cache-refresh", type: "button", onclick: renderList }),
                    "cache.action.refresh"
                ),
                createClearButton("cache.action.clearPersistent", () => clearCaches(false)),
                createClearButton("cache.action.clearAll", () => clearCaches(true))
            );
        }

        if (incomplete) {
            listBox.appendChild(
                el("p", { role: "status", className: "esj-notice esj-warning" }, [t("cache.listIncomplete")])
            );
        } else if (items.length === 0) {
            listBox.appendChild(el("div", { className: "esj-empty" }, [t("cache.empty")]));
            return;
        }

        items.forEach((item) => {
            listBox.appendChild(createCacheItem(item, popup, renderList));
        });
    }

    // 合并短时间内的跨页面事件，避免重复渲染
    stopSynchronizing = subscribeCacheSync(() => {
        if (!popup.isConnected) {
            disposeSynchronizer();
            return;
        }
        if (refreshTimer !== null) {
            return;
        }
        refreshTimer = window.setTimeout(() => {
            refreshTimer = null;
            void renderList();
        }, 100);
    });
    disposeActiveCacheManagerSynchronizer = disposeSynchronizer;

    mountPageWindow(popup, closeAction);
    registerElementCleanup(popup, disposeSynchronizer);
    stopLocaleRefresh = subscribeInterfaceLocaleChange(() => {
        if (!popup.isConnected) {
            disposeSynchronizer();
            return;
        }
        const listScrollTop = listBox.scrollTop;
        void renderList().then(() => {
            listBox.scrollTop = listScrollTop;
        });
    });
    void renderList();
}

// 按缓存来源和任务状态组装书籍卡片及可用操作
function createCacheItem(item: CacheListItem, popup: HTMLElement, rerender: () => Promise<void>): HTMLElement {
    const badges = createCacheItemBadges(item);
    const progressTrack = createCacheItemProgress(item);
    const actions = createCacheItemActions(item, popup, rerender);

    // 卡片按书籍信息、缓存章节数、状态徽标、进度和操作排列
    const title = el("strong", {}, [item.bookName]);
    const author = el("div", { className: "esj-muted" }, [
        t("cache.item.author", { author: item.author || "-", bookId: item.bookId })
    ]);
    const progressSummary = el("div", { className: "esj-muted" }, [
        t("cache.item.progress", { progress: formatProgress(item), time: formatTime(item.updatedAt) })
    ]);
    const source = el("div", { className: "esj-muted" }, [
        t("cache.item.source", {
            source: item.sourcePageType,
            url: item.pageUrl ? ` | ${item.pageUrl}` : ""
        })
    ]);
    return el("div", { className: "esj-cache-item" }, [
        title,
        author,
        progressSummary,
        source,
        badges,
        progressTrack,
        actions
    ]);
}

function createCacheItemBadges(item: CacheListItem): HTMLElement {
    // 徽标分别说明存储来源、任务状态和本页是否已有可导出结果
    const badges = el("div", { className: "esj-cache-badges" });

    if (item.sources.includes("indexeddb")) {
        badges.appendChild(createBadge("IndexedDB"));
    }
    if (item.sources.includes("runtime")) {
        badges.appendChild(createBadge(t("cache.badge.runtime"), "runtime"));
    }
    badges.appendChild(createBadge(getStatusText(item), item.status));
    if (item.activeTaskId) {
        badges.appendChild(createBadge(t("cache.badge.crossPage"), "runtime"));
    }
    if (item.hasExportData) {
        badges.appendChild(createBadge(t("cache.badge.reexport"), "ready"));
    }
    if (item.isLegacy) {
        badges.appendChild(createBadge(t("cache.status.legacy"), "legacy"));
    }

    return badges;
}

function createCacheItemProgress(item: CacheListItem): HTMLElement {
    const percent =
        item.totalChapters && item.totalChapters > 0
            ? Math.min(100, Math.round((item.progressCount / item.totalChapters) * 100))
            : 0;

    // 以整书章数展示管理进度，分子可包含已处理但未保存的章节
    const progressBar = el("div", { style: `width:${percent}%;` });
    return el("div", { className: "esj-progress-track" }, [progressBar]);
}

function createCacheItemActions(item: CacheListItem, popup: HTMLElement, rerender: () => Promise<void>): HTMLElement {
    async function clearItem(scope: CacheClearScope): Promise<void> {
        const messageKeys = {
            indexeddb: "cache.confirm.clearIndexedDb",
            runtime: "cache.confirm.clearRuntime",
            all: "cache.confirm.clearItemAll"
        } as const;
        const confirmed = await showCacheConfirm(popup, {
            title: `🗑️ ${t("cache.action.clear")}${t("common.confirm")}`,
            message: t(messageKeys[scope], { book: item.bookName })
        });
        if (!confirmed) {
            return;
        }
        let result: Awaited<ReturnType<typeof clearManagedCache>>;
        try {
            result = await clearManagedCache(item.bookId, scope);
        } catch (error) {
            if (popup.isConnected) {
                showCacheClearFailure(error);
            }
            return;
        }
        if (result.protectedBookIds.length > 0) {
            await showCacheProtectionNotice(popup, t("cache.protected"));
        } else {
            log(t("cache.log.cleared", { book: item.bookName }));
        }
        await rerender();
    }

    async function stopAndClearItem(taskId: string): Promise<void> {
        const confirmed = await showCacheConfirm(popup, {
            title: `🛑 ${t("cache.action.stopClear")}`,
            message: t("cache.confirm.stopClear", { book: item.bookName })
        });
        if (!confirmed) {
            return;
        }

        // 发出停止请求不等于清理完成，以实际结果展示提示
        let result: Awaited<ReturnType<typeof stopAndClearManagedCache>>;
        try {
            result = await stopAndClearManagedCache(item.bookId, taskId);
        } catch (error) {
            if (popup.isConnected) {
                showCacheClearFailure(error);
            }
            return;
        }
        const resultMessage: Record<typeof result.status, string> = {
            "not-active": t("cache.stop.notActive"),
            cleared: t("cache.stop.cleared"),
            "cleanup-failed": t("cache.stop.cleanupFailed"),
            replaced: t("cache.stop.replaced"),
            stale: t("cache.stop.stale"),
            timeout: t("cache.stop.timeout")
        };
        await showCacheProtectionNotice(popup, resultMessage[result.status]);
        await rerender();
    }

    // 活动任务只提供停止并清除，空闲记录才按持久或本页来源清理
    const actions = el("div", { className: "esj-cache-actions esj-compact" });
    const { activeTaskId } = item;
    if (activeTaskId) {
        actions.appendChild(createClearButton("cache.action.stopClear", () => stopAndClearItem(activeTaskId)));
    } else if (item.sources.includes("indexeddb")) {
        actions.appendChild(createClearButton("cache.action.clearIndexedDb", () => clearItem("indexeddb")));
    }

    if (!activeTaskId && item.sources.includes("runtime")) {
        actions.appendChild(createClearButton("cache.action.clearRuntime", () => clearItem("runtime")));
    }

    if (!activeTaskId && item.sources.length > 1) {
        actions.appendChild(createClearButton("cache.action.clearItemAll", () => clearItem("all")));
    }

    return actions;
}
