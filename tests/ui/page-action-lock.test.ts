// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { state } from "../../src/app/page-session";
import { createDownloadButton, createSettingButton } from "../../src/ui/components";
import { createDownloadPopup, createSettingsPanel } from "../../src/ui/popups";
import { acquirePageActionGroupLock } from "../../src/ui/page-action-lock";
import { fullCleanup } from "../../src/ui/dom";
import { createDownloadSelectionPopup } from "../../src/ui/dialogs/download-selection";
import { createDeferred, createDownloadTask } from "../support";
import { getUserscriptApiMocks } from "../support/gm";

function createPageActions(download: () => Promise<void> = async () => undefined) {
    const downloadButton = createDownloadButton("download", undefined, download) as HTMLButtonElement;
    const settingsButton = createSettingButton() as HTMLButtonElement;
    document.body.append(downloadButton, settingsButton);

    function expectPageActionsDisabled(disabled: boolean) {
        expect(downloadButton.disabled).toBe(disabled);
        expect(settingsButton.disabled).toBe(disabled);
    }

    return { downloadButton, expectPageActionsDisabled };
}

describe("page action popup locks", () => {
    beforeEach(() => {
        fullCleanup();
        document.body.replaceChildren();
        state.cachedData = null;
    });

    afterEach(() => {
        fullCleanup();
        document.body.replaceChildren();
    });

    it("keeps an outer task lock when full cleanup removes a settings popup", () => {
        const { expectPageActionsDisabled } = createPageActions();
        const releaseTask = acquirePageActionGroupLock();
        createSettingsPanel();
        expectPageActionsDisabled(true);

        fullCleanup();
        expect(document.querySelector("#esj-settings")).toBeNull();
        expectPageActionsDisabled(true);

        releaseTask();
        expectPageActionsDisabled(false);
    });

    it("holds the page lock between selection and progress and releases it after cleanup", async () => {
        const ready = createDeferred<void>();
        const { downloadButton, expectPageActionsDisabled } = createPageActions(async () => {
            const decision = await createDownloadSelectionPopup({
                tasks: [createDownloadTask(0)],
                cachedIndexes: new Set(),
                cacheCount: 0,
                cacheWillBeInvalidated: false,
                imageEnabled: false,
                hasExistingExport: false
            }).decision;
            if (decision.action === "download") {
                await ready.promise;
                createDownloadPopup();
            }
        });
        downloadButton.click();
        expectPageActionsDisabled(true);

        document.querySelector<HTMLButtonElement>("#esj-range-download")?.click();
        await vi.waitFor(() => expect(document.querySelector("#esj-range-selection")).toBeNull());
        expectPageActionsDisabled(true);

        ready.resolve();
        await vi.waitFor(() => expect(document.querySelector("#esj-popup")).not.toBeNull());
        expectPageActionsDisabled(true);

        fullCleanup();
        expectPageActionsDisabled(false);
    });

    it("minimizes on Escape without cancelling the download or unlocking the page", () => {
        const { expectPageActionsDisabled } = createPageActions();
        const cancel = vi.fn();
        const popup = createDownloadPopup("all", cancel);
        const title = document.getElementById(popup.getAttribute("aria-labelledby")!);
        expect(title?.textContent?.trim()).toBeTruthy();
        expect(popup.contains(document.activeElement)).toBe(true);
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

        const tray = document.querySelector<HTMLButtonElement>("#esj-min-tray");
        expect(document.activeElement).toBe(tray);
        expectPageActionsDisabled(true);
        tray!.click();
        expect(document.querySelector("#esj-min-tray")).toBeNull();
        expect(popup.contains(document.activeElement)).toBe(true);
        expect(cancel).not.toHaveBeenCalled();
    });

    it("releases a popup lock when external code removes its element directly", async () => {
        const { expectPageActionsDisabled } = createPageActions();
        createSettingsPanel();
        expectPageActionsDisabled(true);

        document.querySelector("#esj-settings")?.remove();

        await vi.waitFor(() => expectPageActionsDisabled(false));
    });

    it("does not strand page actions when the interface preference cannot be read", async () => {
        const scrape = vi.fn(async () => undefined);
        const { downloadButton, expectPageActionsDisabled } = createPageActions(scrape);
        const gm = getUserscriptApiMocks();
        gm.getValue.mockImplementation((key: string, fallback?: unknown) => {
            if (key === "interface_locale_preference") throw new Error("GM read unavailable");
            return gm.values.has(key) ? gm.values.get(key) : fallback;
        });

        downloadButton.click();

        await vi.waitFor(() => {
            expect(scrape).toHaveBeenCalledOnce();
            expectPageActionsDisabled(false);
        });
    });
});
