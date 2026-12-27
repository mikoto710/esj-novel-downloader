// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as locks from "../../src/storage/book-lock";
import * as glyphLibrary from "../../src/storage/glyph-library";
import * as files from "../../src/browser/files";
import { state } from "../../src/app/page-session";
import type { LocaleKey } from "../../src/locale/catalog";
import { createSettingsPanel } from "../../src/ui/dialogs/settings";
import { fullCleanup } from "../../src/ui/dom";
import { t } from "../../src/ui/locale";
import { getMappingExportMode } from "../../src/storage/settings";
import { createCachedData, createDeferred } from "../support";
import { getUserscriptApiMocks } from "../support/gm";

function openFontSettings(): HTMLDialogElement {
    createSettingsPanel();
    document.querySelector<HTMLButtonElement>("#esj-font-settings-button")!.click();
    return document.querySelector<HTMLDialogElement>("#esj-font-settings")!;
}

function fontButton(key: LocaleKey) {
    const buttons = document.querySelectorAll<HTMLButtonElement>("#esj-font-settings button");
    return Array.from(buttons).find((item) => item.textContent === t(key));
}

function expectCurrentLibraryInstalled() {
    expect(fontButton("settings.font.remove")?.disabled).toBe(false);
    expect(fontButton("glyphLibrary.import")?.disabled).toBe(false);
    expect(fontButton("settings.font.download")).toBeUndefined();
    expect(fontButton("glyphLibrary.retryDownload")).toBeUndefined();
}

it("restores the saved default when reopening font settings", () => {
    vi.spyOn(glyphLibrary, "getInstalledGlyphLibrary").mockResolvedValue(null);
    try {
        expect(getMappingExportMode()).toBe("embed");
        const dialog = openFontSettings();
        expect(dialog.open).toBe(true);
        dialog.querySelector<HTMLInputElement>('input[value="restore"]')!.click();
        expect(getMappingExportMode()).toBe("restore");

        dialog.close();
        expect(document.querySelector("#esj-font-settings")).toBeNull();
        fullCleanup();
        expect(openFontSettings().querySelector<HTMLInputElement>('input[value="restore"]')?.checked).toBe(true);
    } finally {
        fullCleanup();
    }
});

it("reports download progress in font settings and only switches versions after saving a retry", async () => {
    vi.spyOn(glyphLibrary, "getInstalledGlyphLibrary").mockResolvedValue({ version: "1.5.4", bytes: 1024 });
    const saved = createDeferred<void>();
    const download = vi
        .spyOn(glyphLibrary, "installGlyphLibrary")
        .mockRejectedValueOnce(new Error("Timeout"))
        .mockReturnValueOnce(saved.promise);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
        const section = openFontSettings().querySelector("section")!;
        await vi.waitFor(() => expect(fontButton("settings.font.download")).toBeDefined());
        fontButton("settings.font.download")!.click();
        await vi.waitFor(() => expect(fontButton("glyphLibrary.retryDownload")).toBeDefined());
        fontButton("glyphLibrary.retryDownload")!.click();
        const report = download.mock.lastCall![1]!;
        const progress = () => section.querySelector("progress")?.position;
        const notice = () => section.querySelector('[role="status"]')?.textContent;
        report({ loaded: 512, total: null });
        expect(progress()).toBe(-1);
        expect(notice()).toContain("512");
        expect(notice()).not.toMatch(/[%％]/);
        report({ loaded: 1024, total: 2048 });
        expect(progress()).toBe(0.5);
        expect(notice()).toMatch(/\b50\s*[%％]/);
        report({ loaded: 2048, total: 2048 });
        report("verifying");
        expect(progress()).toBe(-1);
        expect(section.textContent).toContain("1.5.4");
        expect(section.querySelector("button:enabled")).toBeNull();

        saved.resolve();
        await vi.waitFor(() => expect(progress()).toBeUndefined());
        expect(section.textContent).not.toContain("1.5.4");
        expectCurrentLibraryInstalled();
    } finally {
        fullCleanup();
    }
});

