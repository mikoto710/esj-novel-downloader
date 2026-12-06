// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { confirmIncompleteChapters, confirmMappingFontDownload } from "../../src/ui/popups";
import { createDownloadTask } from "../support";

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

describe("partial TXT consent", () => {
    it("lists every skipped chapter in order and only approves the remaining TXT after confirmation", async () => {
        const { confirmRecoveredExport } = await import("../../src/ui/dialogs/recovery-export");
        const { createChapter } = await import("../support");
        const { setInterfaceLocalePreference } = await import("../../src/storage/settings");
        setInterfaceLocalePreference("zh-CN");
        const decision = confirmRecoveredExport("txt", [
            { chapter: createChapter(), status: "ordinary", doubts: [] },
            ...["错章甲", "错章乙"].map((title) => ({
                chapter: createChapter(0, { title }),
                status: "unsupported" as const,
                doubts: []
            }))
        ]);
        const dialog = () => document.querySelector<HTMLDialogElement>("#esj-recovery-prompt")!;
        const choosePartial = () =>
            Array.from(dialog().querySelectorAll("button"))
                .find((button) => button.textContent?.includes("仅导出"))!
                .click();
        expect(dialog().textContent).toContain("导出完整 EPUB");
        choosePartial();
        await vi.waitFor(() => expect(dialog().textContent).toContain("将导出 1 章"));
        expect(Array.from(dialog().querySelectorAll("li"), (li) => li.textContent)).toEqual(["错章甲", "错章乙"]);
        dialog().querySelector<HTMLButtonElement>("[data-return]")!.click();
        await vi.waitFor(() => expect(dialog().textContent).toContain("完整 EPUB"));
        choosePartial();
        await vi.waitFor(() => expect(dialog().textContent).toContain("将导出 1 章"));
        Array.from(dialog().querySelectorAll("button"))
            .find((b) => b.textContent === "确认导出 1 章 TXT")!
            .click();
        await expect(decision).resolves.toEqual({ action: "partial", appendix: false });
    });
});
