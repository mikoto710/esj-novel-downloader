import { abortActiveDownload, state } from "../../app/page-session";
import type { BookDownloadLock } from "../../storage/book-lock";
import { fullCleanup, el, removeElement } from "../dom";
import { log } from "../../ui/log-view";
import { createMinimizedTray } from "../tray";
import { mountPageWindow, createCommonHeader } from "./common";
import { bindInterfaceText, t } from "../locale";

/**
 * 提示同一本书已有跨页面下载任务，单章导出不使用此弹窗
 */
export function showBookDownloadInProgressPopup(lock: BookDownloadLock): void {
    removeElement(document.querySelector("#esj-book-lock"));

    const sourceText = t(lock.sourcePageType === "detail" ? "download.conflict.detail" : "download.conflict.forum");
    const closeAction = () => removeElement(popup);

    // 冲突窗口只说明已有任务，确认和关闭都不影响另一页面的下载
    const popup = el("div", { id: "esj-book-lock" }, [
        createCommonHeader(t("download.conflict.title"), closeAction),
        el("div", { className: "esj-body" }, [t("download.conflict.message", { source: sourceText })]),
        el("div", { className: "esj-footer" }, [
            el("button", { type: "button", className: "esj-primary", onclick: closeAction }, [
                t("download.conflict.acknowledge")
            ])
        ])
    ]);

    mountPageWindow(popup, closeAction);
}

/**
 * 清理脚本已创建的弹窗和托盘后，创建并挂载下载进度弹窗
 */
export function createDownloadPopup(
    mode: "all" | "selected" = "all",
    cancel: () => void = abortActiveDownload,
    originalTitle = state.originalTitle
): HTMLElement {
    fullCleanup(originalTitle);

    function onCancel() {
        // 保留进度窗口，等待当前任务保存进度并完成收尾
        cancel();
        btnCancel.disabled = true;
        btnCancel.textContent = t("download.popup.saving");
        btnCancel.setAttribute("aria-busy", "true");
        log(t("download.popup.stoppingLog"));
    }

    function onClose() {
        // 关闭同时请求停止，缓存和锁仍由下载任务统一收尾
        cancel();
        if (popup.isConnected) {
            fullCleanup(originalTitle);
        }
    }

    function onMinimize() {
        // 仅隐藏窗口，用托盘保留恢复入口，下载继续运行
        popup.style.display = "none";
        const headerTitle = headerLabel.textContent || "";
        const statusText = headerTitle.replace(/^📘\s*/, "").trim() || t("download.popup.running");

        createMinimizedTray(statusText).focus({ preventScroll: true });
    }

    const titleKey = mode === "selected" ? "download.popup.rangeTitle" : "download.popup.title";
    const header = createCommonHeader(t(titleKey), onClose, onMinimize);
    const headerLabel = header.querySelector("span")!;
    headerLabel.id = "esj-title";
    bindInterfaceText(headerLabel, titleKey);

    // 进度条展示本次任务的完成比例，详细过程写入下方日志
    const progressBar = el("div", { id: "esj-progress" });
    const logBox = el("div", { id: "esj-log", className: "esj-log-box" });
    const btnCancel = el("button", { id: "esj-cancel", type: "button", className: "esj-caution", onclick: onCancel });
    bindInterfaceText(btnCancel, "download.action.cancelTask");

    // 从上到下为标题、进度、滚动日志和取消区，日志占用剩余高度
    const popup = el("div", { id: "esj-popup" }, [
        header,
        el("div", { className: "esj-download-progress" }, [
            bindInterfaceText(el("div"), "download.popup.progress"),
            el("div", { className: "esj-progress-track" }, [progressBar])
        ]),
        logBox,
        el("div", { className: "esj-footer" }, [btnCancel])
    ]);

    // 挂载后锁住页面入口，拖拽与最小化共用同一窗口
    mountPageWindow(popup, onMinimize);
    return popup;
}
