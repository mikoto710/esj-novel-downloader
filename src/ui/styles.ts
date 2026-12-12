import STYLES from "./styles.css?inline";
import DOWNLOAD_STYLES from "./dialogs/download.css?inline";
import SELECTION_STYLES from "./dialogs/download-selection.css?inline";
import MANAGEMENT_STYLES from "./dialogs/management.css?inline";
import SETTINGS_STYLES from "./dialogs/settings.css?inline";

function hasDarkPageBackground(prefersDark: boolean): boolean {
    const root = getComputedStyle(document.documentElement);
    const schemes = root.colorScheme.split(" ");

    // 透明背景透出页面画布，只有站点允许两种配色时才按浏览器偏好选取画布底色
    const darkCanvas = schemes.includes("dark") && (!schemes.includes("light") || prefersDark);
    let brightness = darkCanvas ? 0 : 255;
    for (const { backgroundColor } of [root, getComputedStyle(document.body)]) {
        const rgb = /^rgba?\(([\d., ]+)\)$/.exec(backgroundColor);
        if (!rgb) {
            continue;
        }
        const [red, green, blue, alpha = 1] = rgb[1].split(",").map(Number);
        const layer = 0.299 * red + 0.587 * green + 0.114 * blue;
        brightness = layer * alpha + brightness * (1 - alpha);
    }
    return brightness < 128;
}

function followPageTheme(): void {
    const root = document.documentElement;
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    const refresh = () => root.toggleAttribute("data-esj-dark", hasDarkPageBackground(preference.matches));

    // 监听站点和扩展换肤，跳过下载进度对页面标题的频繁更新
    const observer = new MutationObserver((changes) => {
        if (changes.some(({ target }) => !(target instanceof HTMLTitleElement))) {
            refresh();
        }
    });
    const attributeFilter = ["class", "style", "data-theme", "data-color-scheme", "data-darkreader-scheme"];
    observer.observe(root, { attributeFilter });
    observer.observe(document.body, { attributeFilter });
    observer.observe(document.head, { childList: true, subtree: true });
    document.head.addEventListener("load", refresh, true);

    // 换肤动画开始时读到的仍是旧底色
    root.addEventListener("transitionend", (event) => {
        if (event.propertyName === "background-color" && (event.target === root || event.target === document.body)) {
            refresh();
        }
    });
    preference.addEventListener("change", refresh);
    refresh();
}

/**
 * 注入脚本界面样式
 */
export function injectStyles(): void {
    const styleEl = document.createElement("style");
    styleEl.textContent = STYLES + DOWNLOAD_STYLES + SELECTION_STYLES + MANAGEMENT_STYLES + SETTINGS_STYLES;

    // 尝试插入 head，如果 document-start 阶段 head 不存在，则插入 html 根节点
    (document.head || document.documentElement).appendChild(styleEl);
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", followPageTheme, { once: true });
    } else {
        followPageTheme();
    }
}
