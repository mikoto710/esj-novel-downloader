// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    createBookLock,
    createCacheMeta,
    createCachedData,
    createChapter,
    createDeferred,
    createDownloadTask
} from "../support";
import { createDownloadHarness } from "../support/download-harness";

const mocks = vi.hoisted(() => ({
    readManifest: vi.fn(),
    activeLock: vi.fn(),
    activeLocks: vi.fn(),
    clearCache: vi.fn(),
    clearAll: vi.fn(),
    listCaches: vi.fn(),
    shouldDiscard: vi.fn(),
    release: vi.fn()
}));
vi.mock("../../src/storage/cache/indexeddb-repository", () => ({ readCacheManifestV3: mocks.readManifest }));
vi.mock("../../src/storage/cache/book-cache", () => ({
    clearBookCache: mocks.clearCache,
    clearBookCacheForTask: mocks.clearCache,
    clearAllPersistentCaches: mocks.clearAll,
    listBookCaches: mocks.listCaches
}));
vi.mock("../../src/storage/book-lock", () => ({
    getActiveBookDownloadLock: mocks.activeLock,
    listActiveBookDownloadLocks: mocks.activeLocks,
    shouldDiscardBookDownloadCache: mocks.shouldDiscard,
    releaseBookDownloadLock: mocks.release
}));

let receive: (event: MessageEvent) => void;
let runtime: typeof import("../../src/app/page-session");
let chapters: Map<number, import("../../src/content/model").Chapter>;
let manager: typeof import("../../src/app/cache-management");

