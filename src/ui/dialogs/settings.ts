import { state } from "../../app/page-session";
import { invalidateCachedEpub } from "../../app/export";
import {
    getChapterRequestMode,
    getConcurrency,
    setChapterRequestMode,
    setConcurrency,
    setImageDownloadSetting,
    getImageDownloadSetting,
    getEpubTagPageSetting,
    setEpubTagPageSetting,
    getInterfaceLocalePreference,
    setInterfaceLocalePreference,
    getMappingExportMode
} from "../../storage/settings";
import { isInterfaceLocalePreference, type InterfaceLocalePreference, type LocaleKey } from "../../locale/catalog";
import { listActiveBookDownloadLocks } from "../../storage/book-lock";
import { fullCleanup, enableDrag, el, removeElement } from "../dom";
import { log } from "../../ui/log-view";
import { bindInterfaceAttribute, bindInterfaceText, publishInterfaceLocaleChange, t } from "../locale";
import { acquirePageActionGroupLockForPopup } from "../page-action-lock";
import { createCommonHeader, createConfirmationPopup, showDecisionDialog } from "./common";
import { createCacheManagerPopup } from "./cache-manager";
import { createDownloadHistoryPopup } from "./download-history";
import { createDiagnosticPopup } from "./diagnostics";
import { showFontSettings } from "./font-settings";
import { showMessagePopup } from "./message";

const SETTINGS_ROW_CLASS = "esj-settings-row";

function reportSettingsStorageFailure(error: unknown): void {
    console.error("设置读写失败", error);
    showMessagePopup({ tone: "error", message: t("settings.storageFailed") });
}

function saveSettingsChange(save: () => void, restore: () => void): boolean {
    try {
        save();
        return true;
    } catch (error) {
        restore();
        reportSettingsStorageFailure(error);
        return false;
    }
}

function confirmImageSettingChange(activeTaskCount: number, owner: Element): Promise<boolean> {
    const options = { dismissed: false, owner, focus: "#esj-image-setting-task-confirm-cancel" };
    return showDecisionDialog(options, (finish) =>
        createConfirmationPopup(finish, {
            id: "esj-image-setting-task-confirm",
            title: t("confirm.imageSettings.title"),
            body: [t("confirm.imageSettings.message", { count: activeTaskCount })],
            cancel: { id: "esj-image-setting-task-confirm-cancel", text: t("common.cancel") },
            confirm: { id: "esj-image-setting-task-confirm-continue", text: t("confirm.imageSettings.continue") }
        })
    );
}

function createInterfaceLanguageRow(initialPreference: InterfaceLocalePreference): HTMLElement {
    let interfaceLocalePreference = initialPreference;

    // 语言选择立即保存并通知已打开的界面刷新
    function changeInterfaceLanguage(e: Event): void {
        const target = e.target as HTMLSelectElement;
        const value = target.value;
        if (isInterfaceLocalePreference(value)) {
            if (
                !saveSettingsChange(
                    () => setInterfaceLocalePreference(value),
                    () => {
                        target.value = interfaceLocalePreference;
                    }
                )
            ) {
                return;
            }
            interfaceLocalePreference = value;
            publishInterfaceLocaleChange();
        }
    }

    const interfaceLocaleSelect = bindInterfaceAttribute(
        el(
            "select",
            {
                id: "esj-interface-language",
                onchange: changeInterfaceLanguage
            },
            [
                bindInterfaceText(
                    el("option", { value: "auto", selected: interfaceLocalePreference === "auto" }),
                    "settings.interfaceLanguage.auto"
                ),
                bindInterfaceText(
                    el("option", { value: "zh-CN", selected: interfaceLocalePreference === "zh-CN" }),
                    "settings.interfaceLanguage.simplified"
                ),
                bindInterfaceText(
                    el("option", { value: "zh-TW", selected: interfaceLocalePreference === "zh-TW" }),
                    "settings.interfaceLanguage.traditional"
                )
            ]
        ),
        "aria-label",
        "settings.interfaceLanguage"
    );

    return el("div", { className: SETTINGS_ROW_CLASS }, [
        bindInterfaceText(el("label", { for: "esj-interface-language" }), "settings.interfaceLanguage"),
        interfaceLocaleSelect
    ]);
}

