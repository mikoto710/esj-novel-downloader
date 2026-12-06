import type { Chapter, ChapterMappingFont } from "./model";

export const MAX_CHAPTER_MAPPING_FONT_BYTES = 4 * 1024 * 1024;
const ENCRYPTED_FONT_FAMILY = "EncryptedFont";
const FONT_FORMAT = { "font/woff": "woff", "font/woff2": "woff2", "font/ttf": "truetype" } as const;

export type ChapterMappingKind = "normal" | "mapped";

/**
 * 字体规范化后的章节与识别结果，changed 表示内容或字体表示发生变化
 */
export interface NormalizedChapterMapping {
    kind: ChapterMappingKind;
    chapter: Chapter;
    changed: boolean;
}

/**
 * 供格式生成器绑定的字体资源、局部字体名称与规范化正文
 */
export interface PreparedChapterMappingExport {
    contentHtml: string;
    fontFamily: string;
    font: ChapterMappingFont;
    format: (typeof FONT_FORMAT)[ChapterMappingFont["mediaType"]];
}

export type MappingFontErrorCode =
    | "structure-invalid"
    | "css-invalid"
    | "font-source-invalid"
    | "font-too-large"
    | "woff2-invalid"
    | "hash-mismatch";

export type MappingFontErrorReason =
    | "source-not-data-url"
    | "source-payload-missing"
    | "source-decode-failed"
    | "css-media-type-invalid"
    | "chapter-structure-invalid"
    | "css-family-mismatch"
    | "font-source-missing"
    | "font-media-type-invalid"
    | "font-size-limit-exceeded"
    | "woff-header-invalid"
    | "ttf-directory-invalid"
    | "woff2-header-too-short"
    | "woff2-signature-invalid"
    | "woff2-length-mismatch"
    | "cached-font-metadata-invalid"
    | "cached-font-family-mismatch"
    | "cached-font-hash-mismatch"
    | "export-font-missing"
    | "export-font-metadata-invalid"
    | "export-font-family-mismatch"
    | "export-unvalidated-style";

export class MappingFontError extends Error {
    constructor(
        readonly code: MappingFontErrorCode,
        readonly reason: MappingFontErrorReason,
        readonly params: Readonly<Record<string, string | number | boolean>> = {}
    ) {
        super(`${code}:${reason}`);
        this.name = "MappingFontError";
    }
}

interface ParsedDataUrl {
    mediaType: string;
    bytes: Uint8Array;
}

interface ExtractedMappingFont {
    family: string;
    bytes: Uint8Array;
    contentHtml: string;
}

interface DataCssLinkLocation {
    link: HTMLLinkElement;
    wrapper: HTMLParagraphElement | null;
}

function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw new DOMException("mapping-font-aborted", "AbortError");
    }
}

function parseDataUrl(value: string): ParsedDataUrl {
    if (!value.startsWith("data:")) {
        throw new MappingFontError("font-source-invalid", "source-not-data-url");
    }
    const commaIndex = value.indexOf(",");
    if (commaIndex < 0) {
        throw new MappingFontError("font-source-invalid", "source-payload-missing");
    }

    const metadata = value.slice(5, commaIndex);
    const parts = metadata.split(";");
    const mediaType = (parts.shift() || "text/plain").toLowerCase();
    const isBase64 = parts.some((part) => part.toLowerCase() === "base64");
    const payload = value.slice(commaIndex + 1);

    try {
        if (isBase64) {
            const decoded = atob(payload.replace(/\s+/g, ""));
            return {
                mediaType,
                bytes: Uint8Array.from(decoded, (character) => character.charCodeAt(0))
            };
        }
        return { mediaType, bytes: new TextEncoder().encode(decodeURIComponent(payload)) };
    } catch {
        throw new MappingFontError("font-source-invalid", "source-decode-failed");
    }
}

function decodeCssDataUrl(value: string): string {
    const parsed = parseDataUrl(value);
    if (parsed.mediaType !== "text/css") {
        throw new MappingFontError("css-invalid", "css-media-type-invalid");
    }
    return new TextDecoder().decode(parsed.bytes);
}

