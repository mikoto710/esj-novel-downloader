// @vitest-environment jsdom

import { expect, it, vi } from "vitest";
import type { CacheClearResult } from "../../src/app/cache-management";
import { createDeferred } from "../support";
import { IDBFactory } from "fake-indexeddb";

async function clickCacheAction(key: "cache.action.stopClear" | "cache.action.clearAll") {
    const { t } = await import("../../src/ui/locale");
    const button = await vi.waitFor(() => {
        const buttons = document.querySelectorAll<HTMLButtonElement>("#esj-cache-manager button");
        const action = Array.from(buttons).find((button) => button.textContent === t(key));
        if (!action) throw new Error("missing cache action " + key);
        return action;
    });
    button.click();
}

it("respects focus changes during refresh and lets Escape close the manager after a retry", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const manager = await import("../../src/app/cache-management");
    const { createCacheManagerPopup } = await import("../../src/ui/dialogs/cache-manager");
    const { fullCleanup } = await import("../../src/ui/dom");
    vi.spyOn(manager, "listManagedCaches")
        .mockResolvedValueOnce({ items: [], incomplete: false })
        .mockResolvedValueOnce({ items: [], incomplete: true })
        .mockResolvedValue({ items: [], incomplete: false });

    try {
        createCacheManagerPopup();
        const popup = document.querySelector("#esj-cache-manager")!;
        const refresh = () => popup.querySelector<HTMLButtonElement>("#esj-cache-refresh")!;
        await vi.waitFor(() => expect(refresh()).not.toBeNull());
        const other = popup.querySelector<HTMLButtonElement>("button:not(#esj-cache-refresh)")!;
        refresh().focus();
        refresh().click();
        other.focus();
        await vi.waitFor(() => expect(popup.querySelector('[role="status"]')).not.toBeNull());
        expect(document.activeElement).toBe(other);

        refresh().focus();
        refresh().click();
        await vi.waitFor(() => expect(popup.querySelector('[role="status"]')).toBeNull());

        expect(document.activeElement).toBe(refresh());
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        expect(popup.isConnected).toBe(false);
    } finally {
        fullCleanup();
    }
});

it("applies a stop confirmation only to the task displayed on the cache card", async () => {
    vi.resetModules();
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("BroadcastChannel", undefined);
    const locks = await import("../../src/storage/book-lock");
    const manager = await import("../../src/app/cache-management");
    const { createCacheManagerPopup } = await import("../../src/ui/dialogs/cache-manager");
    const { fullCleanup } = await import("../../src/ui/dom");
    const stop = vi.spyOn(manager, "stopAndClearManagedCache");
    const first = await locks.acquireBookDownloadLock("100", "detail");
    let current = first.lock;
    try {
        createCacheManagerPopup();
        await clickCacheAction("cache.action.stopClear");
        await locks.releaseBookDownloadLock(first.lock);
        current = (await locks.acquireBookDownloadLock("100", "detail")).lock;
        document.querySelector<HTMLButtonElement>("#esj-cache-confirm-ok")!.click();
        await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
        await expect(stop.mock.results[0].value).resolves.toMatchObject({ status: "replaced" });
        expect(await locks.shouldDiscardBookDownloadCache(current)).toBe(false);
    } finally {
        fullCleanup();
        await locks.releaseBookDownloadLock(current);
    }
});

it("keeps the current batch clear error when an older cache manager finishes later", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const manager = await import("../../src/app/cache-management");
    const { createCacheManagerPopup } = await import("../../src/ui/dialogs/cache-manager");
    const { fullCleanup } = await import("../../src/ui/dom");
    const oldClear = createDeferred<CacheClearResult>();
    const started = createDeferred<void>();
    vi.spyOn(manager, "listManagedCaches").mockResolvedValue({ items: [], incomplete: false });
    vi.spyOn(manager, "clearAllManagedCaches")
        .mockImplementationOnce(() => {
            started.resolve();
            return oldClear.promise;
        })
        .mockRejectedValueOnce(new Error("current store failure"));

    async function confirmBatchClear() {
        createCacheManagerPopup();
        await clickCacheAction("cache.action.clearAll");
        document.querySelector<HTMLButtonElement>("#esj-cache-confirm-ok")!.click();
    }

    try {
        await confirmBatchClear();
        await started.promise;
        await confirmBatchClear();
        await vi.waitFor(() =>
            expect(document.querySelector("#esj-message-details")?.textContent).toBe("current store failure")
        );
        const currentMessage = document.querySelector("#esj-message-popup");

        oldClear.reject(new Error("stale store failure"));
        await expect(oldClear.promise).rejects.toThrow("stale store failure");
        expect(document.querySelector("#esj-message-popup")).toBe(currentMessage);
    } finally {
        fullCleanup();
    }
});
