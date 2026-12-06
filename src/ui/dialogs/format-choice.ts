import { formatSelectionSummary, isPartialSelectionSummary } from "../messages/selection";
import {
    exportBook,
    getBookFontOptions,
    type CachedData,
    type ExportFormat,
    type ExportFailureStage
} from "../../app/export";
import { state } from "../../app/page-session";
import { fullCleanup, enableDrag, el, registerElementCleanup, removeElement } from "../dom";
import { log } from "../../ui/log-view";
import { acquirePageActionGroupLockForPopup } from "../page-action-lock";
import { subscribeInterfaceLocaleChange, t } from "../locale";
import { createCommonHeader } from "./common";
import { showMessagePopup } from "./message";
import { formatMappingFontBytes } from "../messages/mapping-font";
import FORMAT_CHOICE_STYLES from "./format-choice.css?inline";

let disposeActiveFormatLocaleRefresh: (() => void) | null = null;
let activeFormatView: symbol | null = null;
let activeExportTitle: { base: string; generated: string } | null = null;

function showExportFailure(format: ExportFormat, stage: ExportFailureStage, details: string): void {
    const stageText = t(stage === "generate" ? "export.stage.generate" : "export.stage.download");
    showMessagePopup({
        tone: "error",
        title: t("export.failure.title", { format: format.toUpperCase(), stage: stageText }),
        message: t("export.failure.message", { format: format.toUpperCase(), stage: stageText }),
        details
    });
}

/**
 * 显示 TXT、EPUB 和 HTML 格式选择弹窗
 */
