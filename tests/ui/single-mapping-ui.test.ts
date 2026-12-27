// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { injectSinglePageButton } from "../../src/ui/pages/single";
import { createMappedContent } from "../support/mapped-font-fixture";

function installMappedChapter(): void {
    document.title = "Test chapter - ESJZone";
    document.body.innerHTML = `
        <nav class="entry-navigation"><a class="view-all" href="/detail/1.html">View all</a></nav>
        <div class="customizer-text-switch"><button type="button">原</button></div>
        <h2>Test chapter</h2>
        <div class="single-post-meta"><div>Test author</div></div>
        <article class="forum-content">${createMappedContent()}</article>
    `;
}

function getButtons(): { txt: HTMLElement; html: HTMLElement } {
    return {
        txt: document.querySelector("#btn-download-single") as HTMLElement,
        html: document.querySelector("#btn-download-single-html") as HTMLElement
    };
}

describe("single-page mapped font UI", () => {
    it("enables mapped TXT with the on-page proofing explanation", async () => {
        installMappedChapter();
        injectSinglePageButton();

        await vi.waitFor(() => {
            const { txt, html } = getButtons();
            expect(txt.getAttribute("aria-disabled")).toBe("false");
            expect(html.getAttribute("aria-disabled")).toBe("false");
            expect(txt.getAttribute("aria-label")).toContain("TXT");
            expect(html.getAttribute("aria-label")).toContain("HTML");
            const explanation = document.getElementById(txt.getAttribute("aria-describedby")!);
            expect(explanation?.getAttribute("role")).toBe("status");
            expect(explanation?.textContent?.trim()).toBeTruthy();
        });
    });

    it("ignores an older asynchronous mapping result after a newer normal result", async () => {
        installMappedChapter();
        let resolveDigest!: (value: ArrayBuffer) => void;
        const digestPromise = new Promise<ArrayBuffer>((resolve) => {
            resolveDigest = resolve;
        });
        const digestSpy = vi.spyOn(crypto.subtle, "digest").mockImplementation(() => digestPromise);

        try {
            injectSinglePageButton();
            await vi.waitFor(() => expect(digestSpy).toHaveBeenCalledOnce());

            document.querySelector(".forum-content")!.innerHTML = "<p>Newest normal body</p>";
            (document.querySelector(".customizer-text-switch button") as HTMLButtonElement).click();
            await vi.waitFor(() => expect(document.querySelector("#esj-single-mapping-warning")).toBeNull());

            resolveDigest(new Uint8Array(32).buffer);
            await Promise.resolve();
            await Promise.resolve();

            expect(getButtons().txt.hasAttribute("aria-describedby")).toBe(false);
            expect(document.querySelector("#esj-single-mapping-warning")).toBeNull();
        } finally {
            digestSpy.mockRestore();
        }
    });
});
