import type {
    ProtectedChapterDecision,
    ProtectedChapterPrompt,
    ProtectedChapterPromptMessageCode
} from "../../download/contracts";
import { el, registerElementCleanup, removeElement } from "../dom";
import { mountPopup, createCommonHeader } from "./common";
import { subscribeInterfaceLocaleChange, t } from "../locale";

/**
 * 关闭已打开的密码章节弹窗并释放其语言切换订阅
 */
export function closeProtectedChapterPrompt(): void {
    removeElement(document.getElementById("esj-protected-chapter"));
}

function formatProtectedPromptMessage(prompt: ProtectedChapterPrompt): string {
    if (prompt.message) {
        return prompt.message;
    }
    const code = prompt.messageCode;
    if (!code) {
        return t("protected.notice");
    }
    const keys: Record<Exclude<ProtectedChapterPromptMessageCode, "content-invalid">, Parameters<typeof t>[0]> = {
        "connection-failed": "protected.connectionFailed",
        "password-rejected": "protected.protocol.passwordRejected",
        "token-invalid": "protected.protocol.tokenInvalid",
        "response-invalid": "protected.protocol.responseInvalid",
        "unknown-status": "protected.protocol.unknownStatus"
    };
    if (code === "content-invalid") {
        return t(
            prompt.messageParams?.stillProtected
                ? "protected.protocol.contentStillProtected"
                : "protected.protocol.contentInvalid",
            prompt.messageParams
        );
    }
    return t(keys[code], prompt.messageParams);
}

/**
 * 提交只结束一次决策；取消始终直接通知所属任务，并释放自己的节点与订阅
 */
