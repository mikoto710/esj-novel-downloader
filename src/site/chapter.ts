import type { Chapter } from "../content/model";
import type { ChapterFetcherPort, ChapterPageFailureCode, DownloadTask } from "../download/contracts";
import { extractEncryptedFontUrl, normalizeChapterMappingFont } from "../content/mapping-font";
import { readChapterText } from "../content/reading-markup";
import { fetchPageText, fetchWithTimeout } from "../browser/request";
import { processHtmlImages, type ImageProcessingFailure } from "./images";
import { RequestGate } from "./request-gate";
import { isCurrentSiteChapter } from "./routes";

/**
 * 解析章节 HTML 的标题、作者和正文，书名沿用当前页面标题
 */
export function parseChapterHtml(html: string, defaultTitle: string) {
    const doc = new DOMParser().parseFromString(html, "text/html");

    const h2 = (doc.querySelector("h2") as HTMLElement)?.innerText || defaultTitle;

    const bookName = document.title.split(" - ")[0].trim();

    const author = (doc.querySelector(".single-post-meta div") as HTMLElement)?.innerText.trim() || "";

    const contentEl = doc.querySelector<HTMLElement>(".forum-content");
    let pageFailure: ChapterPageFailureCode | undefined;
    if (!contentEl) {
        const loginForm = doc.querySelector("form.login-box");
        pageFailure =
            loginForm?.querySelector('input[type="email"][name="email"]') &&
            loginForm.querySelector('input[type="password"][name="pwd"]')
                ? "chapter-login-page"
                : "chapter-content-missing";
    }

    // 在丢弃页头和采集插图前取出章节绑定的字体
    const encryptedFontUrl = contentEl ? extractEncryptedFontUrl(contentEl, html) : undefined;
    const contentHtml = contentEl ? contentEl.innerHTML : "";

    // 获取用于 TXT 的纯文本
    const contentText = contentEl ? readChapterText(contentEl, h2) : "";

    return {
        title: h2,
        author,
        contentHtml,
        contentText,
        bookName,
        ...(pageFailure ? { pageFailure } : {}),
        ...(encryptedFontUrl !== undefined ? { encryptedFontUrl } : {})
    };
}

/**
 * 将站点解析结果绑定为正文、TXT 和映射字体的一份规范化内容
 */
export function normalizeParsedChapter(result: ReturnType<typeof parseChapterHtml>, signal?: AbortSignal) {
    return normalizeChapterMappingFont(
        {
            title: result.title,
            content: result.contentHtml,
            txtSegment: `${result.title}\n\n${result.author}\n\n${result.contentText}\n\n`
        },
        signal,
        result.encryptedFontUrl
    );
}

/**
 * 正文与插图采集故障，任务和诊断归属由调用方附加
 */
export interface ProcessedSourceChapter {
    chapter: Chapter;
    imageFailures: ImageProcessingFailure[];
    imageProcessingError?: unknown;
}

/**
 * 先规范化字体再处理插图，返回正文及由调用者绑定任务归属的采集事实
 */
export async function processParsedChapter(
    result: ReturnType<typeof parseChapterHtml>,
    chapterIndex: number,
    imageEnabled: boolean,
    signal?: AbortSignal
): Promise<ProcessedSourceChapter> {
    const normalized = await normalizeParsedChapter(result, signal);
    let finalHtml = normalized.chapter.content;
    let images: Chapter["images"] = [];
    let imageErrors = 0;
    let imageFailures: ImageProcessingFailure[] = [];
    let imageProcessingError: unknown;
    let processingFailed = false;

    if (imageEnabled) {
        try {
            const processed = await processHtmlImages(finalHtml, chapterIndex, signal);
            finalHtml = processed.processedHtml;
            images = processed.images;
            imageErrors = processed.failCount;
            imageFailures = processed.failures;
        } catch (error) {
            imageErrors = (finalHtml.match(/<img\s/gi) || []).length;
            imageProcessingError = error;
            processingFailed = true;
            if (imageErrors > 0) {
                imageFailures = [
                    {
                        stage: "processing",
                        code: "image-processing-failed",
                        message: "image-processing-failed",
                        count: imageErrors
                    }
                ];
            }
        }
    } else {
        // 必须基于字体规范化后的正文去图，不能把已移除的页面 data CSS 再写回缓存
        finalHtml = removeImgTags(finalHtml);
    }

    return {
        chapter: { ...normalized.chapter, content: finalHtml, images, imageErrors },
        imageFailures,
        ...(processingFailed ? { imageProcessingError } : {})
    };
}

/**
 * 普通章节请求与授权使用本任务同一个 gate，授权开始前等待普通请求完成
 */
export function createChapterFetcher(requestGate: RequestGate, useBrowserFetch: boolean): ChapterFetcherPort {
    const origin = location.origin;
    return {
        isSiteChapter: (task) => isCurrentSiteChapter(task.url, origin),
        fetch(task: DownloadTask, signal?: AbortSignal) {
            return requestGate.runShared(async () => {
                const url = task.url;
                if (!isCurrentSiteChapter(url, origin)) {
                    throw new Error("Invalid chapter target");
                }
                if (useBrowserFetch) {
                    return fetchPageText(url, {
                        credentials: "include",
                        mode: "same-origin",
                        signal: signal ?? null
                    });
                }
                const response = await fetchWithTimeout(url, { credentials: "include" }, 15000, signal);
                if (response.url && new URL(response.url).origin !== origin) {
                    throw new Error("Unexpected chapter response origin");
                }
                return response.text();
            }, signal);
        }
    };
}

// 移除 HTML 字符串中的所有 img 标签
function removeImgTags(html: string): string {
    return html.replace(/<img[^>]*>/gi, "");
}
