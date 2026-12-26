// @vitest-environment jsdom

import { expect, it } from "vitest";
import { prepareProofreadTxt } from "../../src/app/proofread-txt";
import { createChapterSelection, summarizeChapterSelection } from "../../src/download/plan";
import type { RecoveredChapter } from "../../src/export/text-recovery";
import { createCachedData, createChapter } from "../support";

it("writes skipped titles first, appends requested corrections and records the exported directory positions", () => {
    const entries: RecoveredChapter[] = [
        { chapter: createChapter(0), status: "ordinary", doubts: [] },
        { chapter: createChapter(2, { title: "未还原", txtSegment: "乱码" }), status: "unsupported", doubts: [] },
        {
            chapter: createChapter(5, { title: "末章", txtSegment: "末章\n甲□乙\n" }),
            status: "restored",
            doubts: [{ position: 2, context: "甲□乙" }]
        }
    ];
    const snapshot = createCachedData({ introTxt: "简介\n" });
    snapshot.exportContext.selection = summarizeChapterSelection(createChapterSelection([0, 2, 5], 7));
    const result = prepareProofreadTxt(snapshot, entries, true);
    expect(result.text).toMatch(/^.+\n未还原\n\n简介/);
    expect(result.text).not.toContain("乱码");
    const withoutAppendix = prepareProofreadTxt(snapshot, entries, false).text;
    expect(withoutAppendix.endsWith(entries[2].chapter.txtSegment)).toBe(true);
    expect(result.text.startsWith(withoutAppendix)).toBe(true);
    expect(result.text.slice(withoutAppendix.length)).toMatch(/^\n.+\n末章\n.*\b2\b.*甲□乙\n$/);
    expect(result.selection.ranges).toEqual([
        { startChapter: 1, endChapter: 1 },
        { startChapter: 6, endChapter: 6 }
    ]);
});
