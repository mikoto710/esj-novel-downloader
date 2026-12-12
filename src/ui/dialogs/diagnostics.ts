import { createDiagnosticExport } from "../../diagnostics/export";
import { formatDiagnosticSummary, formatDiagnosticBookTitle, formatDiagnosticLog } from "../messages/diagnostics";
import { triggerDownload, copyText } from "../../browser/files";
import {
    clearBrowserDiagnosticSessions,
    listBrowserDiagnosticSessionView,
    removeBrowserDiagnosticSession
} from "../../diagnostics/runtime";
import {
    DIAGNOSTIC_HISTORY_LIMIT,
    DIAGNOSTIC_RETENTION_MS,
    DIAGNOSTIC_SESSION_BYTES_LIMIT,
    DIAGNOSTIC_TOTAL_BYTES_LIMIT,
    type DiagnosticSessionView,
    type DiagnosticSessionViewStore
} from "../../diagnostics/manager";
import { el, registerElementCleanup, removeElement } from "../dom";
import { createCommonHeader, createConfirmationPopup, mountPageWindow, showDecisionDialog } from "./common";
import { subscribeInterfaceLocaleChange, t } from "../locale";
import { createDiagnosticSessionDetail, createDiagnosticSessionRow } from "./diagnostic-session-view";

const DIAGNOSTIC_AUTO_REFRESH_INTERVAL_MS = 3000;
const EMPTY_DIAGNOSTIC_VIEW: DiagnosticSessionViewStore = { active: [], unconfirmed: [], history: [] };
let disposeActiveDiagnosticPopup: (() => void) | null = null;

