import STYLES from "./styles.css?inline";
import DOWNLOAD_STYLES from "./dialogs/download.css?inline";
import SELECTION_STYLES from "./dialogs/download-selection.css?inline";
import MANAGEMENT_STYLES from "./dialogs/management.css?inline";
import SETTINGS_STYLES from "./dialogs/settings.css?inline";

/**
 * 注入脚本界面样式
 */
export function injectStyles(): void {
    const styleEl = document.createElement("style");
    styleEl.textContent = STYLES + DOWNLOAD_STYLES + SELECTION_STYLES + MANAGEMENT_STYLES + SETTINGS_STYLES;
    // 尝试插入 head，如果 document-start 阶段 head 不存在，则插入 html 根节点
    (document.head || document.documentElement).appendChild(styleEl);
}
