import { loadScript } from "../browser/script-loader";
import { isSupportedImageMediaType } from "../content/image-format";
import { escapeXml } from "./text";
import type { Chapter, BookMetadata, ChapterImage } from "../content/model";
import { prepareChapterMappingExport } from "../content/mapping-font";

import type JSZip from "jszip";

function validateChapterImage(image: ChapterImage, chapterIndex: number): void {
    const imageLabel = `第 ${chapterIndex + 1} 章图片 ${image.id}`;
    if (!isSupportedImageMediaType(image.mediaType)) {
        throw new Error(`${imageLabel} 使用了 EPUB 不支持的 MIME: ${image.mediaType}`);
    }
    if (image.blob.size === 0) {
        throw new Error(`${imageLabel} 内容为空`);
    }

    const blobType = image.blob.type.split(";", 1)[0].trim().toLowerCase();
    if (blobType !== image.mediaType) {
        throw new Error(
            `${imageLabel} 的 Blob MIME (${blobType || "unknown"}) 与 manifest MIME (${image.mediaType}) 不一致`
        );
    }
}

/**
 * 校验章节资源并组装 EPUB，无效图片或字体绑定使生成失败
 */
export async function buildEpub(chapters: Chapter[], metadata: BookMetadata, includeTagPage: boolean): Promise<Blob> {
    let ZipClass: new () => JSZip;

    const JSZIP_URLS = [
        "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js",
        "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
        "https://unpkg.com/jszip@3.10.1/dist/jszip.min.js"
    ];

    try {
        ZipClass = await loadScript<new () => JSZip>(JSZIP_URLS, "JSZip");
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error("Failed to load JSZip: " + message, { cause: error });
    }

    // 建立 EPUB 容器，mimetype 保持未压缩以满足阅读器识别要求
    const zip = new ZipClass();
    zip.file("mimetype", "application/epub+zip", { binary: true, compression: "STORE" });

    zip.folder("META-INF")?.file(
        "container.xml",
        `<?xml version="1.0" encoding="utf-8"?>
            <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
                <rootfiles>
                    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
                </rootfiles>
            </container>`
    );

    const oebps = zip.folder("OEBPS");
    if (!oebps) {
        throw new Error("Cannot create OEBPS folder in EPUB structure.");
    }

    const manifestItems: string[] = [];
    const spineItems: string[] = [];

    // 封面独立注册资源；标签页仅在本次设置启用且存在标签时加入阅读顺序
    let coverMeta = "";
    if (metadata.coverBlob) {
        const coverFilename = "cover." + metadata.coverExt;
        const coverMime = metadata.coverExt === "png" ? "image/png" : "image/jpeg";

        oebps.file(coverFilename, metadata.coverBlob);
        manifestItems.push(
            `<item id="cover-image" href="${coverFilename}" media-type="${coverMime}" properties="cover-image"/>`
        );
        coverMeta = `<meta name="cover" content="cover-image" />`;
    }

    const tags = metadata.tags || [];
    const shouldIncludeTagPage = includeTagPage && tags.length > 0;
    if (shouldIncludeTagPage) {
        const tagsId = "tags";
        const tagsFilename = "tags.xhtml";
        const tagsList = tags.map((tag) => `<li>${escapeXml(tag)}</li>`).join("\n");
        const tagsXhtml = `<?xml version="1.0" encoding="utf-8"?>
            <html xmlns="http://www.w3.org/1999/xhtml">
              <head><title>标签</title></head>
              <body>
                <h1>标签</h1>
                <ul>${tagsList}</ul>
              </body>
            </html>`;

        oebps.file(tagsFilename, tagsXhtml);
        manifestItems.push(`<item id="${tagsId}" href="${tagsFilename}" media-type="application/xhtml+xml"/>`);
        spineItems.push(`<itemref idref="${tagsId}"/>`);
    }

    let navHtml = `<?xml version="1.0" encoding="utf-8"?>
        <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh">
          <head><title>目录</title></head>
          <body>
            <nav epub:type="toc" id="toc">
              <h1>目录</h1>
              <ol>
        `;

    if (shouldIncludeTagPage) {
        navHtml += `<li><a href="tags.xhtml">标签</a></li>`;
    }

    // 逐章绑定已校验字体和图片，同时累积文档、阅读顺序与导航
    for (let i = 0; i < chapters.length; i++) {
        const id = `chap_${i + 1}`;
        const filename = `${id}.xhtml`;
        const title = chapters[i].title || `第${i + 1}章`;
        const mappingExport = prepareChapterMappingExport(chapters[i], i);
        const body = convertToXhtml(mappingExport?.contentHtml || chapters[i].content || "");
        let mappingFontStyle = "";
        if (mappingExport) {
            const fontId = `font_${i + 1}`;
            const extension = mappingExport.font.mediaType.slice("font/".length);
            const fontFilename = `fonts/${fontId}_${mappingExport.font.sha256.slice(0, 12)}.${extension}`;
            oebps.file(fontFilename, mappingExport.font.blob);
            manifestItems.push(
                `<item id="${fontId}" href="${fontFilename}" media-type="${mappingExport.font.mediaType}"/>`
            );
            mappingFontStyle = `<style>@font-face { font-family: '${mappingExport.fontFamily}'; src: url('${fontFilename}') format('${mappingExport.format}'); font-display: swap; }</style>`;
        }

        // 处理章节中的图片
        const chap = chapters[i];
        if (chap.images && chap.images.length > 0) {
            chap.images.forEach((img) => {
                validateChapterImage(img, i);
                oebps.file(img.id, img.blob);
                manifestItems.push(
                    `<item id="${img.id.replace(".", "_")}" href="${img.id}" media-type="${img.mediaType}" />`
                );
            });
        }

        const xhtml = `<?xml version="1.0" encoding="utf-8"?>
            <html xmlns="http://www.w3.org/1999/xhtml">
              <head><title>${escapeXml(title)}</title>${mappingFontStyle}</head>
              <body>
                <h2>${escapeXml(title)}</h2>
                <div>${body}</div>
              </body>
            </html>`;

        oebps.file(filename, xhtml);
        manifestItems.push(`<item id="${id}" href="${filename}" media-type="application/xhtml+xml"/>`);
        spineItems.push(`<itemref idref="${id}"/>`);
        navHtml += `<li><a href="${filename}">${escapeXml(title)}</a></li>`;
    }

    navHtml += `</ol></nav></body></html>`;
    oebps.file("nav.xhtml", navHtml);
    manifestItems.push(`<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>`);

    const uniqueId = metadata.uuid || "id-" + Date.now();
    const title = escapeXml(metadata.title || "未知書名");
    const author = escapeXml(metadata.author || "");
    const tagMetadata = tags.map((tag) => `<dc:subject>${escapeXml(tag)}</dc:subject>`).join("\n");
    const pubdate = new Date().toISOString();

    // 汇总元数据和资源关系，生成阅读器使用的 OPF 包描述
    const contentOpf = `<?xml version="1.0" encoding="utf-8"?>
        <package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" version="3.0">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
            <dc:title>${title}</dc:title>
            <dc:language>zh-CN</dc:language>
            <dc:identifier id="BookId">${uniqueId}</dc:identifier>
            <dc:creator>${author}</dc:creator>
            <dc:description>${escapeXml(metadata.description || "")}</dc:description>
            ${tagMetadata}
            <dc:date>${pubdate}</dc:date>
            ${coverMeta}
          </metadata>
          <manifest>
            ${manifestItems.join("\n")}
          </manifest>
          <spine>
            ${spineItems.join("\n")}
          </spine>
        </package>`;

    oebps.file("content.opf", contentOpf);

    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
    return blob;
}

