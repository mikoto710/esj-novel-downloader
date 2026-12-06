import { el } from "../dom";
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
    let complete = () => {};
    void showDecisionDialog({ dismissed: false, owner, focus: "[data-return]" }, (finish) => {
        complete = () => finish(true);
        const cancel = () => finish(false);
        const button = el("button", { type: "button", "data-return": "", onclick: cancel }, [t("common.cancel")]);
        return dialog(
            t(total === null ? "recovery.downloading" : "recovery.progress"),
            [label, progress],
            [button],
            cancel
        );
    }).then((completed) => {
        if (!completed) {
            controller.abort();
        }
    });
    return {
        signal: controller.signal,
        update(done: number, title: string) {
            progress.value = done;
            label.textContent = `${done} / ${total}　${title}`;
        },
        close: () => complete()
    };
}
