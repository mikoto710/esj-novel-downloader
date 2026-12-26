import type { IncompleteChapterDecision, IncompleteChapterDetection } from "../../download/contracts";
import { el } from "../dom";
import { createCommonHeader, showDecisionDialog } from "./common";
import { t } from "../locale";

/**
 * 自动补抓和持久化后仍存在缺章时，要求用户选择再次补抓、使用占位导出或取消
 */
export function confirmIncompleteChapters(
    detection: IncompleteChapterDetection,
    signal?: AbortSignal
): Promise<IncompleteChapterDecision> {
    const options = { dismissed: "cancel" as const, signal, focus: "#esj-incomplete-retry" };
    return showDecisionDialog<IncompleteChapterDecision>(options, (finish) => {
        // 只预览前十条缺章，范围任务同时标明本次位置和原书章序
        const preview = detection.missingTasks.slice(0, 10).map((task) =>
            el("li", {}, [
                el("strong", {}, [
                    detection.selectionMode === "selected"
                        ? t("download.missing.rangePosition", {
                              index: (detection.taskOrderByIndex?.get(task.index) ?? 0) + 1,
                              total: detection.totalChapters,
                              sourceIndex: task.index + 1
                          }) + ` ${task.title}`
                        : `[${task.index + 1}/${detection.totalChapters}] ${task.title}`
                ]),
                el("div", { className: "esj-muted" }, [task.url])
            ])
        );
        if (detection.missingTasks.length > preview.length) {
            preview.push(
                el("li", { className: "esj-warning" }, [
                    t("download.missing.remaining", { count: detection.missingTasks.length - preview.length })
                ])
            );
        }

        const header = createCommonHeader(el("span", {}, [t("download.missing.title")]), () => finish("cancel"));
        const warning = el("div", { className: "esj-notice esj-warning" }, [
            t("download.missing.message", { count: detection.missingTasks.length })
        ]);
        const previewList = el("ol", {}, preview);
        const body = el("div", { className: "esj-body" }, [warning, previewList]);

        // 底部三种决策交回下载流程，窗口本身不补抓或写入占位章节
        const cancelButton = el(
            "button",
            {
                id: "esj-incomplete-cancel",
                type: "button",
                className: "esj-caution",
                onclick: () => finish("cancel")
            },
            [t("download.action.cancelKeepCache")]
        );
        const exportButton = el(
            "button",
            {
                id: "esj-incomplete-export",
                type: "button",
                className: "esj-caution",
                onclick: () => finish("export-with-placeholders")
            },
            [t("download.action.exportPlaceholder")]
        );
        const retryButton = el(
            "button",
            {
                id: "esj-incomplete-retry",
                type: "button",
                className: "esj-primary",
                onclick: () => finish("retry")
            },
            [t("download.action.retryMissing")]
        );
        const footer = el("div", { className: "esj-footer" }, [cancelButton, exportButton, retryButton]);
        return el("div", { id: "esj-incomplete-chapters", role: "alertdialog" }, [header, body, footer]);
    });
}
