import { el } from "../dom";
import { showMessagePopup } from "../dialogs/message";
import { downloadCurrentPage } from "../../app/single-download";
import { parseChapterHtml, normalizeParsedChapter } from "../../site/chapter";
import { MappingFontError } from "../../content/mapping-font";
import { isProtectedChapterHtml } from "../../site/protected-chapter";
import { bindInterfaceText, subscribeInterfaceLocaleChange, t } from "../locale";
import { formatMappingFontError } from "../messages/mapping-font";

const CUSTOMIZER_REFRESH_DELAY_MS = 150;

let mappingUiRefreshVersion = 0;
let mappingUiRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let mappingUiLifecycleInstalled = false;
let singleExportInProgress = false;

interface SingleExportElements {
    container: HTMLElement;
    txtButton: HTMLElement;
    htmlButton: HTMLElement;
}

function getSingleExportElements(): SingleExportElements | null {
    const txtButton = document.querySelector("#btn-download-single") as HTMLElement | null;
    const htmlButton = document.querySelector("#btn-download-single-html") as HTMLElement | null;
    const container = txtButton?.parentElement;
    if (!txtButton || !htmlButton || !container) {
        return null;
    }
    return { container, txtButton, htmlButton };
}

function disableSingleExport(button: HTMLElement, reason: string): void {
    button.setAttribute("aria-disabled", "true");
    button.removeAttribute("aria-describedby");
    button.setAttribute("title", reason);
    button.style.opacity = "0.5";
    button.style.cursor = "not-allowed";
}

function enableSingleExport(button: HTMLElement): void {
    delete button.dataset.esjProtected;
    button.setAttribute("aria-disabled", "false");
    button.removeAttribute("title");
    button.style.opacity = "";
    button.style.cursor = "pointer";
}

// 保留密码章节按钮入口，并引导用户先在原站解锁
function guideSingleProtectedExport(elements: SingleExportElements): void {
    for (const button of [elements.txtButton, elements.htmlButton]) {
        button.dataset.esjProtected = "true";
        button.setAttribute("aria-disabled", "false");
        button.setAttribute("title", t("protected.single.buttonTitle"));
        button.style.opacity = "";
        button.style.cursor = "pointer";
    }
    replaceSingleMappingNotice(elements.container, t("protected.single.notice"), "#a45b00");
}

function replaceSingleMappingNotice(container: HTMLElement, text: string, color: string): void {
    container.querySelector("#esj-single-mapping-warning")?.remove();
    container.appendChild(
        el(
            "span",
            {
                id: "esj-single-mapping-warning",
                style: `display:block;margin-top:8px;color:${color};font-size:12px;line-height:1.5;`
            },
            [text]
        )
    );
}

function showSingleMappingPending(): void {
    const elements = getSingleExportElements();
    if (!elements) {
        return;
    }
    const pending = t("mapping.single.pending");
    disableSingleExport(elements.txtButton, pending);
    disableSingleExport(elements.htmlButton, pending);
    replaceSingleMappingNotice(elements.container, `⏳ ${pending}...`, "#666");
}

function showSingleMappingFailure(elements: SingleExportElements, reason: string): void {
    disableSingleExport(elements.txtButton, reason);
    disableSingleExport(elements.htmlButton, reason);
    replaceSingleMappingNotice(elements.container, t("mapping.single.blocked", { reason }), "#c62828");
}

// 根据当前正文预检结果更新单章按钮与提示
async function updateSinglePageMappingUi(version: number): Promise<void> {
    const elements = getSingleExportElements();
    if (!elements) {
        return;
    }
    const isCurrent = () =>
        version === mappingUiRefreshVersion && elements.txtButton.isConnected && elements.htmlButton.isConnected;
    try {
        if (!document.querySelector(".forum-content")) {
            throw new Error(t("single.bodyMissing.message"));
        }
        if (isProtectedChapterHtml(document.documentElement.outerHTML)) {
            if (!isCurrent()) {
                return;
            }
            guideSingleProtectedExport(elements);
            return;
        }
        const parsed = parseChapterHtml(document.documentElement.outerHTML, document.title.split(" - ")[0]);
        const normalized = await normalizeParsedChapter(parsed);

        // 正文或语言可能在预检期间变化，旧结果不再更新当前工具栏
        if (!isCurrent()) {
            return;
        }
        enableSingleExport(elements.txtButton);
        enableSingleExport(elements.htmlButton);
        elements.container.querySelector("#esj-single-mapping-warning")?.remove();
        const mapped = normalized.kind === "mapped";
        bindInterfaceText(
            elements.txtButton.querySelector("span")!,
            mapped ? "mapping.single.mappedTxt" : "mapping.single.txtTitle"
        );
        if (mapped) {
            replaceSingleMappingNotice(elements.container, t("mapping.single.warning"), "#a45b00");
            elements.txtButton.setAttribute("aria-describedby", "esj-single-mapping-warning");
        }
    } catch (error) {
        if (!isCurrent()) {
            return;
        }
        if (error instanceof MappingFontError) {
            showSingleMappingFailure(
                elements,
                t("mapping.single.failure", { detail: formatMappingFontError(error.code) })
            );
        } else {
            console.error(error);
            showSingleMappingFailure(
                elements,
                error instanceof Error ? error.message : t("mapping.single.failureFallback")
            );
        }
    }
}

