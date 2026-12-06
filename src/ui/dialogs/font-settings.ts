import type { LocaleKey } from "../../locale/catalog";
import {
    getInstalledGlyphLibrary,
    GLYPH_RELEASE,
    installGlyphLibrary,
    removeGlyphLibrary
} from "../../storage/glyph-library";
import { setMappingExportMode, type MappingExportMode } from "../../storage/settings";
import { el, removeElement } from "../dom";
import { bindInterfaceText, t } from "../locale";
import { formatMappingFontBytes } from "../messages/mapping-font";
import { createCommonHeader } from "./common";

function createGlyphLibrarySection(): HTMLElement {
    let installed: Awaited<ReturnType<typeof getInstalledGlyphLibrary>> = null;
    let installFailed = false;
    const info = el("p", { className: "esj-settings-description" });
    const available = el("p", { className: "esj-settings-description", hidden: "" });
    const notice = el("p", { className: "esj-font-notice", role: "status", tabindex: "-1" });
    const actions = el("div", { className: "esj-font-actions" });

    function button(label: LocaleKey, onclick: () => void): HTMLElement {
        return bindInterfaceText(el("button", { className: "esj-font-button", type: "button", onclick }), label);
    }

    function renderNotice(label: LocaleKey | undefined, buttons: HTMLElement[]): void {
        const restoreFocus = actions.contains(document.activeElement) || notice === document.activeElement;
        actions.replaceChildren(...buttons);
        if (label) {
            bindInterfaceText(notice, label);
        } else {
            delete notice.dataset.esjI18nText;
            notice.textContent = "";
        }
        if (restoreFocus) {
            (buttons[0] ?? notice).focus();
        }
    }

    function showActions(status?: LocaleKey): void {
        const canDownload = installed?.version !== GLYPH_RELEASE.version;
        const release = { version: GLYPH_RELEASE.version, bytes: formatMappingFontBytes(GLYPH_RELEASE.bytes, 2) };
        bindInterfaceText(
            info,
            installed ? "settings.font.libraryInstalled" : "settings.font.libraryAvailable",
            installed ? { version: installed.version, bytes: formatMappingFontBytes(installed.bytes, 2) } : release
        );
        available.hidden = !(installed && canDownload);
        if (!available.hidden) {
            bindInterfaceText(available, "settings.font.libraryCanInstall", release);
        }

        const buttons = [];
        if (canDownload) {
            const label = installFailed
                ? "settings.font.retry"
                : installed
                  ? "settings.font.downloadVersion"
                  : "settings.font.download";
            buttons.push(button(label, () => void changeLibrary("install")));
        }
        if (installed) {
            buttons.push(
                button("settings.font.remove", () =>
                    renderNotice("settings.font.removePrompt", [
                        button("common.cancel", () => showActions()),
                        button("settings.font.removeConfirm", () => void changeLibrary("remove"))
                    ])
                )
            );
        }
        renderNotice(status, buttons);
    }

    // 设置中的操作保留原版本信息，只有存储操作成功后才更新
    async function changeLibrary(operation: "install" | "remove"): Promise<void> {
        const removing = operation === "remove";
        renderNotice(removing ? "settings.font.removing" : "settings.font.downloading", []);
        try {
            if (removing) {
                await removeGlyphLibrary();
                installed = null;
            } else {
                await installGlyphLibrary();
                installed = await getInstalledGlyphLibrary();
            }
            installFailed = false;
            showActions(removing ? "settings.font.removed" : undefined);
        } catch (error) {
            console.error("字库操作失败", error);
            installFailed = !removing;
            showActions(removing ? "settings.font.removeFailed" : "settings.font.downloadFailed");
        }
    }

    async function readInstalledLibrary(): Promise<void> {
        renderNotice("settings.font.loading", []);
        try {
            installed = await getInstalledGlyphLibrary();
            showActions();
        } catch (error) {
            console.error("字库状态读取失败", error);
            renderNotice("settings.font.readFailed", [
                button("settings.font.retry", () => void readInstalledLibrary())
            ]);
        }
    }

    void readInstalledLibrary();
    return el("section", { className: "esj-font-library" }, [
        bindInterfaceText(el("h2"), "settings.font.library"),
        info,
        available,
        actions,
        notice
    ]);
}

/**
 * 在设置主窗上打开字体默认方式与字库管理子窗
 */
export function showFontSettings(
    owner: HTMLElement,
    initialMode: MappingExportMode,
    onModeChange: (mode: MappingExportMode) => void
): void {
    let mode = initialMode;
    const modeStatus = el("p", { className: "esj-font-notice", role: "status" });
    const options = el("fieldset", { className: "esj-font-modes" }, [
        bindInterfaceText(el("legend"), "settings.font.defaultMode")
    ]);
    const radios = (["embed", "restore"] as const).map((value) => {
        const input = el("input", {
            name: "esj-mapping-export-mode",
            type: "radio",
            value,
            checked: value === mode,
            ...(value === mode ? { autofocus: "" } : {})
        });
        input.addEventListener("change", () => {
            if (!input.checked) {
                return;
            }
            try {
                setMappingExportMode(value);
            } catch (error) {
                console.error("设置保存失败", error);
                radios.find((radio) => radio.value === mode)!.checked = true;
                bindInterfaceText(modeStatus, "settings.storageFailed");
                return;
            }
            mode = value;
            onModeChange(value);
            delete modeStatus.dataset.esjI18nText;
            modeStatus.textContent = "";
        });
        options.append(el("label", {}, [input, bindInterfaceText(el("span"), `mapping.mode.${value}`)]));
        return input;
    });

    // 原生对话框处理 Esc 和焦点返回，主窗仍在原处保持滚动状态
    const header = createCommonHeader(t("settings.font.title"), () => dialog.close());
    const heading = bindInterfaceText(el("h1", { id: "esj-font-settings-title" }), "settings.font.title");
    header.firstElementChild?.replaceWith(heading);
    const dialog = el(
        "dialog",
        {
            id: "esj-font-settings",
            className: "esj-settings-window",
            "aria-labelledby": heading.id
        },
        [
            header,
            el("div", { className: "esj-font-body" }, [
                options,
                bindInterfaceText(el("p", { className: "esj-settings-description" }), "settings.font.note"),
                modeStatus,
                createGlyphLibrarySection()
            ]),
            el("form", { method: "dialog", className: "esj-font-footer" }, [
                bindInterfaceText(el("button", { className: "esj-font-button", type: "submit" }), "settings.font.back")
            ])
        ]
    );
    dialog.addEventListener("close", () => removeElement(dialog), { once: true });
    owner.append(dialog);
    dialog.showModal();
}
