// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { createChapterSelection } from "../../src/download/plan";
import { createDownloadHarness } from "../support/download-harness";
import type { Chapter } from "../../src/content/model";
import { createChapter, createDownloadTask } from "../support";
import { createMappedContent } from "../support/mapped-font-fixture";

describe("mapped font cache normalization", () => {
    it("normalizes selected cache hits in directory order and refetches only the invalid chapter", async () => {
        const indexes = [0, 2, 4, 6];
        const tasks = indexes.map((index) => createDownloadTask(index));
        const chapters = new Map<number, Chapter>([
            [6, createChapter(6, { content: "unchanged body" })],
            [4, createChapter(4, { content: createMappedContent({ family: "2" }) })],
            [2, createChapter(2, { content: createMappedContent({ sectionFamily: "9" }) })],
            [1, createChapter(1, { content: createMappedContent({ family: "3" }) })],
            [0, createChapter(0, { content: createMappedContent() })]
        ]);
        const harness = createDownloadHarness(chapters);
        const { ui, dependencies } = harness;
        dependencies.concurrency = 5;
        const writes = vi.spyOn(dependencies.cache, "putBatch");

        await harness.run({
            bookId: "100",
            taskId: "task-100",
            bookName: "Test book",
            introTxt: "Intro\n",
            description: "Description",
            tags: [],
            sourcePageType: "detail",
            imageEnabled: false,
            tasks,
            selection: createChapterSelection(indexes, 7)
        });

        expect(ui.confirmMappingFontDownload).toHaveBeenCalledOnce();
        expect(ui.confirmMappingFontDownload).toHaveBeenCalledWith(
            expect.objectContaining({ task: tasks[0], chapterCount: 2, fontBytes: 128, inFlightLimit: 0 }),
            expect.any(AbortSignal)
        );
        expect(ui.updateMappingFontWarning).toHaveBeenCalledWith({ chapterCount: 2, fontBytes: 128 });
        expect(harness.events.ofType("chapter-restored")).toMatchObject([
            { task: tasks[0] },
            { task: tasks[2] },
            { task: tasks[3] }
        ]);
        expect(harness.fetcher.calls).toEqual([tasks[1]]);
        const written = writes.mock.calls.flatMap(([, , entries]) => [...entries]);
        expect(written.map(([index]) => index).sort((a, b) => a - b)).toEqual([0, 2, 4]);
        expect(new Map(written).get(0)).toMatchObject({
            content: expect.not.stringContaining("data:text/css"),
            mappingFont: { family: "1", blob: expect.objectContaining({ size: 64 }) }
        });
        expect(harness.exportData?.chapters).toMatchObject([
            { mappingFont: { family: "1" } },
            createChapter(2),
            { mappingFont: { family: "2" } },
            { content: "unchanged body" }
        ]);
    });
});
