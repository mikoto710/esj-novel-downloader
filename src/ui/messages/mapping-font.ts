import type { MappingFontErrorCode } from "../../content/mapping-font";
import type { MappingFontSummary } from "../../download/contracts";
import { t } from "../locale";

/**
 * 以二进制单位显示映射字体或字库的体积
 */
export function formatMappingFontBytes(bytes: number, digits = 1): string {
    return bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(digits)} KiB`
        : `${(bytes / (1024 * 1024)).toFixed(digits)} MiB`;
}

/**
 * 提示嵌入原字体的章数、字体体积和导出限制
 */
export function formatMappingFontEmbedNotice(format: string, summary: MappingFontSummary): string {
    return t("mapping.export.message", {
        format,
        count: summary.chapterCount,
        bytes: formatMappingFontBytes(summary.fontBytes)
    });
}

/**
 * 按当前界面语言格式化映射字型错误码
 */
export function formatMappingFontError(code: MappingFontErrorCode): string {
    const keys: Record<MappingFontErrorCode, Parameters<typeof t>[0]> = {
        "structure-invalid": "mapping.error.structureInvalid",
        "css-invalid": "mapping.error.cssInvalid",
        "font-source-invalid": "mapping.error.fontSourceInvalid",
        "font-too-large": "mapping.error.fontTooLarge",
        "woff2-invalid": "mapping.error.woff2Invalid",
        "hash-mismatch": "mapping.error.hashMismatch"
    };
    return t(keys[code]);
}
