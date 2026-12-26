import type { LocaleKey } from "../../locale/catalog";
import { el, enableDrag, registerElementCleanup, removeElement } from "../dom";
import { bindInterfaceAttribute, bindInterfaceText } from "../locale";
import { acquirePageActionGroupLockForPopup } from "../page-action-lock";

/**
 * 文案键跟随界面语言切换，传入标题节点时由调用方决定如何更新
 */
export function createCommonHeader(
    title: LocaleKey | HTMLElement,
    onClose: () => void,
    onMinimize?: () => void
): HTMLElement {
    function headerButton(key: "common.minimize" | "common.close", icon: string, onclick: () => void) {
        const button = el("button", { type: "button", onclick }, [icon]);
        bindInterfaceAttribute(button, "title", key);
        bindInterfaceAttribute(button, "aria-label", key);
        return button;
    }

    const actions = el("div");
    if (onMinimize) {
        actions.append(headerButton("common.minimize", "＿", onMinimize));
    }
    actions.append(headerButton("common.close", "✕", onClose));
    const heading = typeof title === "string" ? bindInterfaceText(el("span"), title) : title;
    return el("div", { className: "esj-common-header" }, [heading, actions]);
}

/**
 * 挂载顶层弹窗，原生对话框自行处理 Esc 和焦点
 */
export function mountPopup(popup: HTMLElement, onEscape: () => void): void {
    const header = popup.querySelector<HTMLElement>(".esj-common-header")!;
    const title = header.firstElementChild!;
    title.id ||= popup.id + "-title";
    popup.setAttribute("aria-labelledby", title.id);
    popup.classList.add("esj-window");
    document.body.appendChild(popup);
    enableDrag(popup, header);
    if (popup instanceof HTMLDialogElement) {
        popup.showModal();
        return;
    }

    if (!popup.hasAttribute("role")) {
        popup.setAttribute("role", "dialog");
    }
    popup.addEventListener("keydown", (event) => {
        if (
            event.key === "Escape" &&
            !event.isComposing &&
            event.keyCode !== 229 &&
            !event.defaultPrevented &&
            !popup.querySelector("dialog[open]")
        ) {
            event.preventDefault();
            onEscape();
        }
    });
}

/**
 * 页面窗口共享入口锁，嵌套的提示与确认由所属窗口管理
 */
export function mountPageWindow(popup: HTMLElement, onEscape: () => void): void {
    mountPopup(popup, onEscape);
    acquirePageActionGroupLockForPopup(popup);
    popup.querySelector<HTMLButtonElement>(".esj-common-header button")?.focus({ preventScroll: true });
}

/**
 * 显示一次性决策弹窗；替换、任务中止或所属窗口关闭时返回约定的取消值
 */
export function showDecisionDialog<T>(
    options: {
        dismissed: T;
        owner?: Element | undefined;
        signal?: AbortSignal | undefined;
        focus?: string;
    },
    createPopup: (finish: (decision: T) => void) => HTMLElement
): Promise<T> {
    const { dismissed, owner, signal, focus } = options;
    if (signal?.aborted || (owner && !owner.isConnected)) {
        return Promise.resolve(dismissed);
    }

    return new Promise((resolve) => {
        const opener = document.activeElement;
        let result = dismissed;
        const popup = createPopup((decision) => {
            if (popup.isConnected && (!owner || owner.isConnected)) {
                result = decision;
            }
            removeElement(popup);
        });
        removeElement(document.getElementById(popup.id));

        // 关闭只释放本次弹窗的等待和监听，旧窗口不能移除后来创建的同名弹窗
        const close = () => removeElement(popup);
        const releaseOwner = owner && registerElementCleanup(owner, close);
        registerElementCleanup(popup, () => {
            if (popup instanceof HTMLDialogElement && popup.open) {
                popup.close();
            }
            releaseOwner?.();
            signal?.removeEventListener("abort", close);
            resolve(result);

            if (owner && popup.contains(document.activeElement) && !(popup instanceof HTMLDialogElement)) {
                // 触发控件可能因等待决策被禁用，回退到所属窗口的标题栏
                const target =
                    opener instanceof HTMLElement && owner.contains(opener) && !opener.matches(":disabled")
                        ? opener
                        : owner.querySelector<HTMLButtonElement>(".esj-common-header button");
                target?.focus({ preventScroll: true });
            }
        });
        signal?.addEventListener("abort", close, { once: true });

        if (popup instanceof HTMLDialogElement) {
            popup.addEventListener("close", close, { once: true });
        }
        popup.classList.add("esj-decision");
        mountPopup(popup, close);
        popup.querySelector<HTMLElement>(focus ?? ".esj-footer button")?.focus();
    });
}

/**
 * 组装含取消和继续按钮的确认框，关闭与结算由 showDecisionDialog 管理
 */
export function createConfirmationPopup(
    finish: (choice: boolean) => void,
    options: {
        id: string;
        title: string;
        body: (string | Node)[];
        nativeModal?: boolean;
        cancel: { text: string; id?: string };
        confirm: { text: string; id?: string };
        danger?: boolean;
    }
): HTMLElement {
    const cancel = el(
        "button",
        {
            type: "button",
            ...(options.cancel.id ? { id: options.cancel.id } : {}),
            onclick: () => finish(false)
        },
        [options.cancel.text]
    );
    const confirm = el(
        "button",
        {
            type: "button",
            ...(options.confirm.id ? { id: options.confirm.id } : {}),
            className: options.danger ? "esj-danger" : "esj-primary",
            onclick: () => finish(true)
        },
        [options.confirm.text]
    );

    return el(
        options.nativeModal ? "dialog" : "div",
        {
            id: options.id,
            className: "esj-confirm",
            role: options.danger ? "alertdialog" : "dialog"
        },
        [
            createCommonHeader(el("span", {}, [options.title]), () => finish(false)),
            el("div", { className: "esj-body" }, options.body),
            el("div", { className: "esj-footer" }, [cancel, confirm])
        ]
    );
}
