import { el, registerElementCleanup } from "../dom";
import { t } from "../locale";
import { createCommonHeader, showDecisionDialog } from "./common";

interface Choice<T> {
    text: string;
    value: T;
    primary?: boolean;
}

function dialog(title: string, body: (Node | string)[], buttons: HTMLButtonElement[], dismiss: () => void) {
    return el("dialog", { id: "esj-recovery-prompt", className: "esj-recovery-dialog", "aria-label": title }, [
        createCommonHeader(title, dismiss),
        el("div", { className: "esj-recovery-body" }, body),
        el("div", { className: "esj-recovery-actions" }, buttons)
    ]);
}

/**
 * 展示与本次导出绑定的确认，关闭或离开原窗口均按返回处理
 */
export function askRecovery<T>(
    title: string,
    body: (Node | string)[],
    choices: Choice<T>[],
    owner?: Element
): Promise<T | null> {
    return showDecisionDialog<T | null>({ dismissed: null, owner, focus: "[data-return]" }, (finish) => {
        const back = () => finish(null);
        const buttons = choices.map(({ text, value, primary }) =>
            el("button", { type: "button", className: primary ? "esj-primary" : "", onclick: () => finish(value) }, [
                text
            ])
        );
        buttons.unshift(el("button", { type: "button", "data-return": "", onclick: back }, [t("mapping.export.back")]));
        return dialog(title, body, buttons, back);
    });
}

/**
 * 进度窗口关闭时中止字形处理，主动完成时只移除窗口
 */
export function showRecoveryProgress(total: number | null, owner?: Element) {
    const controller = new AbortController();
    const progress = el("progress", total === null ? {} : { max: total, value: 0 });
    const label = el("div", { role: "status" });
    let popup: HTMLDialogElement | undefined;
    let complete = () => controller.abort();
    // 原生 close 事件晚于 open 状态变化，异步返回时直接核对窗口
    const isCancelled = () =>
        controller.signal.aborted || !popup?.open || !popup.isConnected || owner?.isConnected === false;
    void showDecisionDialog({ dismissed: null, owner, focus: "[data-return]" }, (finish) => {
        const cancel = () => finish(null);
        const button = el("button", { type: "button", "data-return": "", onclick: cancel }, [t("common.cancel")]);
        popup = dialog(
            t(total === null ? "recovery.downloading" : "recovery.progress"),
            [label, progress],
            [button],
            cancel
        );
        popup.addEventListener("cancel", cancel, { once: true });
        const releaseAbort = registerElementCleanup(popup, () => controller.abort());
        complete = () => {
            if (!isCancelled()) {
                releaseAbort();
            }
            finish(null);
        };
        return popup;
    });
    return {
        signal: controller.signal,
        isCancelled,
        update(done: number, title: string) {
            progress.value = done;
            label.textContent = `${done} / ${total} · ${title}`;
        },
        close: () => complete()
    };
}
