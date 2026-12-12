import { el, removeElement } from "../dom";
import { mountPopup, createCommonHeader } from "./common";
import { listBrowserDiagnosticSessions } from "../../diagnostics/runtime";
import { createDiagnosticPopup } from "./diagnostics";
import { t } from "../locale";

export type MessagePopupTone = "info" | "warning" | "error";

/**
 * 通用消息弹窗的展示输入，详情可折叠，默认标题按消息级别选择
 */
export interface MessagePopupOptions {
    tone: MessagePopupTone;
    title?: string;
    message: string;
    details?: string | ReadonlyArray<string>;
    closeText?: string;
}

const tonePresentation: Record<
    MessagePopupTone,
    {
        icon: string;
        title: "common.infoTitle" | "common.warningTitle" | "common.errorTitle";
    }
> = {
    info: {
        icon: "ℹ️",
        title: "common.infoTitle"
    },
    warning: {
        icon: "⚠️",
        title: "common.warningTitle"
    },
    error: {
        icon: "❌",
        title: "common.errorTitle"
    }
};

/**
 * 显示单实例通用消息弹窗，重复调用时以最新消息替换旧弹窗
 */
export function showMessagePopup(options: MessagePopupOptions): HTMLElement {
    removeElement(document.querySelector("#esj-message-popup"));

    const presentation = tonePresentation[options.tone];
    const details = options.details
        ? typeof options.details === "string"
            ? options.details
            : options.details.join("\n")
        : "";
    const close = () => removeElement(popup);
    const titleId = "esj-message-title";
    const header = createCommonHeader(`${presentation.icon} ${options.title || t(presentation.title)}`, close);
    header.querySelector("span")?.setAttribute("id", titleId);

    // 摘要始终展示，详细错误按需追加到同一滚动正文区
    const bodyChildren: Array<string | Node> = [
        el(
            "div",
            {
                id: "esj-message-summary",
                className: `esj-notice esj-${options.tone}`
            },
            [options.message]
        )
    ];
    if (details) {
        bodyChildren.push(
            el(
                "pre",
                {
                    id: "esj-message-details",
                    className: "esj-log-box"
                },
                [details]
            )
        );
    }

    // 操作区先提供关闭按钮，诊断入口按读取结果补充
    const closeButton = el(
        "button",
        {
            id: "esj-message-close",
            type: "button",
            onclick: close
        },
        [options.closeText || t("common.close")]
    );
    const footer = el("div", { className: "esj-footer" }, [closeButton]);

    // 组合标题、滚动正文和操作区，挂载后将焦点交给关闭按钮
    const popup = el(
        "div",
        {
            id: "esj-message-popup",
            role: options.tone === "info" ? "dialog" : "alertdialog",
            "data-tone": options.tone,
            className: details ? "esj-message-details" : ""
        },
        [header, el("div", { className: "esj-body" }, bodyChildren), footer]
    );
    mountPopup(popup, close);
    closeButton.focus();

    // 仅为仍在页面上的错误弹窗追加诊断入口
    if (options.tone === "error") {
        void listBrowserDiagnosticSessions()
            .then(({ active, history }) => {
                if (popup.isConnected && active.length + history.length > 0) {
                    footer.prepend(
                        el(
                            "button",
                            {
                                id: "esj-message-diagnostic",
                                className: "esj-primary",
                                onclick: () => {
                                    close();
                                    createDiagnosticPopup();
                                }
                            },
                            [t("common.viewDiagnostics")]
                        )
                    );
                }
            })
            .catch((error) => console.warn("读取诊断日志失败", error));
    }

    return popup;
}