export function showFormatChoice(data: CachedData): void {
    fullCleanup();
    disposeActiveFormatLocaleRefresh?.();

    // 关闭只释放订阅；后来的视图永久取代旧视图的标题身份
    const formatView = Symbol();
    activeFormatView = formatView;

    const fontOptions = getBookFontOptions(data.chapters);
    const hasMappedChapters = fontOptions.chapterCount > 0;

    // 关闭只释放本窗口和语言订阅，已开始的格式生成继续绑定原结果
    const closeAction = () => {
        removeElement(popup);
    };

    const header = createCommonHeader(t("export.title"), closeAction);

    // 信息区展示当前导出快照的封面、插图和字体情况
    const coverStatus = el("div", {
        id: "esj-format-cover-status",
        style: `color:${data.metadata.coverBlob ? "green" : "red"};font-size:12px;margin-top:4px;`
    });

    const imageSuccessCount = data.chapters.reduce((count, chapter) => count + (chapter.images?.length || 0), 0);
    const imageFailureCount = data.chapters.reduce((count, chapter) => count + (chapter.imageErrors || 0), 0);
    const imageTotalCount = imageSuccessCount + imageFailureCount;
    const isImageDownloadEnabled = data.exportContext.imageEnabled;
    const imageStatus = isImageDownloadEnabled
        ? el("div", {
              id: "esj-format-image-status",
              style: `color:${imageTotalCount === 0 ? "#999" : imageFailureCount > 0 ? "#e6a23c" : "#2b9bd7"};font-size:12px;margin-top:4px;`
          })
        : "";

    // 自选结果显示实际区间摘要，全本结果显示总章数
    const bookStatus = el("div", { id: "esj-format-book-status" });
    const partial = isPartialSelectionSummary(data.exportContext.selection);
    const chapterStatus = partial
        ? el("div", { id: "esj-format-range", style: "color:#2b6f9f;font-size:12px;margin-top:4px;" })
        : el("div", { id: "esj-format-chapter-count", style: "color:#666;font-size:12px;margin-top:4px;" });
    const mappingWarning = hasMappedChapters ? el("div", { id: "esj-format-mapping-warning" }) : null;
    const modeSelect = mappingWarning
        ? el("select", { id: "esj-export-font-mode", "aria-describedby": mappingWarning.id })
        : null;
    const modeLabel = modeSelect ? el("label", { for: modeSelect.id }) : null;
    if (modeSelect) {
        modeSelect.append(el("option", { value: "embed" }), el("option", { value: "restore" }));
        modeSelect.value = fontOptions.mode;
    }
    const infoBody = el("div", { className: "esj-format-info" }, [
        bookStatus,
        chapterStatus,
        coverStatus,
        imageStatus,
        mappingWarning ?? "",
        modeSelect && modeLabel ? el("div", { className: "esj-export-mode" }, [modeLabel, modeSelect]) : ""
    ]);

    // 每种格式独立防重，弹窗持有的结果不跟随后续任务变化
    const exporting = new Set<ExportFormat>();

    const btnTxt = el("button", {
        id: "esj-txt",
        ...(hasMappedChapters ? { "aria-describedby": "esj-format-recovery-note" } : {}),
        style: "flex:1;padding:10px 0;border:1px solid #ccc;background:#f0f0f0;border-radius:6px;cursor:pointer;font-weight:bold;color:#333;",
        onclick: () => handleDownload("txt", btnTxt)
    });

    const btnEpub = el("button", {
        id: "esj-epub",
        style: "flex:1;padding:10px 0;border:none;background:#2b9bd7;color:#fff;border-radius:6px;cursor:pointer;font-weight:bold;",
        onclick: () => handleDownload("epub", btnEpub)
    });

    const btnHtml = el("button", {
        id: "esj-html",
        style: "flex:1;padding:10px 0;border:none;background:#999;color:#fff;border-radius:6px;cursor:pointer;font-weight:bold;",
        onclick: () => handleDownload("html", btnHtml)
    });

    // 保留原有三个格式入口，仅映射章显示本次字体选择
    const footer = el("div", { className: "esj-format-actions" }, [btnTxt, btnEpub, btnHtml]);

    const popup = el("div", { id: "esj-format" }, [el("style", {}, [FORMAT_CHOICE_STYLES]), header, infoBody, footer]);

    document.body.appendChild(popup);
    acquirePageActionGroupLockForPopup(popup);
    enableDrag(popup, ".esj-common-header");

    // 原地更新按钮文案，保留进行中的生成状态和事件绑定
    const refreshFormatChoiceText = () => {
        const headerLabel = header.querySelector("span");
        if (headerLabel) {
            headerLabel.textContent = t("export.title");
        }
        coverStatus.textContent = t(data.metadata.coverBlob ? "export.coverReady" : "export.coverMissing");
        bookStatus.textContent = t("export.bookReady", { title: data.metadata.title });
        chapterStatus.textContent = partial
            ? formatSelectionSummary(data.exportContext.selection)
            : t("export.chapterCount", { count: data.chapters.length });
        if (imageStatus instanceof HTMLElement) {
            imageStatus.textContent =
                imageTotalCount > 0
                    ? `${t("export.images", { success: imageSuccessCount, total: imageTotalCount })}${
                          imageFailureCount > 0 ? t("export.imagesFailed", { count: imageFailureCount }) : ""
                      }`
                    : t("export.imagesNone");
        }
        if (mappingWarning && modeSelect && modeLabel) {
            mappingWarning.replaceChildren(
                el("div", {}, [
                    t("export.mappingWarning", {
                        count: fontOptions.chapterCount,
                        bytes: formatMappingFontBytes(fontOptions.fontBytes)
                    })
                ]),
                el("div", {}, [
                    t("export.embedNote"),
                    el("br"),
                    el("span", { id: "esj-format-recovery-note" }, [t("export.restoreNote")])
                ])
            );
            modeLabel.textContent = t("export.fontMode");
            modeSelect.options[0].text = t("mapping.mode.embed");
            modeSelect.options[1].text = t("mapping.mode.restore");
        }
        if (hasMappedChapters && !exporting.has("txt")) {
            btnTxt.replaceChildren(el("span", { "aria-hidden": "true" }, ["⬇"]), " ", t("mapping.single.mappedTxt"));
        } else {
            btnTxt.textContent = t(exporting.has("txt") ? "export.generating" : "export.downloadTxt");
        }
        btnEpub.textContent = t(exporting.has("epub") ? "export.generating" : "export.downloadEpub");
        btnHtml.textContent = t(exporting.has("html") ? "export.generating" : "export.downloadHtml");
    };
    refreshFormatChoiceText();
    const unsubscribeLocale = subscribeInterfaceLocaleChange(() => {
        if (!popup.isConnected) {
            disposeActiveFormatLocaleRefresh?.();
            return;
        }
        refreshFormatChoiceText();
    });
    const disposeLocaleRefresh = () => {
        unsubscribeLocale();
        if (disposeActiveFormatLocaleRefresh === disposeLocaleRefresh) {
            disposeActiveFormatLocaleRefresh = null;
        }
    };
    disposeActiveFormatLocaleRefresh = disposeLocaleRefresh;
    registerElementCleanup(popup, disposeLocaleRefresh);

    // 校验原任务及最新格式视图的标题写入权
    function ownsTitle(): boolean {
        return (
            activeFormatView === formatView &&
            (!state.activeDownload || state.activeDownload.taskId === data.exportContext.taskId)
        );
    }

    // 只锁定正在生成的格式，失败后恢复按钮供重试
    async function handleDownload(format: ExportFormat, button: HTMLButtonElement): Promise<void> {
        if (exporting.has(format)) {
            return;
        }
        exporting.add(format);
        const originalBg = button.style.background;
        const oldTitle = activeExportTitle?.generated === document.title ? activeExportTitle.base : document.title;
        let generatedEpub = false;
        try {
            button.disabled = true;
            await exportBook(
                data,
                format,
                { ...fontOptions, mode: modeSelect?.value === "restore" ? "restore" : "embed" },
                {
                    generating: (format) => {
                        button.textContent = t("export.generating");
                        if (format === "epub") {
                            generatedEpub = true;
                            button.style.background = "#7ab8d6";
                            if (popup.isConnected && ownsTitle()) {
                                const generated = t("export.documentTitle", { title: oldTitle });
                                activeExportTitle = { base: oldTitle, generated };
                                document.title = generated;
                            }
                        }
                        log(t(format === "epub" ? "export.log.buildEpub" : "export.log.buildHtml"));
                    },
                    failed: showExportFailure
                },
                popup
            );
        } finally {
            exporting.delete(format);
            button.disabled = false;
            button.style.background = originalBg;
            if (generatedEpub && ownsTitle()) {
                // 旧弹窗后台生成结束时，不覆盖后来任务或格式窗口的标题
                document.title = oldTitle;
                activeExportTitle = null;
            }
            refreshFormatChoiceText();
        }
    }
}