it("keeps the installed glyph library through download failure and picker cancellation until a file is imported", async () => {
    const { url } = glyphLibrary.GLYPH_RELEASE;
    vi.spyOn(glyphLibrary, "getInstalledGlyphLibrary").mockResolvedValue({ version: "1.5.4", bytes: 1024 });
    const download = vi.spyOn(glyphLibrary, "installGlyphLibrary").mockRejectedValue(new Error("offline"));
    const importFile = vi.spyOn(glyphLibrary, "importGlyphLibrary").mockResolvedValue(undefined);
    const copy = vi.spyOn(files, "copyText").mockRejectedValue(new Error("clipboard unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
        const dialog = openFontSettings();
        const picker = () => dialog.querySelector<HTMLInputElement>('input[type="file"][accept=".zip"]')!;

        await vi.waitFor(() => expect(fontButton("settings.font.download")).toBeDefined());
        fontButton("settings.font.download")!.click();
        await vi.waitFor(() => expect(fontButton("glyphLibrary.retryDownload")).toBeDefined());
        expect(dialog.textContent).toContain("1.5.4");
        fontButton("glyphLibrary.copyDownloadUrl")!.click();
        const fallback = () => dialog.querySelector<HTMLInputElement>("input[readonly]:not([hidden])");
        await vi.waitFor(() => expect(fallback()?.value).toBe(url));
        expect(copy).toHaveBeenCalledWith(url);

        fontButton("glyphLibrary.import")!.click();
        picker().dispatchEvent(new Event("cancel"));
        expect(importFile).not.toHaveBeenCalled();
        expect(dialog.textContent).toContain("1.5.4");

        fontButton("glyphLibrary.import")!.click();
        const file = new File(["local archive"], "glyph.zip", { type: "application/zip" });
        Object.defineProperty(picker(), "files", { value: [file] });
        picker().dispatchEvent(new Event("change"));
        await vi.waitFor(() => expect(dialog.textContent).not.toContain("1.5.4"));
        expectCurrentLibraryInstalled();
        expect(importFile).toHaveBeenCalledWith(file, expect.any(AbortSignal));
        expect(download).toHaveBeenCalledOnce();
    } finally {
        fullCleanup();
    }
});

describe("settings storage failures", () => {
    beforeEach(() => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(locks, "listActiveBookDownloadLocks").mockResolvedValue([]);
        state.cachedData = createCachedData({ epubBlob: new Blob(["previous export"]) });
    });

    afterEach(() => {
        fullCleanup();
        state.cachedData = null;
    });

    it.each([
        { id: "esj-interface-language", key: "interface_locale_preference", previous: "auto", next: "zh-TW" },
        { id: "esj-settings-chapter-request-mode", key: "chapter_request_mode", previous: "gm", next: true },
        { id: "esj-settings-concurrency", key: "concurrency", previous: 5, next: 3 },
        { id: "esj-settings-images", key: "enable_image_download", previous: false, next: true },
        { id: "esj-settings-epub-tag-page", key: "enable_epub_tag_page", previous: false, next: true }
    ])("restores $id when its preference cannot be saved", async ({ id, key, previous, next }) => {
        const gm = getUserscriptApiMocks();
        gm.values.set(key, previous);
        createSettingsPanel();
        const previousExport = state.cachedData?.epubBlob;
        gm.setValue.mockImplementation((storedKey: string, value: unknown) => {
            if (storedKey === key) throw new Error("GM write unavailable");
            gm.values.set(storedKey, value);
        });
        const control = document.getElementById(id) as HTMLInputElement | HTMLSelectElement;
        const previousChecked = control instanceof HTMLInputElement && control.checked;
        if (typeof next === "boolean" && control instanceof HTMLInputElement) control.checked = next;
        else control.value = String(next);
        control.dispatchEvent(new Event(id === "esj-settings-concurrency" ? "input" : "change", { bubbles: true }));

        await vi.waitFor(() => {
            if (typeof next === "boolean" && control instanceof HTMLInputElement) {
                expect(control.checked).toBe(previousChecked);
            } else {
                expect(control.value).toBe(String(previous));
            }
            expect(control.disabled).toBe(false);
            expect(document.querySelector("#esj-message-popup")).not.toBeNull();
        });
        expect(gm.values.get(key)).toBe(previous);
        expect(state.cachedData?.epubBlob).toBe(previousExport);
    });

    it.each(["preference-read", "lock-read"] as const)(
        "restores the image preference after %s failure before saving",
        async (stage) => {
            const gm = getUserscriptApiMocks();
            gm.values.set("enable_image_download", true);
            createSettingsPanel();
            if (stage === "preference-read") {
                gm.getValue.mockImplementation((key: string, fallback?: unknown) => {
                    if (key === "enable_image_download") throw new Error("GM read unavailable");
                    return gm.values.has(key) ? gm.values.get(key) : fallback;
                });
            } else {
                vi.mocked(locks.listActiveBookDownloadLocks).mockRejectedValue(new Error("lock read unavailable"));
            }
            const input = document.querySelector<HTMLInputElement>("#esj-settings-images")!;
            input.checked = false;
            input.dispatchEvent(new Event("change", { bubbles: true }));

            await vi.waitFor(() => {
                expect(input.checked).toBe(true);
                expect(input.disabled).toBe(false);
            });
            expect(gm.values.get("enable_image_download")).toBe(true);
        }
    );
});
