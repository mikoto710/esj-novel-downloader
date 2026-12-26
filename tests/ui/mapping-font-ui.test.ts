// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { setInterfaceLocalePreference } from "../../src/storage/settings";
import { confirmRecoveredExport } from "../../src/ui/dialogs/recovery-export";
import { publishInterfaceLocaleChange, t } from "../../src/ui/locale";
import { confirmIncompleteChapters, confirmMappingFontDownload, showFormatChoice } from "../../src/ui/popups";
import { createCachedData, createChapter, createDownloadTask } from "../support";

describe("mapping font confirmation cancellation", () => {
    it("closes as rejection when the task signal aborts", async () => {
        const controller = new AbortController();
        const confirmation = confirmMappingFontDownload(
            { task: createDownloadTask(), chapterCount: 1, fontBytes: 64, inFlightLimit: 1 },
            controller.signal
        );

        controller.abort();

        await expect(confirmation).resolves.toBe(false);
        expect(document.querySelector("#esj-mapping-confirm")).toBeNull();
    });
});

describe("incomplete chapter decision cancellation", () => {
    it("keeps retry focused through a locale change and cancels on Escape", async () => {
        setInterfaceLocalePreference("zh-CN");
        const decision = confirmIncompleteChapters({ missingTasks: [createDownloadTask()], totalChapters: 1 });
        const popup = document.querySelector("#esj-incomplete-chapters")!;
        const retry = popup.querySelector("#esj-incomplete-retry");

        setInterfaceLocalePreference("zh-TW");
        publishInterfaceLocaleChange();
        expect(document.activeElement).toBe(retry);
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await expect(decision).resolves.toBe("cancel");
    });

    it("cancels the decision if its dialog is removed externally", async () => {
        const decision = confirmIncompleteChapters({ missingTasks: [createDownloadTask()], totalChapters: 1 });

        document.querySelector("#esj-incomplete-chapters")!.remove();

        await expect(decision).resolves.toBe("cancel");
    });

    it("closes as cancellation when the download signal aborts", async () => {
        const controller = new AbortController();
        const decision = confirmIncompleteChapters(
            { missingTasks: [createDownloadTask()], totalChapters: 1 },
            controller.signal
        );

        controller.abort();

        await expect(decision).resolves.toBe("cancel");
        expect(document.querySelector("#esj-incomplete-chapters")).toBeNull();
    });
});

describe("mapping font export choices", () => {
    it("hides font options and warnings for ordinary chapters", () => {
        showFormatChoice(createCachedData());
        const dialog = document.querySelector("#esj-format")!;
        expect(dialog.querySelector("#esj-export-font-mode, #esj-format-mapping-warning")).toBeNull();
        dialog.querySelector<HTMLButtonElement>(".esj-common-header button")!.click();
    });

    it("identifies the unsupported chapter and lets the user decline the mixed EPUB", async () => {
        const unsupported = createChapter(1);
        const decision = confirmRecoveredExport("epub", [
            { chapter: createChapter(), status: "restored", doubts: [] },
            { chapter: unsupported, status: "unsupported", doubts: [] }
        ]);
        const dialog = document.querySelector("#esj-recovery-prompt")!;
        expect(dialog.querySelectorAll("li")).toHaveLength(1);
        expect(dialog.querySelector("li")?.textContent).toContain(unsupported.title);
        dialog.querySelector<HTMLButtonElement>("[data-return]")!.click();
        await expect(decision).resolves.toBeNull();
    });
});

describe("partial TXT consent", () => {
    it("lists every skipped chapter in order and only approves the remaining TXT after confirmation", async () => {
        const decision = confirmRecoveredExport("txt", [
            { chapter: createChapter(), status: "ordinary", doubts: [] },
            ...["错章甲", "错章乙"].map((title) => ({
                chapter: createChapter(0, { title }),
                status: "unsupported" as const,
                doubts: []
            }))
        ]);
        const dialog = () => document.querySelector<HTMLDialogElement>("#esj-recovery-prompt")!;
        const choice = (key: "recovery.partial" | "recovery.exportChapters") =>
            Array.from(dialog().querySelectorAll("button")).find(
                (button) => button.textContent === t(key, { count: 1 })
            );
        choice("recovery.partial")!.click();
        await vi.waitFor(() => expect(choice("recovery.exportChapters")).toBeDefined());
        expect(Array.from(dialog().querySelectorAll("li"), (li) => li.textContent)).toEqual(["错章甲", "错章乙"]);
        dialog().querySelector<HTMLButtonElement>("[data-return]")!.click();
        await vi.waitFor(() => expect(choice("recovery.partial")).toBeDefined());
        choice("recovery.partial")!.click();
        await vi.waitFor(() => expect(choice("recovery.exportChapters")).toBeDefined());
        choice("recovery.exportChapters")!.click();
        await expect(decision).resolves.toEqual({ action: "partial", appendix: false });
    });
});