export function getFirstFontFamily(value: string): string {
    const family = value.split(",", 1)[0]?.trim() || "";
    return family.replace(/^(['"])(.*)\1$/, "$2").trim();
}

function getFontFaceBlocks(css: string): string[] {
    return Array.from(css.matchAll(/@font-face\s*\{([\s\S]*?)\}/gi), (match) => match[1]);
}

function getCssFontFamily(block: string): string {
    const match = block.match(/(?:^|;)\s*font-family\s*:\s*(?:"([^"]+)"|'([^']+)'|([^;}]+))/i);
    return (match?.[1] || match?.[2] || match?.[3] || "").trim();
}

function getCssFontDataUrl(block: string): string {
    const quoted = block.match(/(?:^|;)\s*src\s*:\s*url\(\s*(['"])(data:[\s\S]*?)\1\s*\)/i);
    if (quoted?.[2]) {
        return quoted[2];
    }
    const unquoted = block.match(/(?:^|;)\s*src\s*:\s*url\(\s*(data:[^)\s]+)\s*\)/i);
    return unquoted?.[1] || "";
}

function createTemplate(contentHtml: string): HTMLTemplateElement {
    const doc = new DOMParser().parseFromString("<!doctype html><html><body></body></html>", "text/html");
    const template = doc.createElement("template");
    template.innerHTML = contentHtml;
    return template;
}

function getDirectElements(template: HTMLTemplateElement): Element[] {
    return Array.from(template.content.childNodes).filter((node): node is Element => node.nodeType === 1);
}

function isDataCssLink(element: Element): element is HTMLLinkElement {
    if (element.tagName !== "LINK") {
        return false;
    }
    const link = element as HTMLLinkElement;
    return (
        link.rel.split(/\s+/).includes("stylesheet") &&
        (link.getAttribute("href") || "").toLowerCase().startsWith("data:text/css")
    );
}

// 识别站点允许的顶层字体链接及其有限兼容包装
function findDataCssLinkLocations(template: HTMLTemplateElement): {
    signalCount: number;
    locations: DataCssLinkLocation[];
} {
    const links = Array.from(template.content.querySelectorAll("link")).filter(isDataCssLink);
    const locations = links.flatMap<DataCssLinkLocation>((link) => {
        if (link.parentNode === template.content) {
            return [{ link, wrapper: null }];
        }

        // 只兼容无属性且仅含字体链接的顶层 p 包装，其他嵌套不能视为受控字体源
        const wrapper = link.parentElement;
        if (
            !wrapper ||
            wrapper.tagName !== "P" ||
            wrapper.parentNode !== template.content ||
            wrapper.attributes.length !== 0 ||
            wrapper.children.length !== 1 ||
            wrapper.firstElementChild !== link ||
            Array.from(wrapper.childNodes).some(
                (node) => node !== link && (node.nodeType !== 3 || Boolean(node.textContent?.trim()))
            )
        ) {
            return [];
        }

        return [{ link, wrapper: wrapper as HTMLParagraphElement }];
    });
    return { signalCount: links.length, locations };
}

function isMappedFamily(family: string, mediaType: ChapterMappingFont["mediaType"]): boolean {
    if (mediaType === "font/woff2") {
        return /^\d+$/.test(family);
    }
    return (mediaType === "font/woff" || mediaType === "font/ttf") && family === ENCRYPTED_FONT_FAMILY;
}

function findMappedSection(
    elements: Element[],
    mediaType: ChapterMappingFont["mediaType"] = "font/woff2"
): HTMLElement[] {
    return elements.filter((element): element is HTMLElement => {
        if (element.tagName !== "SECTION") {
            return false;
        }
        const section = element as HTMLElement;
        const family = getFirstFontFamily(section.style.fontFamily);
        return isMappedFamily(family, mediaType) && Boolean(section.textContent?.trim());
    });
}

/**
 * 在完整页面中取出 EncryptedFont 正文字体，移除批量响应中的字体占位图片
 */
export function extractEncryptedFontUrl(body: HTMLElement, pageHtml: string): string | undefined {
    if (!pageHtml.includes(ENCRYPTED_FONT_FAMILY)) {
        return undefined;
    }
    const sections = findMappedSection(Array.from(body.children), "font/woff");
    if (!sections.length) {
        return undefined;
    }
    const carriers = body.querySelectorAll<HTMLImageElement>(":scope > p > img.decrypt_hack[onerror]");
    // 阅读页已将声明移到 head，批量响应中则只读取占位属性内的 CSS 字面量
    const styles = carriers.length
        ? Array.from(carriers, (carrier) => carrier.getAttribute("onerror") || "")
        : Array.from(body.ownerDocument.head.querySelectorAll("style"), (style) => style.textContent || "");
    const urls = new Set(
        styles
            .flatMap(getFontFaceBlocks)
            .filter((block) => getCssFontFamily(block) === ENCRYPTED_FONT_FAMILY)
            .map(getCssFontDataUrl)
    );
    // 旧章没有防翻译标记，需要同名字体的内嵌来源佐证正文绑定
    if (
        !sections.some((section) => section.matches('.notranslate[translate="no"]')) &&
        !Array.from(urls).some(Boolean)
    ) {
        return undefined;
    }
    if (sections.length !== 1 || carriers.length > 1 || urls.size !== 1) {
        return "";
    }
    const section = sections[0];
    const lang = section.closest("[lang]")?.getAttribute("lang");
    if (lang) {
        section.lang = lang;
    }
    carriers[0]?.remove();
    return Array.from(urls)[0];
}

// 提取唯一且完整的映射字体绑定，部分结构信号必须报错
function extractMappingFont(contentHtml: string): ExtractedMappingFont | null {
    const template = createTemplate(contentHtml);
    const elements = getDirectElements(template);
    const dataCss = findDataCssLinkLocations(template);
    const mappedSections = findMappedSection(elements);
    const hasMappingSignal = dataCss.signalCount > 0 || mappedSections.length > 0;
    if (!hasMappingSignal) {
        return null;
    }
    if (dataCss.signalCount !== 1 || dataCss.locations.length !== 1 || mappedSections.length !== 1) {
        throw new MappingFontError("structure-invalid", "chapter-structure-invalid");
    }

    const dataCssLocation = dataCss.locations[0];
    const sectionFamily = getFirstFontFamily(mappedSections[0].style.fontFamily);
    const css = decodeCssDataUrl(dataCssLocation.link.getAttribute("href") || "");
    const fontFaceBlocks = getFontFaceBlocks(css);
    if (fontFaceBlocks.length !== 1 || getCssFontFamily(fontFaceBlocks[0]) !== sectionFamily) {
        throw new MappingFontError("css-invalid", "css-family-mismatch");
    }

    const fontDataUrl = getCssFontDataUrl(fontFaceBlocks[0]);
    if (!fontDataUrl) {
        throw new MappingFontError("font-source-invalid", "font-source-missing");
    }
    const parsedFont = parseDataUrl(fontDataUrl);
    if (parsedFont.mediaType !== "font/woff2") {
        throw new MappingFontError("font-source-invalid", "font-media-type-invalid");
    }

    // 页面 CSS 不进入缓存和导出，仅保留经过校验的字体及正文自身的 family 绑定
    if (dataCssLocation.wrapper) {
        dataCssLocation.wrapper.remove();
    } else {
        dataCssLocation.link.remove();
    }
    return { family: sectionFamily, bytes: parsedFont.bytes, contentHtml: template.innerHTML };
}

// TrueType 没有整文件长度字段，从 sfnt 目录核对每张表的范围
function hasValidTrueTypeDirectory(view: DataView): boolean {
    if (view.byteLength < 12 || view.getUint32(0) !== 0x00010000) {
        return false;
    }
    const tableCount = view.getUint16(4);
    const directoryEnd = 12 + tableCount * 16;
    if (!tableCount || directoryEnd > view.byteLength) {
        return false;
    }
    for (let record = 12; record < directoryEnd; record += 16) {
        const offset = view.getUint32(record + 8);
        const length = view.getUint32(record + 12);
        if (offset < directoryEnd || offset + length > view.byteLength) {
            return false;
        }
    }
    return true;
}

function validateFontBytes(bytes: Uint8Array, mediaType: ChapterMappingFont["mediaType"]): void {
    if (bytes.byteLength > MAX_CHAPTER_MAPPING_FONT_BYTES) {
        throw new MappingFontError("font-too-large", "font-size-limit-exceeded", {
            maxBytes: MAX_CHAPTER_MAPPING_FONT_BYTES
        });
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (mediaType === "font/ttf") {
        if (!hasValidTrueTypeDirectory(view)) {
            throw new MappingFontError("font-source-invalid", "ttf-directory-invalid");
        }
        return;
    }
    if (mediaType === "font/woff") {
        if (bytes.byteLength < 44 || view.getUint32(0) !== 0x774f4646 || view.getUint32(8) !== bytes.byteLength) {
            throw new MappingFontError("font-source-invalid", "woff-header-invalid");
        }
        return;
    }
    if (bytes.byteLength < 48) {
        throw new MappingFontError("woff2-invalid", "woff2-header-too-short");
    }
    if (view.getUint32(0, false) !== 0x774f4632) {
        throw new MappingFontError("woff2-invalid", "woff2-signature-invalid");
    }
    if (view.getUint32(8, false) !== bytes.byteLength) {
        throw new MappingFontError("woff2-invalid", "woff2-length-mismatch");
    }
}

async function getSha256(bytes: Uint8Array): Promise<string> {
    const source = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const hash = await crypto.subtle.digest("SHA-256", source);
    return Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("");
}

async function createMappingFont(
    family: string,
    bytes: Uint8Array,
    mediaType: ChapterMappingFont["mediaType"],
    signal?: AbortSignal
): Promise<ChapterMappingFont> {
    throwIfAborted(signal);
    validateFontBytes(bytes, mediaType);
    const sha256 = await getSha256(bytes);
    throwIfAborted(signal);
    const source = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return {
        family,
        blob: new Blob([source], { type: mediaType }),
        mediaType,
        sha256
    };
}

function findNormalizedMappedFamily(contentHtml: string, mediaType: ChapterMappingFont["mediaType"]): string | null {
    const template = createTemplate(contentHtml);
    const elements = getDirectElements(template);
    const dataCssLink = elements.some(
        (element) => element.tagName === "LINK" && (element.getAttribute("href") || "").startsWith("data:text/css")
    );
    const mappedSections = findMappedSection(elements, mediaType);
    if (dataCssLink || mappedSections.length !== 1) {
        return null;
    }
    return getFirstFontFamily(mappedSections[0].style.fontFamily);
}

async function validateStoredMappingFont(
    chapter: Chapter,
    font: ChapterMappingFont,
    signal?: AbortSignal
): Promise<void> {
    if (!isMappedFamily(font.family, font.mediaType) || font.blob.type !== font.mediaType) {
        throw new MappingFontError("font-source-invalid", "cached-font-metadata-invalid");
    }
    if (findNormalizedMappedFamily(chapter.content, font.mediaType) !== font.family) {
        throw new MappingFontError("structure-invalid", "cached-font-family-mismatch");
    }
    throwIfAborted(signal);
    const bytes = new Uint8Array(await font.blob.arrayBuffer());
    validateFontBytes(bytes, font.mediaType);
    const sha256 = await getSha256(bytes);
    throwIfAborted(signal);
    if (sha256 !== font.sha256) {
        throw new MappingFontError("hash-mismatch", "cached-font-hash-mismatch");
    }
}

/**
 * 识别并校验新正文或缓存字体，普通章节保持原样，不完整映射信号抛错
 */
export async function normalizeChapterMappingFont(
    chapter: Chapter,
    signal?: AbortSignal,
    encryptedFontUrl?: string
): Promise<NormalizedChapterMapping> {
    throwIfAborted(signal);
    if (chapter.mappingFont) {
        await validateStoredMappingFont(chapter, chapter.mappingFont, signal);
        return { kind: "mapped", chapter, changed: false };
    }

    if (encryptedFontUrl !== undefined) {
        if (!encryptedFontUrl) {
            throw new MappingFontError("font-source-invalid", "font-source-missing");
        }
        const { mediaType: sourceType, bytes } = parseDataUrl(encryptedFontUrl);
        const mediaType = sourceType === "font/truetype" ? "font/ttf" : sourceType;
        if (mediaType !== "font/woff" && mediaType !== "font/ttf") {
            throw new MappingFontError("font-source-invalid", "font-media-type-invalid");
        }
        const mappingFont = await createMappingFont(ENCRYPTED_FONT_FAMILY, bytes, mediaType, signal);
        return { kind: "mapped", chapter: { ...chapter, mappingFont }, changed: true };
    }

    // 普通缓存通常不含这两个标记，先走快速路径，避免高命中任务重复创建数千个 DOM
    if (!chapter.content.includes("data:text/css") && !/font-family\s*:\s*['"]?\d+/i.test(chapter.content)) {
        return { kind: "normal", chapter, changed: false };
    }

    const extracted = extractMappingFont(chapter.content);
    if (!extracted) {
        return { kind: "normal", chapter, changed: false };
    }
    const mappingFont = await createMappingFont(extracted.family, extracted.bytes, "font/woff2", signal);
    return {
        kind: "mapped",
        chapter: { ...chapter, content: extracted.contentHtml, mappingFont },
        changed: true
    };
}

/**
 * 打开本章已校验的字体及其绑定区段，供嵌入与还原共用
 */
export function openChapterMapping(chapter: Chapter, chapterIndex: number) {
    const font = chapter.mappingFont;
    if (!font) {
        if (chapter.content.includes("data:text/css") || /font-family\s*:\s*['"]?\d+/i.test(chapter.content)) {
            throw new MappingFontError("structure-invalid", "export-font-missing", { chapter: chapterIndex + 1 });
        }
        return null;
    }
    if (
        !isMappedFamily(font.family, font.mediaType) ||
        font.blob.type !== font.mediaType ||
        font.blob.size === 0 ||
        !/^[a-f0-9]{64}$/.test(font.sha256)
    ) {
        throw new MappingFontError("font-source-invalid", "export-font-metadata-invalid", {
            chapter: chapterIndex + 1
        });
    }

    const template = createTemplate(chapter.content);
    const elements = getDirectElements(template);
    const mappedSections = findMappedSection(elements, font.mediaType);
    if (mappedSections.length !== 1 || getFirstFontFamily(mappedSections[0].style.fontFamily) !== font.family) {
        throw new MappingFontError("structure-invalid", "export-font-family-mismatch", { chapter: chapterIndex + 1 });
    }
    if (
        elements.some(
            (element) =>
                element.tagName === "LINK" &&
                (element.getAttribute("href") || "").toLowerCase().startsWith("data:text/css")
        )
    ) {
        throw new MappingFontError("structure-invalid", "export-unvalidated-style", { chapter: chapterIndex + 1 });
    }

    return { template, section: mappedSections[0], font };
}

/**
 * 为本章生成独立的字体名称并保留绑定正文
 */
export function prepareChapterMappingExport(
    chapter: Chapter,
    chapterIndex: number
): PreparedChapterMappingExport | null {
    const mapping = openChapterMapping(chapter, chapterIndex);
    if (!mapping) {
        return null;
    }
    const { template, section: mappedSection, font } = mapping;
    const fontFamily = `esj-mapped-${chapterIndex + 1}-${font.sha256.slice(0, 12)}`;
    mappedSection.style.fontFamily = `'${fontFamily}', sans-serif`;

    // 显式继承章节的映射字体，避免原站样式为段落指定其他字体而导致乱码
    mappedSection.querySelectorAll<HTMLParagraphElement>(":scope > p").forEach((paragraph) => {
        if (!paragraph.style.fontFamily) {
            paragraph.style.fontFamily = "inherit";
        }
    });

    // 旧数字字体需要关闭地区字形替换，新版沿用原正文的语言与字形设置
    if (font.mediaType === "font/woff2") {
        mappedSection.lang = "en";
        mappedSection.style.fontFeatureSettings = '"locl" 0';
    }
    return {
        contentHtml: template.innerHTML,
        fontFamily,
        font,
        format: FONT_FORMAT[font.mediaType]
    };
}