// 将章节 HTML 序列化为 XHTML 并清理属性，单个节点序列化失败时跳过该节点
function convertToXhtml(htmlString: string): string {
    if (!htmlString) {
        return "";
    }

    // 先解析为独立文档，再清理属性并序列化各个正文节点
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlString, "text/html");

    // 检查 XML 属性名，并清理不允许的带冒号属性
    const allElements = doc.body.querySelectorAll("*");

    // XML 属性名正则
    const validXmlNameRegex = /^[a-zA-Z_:][a-zA-Z0-9_\-.:]*$/;

    allElements.forEach((el) => {
        const attrs = Array.from(el.attributes);

        for (const attr of attrs) {
            const name = attr.name;

            // 检查语法合法性
            if (!validXmlNameRegex.test(name)) {
                el.removeAttribute(name);
                continue;
            }

            // 检查冒号命名空间
            if (name.includes(":")) {
                // 以 xml 开头的属性名不在此处移除，不进一步校验命名空间绑定
                if (!name.startsWith("xmlns") && !name.startsWith("xml")) {
                    el.removeAttribute(name);
                }
            }
        }
    });

    // 使用 XMLSerializer 进行序列化
    const serializer = new XMLSerializer();

    const xhtmlParts: string[] = [];

    Array.from(doc.body.childNodes).forEach((node) => {
        try {
            let str = serializer.serializeToString(node);

            // 移除 XMLSerializer 自动添加的冗余 xmlns
            str = str.replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, "");

            xhtmlParts.push(str);
        } catch (e) {
            console.warn("XHTML 序列化节点失败:", node, e);
        }
    });

    return xhtmlParts.join("");
}
