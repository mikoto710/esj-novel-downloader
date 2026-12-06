import { createChapterSelection, summarizeChapterSelection } from "../download/plan";
import type { ExportSnapshot } from "../export/snapshot";
import type { RecoveredChapter } from "../export/text-recovery";
import { assembleBookTxt } from "../export/txt";
import { translate } from "../locale/catalog";
import { getCurrentInterfaceLocale } from "../ui/locale";

/**
 * 按所选目录顺序生成一份校对稿，历史记录使用实际写入的章节范围
 */
export function prepareProofreadTxt(snapshot: ExportSnapshot, entries: readonly RecoveredChapter[], appendix: boolean) {
    const locale = getCurrentInterfaceLocale();
    const skipped = entries.filter((entry) => entry.status === "unsupported");
    const included = entries.filter((entry) => entry.status !== "unsupported");
    let selection = snapshot.exportContext.selection;
    let header = snapshot.introTxt;
    if (skipped.length) {
        const indexes: number[] = [];
        let i = 0;
        for (const range of selection.ranges) {
            for (let index = range.startChapter - 1; index < range.endChapter; index++) {
                if (entries[i++].status !== "unsupported") {
                    indexes.push(index);
                }
            }
        }
        selection = summarizeChapterSelection(createChapterSelection(indexes, selection.sourceTotalChapters));
        const names = skipped.map((entry) => entry.chapter.title);
        header = [translate(locale, "recovery.skippedHeading"), ...names, "", header].join("\n");
    }
    let text = assembleBookTxt(
        header,
        included.map((entry) => entry.chapter)
    );
    if (appendix) {
        const lines: string[] = [];
        for (const { chapter, doubts } of included) {
            if (doubts.length) {
                lines.push(chapter.title);
                for (const { position, context } of doubts) {
                    lines.push(translate(locale, "recovery.position", { position }) + " · " + context);
                }
                lines.push("");
            }
        }
        if (lines.length) {
            text += "\n" + [translate(locale, "recovery.appendixHeading"), ...lines].join("\n");
        }
    }
    return { text, selection };
}