function createChapterCompatibilityRow(): HTMLElement {
    let enabled = getChapterRequestMode() === "fetch";
    const id = "esj-settings-chapter-request-mode";
    const checkbox = el("input", { id, type: "checkbox", role: "switch", checked: enabled });
    checkbox.onchange = () => {
        const checked = checkbox.checked;
        if (
            saveSettingsChange(
                () => setChapterRequestMode(checked ? "fetch" : "gm"),
                () => {
                    checkbox.checked = enabled;
                }
            )
        ) {
            enabled = checked;
            log(t("settings.log.chapterRequestMode", { mode: checked ? "fetch" : "GM" }));
        }
    };

    return el("div", { className: SETTINGS_ROW_CLASS }, [
        bindInterfaceText(el("label", { for: id }), "settings.chapterRequestMode"),
        el("label", { className: "esj-switch" }, [checkbox, el("span", { className: "esj-slider" })])
    ]);
}

function createConcurrencyRow(initialConcurrency: number): HTMLElement {
    let currentConcurrency = initialConcurrency;

    function changeConcurrency(e: Event): void {
        const target = e.target as HTMLInputElement;
        if (target.value === "") {
            return;
        }
        let val = parseInt(target.value, 10);
        if (isNaN(val)) {
            return;
        }

        if (val > 10) {
            val = 10;
            target.value = "10";
        } else if (val < 1) {
            val = 1;
            target.value = "1";
        }

        if (
            !saveSettingsChange(
                () => setConcurrency(val),
                () => {
                    target.value = currentConcurrency.toString();
                }
            )
        ) {
            return;
        }
        currentConcurrency = val;
        log(t("settings.log.concurrency", { count: val }));
    }

    function restoreEmptyConcurrency(e: Event): void {
        const target = e.target as HTMLInputElement;
        const val = parseInt(target.value, 10);
        if (isNaN(val) || target.value === "") {
            target.value = currentConcurrency.toString();
            if (
                !saveSettingsChange(
                    () => setConcurrency(currentConcurrency),
                    () => undefined
                )
            ) {
                return;
            }
            log(t("settings.log.concurrency", { count: currentConcurrency }));
        }
    }

    const inputConcurrency = el("input", {
        id: "esj-settings-concurrency",
        type: "number",
        min: 1,
        max: 10,
        value: currentConcurrency,
        oninput: changeConcurrency,
        onblur: restoreEmptyConcurrency
    });

    return el("div", { className: SETTINGS_ROW_CLASS }, [
        bindInterfaceText(el("label", { for: inputConcurrency.id }), "settings.concurrency", { max: 10 }),
        inputConcurrency
    ]);
}

function createImageDownloadRow(initiallyEnabled: boolean): HTMLElement {
    let isImageEnabled = initiallyEnabled;

    // 读当前设置 → 核对活动任务并确认 → 保存；失败恢复面板最后确认值，finally 解锁控件
    async function changeImageDownloadSetting(e: Event): Promise<void> {
        const input = e.target as HTMLInputElement;
        const checked = (e.target as HTMLInputElement).checked;

        // 读取也可能失败，先保留本面板最后确认的值作为回退
        let previous = isImageEnabled;

        // 等跨页任务确认后再保存设置；取消时恢复原开关
        input.disabled = true;
        try {
            previous = getImageDownloadSetting();
            isImageEnabled = previous;
            const activeTasks = await listActiveBookDownloadLocks();
            const panel = input.closest("#esj-settings");
            if (
                !panel?.isConnected ||
                (activeTasks.length > 0 && !(await confirmImageSettingChange(activeTasks.length, panel)))
            ) {
                input.checked = previous;
                return;
            }
            setImageDownloadSetting(checked);
            isImageEnabled = checked;
        } catch (error) {
            input.checked = previous;
            reportSettingsStorageFailure(error);
            return;
        } finally {
            input.disabled = false;
        }

        // 已有章节由后续任务按 imageEnabled 逐书判断，不在设置变更时全局清理
        log(
            t("settings.log.image", {
                state: t(checked ? "diagnostics.summary.enabled" : "diagnostics.summary.disabled")
            })
        );
    }

    const checkboxInput = el("input", {
        id: "esj-settings-images",
        type: "checkbox",
        role: "switch",
        "aria-describedby": "esj-settings-image-description",
        checked: isImageEnabled,
        onchange: changeImageDownloadSetting
    });

    const switchToggleImage = el("label", { className: "esj-switch" }, [
        checkboxInput,
        el("span", { className: "esj-slider" })
    ]);

    return el("div", { className: SETTINGS_ROW_CLASS }, [
        el("div", {}, [
            bindInterfaceText(el("label", { for: checkboxInput.id }), "settings.imageDownload"),
            bindInterfaceText(
                el("div", { id: "esj-settings-image-description", className: "esj-settings-description" }),
                "settings.imageDownloadDescription"
            )
        ]),
        switchToggleImage
    ]);
}

