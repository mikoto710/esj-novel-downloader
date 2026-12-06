// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { injectSinglePageButton } from "../../src/ui/pages/single";
import { setInterfaceLocalePreference } from "../../src/storage/settings";

import { createMappedContent } from "../support/mapped-font-fixture";

function installSinglePage(contentHtml?: string): void {
    document.title = "Test chapter - ESJZone";
    document.body.innerHTML = `
        <nav class="entry-navigation"><a class="view-all" href="/detail/1.html">View all</a></nav>
        <div class="customizer-text-switch"><button type="button">原</button></div>
        <h2>Test chapter</h2>
        <div class="single-post-meta"><div>Test author</div></div>
        ${contentHtml === undefined ? "" : `<article class="forum-content">${contentHtml}</article>`}
    `;
}

function getButtons(): { txt: HTMLElement; html: HTMLElement } {
    return {
        txt: document.querySelector("#btn-download-single") as HTMLElement,
        html: document.querySelector("#btn-download-single-html") as HTMLElement
    };
}

describe("single-page mapped font UI", () => {
    beforeEach(() => {
        setInterfaceLocalePreference("zh-CN");
        installSinglePage();
    });

    it("enables mapped TXT with the on-page proofing explanation", async () => {
        installSinglePage(createMappedContent());
        injectSinglePageButton();

        await vi.waitFor(() => {
            const { txt, html } = getButtons();
            expect(txt.getAttribute("aria-disabled")).toBe("false");
            expect(html.getAttribute("aria-disabled")).toBe("false");
            expect(txt.textContent).toBe("");
            expect(html.textContent).toBe("");
            expect(txt.querySelector('[aria-hidden="true"]')).not.toBeNull();
            expect(html.querySelector('[aria-hidden="true"]')).not.toBeNull();
            expect(txt.getAttribute("aria-label")).toBe("下载 TXT");
            expect(html.getAttribute("aria-label")).toBe("导出 HTML");
            expect(txt.hasAttribute("title")).toBe(false);
            expect(document.getElementById(txt.getAttribute("aria-describedby") ?? "")?.textContent).toContain("□");
        });
    });

    it("ignores an older asynchronous mapping result after a newer normal result", async () => {
        installSinglePage(createMappedContent());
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
