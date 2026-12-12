import { createDiagnosticFilename } from "../../diagnostics/export";
import type { DiagnosticSessionPresentation, DiagnosticSessionView } from "../../diagnostics/manager";
import { el } from "../dom";
import { t } from "../locale";
import { formatDiagnosticSummary, formatDiagnosticBookTitle } from "../messages/diagnostics";

const resultPresentation: Record<
    DiagnosticSessionPresentation,
    { icon: string; key: Parameters<typeof t>[0]; className: string }
> = {
    running: { icon: "🔄", key: "diagnostics.result.running", className: "esj-info" },
    success: { icon: "✅", key: "diagnostics.result.success", className: "esj-success" },
    cancelled: { icon: "🛑", key: "diagnostics.result.cancelled", className: "esj-muted" },
    failed: { icon: "❌", key: "diagnostics.result.failed", className: "esj-error" },
    interrupted: { icon: "⚠️", key: "diagnostics.result.interrupted", className: "esj-warning" },
    "closed-unconfirmed": { icon: "⏳", key: "diagnostics.result.closed", className: "esj-warning" },
    superseded: { icon: "↪️", key: "diagnostics.result.superseded", className: "esj-muted" }
};

function formatTime(timestamp: number): string {
    return new Date(timestamp).toLocaleString();
}

function sessionResult(view: DiagnosticSessionView): { icon: string; label: string; className: string } {
    if (view.session.failures.some((failure) => failure.scope === "export") && view.presentation === "success") {
        return { icon: "⚠️", label: t("diagnostics.result.exportFailed"), className: "esj-warning" };
    }
    if (view.presentation === "running" && view.session.task.protectedPendingChapters > 0) {
        return { icon: "🔒", label: t("diagnostics.result.passwordPending"), className: "esj-warning" };
    }
    const presentation = resultPresentation[view.presentation];
    return { icon: presentation.icon, label: t(presentation.key), className: presentation.className };
}

function sessionPresentationHint(view: DiagnosticSessionView): string | null {
    if (view.presentation === "closed-unconfirmed") {
        return t("diagnostics.reason.closed");
    }
    if (view.presentation === "superseded") {
        return t("diagnostics.reason.superseded");
    }
    if (view.presentation === "interrupted" && view.session.result === "running") {
        return t("diagnostics.reason.interrupted");
    }
    return null;
}

/**
 * 创建会话选择行，由调用方持有选中状态并响应选择
 */
export function createDiagnosticSessionRow(
    view: DiagnosticSessionView,
    selected: boolean,
    onSelect: () => void
): HTMLElement {
    const session = view.session;
    const bookTitle = formatDiagnosticBookTitle(session);
    const presentation = sessionResult(view);
    const result = el("strong", { className: presentation.className }, [`${presentation.icon} ${presentation.label}`]);
    const title = el("div", { title: bookTitle, className: "esj-diagnostic-book" }, [bookTitle]);
    const updatedAt = el("div", { className: "esj-muted" }, [formatTime(session.updatedAt)]);

    return el(
        "button",
        {
            type: "button",
            "aria-pressed": String(selected),
            onclick: onSelect
        },
        [result, title, updatedAt]
    );
}

/**
 * 根据传入会话创建详情内容；空选择保留空状态，按钮可用性由父对话框管理
 */
export function createDiagnosticSessionDetail(view: DiagnosticSessionView | null): HTMLElement[] {
    if (!view) {
        return [el("div", { className: "esj-empty" }, [t("diagnostics.empty")])];
    }
    const session = view.session;
    const bookTitle = formatDiagnosticBookTitle(session);
    const presentation = sessionResult(view);
    const presentationHint = sessionPresentationHint(view);

    // 详情先显示结果及解释，再展示脱敏摘要和导出文件名
    const title = el("div", { className: "esj-diagnostic-title" }, [bookTitle]);
    const result = el("strong", { className: presentation.className }, [`${presentation.icon} ${presentation.label}`]);
    const content: HTMLElement[] = [title, result];
    if (presentationHint) {
        content.push(el("div", { className: "esj-notice" }, [presentationHint]));
    }

    const privacyNotice = el("div", { className: "esj-notice esj-warning" }, [t("diagnostics.privacy")]);
    const summary = el("pre", { className: "esj-log-box" }, [formatDiagnosticSummary(session, view.presentation)]);
    const filename = el("div", { className: "esj-muted" }, [
        t("diagnostics.file", { filename: createDiagnosticFilename(bookTitle, session.updatedAt) })
    ]);
    content.push(privacyNotice, summary, filename);
    return content;
}
