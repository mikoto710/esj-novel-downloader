import { isPartialSelectionSummary } from "../messages/selection";
import {
    clearDownloadHistory,
    DOWNLOAD_HISTORY_LIMIT,
    listDownloadHistory,
    removeDownloadHistory
} from "../../storage/history";
import type { DownloadFormat } from "../../export/filename";
import type { DownloadHistoryItem } from "../../storage/history";
import { el, registerElementCleanup, removeElement } from "../dom";
import { subscribeInterfaceLocaleChange, t } from "../locale";
import { createCommonHeader, createConfirmationPopup, mountPageWindow, showDecisionDialog } from "./common";
import { createDownloadHistoryTable } from "./download-history-table";
import { showMessagePopup } from "./message";

let disposeActiveHistoryPopup: (() => void) | null = null;

function selectOptions(values: Array<[string, string]>): HTMLElement[] {
    return values.map(([value, text]) => el("option", { value }, [text]));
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
    const header = createCommonHeader(t("history.title"), close);

    // 三个筛选器只改变当前展示，记录本身仍保留在完整列表中
    const scopeSelect = el(
        "select",
        {},
        selectOptions([
            ["all", t("history.filter.allType")],
            ["book", t("history.filter.book")],
            ["range", t("history.filter.range")],
            ["single", t("history.filter.single")]
        ])
    );
    const formatSelect = el(
        "select",
        {},
        selectOptions([
            ["all", t("history.filter.allFormat")],
            ["txt", "TXT"],
            ["epub", "EPUB"],
            ["html", "HTML"]
        ])
    );
    const sourceSelect = el(
        "select",
        {},
        selectOptions([
            ["all", t("history.filter.allSource")],
            ["detail", t("history.source.detail")],
            ["forum", t("history.source.forum")],
            ["single", t("history.source.single")]
        ])
    );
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
        const scope = (scopeSelect as HTMLSelectElement).value;
        const format = (formatSelect as HTMLSelectElement).value as "all" | DownloadFormat;
        const source = (sourceSelect as HTMLSelectElement).value;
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
    const clearButton = el(
        "button",
        {
            id: "esj-history-clear",
            type: "button",
            className: "esj-danger-outline",
            onclick: clearHistory
        },
        [t("history.action.clearAll")]
    );
    const refreshButton = el(
        "button",
        {
            id: "esj-history-refresh",
            type: "button",
            onclick: refreshHistory
        },
        [t("cache.action.refresh")]
    );

    const filters = el("div", { className: "esj-history-filters" }, [scopeSelect, formatSelect, sourceSelect, summary]);
    const closeButton = el(
        "button",
        {
            id: "esj-history-close",
            type: "button",
            onclick: close
        },
        [t("common.close")]
    );
    const actions = el("div", { className: "esj-footer esj-compact" }, [refreshButton, clearButton, closeButton]);

    // 筛选栏和底部操作固定，长记录列表在中间区域滚动
    const popup = el("div", { id: "esj-download-history" }, [header, filters, listBox, actions]);
    mountPageWindow(popup, close);
    registerElementCleanup(popup, dispose);
    disposeActiveHistoryPopup = dispose;

    // 语言切换重绘文字和记录行，保留当前列表滚动位置
    function refreshLocaleText(): void {
        const listScrollTop = listBox.scrollTop;
        const headerLabel = header.querySelector("span");
        if (headerLabel) {
            headerLabel.textContent = t("history.title");
        }
        const optionKeys = new Map<string, Parameters<typeof t>[0]>([
            ["all", "history.filter.allType"],
            ["book", "history.filter.book"],
            ["range", "history.filter.range"],
            ["single", "history.filter.single"]
        ]);
        scopeSelect.querySelectorAll<HTMLOptionElement>("option").forEach((option) => {
            const key = optionKeys.get(option.value);
            if (key) {
                option.textContent = t(key);
            }
        });
        const allFormatOption = formatSelect.querySelector<HTMLOptionElement>('option[value="all"]');
        if (allFormatOption) {
            allFormatOption.textContent = t("history.filter.allFormat");
        }
        const sourceKeys = new Map<string, Parameters<typeof t>[0]>([
            ["all", "history.filter.allSource"],
            ["detail", "history.source.detail"],
            ["forum", "history.source.forum"],
            ["single", "history.source.single"]
        ]);
        sourceSelect.querySelectorAll<HTMLOptionElement>("option").forEach((option) => {
            const key = sourceKeys.get(option.value);
            if (key) {
                option.textContent = t(key);
            }
        });
        historyTable.refreshLocale();
        clearButton.textContent = t("history.action.clearAll");
        refreshButton.textContent = t("cache.action.refresh");
        closeButton.textContent = t("common.close");
        render();
        listBox.scrollTop = listScrollTop;
    }

    function onLocaleChange(): void {
        if (!popup.isConnected) {
            dispose();
            return;
        }
        refreshLocaleText();
    }

    disposeLocaleRefresh = subscribeInterfaceLocaleChange(onLocaleChange);
    void refreshHistory();
}