export function promptProtectedChapterPassword(
    prompt: ProtectedChapterPrompt,
    signal?: AbortSignal,
    cancelTask?: () => void
): Promise<ProtectedChapterDecision> {
    if (signal?.aborted) {
        return Promise.resolve({ action: "cancel" });
    }

    // Promise 只接线一次决策结果，布局、提交与语言刷新按下面的业务顺序阅读
    let resolveDecision!: (decision: ProtectedChapterDecision) => void;
    const decision = new Promise<ProtectedChapterDecision>((resolve) => {
        resolveDecision = resolve;
    });

    function finish(decision: ProtectedChapterDecision): void {
        resolveDecision(decision);
        if (decision.action !== "submit") {
            removeElement(popup);
        }
    }

    const onAbort = () => removeElement(popup);
    const finishOrNotify = (
        decision: Extract<ProtectedChapterDecision, { action: "skip-current" | "skip-all" | "cancel" }>
    ) => {
        if (!popup.isConnected) {
            return;
        }
        if (decision.action === "cancel") {
            cancelTask?.();
        }
        finish(decision);
    };
    const hasFailureMessage = Boolean(prompt.message || prompt.messageCode);

    // 提示、输入框和记忆选项共用同一表单，提交结果仍在原位置展示
    const error = el("div", {
        id: "esj-protected-error",
        className: hasFailureMessage ? "esj-error" : "esj-muted"
    });
    const passwordInput = el("input", {
        id: "esj-protected-password",
        type: "text",
        autocomplete: "off",
        value: prompt.initialPassword || "",
        className: "esj-full-width"
    });
    const remember = el("input", {
        id: "esj-protected-remember",
        type: "checkbox",
        checked: prompt.rememberPassword === true
    });

    function submitPassword(): void {
        if (!popup.isConnected || passwordInput.disabled) {
            return;
        }
        const password = passwordInput.value;
        if (!password) {
            popup.dataset.esjProtectedMessageState = "required";
            error.textContent = t("protected.passwordRequired");
            error.className = "esj-error";
            passwordInput.focus();
            return;
        }
        popup.dataset.esjProtectedMessageState = "busy";
        for (const control of [passwordInput, remember, skip, skipAll, submit]) {
            control.disabled = true;
        }
        submit.textContent = t("protected.busyShort");
        submit.setAttribute("aria-busy", "true");
        error.className = "esj-muted";
        error.textContent = t("protected.busy");
        finish({ action: "submit", password, rememberPassword: remember.checked });
    }

    passwordInput.onkeydown = (event) => {
        if (event.key === "Enter") {
            event.preventDefault();
            submitPassword();
        }
    };
    const cancelTaskAction = () => finishOrNotify({ action: "cancel" });
    const header = createCommonHeader("", cancelTaskAction);

    // 正文先定位受保护章节，再提供原页链接、密码输入和反馈
    const headerLabel = header.querySelector("span");
    const position = el("div", { id: "esj-protected-position", className: "esj-muted" });
    const openChapter = el("a", {
        href: prompt.task.url,
        target: "_blank",
        rel: "noopener noreferrer",
        id: "esj-protected-open-chapter"
    });
    const rememberLabel = el("span", { id: "esj-protected-remember-label" });
    const body = el("div", { className: "esj-body" }, [
        el("strong", {}, [prompt.task.title]),
        position,
        openChapter,
        passwordInput,
        el("label", {}, [remember, rememberLabel]),
        error
    ]);

    // 取消作用于整个任务，跳过区分当前章与剩余密码章
    const cancel = el("button", {
        id: "esj-protected-cancel",
        type: "button",
        className: "esj-caution",
        onclick: cancelTaskAction
    });
    const skipAll = el("button", {
        id: "esj-protected-skip-all",
        type: "button",
        onclick: () => finishOrNotify({ action: "skip-all" })
    });
    const skip = el("button", {
        id: "esj-protected-skip",
        type: "button",
        onclick: () => finishOrNotify({ action: "skip-current" })
    });
    const submit = el("button", {
        id: "esj-protected-submit",
        type: "button",
        className: "esj-primary",
        onclick: submitPassword
    });
    const footer = el("div", { id: "esj-protected-actions", className: "esj-footer" }, [cancel, skipAll, skip, submit]);
    const popup = el("div", { id: "esj-protected-chapter" }, [header, body, footer]);

    // 重试沿用窗口位置，每次提示独立持有决策、信号监听和语言订阅
    const previous = document.getElementById("esj-protected-chapter");
    if (previous) {
        popup.style.cssText = previous.style.cssText;
        removeElement(previous);
    }
    mountPopup(popup, cancelTaskAction);
    popup.dataset.esjProtectedMessageState = "prompt";

    function refreshPromptText(): void {
        if (headerLabel) {
            headerLabel.textContent = t("protected.required");
        }
        position.textContent = t(
            prompt.selectionMode === "selected" ? "protected.positionRange" : "protected.position",
            {
                index: prompt.taskOrder ?? prompt.task.index + 1,
                total: prompt.totalChapters,
                sourceIndex: prompt.task.index + 1,
                pending: prompt.pendingCount
            }
        );
        openChapter.textContent = t("protected.openChapter");
        rememberLabel.textContent = t("protected.remember");
        cancel.textContent = t("download.action.cancelTask");
        skipAll.textContent = t("protected.skipRemaining");
        skip.textContent = t("download.action.skipChapter");
        const messageState = popup.dataset.esjProtectedMessageState;
        submit.textContent = t(
            messageState === "busy"
                ? "protected.busyShort"
                : prompt.retryConnection
                  ? "protected.retryConnection"
                  : "protected.submit"
        );
        if (messageState === "busy") {
            error.textContent = t("protected.busy");
        } else if (messageState === "required") {
            error.textContent = t("protected.passwordRequired");
        } else {
            error.textContent = formatProtectedPromptMessage(prompt);
        }
    }

    refreshPromptText();
    const unsubscribeLocale = subscribeInterfaceLocaleChange(refreshPromptText);
    registerElementCleanup(popup, () => {
        signal?.removeEventListener("abort", onAbort);
        unsubscribeLocale();
        resolveDecision({ action: "cancel" });
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    passwordInput.focus();
    return decision;
}