async function send(event: object): Promise<void> {
    receive({ data: event } as MessageEvent);
    await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("runtime cache ownership", () => {
    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.stubGlobal(
            "BroadcastChannel",
            class {
                addEventListener(_type: string, listener: typeof receive) {
                    receive = listener;
                }
                postMessage() {}
            }
        );
        mocks.readManifest.mockResolvedValue(undefined);
        mocks.activeLock.mockResolvedValue(null);
        mocks.activeLocks.mockResolvedValue([]);
        mocks.listCaches.mockResolvedValue({ entries: [], incomplete: false });
        mocks.clearCache.mockResolvedValue(true);
        mocks.clearAll.mockResolvedValue([]);
        mocks.shouldDiscard.mockResolvedValue(true);
        mocks.release.mockResolvedValue(undefined);
        runtime = await import("../../src/app/page-session");
        manager = await import("../../src/app/cache-management");
        runtime.state.cachedData = createCachedData();
        chapters = new Map([[0, createChapter(0, { content: "retained body" })]]);
        runtime.startRuntimeCacheSession(createCacheMeta(), "new-task", 1);
    });

    it.each(["cache-cleared", "cache-claimed"])("preserves the previous export after remote %s", async (type) => {
        const previous = runtime.state.cachedData;
        mocks.readManifest.mockResolvedValue({ writerTaskId: "remote-task", cleared: type === "cache-cleared" });
        await send({ type, bookId: "100", taskId: "remote-task" });
        expect(runtime.state.runtimeCacheSession).toBeNull();
        expect(runtime.state.cachedData).toBe(previous);
    });

    it("ignores an old clear notification when the current writer still owns the cache", async () => {
        mocks.readManifest.mockResolvedValue({ writerTaskId: "new-task", cleared: false });
        mocks.activeLock.mockResolvedValue(createBookLock({ taskId: "new-task" }));
        await send({ type: "cache-cleared", bookId: "100" });
        expect(runtime.state.runtimeCacheSession?.taskId).toBe("new-task");
        expect(mocks.readManifest).toHaveBeenCalledWith("100");
    });

    it("preserves the active task summary and previous export when ownership reread fails", async () => {
        const cancellation = createDownloadHarness().dependencies.cancellation;
        runtime.activateDownload("100", "new-task", cancellation);
        const summary = runtime.state.runtimeCacheSession;
        const previous = runtime.state.cachedData;
        mocks.readManifest.mockRejectedValue(new Error("manifest read failed"));
        mocks.activeLock.mockResolvedValue(createBookLock({ taskId: "remote-task" }));

        await send({ type: "cache-cleared", bookId: "100" });

        expect(mocks.readManifest).toHaveBeenCalledWith("100");
        expect(mocks.activeLock).toHaveBeenCalledWith("100");
        expect(cancellation.isCancellationRequested()).toBe(false);
        expect(runtime.state.activeDownload?.taskId).toBe("new-task");
        expect(runtime.state.runtimeCacheSession).toBe(summary);
        expect(runtime.state.cachedData).toBe(previous);
    });

    it("does not apply a delayed ownership check to a newer task", async () => {
        const read = createDeferred<undefined>();
        mocks.readManifest.mockReturnValue(read.promise);
        receive({ data: { type: "cache-cleared", bookId: "100" } } as MessageEvent);
        runtime.startRuntimeCacheSession(createCacheMeta(), "newer-task", 2);
        read.resolve(undefined);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(runtime.state.runtimeCacheSession?.taskId).toBe("newer-task");
    });

    it("clears an explicitly selected export by its own book rather than the newer session", async () => {
        runtime.startRuntimeCacheSession(createCacheMeta({ bookId: "200" }), "task-200", 1);
        await manager.clearManagedCache("200", "runtime");
        expect(runtime.state.cachedData?.exportContext.bookId).toBe("100");
        await manager.clearManagedCache("100", "runtime");
        expect(runtime.state.cachedData).toBeNull();
    });

    it("retains protected session state while clearing an unprotected previous export", async () => {
        runtime.startRuntimeCacheSession(createCacheMeta({ bookId: "200" }), "task-200", 1);
        mocks.activeLocks.mockResolvedValue([createBookLock({ bookId: "200", taskId: "task-200" })]);
        await manager.clearAllManagedCaches(true);
        expect(runtime.state.runtimeCacheSession?.bookId).toBe("200");
        expect(runtime.state.cachedData).toBeNull();
    });

    it("lists the previous export separately while another book downloads", async () => {
        runtime.startRuntimeCacheSession(createCacheMeta({ bookId: "200" }), "task-200", 1);
        const { items } = await manager.listManagedCaches();
        expect(items.find((item) => item.bookId === "100")).toMatchObject({
            hasExportData: true,
            sources: ["runtime"]
        });
        expect(items.find((item) => item.bookId === "200")).toMatchObject({ hasExportData: false });
    });

    it("keeps new task inventory and image settings separate from its previous export", async () => {
        runtime.state.cachedData = createCachedData({
            chapters: [createChapter(0), createChapter(1), createChapter(2)]
        });
        runtime.startRuntimeCacheSession(createCacheMeta({ imageEnabled: true }), "new-task", 1);
        const { items } = await manager.listManagedCaches();
        expect(items[0]).toMatchObject({
            runtimeChapterCount: 1,
            progressCount: 1,
            imageEnabled: true,
            hasExportData: true
        });
    });

    it.each([
        [2, 1, 1, 2],
        [1, 3, 2, 3],
        [2, 1, 4, 4]
    ])(
        "merges %i completed, %i in memory and %i persisted chapters",
        async (completedCount, bookChapterCount, chapterCount, progressCount) => {
            const meta = createCacheMeta({ rawBookName: "卷一:甲/乙?", totalChapters: 5, imageEnabled: true });
            runtime.startRuntimeCacheSession(meta, "new-task", bookChapterCount);
            runtime.updateRuntimeCacheSession({ completedCount }, "new-task");
            mocks.listCaches.mockResolvedValue({
                entries: [{ bookId: "100", writerTaskId: "new-task", chapterCount, meta }],
                incomplete: false
            });

            const { items } = await manager.listManagedCaches();
            expect(items).toMatchObject([
                { bookName: meta.rawBookName, progressCount, runtimeChapterCount: bookChapterCount, imageEnabled: true }
            ]);
        }
    );

    it("keeps the remote lock and previous export when cache inventory is unavailable", async () => {
        runtime.updateRuntimeCacheSession({ bookChapterCount: 3 }, "new-task");
        mocks.listCaches.mockRejectedValue(new Error("cache unavailable"));
        mocks.activeLocks.mockResolvedValue([createBookLock({ taskId: "remote" })]);

        const { items, incomplete } = await manager.listManagedCaches();
        expect(incomplete).toBe(true);
        expect(items[0]).toMatchObject({
            activeTaskId: "remote",
            status: "downloading",
            runtimeChapterCount: 1,
            progressCount: 1,
            hasExportData: true
        });
    });

    it("uses the remote writer's inventory instead of stale progress when locks are unavailable", async () => {
        runtime.updateRuntimeCacheSession({ bookChapterCount: 3 }, "new-task");
        mocks.activeLocks.mockRejectedValue(new Error("lock unavailable"));
        const meta = createCacheMeta({ rawBookName: "远程:书名", imageEnabled: true });
        mocks.listCaches.mockResolvedValue({
            entries: [{ bookId: "100", writerTaskId: "remote", chapterCount: 2, meta }],
            incomplete: false
        });

        const { items, incomplete } = await manager.listManagedCaches();
        expect(incomplete).toBe(true);
        expect(items[0]).toMatchObject({
            activeTaskId: null,
            bookName: meta.rawBookName,
            progressCount: 2,
            runtimeChapterCount: 1,
            imageEnabled: true
        });
    });

    it("lets the running core finalize ownership loss while retaining the previous export", async () => {
        const tasks = Array.from({ length: 3 }, (_, index) => createDownloadTask(index));
        const harness = createDownloadHarness(chapters);
        const started = createDeferred<void>();
        const response = createDeferred<string>();
        const cancellation = createDownloadHarness().dependencies.cancellation;
        runtime.activateDownload("100", "new-task", cancellation);
        harness.dependencies.cancellation = cancellation;
        harness.dependencies.lock.owns = async () => false;
        harness.dependencies.chapterFetcher.fetch = async () => {
            started.resolve();
            return response.promise;
        };
        const previous = runtime.state.cachedData;
        const download = harness.run({
            bookId: "100",
            taskId: "new-task",
            bookName: "Book",
            introTxt: "",
            description: "",
            tags: [],
            imageEnabled: false,
            tasks
        });
        await started.promise;
        mocks.readManifest.mockResolvedValue({ writerTaskId: "remote-task", cleared: false });
        await send({ type: "cache-claimed", bookId: "100", taskId: "remote-task" });
        expect(cancellation.isCancellationRequested()).toBe(true);
        response.resolve("<p>late chapter</p>");
        expect(await download).toMatchObject({ status: "cancelled", outcome: "ownership-lost" });
        expect(chapters.get(0)?.content).toBe("retained body");
        expect(chapters.size).toBe(1);
        expect(harness.cacheClears).toEqual([]);
        expect(runtime.state.cachedData).toBe(previous);
    });

    it("updates only progress fields and timestamps the current session locally", () => {
        vi.spyOn(Date, "now").mockReturnValue(123);
        const expected = { ...runtime.state.runtimeCacheSession, completedCount: 1, updatedAt: 123 };
        const progress = { completedCount: 1, taskId: "other", bookId: "200", imageEnabled: true, updatedAt: 0 };

        runtime.updateRuntimeCacheSession(progress, "new-task");

        expect(runtime.state.runtimeCacheSession).toEqual(expected);
    });

    it("ignores stale task progress and export publication", () => {
        runtime.activateDownload("100", "new-task", createDownloadHarness().dependencies.cancellation);
        runtime.updateRuntimeCacheSession({ completedCount: 10 }, "old-task");
        const previous = runtime.state.cachedData;
        runtime.publishCachedExport(createCachedData(), "old-task");
        expect(runtime.state.runtimeCacheSession?.completedCount).toBe(0);
        expect(runtime.state.cachedData).toBe(previous);
    });
});
