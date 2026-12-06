const NON_READING_ELEMENTS = new Set(
    "applet audio base button canvas datalist dialog embed fencedframe form frame frameset iframe input link meta noembed noframes noscript object optgroup option output param portal script select source style template textarea title track video".split(
        " "
    )
);

/**
 * 判断是否为可保留阅读内容的 HTML 元素，排除页面资源、表单与嵌入内容
 */
export function isReadingElement(node: Node): node is HTMLElement {
    return node instanceof HTMLElement && !NON_READING_ELEMENTS.has(node.localName);
}

const TEXT_BLOCKS = new Set(
    "ADDRESS ARTICLE ASIDE BLOCKQUOTE DD DETAILS DIV DL DT FIGCAPTION FIGURE FOOTER H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OL P PRE SECTION SUMMARY TABLE TD TH TR UL".split(
        " "
    )
);

/**
 * 按阅读顺序提取正文，保留换行并移除开头重复的章名
 */
export function readChapterText(body: ParentNode, title: string): string {
    const lines: string[] = [];
    let line = "";

    function endLine(explicit = false) {
        if (explicit || line.trim()) {
            lines.push(line.trim());
        }
        line = "";
    }

    function visit(node: Node) {
        if (node.nodeType === Node.TEXT_NODE) {
            line += node.textContent?.replace(/[\t\n\f\r ]+/g, " ") || "";
        } else if (isReadingElement(node) && !node.hidden) {
            const tag = node.tagName;
            if (tag === "BR") {
                endLine(true);
                return;
            }
            const block = TEXT_BLOCKS.has(tag);
            if (block) {
                endLine();
            }
            node.childNodes.forEach(visit);
            if (block) {
                endLine();
            }
        }
    }

    body.childNodes.forEach(visit);
    endLine();
    const first = lines.findIndex(Boolean);
    if (first >= 0 && lines[first] === title.trim()) {
        lines.splice(first, 1);
    }
    return lines.join("\n").trim();
}