function createEpubTagPageRow(initiallyEnabled: boolean): HTMLElement {
    let isEpubTagPageEnabled = initiallyEnabled;

    function changeEpubTagPageSetting(e: Event): void {
        const target = e.target as HTMLInputElement;
        const checked = target.checked;
        if (
            !saveSettingsChange(
                () => setEpubTagPageSetting(checked),
                () => {
                    target.checked = isEpubTagPageEnabled;
                }
            )
        ) {
            return;
        }
        isEpubTagPageEnabled = checked;

        // 标签页改变后需重新生成 EPUB，已有正文结果继续复用
        invalidateCachedEpub(state.cachedData);

        log(
            t("settings.log.epubTag", {
                state: t(checked ? "diagnostics.summary.enabled" : "diagnostics.summary.disabled")
            })
        );
    }

    const checkboxEpubTagPage = el("input", {
        id: "esj-settings-epub-tag-page",
        type: "checkbox",
        role: "switch",
        "aria-describedby": "esj-settings-epub-description",
        checked: isEpubTagPageEnabled,
        onchange: changeEpubTagPageSetting
    });

    const switchToggleEpubTagPage = el("label", { className: "esj-switch" }, [
        checkboxEpubTagPage,
        el("span", { className: "esj-slider" })
    ]);

    return el("div", { className: SETTINGS_ROW_CLASS }, [
        el("div", {}, [
            bindInterfaceText(el("label", { for: checkboxEpubTagPage.id }), "settings.epubTagPage"),
            bindInterfaceText(
                el("div", { id: "esj-settings-epub-description", className: "esj-settings-description" }),
                "settings.epubTagPageDescription"
            )
        ]),
        switchToggleEpubTagPage
    ]);
}

/**
 * 创建设置面板弹窗
 */
