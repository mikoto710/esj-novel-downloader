import { copyText } from "../../browser/files";
import { GLYPH_RELEASE } from "../../storage/glyph-library";
import { el } from "../dom";
import { bindInterfaceAttribute, bindInterfaceText } from "../locale";

/**
 * 只在原对话框仍打开时接收所选文件，取消选择保留原界面
 */
export function createGlyphFileInput(onFile: (file: File) => void): HTMLInputElement {
    const input = el("input", { type: "file", accept: ".zip", hidden: "" });
    input.addEventListener("change", () => {
        const file = input.files?.[0];
        input.value = "";
        if (file && input.isConnected && input.closest("dialog")?.open) {
            onFile(file);
        }
    });
    return input;
}

/**
 * 将复制结果写入原提示，失败时显示可手动复制的地址
 */
export function createGlyphDownloadCopy(status: HTMLElement, className = "") {
    const address = el("input", {
        type: "text",
        value: GLYPH_RELEASE.url,
        readonly: "",
        hidden: "",
        style: { width: "100%", boxSizing: "border-box" },
        onfocus: () => address.select()
    });
    bindInterfaceAttribute(address, "aria-label", "glyphLibrary.downloadUrl");

    const report = (copied: boolean) => {
        if (!button.isConnected || !button.closest("dialog")?.open) {
            return;
        }
        const label = copied ? "glyphLibrary.downloadUrlCopied" : "glyphLibrary.downloadUrlCopyFailed";
        bindInterfaceText(status, label);
        address.hidden = copied;
        if (!copied && document.activeElement === button) {
            address.focus();
        }
    };
    const button = el("button", {
        type: "button",
        className,
        onclick: () =>
            void copyText(GLYPH_RELEASE.url).then(
                () => report(true),
                () => report(false)
            )
    });
    bindInterfaceText(button, "glyphLibrary.copyDownloadUrl");
    return { button, address };
}
