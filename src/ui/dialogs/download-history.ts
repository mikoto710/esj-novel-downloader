import { isPartialSelectionSummary } from "../messages/selection";
import {
    clearDownloadHistory,
    DOWNLOAD_HISTORY_LIMIT,
    listDownloadHistory,
    removeDownloadHistory
} from "../../storage/history";
import type { LocaleKey } from "../../locale/catalog";
import type { DownloadHistoryItem } from "../../storage/history";
import { el, registerElementCleanup, removeElement } from "../dom";
import { bindInterfaceText, subscribeInterfaceLocaleChange, t } from "../locale";
import { createCommonHeader, createConfirmationPopup, mountPageWindow, showDecisionDialog } from "./common";
import { createDownloadHistoryTable } from "./download-history-table";
import { showMessagePopup } from "./message";

let disposeActiveHistoryPopup: (() => void) | null = null;

function filterOption(value: string, key: LocaleKey): HTMLElement {
    return bindInterfaceText(el("option", { value }), key);
}

// 确认清空全部下载记录，关闭视为取消
function showHistoryClearConfirm(owner: HTMLElement): Promise<boolean> {
    return showDecisionDialog({ dismissed: false, owner }, (finish) =>
        createConfirmationPopup(finish, {
            id: "esj-download-history-confirm",
            title: t("history.confirm.title"),
            body: [t("history.confirm.message")],
            danger: true,
            cancel: { text: t("common.cancel") },
            confirm: { text: t("history.action.clear") }
        })
    );
}

/**
 * 创建下载记录弹窗
 */
export function createDownloadHistoryPopup(): void {
    removeElement(document.querySelector("#esj-download-history"));
    disposeActiveHistoryPopup?.();
    let disposeLocaleRefresh: () => void = () => undefined;
    let disposed = false;

    function dispose(): void {
        if (disposed) {
            return;
        }
        disposed = true;
        disposeLocaleRefresh();
        historyTable.dispose();
        if (disposeActiveHistoryPopup === dispose) {
            disposeActiveHistoryPopup = null;
        }
    }

    const close = () => {
        removeElement(popup);
    };
    const header = createCommonHeader("history.title", close);

    // 三个筛选器只改变当前展示，记录本身仍保留在完整列表中
    const scopeSelect = el("select", {}, [
        filterOption("all", "history.filter.allType"),
        filterOption("book", "history.filter.book"),
        filterOption("range", "history.filter.range"),
        filterOption("single", "history.filter.single")
    ]);
    const formatSelect = el("select", {}, [
        filterOption("all", "history.filter.allFormat"),
        ...["txt", "epub", "html"].map((value) => el("option", { value }, [value.toUpperCase()]))
    ]);
    const sourceSelect = el("select", {}, [
        filterOption("all", "history.filter.allSource"),
        filterOption("detail", "history.source.detail"),
        filterOption("forum", "history.source.forum"),
        filterOption("single", "history.source.single")
    ]);
    const summary = el("span", { className: "esj-muted" });
    const historyTable = createDownloadHistoryTable((id) => refreshAfterDeletion(removeDownloadHistory(id)));
    const listBox = el("div", { className: "esj-history-list esj-compact" }, [historyTable.element]);
    let items: DownloadHistoryItem[] = [];

    async function refreshHistory(): Promise<void> {
        items = await listDownloadHistory();
        render();
    }

    async function refreshAfterDeletion(deletion: Promise<void>): Promise<void> {
        try {
            await deletion;
        } catch (error) {
            if (popup.isConnected) {
                showMessagePopup({
                    tone: "error",
                    message: t("history.deleteFailed"),
                    details: error instanceof Error ? error.message : String(error)
                });
            }
            return;
        }
        await refreshHistory();
    }

    async function clearHistory(): Promise<void> {
        const confirmed = await showHistoryClearConfirm(popup);
        if (!confirmed) {
            return;
        }
        await refreshAfterDeletion(clearDownloadHistory());
    }

    // 按导出范围、格式和来源筛选并重建记录列表
    function render(): void {
        const scope = scopeSelect.value;
        const format = formatSelect.value;
        const source = sourceSelect.value;
        const filtered = items.filter(
            (item) =>
                (scope === "all" ||
                    (scope === "single"
                        ? item.sourcePageType === "single"
                        : scope === "range"
                          ? isPartialSelectionSummary(item.selection)
                          : item.sourcePageType !== "single" && !isPartialSelectionSummary(item.selection))) &&
                (format === "all" || item.format === format) &&
                (source === "all" || item.sourcePageType === source)
        );
        summary.textContent = t("history.summary", {
            shown: filtered.length,
            total: items.length,
            limit: DOWNLOAD_HISTORY_LIMIT
        });

        historyTable.render(filtered);
    }

    [scopeSelect, formatSelect, sourceSelect].forEach((select) => select.addEventListener("change", render));

    // 底部清空作用于全部历史，不受当前筛选条件限制
    const clearButton = bindInterfaceText(
        el("button", {
            id: "esj-history-clear",
            type: "button",
            className: "esj-danger-outline",
            onclick: clearHistory
        }),
        "history.action.clearAll"
    );
    const refreshButton = bindInterfaceText(
        el("button", { id: "esj-history-refresh", type: "button", onclick: refreshHistory }),
        "cache.action.refresh"
    );
    const closeButton = bindInterfaceText(
        el("button", { id: "esj-history-close", type: "button", onclick: close }),
        "common.close"
    );
    const filters = el("div", { className: "esj-history-filters" }, [scopeSelect, formatSelect, sourceSelect, summary]);
    const actions = el("div", { className: "esj-footer esj-compact" }, [refreshButton, clearButton, closeButton]);

    // 筛选栏和底部操作固定，长记录列表在中间区域滚动
    const popup = el("div", { id: "esj-download-history" }, [header, filters, listBox, actions]);
    mountPageWindow(popup, close);
    registerElementCleanup(popup, dispose);
    disposeActiveHistoryPopup = dispose;

    // 筛选项原地切换语言，只重绘表格和计数，保留列表滚动位置
    disposeLocaleRefresh = subscribeInterfaceLocaleChange(() => {
        if (!popup.isConnected) {
            dispose();
            return;
        }
        const listScrollTop = listBox.scrollTop;
        render();
        listBox.scrollTop = listScrollTop;
    });
    void refreshHistory();
}
