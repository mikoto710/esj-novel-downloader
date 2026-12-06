// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { normalizeChapterMappingFont } from "../../src/content/mapping-font";
import { recoverChapter } from "../../src/export/text-recovery";
import { createChapter } from "../support/factories";
import { createMappedContent } from "../support/mapped-font-fixture";

describe("chapter text recovery", () => {
    it("uses restored text in the mapped runs and keeps the author, other fonts, images and original chapter", async () => {
        const content = createMappedContent().replace(
            "<p>合成正文</p>",
            '<p>甲乙丙。<em>丁</em><span style="font-family: serif">甲</span><img src="pic.png"></p>'
        );
        const { chapter } = await normalizeChapterMappingFont(
            createChapter(0, {
                title: "章名",
                content: "<p>甲</p>" + content,
                txtSegment: "章名\n\n作者\n\n甲\n甲乙丙。丁甲\n\n"
            })
        );
        const recovered = await recoverChapter(chapter, async (_font, characters) => {
            expect(new Set(characters)).toEqual(new Set("甲乙丙。丁"));
            return { 甲: "一", 乙: "二", 丙: "三", "。": "。", 丁: null };
        });
        expect(recovered.chapter.txtSegment).toBe("章名\n\n作者\n\n甲\n一二三。□甲\n\n");
        expect(recovered.doubts).toEqual([{ position: 7, context: "甲 一二三。□甲" }]);
        expect(recovered.chapter.mappingFont).toBeUndefined();
        const body = new DOMParser().parseFromString(recovered.chapter.content, "text/html").body;
        expect(body.querySelector("em")?.textContent).toBe("□");
        expect(body.querySelector("img")?.getAttribute("src")).toBe("pic.png");
        expect(body.querySelector("span")?.style.fontFamily).toBe("serif");
        expect(chapter.mappingFont).toBeDefined();
        expect(chapter.content).toContain("<em>丁</em>");
    });

    it("retains the original chapter when most of its mapped text is unknown", async () => {
        const { chapter } = await normalizeChapterMappingFont(createChapter(0, { content: createMappedContent() }));
        const result = await recoverChapter(chapter, async () => ({ 合: "合" }));
        expect(result.chapter).toBe(chapter);
        expect(result.reason).toBe("coverage");
    });

    it("keeps readable text when every child overrides the chapter font", async () => {
        const content = createMappedContent().replace("合成正文", '<span style="font-family: serif">普通正文</span>');
        const { chapter } = await normalizeChapterMappingFont(createChapter(0, { content }));
        const result = await recoverChapter(chapter, () => {
            throw new Error("Unexpected glyph lookup");
        });
        expect(result.chapter.mappingFont).toBeUndefined();
        expect(result.contentText).toBe("普通正文");
    });
});