export function createSettingsPanel(): void {
    const opener = document.activeElement?.closest<HTMLButtonElement>(".esj-settings-trigger");
    fullCleanup();

    const closeAction = () => {
        removeElement(popup);
        opener?.focus({ preventScroll: true });
    };

    const header = createCommonHeader(`⚙️ ${t("settings.title")}`, closeAction);
    const heading = header.querySelector("span")!;
    heading.id = "esj-settings-title";
    heading.replaceChildren("⚙️ ", bindInterfaceText(el("span"), "settings.title"));
    const installedVersion =
        typeof GM_info !== "undefined" && GM_info.script?.version?.trim()
            ? `v${GM_info.script.version.trim()}`
            : t("settings.versionUnknown");

    // 先读取设置初值，供设置行和初始化日志共同使用
    const interfaceLocalePreference = getInterfaceLocalePreference();
    const currentConcurrency = getConcurrency();
    const isImageEnabled = getImageDownloadSetting();
    const isEpubTagPageEnabled = getEpubTagPageSetting();

    // 每行独立管理控件、保存结果和失败恢复
    const rowInterfaceLanguage = createInterfaceLanguageRow(interfaceLocalePreference);
    const rowConcurrency = createConcurrencyRow(currentConcurrency);
    const rowImage = createImageDownloadRow(isImageEnabled);
    const rowEpubTagPage = createEpubTagPageRow(isEpubTagPageEnabled);

    log(
        t("settings.log.initialized", {
            concurrency: currentConcurrency,
            imageEnabled: isImageEnabled
        })
    );

    // 管理入口的说明随界面语言刷新，字体默认方式还会在子窗保存时立即更新
    let mappingMode = getMappingExportMode();
    const mappingDescription = settingsDescription(`settings.font.summary.${mappingMode}`);

    // 设置正文独立滚动，标题始终可见
    const body = el("div", { className: "esj-settings-body" }, [
        rowConcurrency,
        rowInterfaceLanguage,
        rowImage,
        rowEpubTagPage,
        createChapterCompatibilityRow(),

        // 字体设置在主窗内打开，其他管理入口接管当前窗口
        createManagementRow("settings.font", mappingDescription, "settings.font.button", {
            id: "esj-font-settings-button",
            "aria-haspopup": "dialog",
            onclick: () =>
                showFontSettings(popup, mappingMode, (value) => {
                    mappingMode = value;
                    bindInterfaceText(mappingDescription, `settings.font.summary.${value}`);
                })
        }),
        createManagementRow("settings.cache", settingsDescription("settings.cacheDescription"), "settings.cache", {
            className: "esj-cache-manager-trigger",
            onclick: () => {
                removeElement(popup);
                createCacheManagerPopup();
            }
        }),
        createManagementRow(
            "settings.history",
            settingsDescription("settings.historyDescription"),
            "settings.history",
            {
                onclick: () => {
                    removeElement(popup);
                    createDownloadHistoryPopup();
                }
            }
        ),
        createManagementRow(
            "settings.diagnostics",
            settingsDescription("settings.diagnosticsDescription"),
            "settings.diagnosticsButton",
            { onclick: createDiagnosticPopup }
        ),

        createRelatedLinks(installedVersion)
    ]);

    const popup = el(
        "div",
        {
            id: "esj-settings",
            className: "esj-settings-window",
            role: "dialog",
            "aria-labelledby": heading.id
        },
        [header, body]
    );

    document.body.appendChild(popup);
    acquirePageActionGroupLockForPopup(popup);
    enableDrag(popup, ".esj-common-header");
    popup.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !popup.querySelector("dialog[open]")) {
            closeAction();
        }
    });
    if (opener) {
        header.querySelector("button")?.focus();
    }
}

function settingsDescription(key: LocaleKey): HTMLElement {
    return bindInterfaceText(el("div", { className: "esj-settings-description" }), key);
}

function createManagementRow(
    title: LocaleKey,
    description: HTMLElement,
    buttonLabel: LocaleKey,
    attributes: Record<string, unknown>
): HTMLElement {
    const button = bindInterfaceText(el("button", { type: "button", ...attributes }), buttonLabel);
    button.classList.add("esj-settings-action-button");
    return el("div", { className: "esj-settings-row esj-settings-action" }, [
        el("div", {}, [bindInterfaceText(el("div"), title), description]),
        button
    ]);
}

function createRelatedLinks(installedVersion: string): HTMLElement {
    function link(href: string, className: string, label: LocaleKey): HTMLElement {
        return bindInterfaceText(el("a", { href, target: "_blank", rel: "noopener noreferrer", className }), label);
    }

    return el("div", { className: "esj-settings-links" }, [
        bindInterfaceText(el("div", { className: "esj-settings-links-title" }), "settings.relatedLinks"),
        el("div", { className: "esj-settings-site-links" }, [
            link("https://github.com/mikoto710/esj-novel-downloader", "esj-settings-github", "settings.github"),
            link(
                "https://greasyfork.org/zh-CN/scripts/562046-esjzone-%E5%85%A8%E6%9C%AC%E4%B8%8B%E8%BD%BD",
                "esj-settings-greasyfork",
                "settings.greasyFork"
            )
        ]),
        link("https://github.com/mikoto710/esj-novel-downloader/issues", "esj-settings-feedback", "settings.feedback"),
        el("div", { className: "esj-settings-description esj-settings-version" }, [
            `ESJ Novel Downloader · ${installedVersion}`
        ])
    ]);
}
