// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import * as history from "../../src/storage/history";
import { createDownloadHistoryPopup } from "../../src/ui/dialogs/download-history";
import { fullCleanup } from "../../src/ui/dom";
import { publishInterfaceLocaleChange, t } from "../../src/ui/locale";
import { setInterfaceLocalePreference } from "../../src/storage/settings";
import { createDeferred } from "../support";

function deleteVisibleRecord() {
    const buttons = document.querySelectorAll<HTMLButtonElement>("tbody button");
    const remove = Array.from(buttons).find((button) => button.textContent === t("history.action.deleteShort"));
    remove!.click();
}

describe("download history interactions", () => {
    afterEach(() => {
        fullCleanup();
        vi.restoreAllMocks();
    });

    it("keeps the row available for retry when deleting it fails", async () => {
        const record: history.DownloadHistoryItem = {
            id: "kept",
            bookName: "Saved book",
            author: "Test author",
            format: "txt",
            sourcePageType: "detail",
            pageUrl: "https://example.com/book",
            exportedAt: 1
        };
        vi.spyOn(history, "listDownloadHistory").mockResolvedValue([record]);
        vi.spyOn(history, "removeDownloadHistory").mockRejectedValue(new Error("transaction interrupted"));
        createDownloadHistoryPopup();
        await vi.waitFor(() => expect(document.querySelector("tbody")?.textContent).toContain(record.bookName));

        deleteVisibleRecord();

        await vi.waitFor(() =>
            expect(document.querySelector("#esj-message-details")?.textContent).toContain("transaction interrupted")
        );
        expect(document.querySelector("tbody")?.textContent).toContain(record.bookName);
    });

    it("deletes the selected row after filtering and retains the filter through async refresh", async () => {
        setInterfaceLocalePreference("zh-CN");
        let records: history.DownloadHistoryItem[] = [0, 1].map((index) => ({
            id: `export-${index}`,
            bookName: "Same book",
            author: "Test author",
            format: index === 0 ? "txt" : "html",
            sourcePageType: "detail",
            pageUrl: "https://example.com/book",
            exportedAt: index + 1
        }));
        const deletion = createDeferred<void>();
        vi.spyOn(history, "listDownloadHistory").mockImplementation(async () => [...records]);
        vi.spyOn(history, "removeDownloadHistory").mockImplementation(async (id) => {
            await deletion.promise;
            records = records.filter((record) => record.id !== id);
        });

        createDownloadHistoryPopup();
        await vi.waitFor(() => expect(document.querySelectorAll("tbody tr")).toHaveLength(2));
        const popup = document.querySelector<HTMLElement>("#esj-download-history")!;
        const filter = (value: string) =>
            popup.querySelector<HTMLSelectElement>(`select:has(option[value="${value}"])`)!;
        const selected = ["book", "detail", "html"];
        for (const value of selected) {
            const select = filter(value);
            select.value = value;
            select.dispatchEvent(new Event("change"));
        }
        deleteVisibleRecord();
        expect(document.querySelector("#esj-download-history-confirm")).toBeNull();

        // 删除完成前切换语言，不能改变此次操作捕获的记录或当前筛选
        const list = () => popup.querySelector<HTMLElement>(".esj-history-list")!;
        list().scrollTop = 48;
        setInterfaceLocalePreference("zh-TW");
        publishInterfaceLocaleChange();
        const title = document.getElementById(popup.getAttribute("aria-labelledby")!);
        expect(popup.contains(title)).toBe(true);
        expect(title?.textContent?.trim()).toBeTruthy();
        expect(selected.map((value) => filter(value).value)).toEqual(selected);
        expect(list().scrollTop).toBe(48);
        deletion.resolve();
        await vi.waitFor(() => expect(records.map((record) => record.id)).toEqual(["export-0"]));
        await vi.waitFor(() => expect(document.querySelectorAll("tbody button")).toHaveLength(0));
        const formatFilter = filter("html");
        expect(formatFilter.value).toBe("html");

        formatFilter.value = "all";
        formatFilter.dispatchEvent(new Event("change"));
        expect(document.querySelectorAll("tbody tr")).toHaveLength(1);
        expect(document.querySelector("tbody")?.textContent).toContain("TXT");
    });
});
