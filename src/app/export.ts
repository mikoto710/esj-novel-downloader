import type { ExportSnapshot } from "../export/snapshot";
import type { MappingFontSummary } from "../download/contracts";
import { buildEpub } from "../export/epub";
import { assembleBookTxt, buildTxt } from "../export/txt";
import { buildBookHtml } from "../export/html";
import { createBookExportFilename, type DownloadFormat } from "../export/filename";
import { getEpubTagPageSetting, getMappingExportMode, type MappingExportMode } from "../storage/settings";
import { addDownloadHistory } from "../storage/history";
import { recordBrowserDiagnosticExport, recordBrowserDiagnosticFailure } from "../diagnostics/runtime";
import { triggerDownload } from "../browser/files";
import { prepareTextRecovery } from "./text-recovery";
import { prepareProofreadTxt } from "./proofread-txt";
import { confirmRecoveredExport } from "../ui/dialogs/recovery-export";
import { confirmMappingFontExport } from "../ui/dialogs/mapping-font";
import { getExportErrorDetails } from "../ui/messages/export";

/**
 * 正文快照保持原对象，应用层独占可失效的 EPUB 派生产物
 */
export interface CachedData extends ExportSnapshot {
    exportFilename?: string;
    epubBlob?: Blob | null;
    epubSettingsKey?: string;
    epubRevision?: number;
}

export type ExportFormat = DownloadFormat;

export type ExportFailureStage = "generate" | "download";

interface ExportView {
    failed(format: ExportFormat, stage: ExportFailureStage, details: string): void;
    generating(format: "epub" | "html"): void;
}

interface BookFontOptions extends MappingFontSummary {
    mode: MappingExportMode;
}

/**
 * 清除原结果的 EPUB 缓存并递增版本，旧生成结果不得回写缓存
 */
export function invalidateCachedEpub(data: CachedData | null): void {
    if (data) {
        data.epubBlob = null;
        delete data.epubSettingsKey;
        data.epubRevision = (data.epubRevision || 0) + 1;
    }
}

/**
 * 仅为含映射字体的结果读取默认方式，普通章直接使用原导出流程
 */
export function getBookFontOptions(chapters: ExportSnapshot["chapters"]): BookFontOptions {
    const summary: MappingFontSummary = { chapterCount: 0, fontBytes: 0 };
    for (const { mappingFont } of chapters) {
        if (mappingFont) {
            summary.chapterCount++;
            summary.fontBytes += mappingFont.blob.size;
        }
    }
    return { ...summary, mode: summary.chapterCount ? getMappingExportMode() : "embed" };
}

function recordFailedExport(
    data: CachedData,
    format: ExportFormat,
    stage: ExportFailureStage,
    error: unknown,
    view: ExportView
): void {
    const details = getExportErrorDetails(error);
    const taskId = data.exportContext.taskId;
    recordBrowserDiagnosticExport(
        {
            scope: "full",
            format,
            outcome: "failed",
            generated: stage === "download",
            downloadTriggered: false,
            failureStage: stage
        },
        taskId
    );
    recordBrowserDiagnosticFailure(
        {
            scope: "export",
            stage: `${format}-${stage}`,
            code: error instanceof Error ? error.name || "export-failed" : "export-failed",
            message: details
        },
        taskId
    );
    view.failed(format, stage, details);
}

/**
 * 从原快照导出，按用户确认的章节和格式记录下载
 */
export async function exportBook(
    data: CachedData,
    requested: ExportFormat,
    fonts: BookFontOptions,
    view: ExportView,
    owner: Element
): Promise<void> {
    let stage: ExportFailureStage = "generate";
    let format = requested;
    try {
        let chapters = data.chapters;
        let proof: ReturnType<typeof prepareProofreadTxt> | undefined;
        let libraryVersion: string | null = null;
        if (fonts.chapterCount && (requested === "txt" || fonts.mode === "restore")) {
            const batch = await prepareTextRecovery(chapters, owner);
            const decision = batch && (await confirmRecoveredExport(requested, batch.entries, false, owner, fonts));
            if (!batch || !decision || !owner.isConnected) {
                recordExportOutcome(data, requested, "cancelled");
                return;
            }
            if (decision.action === "embed") {
                // 从校对稿改选完整 EPUB 已在回退窗口确认，使用全部原章
                format = "epub";
            } else if (format === "txt") {
                proof = prepareProofreadTxt(data, batch.entries, decision.appendix);
            } else {
                chapters = batch.entries.map((entry) => entry.chapter);
                libraryVersion = batch.version;
            }
        } else if (
            fonts.chapterCount &&
            !(await confirmMappingFontExport(format === "epub" ? "EPUB" : "HTML", fonts, owner))
        ) {
            recordExportOutcome(data, format, "cancelled");
            return;
        }

        let blob: Blob;
        if (format === "txt") {
            blob = buildTxt(proof?.text ?? assembleBookTxt(data.introTxt, chapters));
        } else if (format === "html") {
            view.generating(format);
            blob = await buildBookHtml(chapters, data.metadata);
        } else {
            // 缓存键同时区分标签页、嵌入方式和还原使用的字库版本
            const tags = getEpubTagPageSetting();
            const key = JSON.stringify([tags, libraryVersion]);
            if (data.epubBlob && data.epubSettingsKey === key) {
                blob = data.epubBlob;
            } else {
                const revision = data.epubRevision || 0;
                view.generating("epub");
                blob = await buildEpub(chapters, data.metadata, tags);
                if (getEpubTagPageSetting() === tags && (data.epubRevision || 0) === revision) {
                    data.epubBlob = blob;
                    data.epubSettingsKey = key;
                }
            }
        }
        stage = "download";
        triggerDownload(
            blob,
            createBookExportFilename(data.filenameBookName ?? data.metadata.title, format, data.exportFilename)
        );
        recordExportOutcome(data, format, "success");
        void recordBookExport(data, format, proof?.selection);
    } catch (error) {
        console.error(error);
        recordFailedExport(data, format, stage, error, view);
    }
}

// 成功和取消都记录到快照的原任务
function recordExportOutcome(data: CachedData, format: ExportFormat, outcome: "success" | "cancelled"): void {
    const taskId = data.exportContext.taskId;
    const triggered = outcome === "success";
    recordBrowserDiagnosticExport(
        { scope: "full", format, outcome, generated: triggered, downloadTriggered: triggered, failureStage: null },
        taskId
    );
}

function recordBookExport(
    data: CachedData,
    format: ExportFormat,
    selection = data.exportContext.selection
): Promise<void> {
    const context = data.exportContext;
    const imageSuccessCount = data.chapters.reduce((count, chapter) => count + (chapter.images?.length || 0), 0);
    const imageFailureCount = data.chapters.reduce((count, chapter) => count + (chapter.imageErrors || 0), 0);
    const imageInfo =
        format === "txt"
            ? undefined
            : {
                  enabled: context.imageEnabled,
                  successCount: imageSuccessCount,
                  failureCount: imageFailureCount
              };
    return addDownloadHistory({
        bookId: context.bookId,
        bookName: context.rawBookName,
        author: data.metadata.author || "",
        format,
        sourcePageType: context.sourcePageType,
        chapterSummary: { ...context.chapterSummary, totalCount: selection.selectedCount },
        selection,
        ...(imageInfo === undefined ? {} : { imageInfo }),
        pageUrl: context.pageUrl
    });
}