function formatBytes(bytes: number): string {
    return bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KiB` : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function showClearConfirm(owner: HTMLElement): Promise<boolean> {
    return showDecisionDialog({ dismissed: false, owner }, (finish) =>
        createConfirmationPopup(finish, {
            id: "esj-diagnostic-clear-confirm",
            title: t("diagnostics.confirm.title"),
            body: [t("diagnostics.confirm.message")],
            danger: true,
            cancel: { id: "esj-diagnostic-clear-cancel", text: t("common.cancel") },
            confirm: { id: "esj-diagnostic-clear-confirm-button", text: t("cache.action.clear") }
        })
    );
}

/**
 * 创建诊断历史与导出弹窗
 */
export function createDiagnosticPopup(): void {
    const existingPopup = document.querySelector("#esj-diagnostics") as HTMLElement | null;
    removeElement(existingPopup);
    disposeActiveDiagnosticPopup?.();
    removeElement(document.querySelector("#esj-settings"));

    // 选择和列表快照由当前弹窗持有，异步读取按刷新次序应用
    let selectedId: string | null = null;
    let shownView = EMPTY_DIAGNOSTIC_VIEW;
    let refreshVersion = 0;
    let refreshing = false;
    let changingRecords = false;
    let storageStatus: "common.loading" | "diagnostics.readFailed" | "diagnostics.deleteFailed" | null =
        "common.loading";

    // 关闭时停止轮询和语言订阅，已开始的读取不会重绘已移除的弹窗
    let refreshTimer: number | null = null;
    let stopLocaleRefresh: () => void = () => {};
    let disposed = false;
    const dispose = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        if (refreshTimer !== null) {
            window.clearInterval(refreshTimer);
            refreshTimer = null;
        }
        document.removeEventListener("visibilitychange", onVisibilityChange);
        stopLocaleRefresh();
        if (disposeActiveDiagnosticPopup === dispose) {
            disposeActiveDiagnosticPopup = null;
        }
    };
    const close = () => {
        removeElement(popup);
    };
    const header = createCommonHeader(t("diagnostics.title"), close);
    const retentionNotice = el("div", { className: "esj-diagnostic-retention" });
    const refreshRetentionNotice = () => {
        retentionNotice.textContent = t("diagnostics.retention", {
            limit: DIAGNOSTIC_HISTORY_LIMIT,
            days: Math.round(DIAGNOSTIC_RETENTION_MS / 86400000),
            single: formatBytes(DIAGNOSTIC_SESSION_BYTES_LIMIT),
            total: formatBytes(DIAGNOSTIC_TOTAL_BYTES_LIMIT)
        });
    };
    refreshRetentionNotice();

    // 存储状态独立于会话详情，读取或删除失败时保留可重试的界面
    const storageNotice = el("div", { role: "status" });
    const renderStorageNotice = () => {
        storageNotice.hidden = storageStatus === null;
        storageNotice.className = storageStatus === "common.loading" ? "esj-notice" : "esj-notice esj-error";
        storageNotice.textContent = storageStatus ? t(storageStatus) : "";
    };
    renderStorageNotice();

    // 会话列表和详情各自滚动，窄屏上下排列
    const list = el("div", { id: "esj-diagnostic-list" });
    const detail = el("div", { id: "esj-diagnostic-detail", className: "esj-body" });

    // 刷新和清空作用于列表，复制、下载和删除作用于所选会话
    const refreshButton = el(
        "button",
        {
            id: "esj-diagnostic-refresh",
            type: "button",
            onclick: () => void refresh(true)
        },
        [t("cache.action.refresh")]
    );
    const downloadButton = el(
        "button",
        {
            id: "esj-diagnostic-download",
            type: "button",
            className: "esj-primary",
            onclick: downloadSelectedDiagnostic
        },
        [t("diagnostics.action.download")]
    );
    const copyButton = el(
        "button",
        {
            id: "esj-diagnostic-copy",
            type: "button",
            onclick: copySelectedDiagnostic
        },
        [t("diagnostics.action.copy")]
    );
    const clearButton = el(
        "button",
        {
            id: "esj-diagnostic-clear",
            type: "button",
            className: "esj-danger-outline",
            onclick: () => void changeRecords()
        },
        [t("diagnostics.action.clearAll")]
    );
    const deleteButton = el(
        "button",
        {
            id: "esj-diagnostic-delete",
            type: "button",
            className: "esj-danger-outline",
            onclick: () => {
                const selected = findSelectedView();
                if (!selected) {
                    return;
                }
                void changeRecords(selected.session.id);
            }
        },
        [t("diagnostics.action.delete")]
    );

    const findSelectedView = (view = shownView, id = selectedId): DiagnosticSessionView | null => {
        const { active, unconfirmed, history } = view;
        return [...active, ...unconfirmed, ...history].find((item) => item.session.id === id) ?? null;
    };

    // 导出前按点击时的选择读取，避免使用另一标签页已删除的记录
    async function readSelectedView(): Promise<DiagnosticSessionView | null> {
        const id = selectedId;
        if (!id) {
            return null;
        }
        try {
            const view = await listBrowserDiagnosticSessionView();
            return popup.isConnected ? findSelectedView(view, id) : null;
        } catch (error) {
            if (popup.isConnected) {
                storageStatus = "diagnostics.readFailed";
                renderStorageNotice();
            }
            console.warn("读取诊断日志失败", error);
            return null;
        }
    }

    async function downloadSelectedDiagnostic(): Promise<void> {
        const selected = await readSelectedView();
        if (!selected) {
            return;
        }
        try {
            const exported = createDiagnosticExport(selected.session, {
                bookTitle: formatDiagnosticBookTitle(selected.session),
                formatLog: formatDiagnosticLog
            });
            triggerDownload(new Blob([exported.json], { type: "application/json;charset=utf-8" }), exported.filename);
        } catch (error) {
            console.error("下载诊断日志失败", error);
        }
    }

    async function copySelectedDiagnostic(): Promise<void> {
        const selected = await readSelectedView();
        if (!selected) {
            return;
        }
        try {
            await copyText(formatDiagnosticSummary(selected.session, selected.presentation));
        } catch (error) {
            console.error("复制诊断摘要失败", error);
        }
    }

    // 选中项决定可用操作，删除期间避免重复提交
    const updateActions = (hasSelection: boolean) => {
        downloadButton.disabled = changingRecords || !hasSelection;
        copyButton.disabled = changingRecords || !hasSelection;
        deleteButton.disabled = changingRecords || !hasSelection;
        clearButton.disabled = changingRecords;
    };

    const renderDetail = (view: DiagnosticSessionView | null) => {
        updateActions(Boolean(view));
        detail.replaceChildren(...createDiagnosticSessionDetail(view));
    };

    // 按活动、待确认和最近记录分组，点击行后同步右侧详情
    function appendSessionSection(title: string, items: DiagnosticSessionView[]): void {
        if (items.length === 0) {
            return;
        }
        const sectionTitle = el("div", { className: "esj-diagnostic-section" }, [title]);
        list.appendChild(sectionTitle);
        items.forEach((item) => {
            const row = createDiagnosticSessionRow(item, item.session.id === selectedId, () => {
                selectedId = item.session.id;
                render(shownView);
            });
            list.appendChild(row);
        });
    }

    const render = (view: DiagnosticSessionViewStore, preserveScroll = false) => {
        const listScrollTop = preserveScroll ? list.scrollTop : 0;
        const detailScrollTop = preserveScroll ? detail.scrollTop : 0;
        shownView = view;

        // 已观察到页面关闭但终态未确认的会话单独列出，仍可查看、导出和删除
        const sessions = [...view.active, ...view.unconfirmed, ...view.history];
        if (!selectedId || !sessions.some((item) => item.session.id === selectedId)) {
            selectedId = sessions[0]?.session.id || null;
        }
        list.replaceChildren();
        if (sessions.length === 0) {
            list.appendChild(el("div", { className: "esj-empty" }, [t("diagnostics.empty")]));
        } else {
            appendSessionSection(t("diagnostics.section.active"), view.active);
            appendSessionSection(t("diagnostics.section.unconfirmed"), view.unconfirmed);
            appendSessionSection(t("diagnostics.section.recent", { limit: DIAGNOSTIC_HISTORY_LIMIT }), view.history);
        }
        renderDetail(sessions.find((item) => item.session.id === selectedId) || null);
        if (preserveScroll) {
            list.scrollTop = listScrollTop;
            detail.scrollTop = detailScrollTop;
        }
    };

    // 只应用本弹窗最新的读取，清除确认和删除期间暂停刷新
    async function refresh(preserveScroll = false): Promise<void> {
        if (changingRecords) {
            return;
        }
        const version = ++refreshVersion;
        refreshing = true;
        try {
            const view = await listBrowserDiagnosticSessionView();
            if (disposed || !popup.isConnected || version !== refreshVersion) {
                return;
            }
            if (storageStatus !== "diagnostics.deleteFailed") {
                storageStatus = null;
                renderStorageNotice();
            }
            render(view, preserveScroll);
        } catch (error) {
            if (!disposed && popup.isConnected && version === refreshVersion) {
                storageStatus = "diagnostics.readFailed";
                renderStorageNotice();
            }
            console.warn("读取诊断日志失败", error);
        } finally {
            if (version === refreshVersion) {
                refreshing = false;
            }
        }
    }

    async function changeRecords(sessionId?: string): Promise<void> {
        if (changingRecords) {
            return;
        }
        changingRecords = true;
        // 确认和删除期间让此前发出的读取失效
        refreshVersion++;
        refreshing = false;
        updateActions(Boolean(findSelectedView()));
        let changed = false;
        try {
            if (sessionId === undefined) {
                if (!(await showClearConfirm(popup))) {
                    return;
                }
                await clearBrowserDiagnosticSessions();
            } else {
                await removeBrowserDiagnosticSession(sessionId);
            }
            changed = true;
            storageStatus = null;
            if (!disposed && popup.isConnected) {
                // 已提交的删除立即反映在当前列表，刷新失败也不会保留已删记录
                const keep = ({ session }: DiagnosticSessionView) => session.id !== sessionId;
                const view =
                    sessionId === undefined
                        ? EMPTY_DIAGNOSTIC_VIEW
                        : {
                              active: shownView.active.filter(keep),
                              unconfirmed: shownView.unconfirmed.filter(keep),
                              history: shownView.history.filter(keep)
                          };
                render(view, true);
            }
        } catch (error) {
            storageStatus = "diagnostics.deleteFailed";
            console.warn("删除诊断日志失败", error);
        } finally {
            changingRecords = false;
            if (!disposed && popup.isConnected) {
                renderStorageNotice();
                if (changed) {
                    await refresh(true);
                }
                updateActions(Boolean(findSelectedView()));
            }
        }
    }

    const refreshAutomatically = () => {
        if (disposed || !popup.isConnected) {
            dispose();
            return;
        }

        if (document.visibilityState === "visible" && !refreshing) {
            void refresh(true);
        }
    };

    // 只在页面可见时轮询，回到前台立即刷新
    const scheduleAutoRefresh = () => {
        if (refreshTimer !== null) {
            window.clearInterval(refreshTimer);
            refreshTimer = null;
        }
        if (!disposed && document.visibilityState === "visible") {
            refreshTimer = window.setInterval(refreshAutomatically, DIAGNOSTIC_AUTO_REFRESH_INTERVAL_MS);
        }
    };

    function onVisibilityChange(): void {
        scheduleAutoRefresh();
        if (document.visibilityState === "visible") {
            refreshAutomatically();
        }
    }

    // 保留说明和操作栏固定，双栏内容填满中间剩余高度
    const sessionContent = el("div", { className: "esj-diagnostic-content" }, [list, detail]);
    const actions = el("div", { className: "esj-footer esj-compact" }, [
        refreshButton,
        deleteButton,
        clearButton,
        copyButton,
        downloadButton
    ]);
    const popup = el("div", { id: "esj-diagnostics" }, [
        header,
        retentionNotice,
        storageNotice,
        sessionContent,
        actions
    ]);

    mountPageWindow(popup, close);
    registerElementCleanup(popup, dispose);

    // 先建立空详情，再异步载入会话
    renderDetail(null);
    void refresh();

    // 切换语言时重绘当前会话快照并保留滚动位置
    stopLocaleRefresh = subscribeInterfaceLocaleChange(() => {
        if (!popup.isConnected) {
            dispose();
            return;
        }
        const headerLabel = header.querySelector("span");
        if (headerLabel) {
            headerLabel.textContent = t("diagnostics.title");
        }
        refreshRetentionNotice();
        refreshButton.textContent = t("cache.action.refresh");
        downloadButton.textContent = t("diagnostics.action.download");
        copyButton.textContent = t("diagnostics.action.copy");
        clearButton.textContent = t("diagnostics.action.clearAll");
        deleteButton.textContent = t("diagnostics.action.delete");
        renderStorageNotice();
        render(shownView, true);
    });
    disposeActiveDiagnosticPopup = dispose;
    document.addEventListener("visibilitychange", onVisibilityChange);
    scheduleAutoRefresh();
}