// 合并预检刷新，并使先前异步结果失效
function scheduleSinglePageMappingUiRefresh(delayMs = 0): void {
    mappingUiRefreshVersion += 1;
    if (mappingUiRefreshTimer !== null) {
        clearTimeout(mappingUiRefreshTimer);
        mappingUiRefreshTimer = null;
    }
    showSingleMappingPending();
    if (document.readyState === "loading") {
        return;
    }
    const version = mappingUiRefreshVersion;
    mappingUiRefreshTimer = setTimeout(() => {
        mappingUiRefreshTimer = null;
        void updateSinglePageMappingUi(version);
    }, delayMs);
}

function installSinglePageMappingUiLifecycle(): void {
    if (mappingUiLifecycleInstalled) {
        return;
    }
    mappingUiLifecycleInstalled = true;
    document.addEventListener(
        "DOMContentLoaded",
        () => {
            scheduleSinglePageMappingUiRefresh();
        },
        { once: true }
    );
    document.addEventListener(
        "click",
        (event) => {
            const target = event.target;
            if (!(target instanceof Element) || !target.closest(".customizer-text-switch")) {
                return;
            }
            scheduleSinglePageMappingUiRefresh(CUSTOMIZER_REFRESH_DELAY_MS);
        },
        true
    );

    // 正文延迟插入或密码解锁替换内容后，重新判断两个导出按钮的可用性
    const contentObserver = new MutationObserver((mutations) => {
        const chapterAdded = mutations.some((mutation) =>
            Array.from(mutation.addedNodes).some(
                (node) =>
                    node instanceof Element &&
                    (node.matches(".forum-content") || Boolean(node.querySelector(".forum-content")))
            )
        );
        const waitingForUnlock = Boolean(document.querySelector('[data-esj-protected="true"]'));
        const protectedContentChanged =
            waitingForUnlock &&
            !document.querySelector(
                '.forum-content input#pw[type="password"], .forum-content input[name="pw"][type="password"]'
            ) &&
            mutations.some((mutation) => {
                const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
                return Boolean(target?.closest(".forum-content"));
            });
        if (chapterAdded || protectedContentChanged) {
            scheduleSinglePageMappingUiRefresh();
        }
    });
    contentObserver.observe(document.documentElement, { childList: true, subtree: true });
}

function handleProtectedSingleExport(button: HTMLElement): boolean {
    if (button.dataset.esjProtected !== "true") {
        return false;
    }
    showMessagePopup({
        tone: "warning",
        title: t("protected.single.title"),
        message: t("protected.single.message")
    });
    return true;
}

function createSingleExportButton(format: "txt" | "html"): HTMLElement {
    const isText = format === "txt";
    const titleKey = isText ? "mapping.single.txtTitle" : "mapping.single.htmlTitle";
    const button = el(
        "button",
        {
            id: isText ? "btn-download-single" : "btn-download-single-html",
            type: "button",
            className: "btn btn-outline-secondary view-all",
            style: `margin-left:${isText ? 5 : 10}px;display:inline-flex;align-items:center;gap:4px;`,
            onclick: async () => {
                if (singleExportInProgress || handleProtectedSingleExport(button)) {
                    return;
                }
                if (button.getAttribute("aria-disabled") === "true") {
                    const title = t(isText ? "mapping.single.txtUnavailable" : "mapping.single.htmlUnavailable");
                    showMessagePopup({ tone: "warning", title, message: button.getAttribute("title") || title });
                    return;
                }
                singleExportInProgress = true;
                try {
                    await downloadCurrentPage(format);
                } finally {
                    singleExportInProgress = false;
                }
            }
        },
        [
            el("i", { className: isText ? "icon-download" : "icon-code", "aria-hidden": "true" }),
            bindInterfaceText(el("span"), titleKey)
        ]
    );
    return button;
}

/**
 * 在单章阅读页注入 TXT、HTML 按钮与预检提示
 */
export function injectSinglePageButton(): void {
    // 复用网站章节导航容器，导出入口与“回整合”放在同一组
    const viewAllBtn = document.querySelector(".entry-navigation .view-all");

    if (!viewAllBtn || !viewAllBtn.parentElement) {
        return;
    }

    const container = viewAllBtn.parentElement;

    // 已有按钮只刷新预检，不重复插入入口
    if (document.querySelector("#btn-download-single")) {
        installSinglePageMappingUiLifecycle();
        scheduleSinglePageMappingUiRefresh();
        return;
    }

    // 按 TXT、HTML 顺序挂载，再启动预检同步按钮状态
    container.append(createSingleExportButton("txt"), createSingleExportButton("html"));
    installSinglePageMappingUiLifecycle();
    scheduleSinglePageMappingUiRefresh();
}

subscribeInterfaceLocaleChange(() => {
    if (document.querySelector("#btn-download-single")) {
        scheduleSinglePageMappingUiRefresh();
    }
});
