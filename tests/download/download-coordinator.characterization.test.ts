import { createChapterSelection } from "../../src/download/plan";
import { describe, expect, it, vi } from "vitest";
import { createDownloadHarness as createHarness } from "../support/download-harness";
import type {
    DownloadOptions,
    IncompleteChapterDecision,
    ProtectedChapterPrompt,
    ProtectedChapterUnlockResult,
    DownloadTask,
    ProtectedChapterDecision
} from "../../src/download/contracts";
import type { Chapter } from "../../src/content/model";
import { createChapter, createDeferred, createDownloadTask } from "../support";
import { MappingFontError } from "../../src/content/mapping-font";

describe("runDownload characterization", () => {
    it("exports only selected tasks and ignores cached gaps", async () => {
        const tasks = [createDownloadTask(0), createDownloadTask(2), createDownloadTask(4)];
        const chapters = new Map<number, Chapter>([
            [1, createChapter(1)],
            [2, createChapter(2)],
            [3, createChapter(3)]
        ]);
        const harness = createHarness(chapters);
        await harness.run(
            createOptions(tasks, { selection: { mode: "selected", sourceTotalChapters: 5, indexes: [0, 2, 4] } })
        );
        expect(harness.processedIndexes).toEqual([0, 4]);
        expect(harness.exportData?.chapters).toEqual([createChapter(0), createChapter(2), createChapter(4)]);
        expect(harness.cacheClears).toEqual([]);
        expect(harness.cacheFinishes).toHaveLength(1);
        expect(harness.ui.snapshots.at(-1)).toMatchObject({ scheduledCount: 3, readyChapterCount: 3, failedCount: 0 });
    });

    it("removes cache cancellation listeners even when prompt teardown fails", async () => {
        const tasks = [createDownloadTask()];
        const harness = createHarness();
        const unsubscribe = vi.fn();
        harness.dependencies.cancellation.subscribeCancellation = () => unsubscribe;
        harness.ui.closeProtectedChapterPrompt.mockImplementationOnce(() => {
            throw new Error("prompt teardown");
        });

        await expect(harness.run(createOptions(tasks))).resolves.toMatchObject({
            status: "failed",
            failure: { kind: "download", params: { detail: "prompt teardown" } }
        });
        expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it("stops and joins chapter, password, and cover work after the first worker failure", async () => {
        const tasks = [createDownloadTask(0), createDownloadTask(1), createDownloadTask(2)];
        const harness = createHarness();
        harness.dependencies.concurrency = 3;
        const promptStarted = createDeferred<void>();
        const fetchStarted = createDeferred<void>();
        const coverStarted = createDeferred<void>();
        const releaseCleanup = createDeferred<void>();
        const signals: AbortSignal[] = [];
        const ended: string[] = [];
        const pendingWork = async (name: string, signal?: AbortSignal): Promise<never> => {
            signals.push(signal!);
            await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
            await releaseCleanup.promise;
            ended.push(name);
            throw new DOMException("stopped", "AbortError");
        };
        harness.dependencies.chapterFetcher.fetch = async (task, signal) => {
            if (task.index === 2) {
                fetchStarted.resolve();
                return pendingWork("chapter", signal);
            }
            return task.index === 0 ? "protected" : "ordinary";
        };
        harness.dependencies.protectedChapterDetector.isProtected = (html) => html === "protected";
        harness.ui.promptProtectedChapterPassword.mockImplementation(async (_prompt, signal) => {
            promptStarted.resolve();
            return pendingWork("password", signal);
        });
        harness.dependencies.coverFetcher.fetch = async (_url, signal) => {
            coverStarted.resolve();
            return pendingWork("cover", signal);
        };
        harness.dependencies.chapterProcessor.process = async () => {
            await Promise.all([promptStarted.promise, fetchStarted.promise, coverStarted.promise]);
            throw new Error("first worker failure");
        };
        let settled = false;
        const download = harness
            .run(createOptions(tasks, { coverUrl: "https://example.test/cover.jpg" }))
            .then((result) => {
                settled = true;
                return result;
            });
        try {
            await Promise.all([promptStarted.promise, fetchStarted.promise, coverStarted.promise]);
            await vi.waitFor(() => expect(signals.every((signal) => signal.aborted)).toBe(true), { timeout: 100 });
            expect(settled).toBe(false);
            expect(ended).toEqual([]);
            expect(harness.dependencies.cancellation.requestCancellation).not.toHaveBeenCalled();
            releaseCleanup.resolve();
            await expect(download).resolves.toMatchObject({
                status: "failed",
                failure: { kind: "download", params: { detail: "first worker failure" } }
            });
            expect(ended.sort()).toEqual(["chapter", "cover", "password"]);
            expect(harness.dependencies.cancellation.isCancellationRequested()).toBe(false);
            expect(harness.cacheClears).toEqual([]);
        } finally {
            releaseCleanup.resolve();
            if (!settled) harness.dependencies.cancellation.requestCancellation();
            await download;
        }
    });

    it("exports chapter content when the optional cover fetch rejects", async () => {
        const tasks = [createDownloadTask()];
        const harness = createHarness();
        harness.dependencies.coverFetcher.fetch = async () => {
            throw new Error("cover unavailable");
        };
        await expect(
            harness.run(createOptions(tasks, { coverUrl: "https://example.test/cover.jpg" }))
        ).resolves.toMatchObject({ status: "ready", data: { metadata: { coverBlob: null } } });
        expect(harness.exportData?.chapters).toEqual([createChapter(0)]);
    });

    it("keeps observer failures from changing chapter success", async () => {
        const tasks = [createDownloadTask()];
        const harness = createHarness();
        const observerFailure = () => {
            throw new Error("observer failed");
        };
        harness.dependencies.events.emit = observerFailure;
        harness.dependencies.log = observerFailure;
        harness.dependencies.ui.update = observerFailure;
        harness.dependencies.ui.updateMappingFontWarning = observerFailure;
        harness.dependencies.chapterProcessor.process = async () => createMappedChapter(0, "1");
        await expect(harness.run(createOptions(tasks))).resolves.toMatchObject({
            status: "ready",
            data: { chapters: [expect.objectContaining({ title: tasks[0].title })] }
        });
        expect(harness.ui.confirmMappingFontDownload).toHaveBeenCalledOnce();
        expect(harness.dependencies.cancellation.isCancellationRequested()).toBe(false);
    });

    it.each(["Error", "AbortError"])(
        "returns a %s decision error without user intent even when failure observers throw",
        async (name) => {
            const tasks = [createDownloadTask()];
            const harness = createHarness();
            harness.dependencies.chapterFetcher.fetch = async () => {
                throw new Error("offline");
            };
            harness.ui.confirmIncompleteChapters.mockRejectedValue(new DOMException("decision failed", name));
            harness.dependencies.events.emit = () => {
                throw new Error("observer failed");
            };
            await expect(harness.run(createOptions(tasks))).resolves.toMatchObject({
                status: "failed",
                failure: { kind: "download", params: { detail: "decision failed" } }
            });
            expect(harness.exportData).toBeNull();
            expect(harness.dependencies.cancellation.isCancellationRequested()).toBe(false);
        }
    );

    it("stops a pending password decision when a scheduled cache write fails", async () => {
        const tasks = [createDownloadTask(0), createDownloadTask(1)];
        const harness = createHarness();
        harness.dependencies.concurrency = 2;
        const promptStarted = createDeferred<void>();
        let flushPending = () => {};
        harness.dependencies.scheduler.schedule = (_delay, callback) => {
            flushPending = callback;
            return () => {};
        };
        harness.dependencies.chapterFetcher.fetch = async (task) => (task.index === 1 ? "protected" : "ordinary");
        harness.dependencies.protectedChapterDetector.isProtected = (html) => html === "protected";
        let promptSignal: AbortSignal | undefined;
        harness.ui.promptProtectedChapterPassword.mockImplementation(async (_prompt, signal) => {
            promptSignal = signal;
            promptStarted.resolve();
            return new Promise((_resolve, reject) =>
                signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")), {
                    once: true
                })
            );
        });
        harness.dependencies.cache.putBatch = async () => {
            throw new DOMException("storage full", "QuotaExceededError");
        };
        let settled = false;
        const download = harness.run(createOptions(tasks)).then((result) => {
            settled = true;
            return result;
        });
        try {
            await promptStarted.promise;
            flushPending();
            await vi.waitFor(() => expect(promptSignal?.aborted).toBe(true), { timeout: 100 });
            await expect(download).resolves.toMatchObject({
                status: "failed",
                failure: { kind: "download", storageFailure: { reason: "quota-exceeded", operation: "write" } }
            });
            expect(harness.dependencies.cancellation.isCancellationRequested()).toBe(false);
            expect(harness.cacheClears).toEqual([]);
        } finally {
            if (!settled) harness.dependencies.cancellation.requestCancellation("discard");
            await download;
        }
    });

    it("stops backpressured writes when a font decision rejects", async () => {
        const tasks = Array.from({ length: 25 }, (_, index) => createDownloadTask(index));
        const harness = createHarness();
        const writeStarted = createDeferred<void>();
        let writeSignal: AbortSignal | undefined;
        harness.dependencies.chapterProcessor.process = async (_html, task) =>
            task.index === 24 ? createMappedChapter(24, "1") : createChapter(task.index);
        harness.ui.confirmMappingFontDownload.mockImplementation(async () => {
            await writeStarted.promise;
            throw new Error("font decision failed");
        });
        harness.dependencies.cache.putBatch = async (_bookId, _taskId, _entries, _meta, signal) => {
            writeSignal = signal;
            writeStarted.resolve();
            return new Promise<boolean>((resolve) =>
                signal?.addEventListener("abort", () => resolve(false), { once: true })
            );
        };
        let settled = false;
        const download = harness.run(createOptions(tasks)).then((result) => {
            settled = true;
            return result;
        });
        try {
            await writeStarted.promise;
            await vi.waitFor(() => expect(writeSignal?.aborted).toBe(true), { timeout: 100 });
            await expect(download).resolves.toMatchObject({
                status: "failed",
                failure: { kind: "download", params: { detail: "font decision failed" } }
            });
            expect(harness.dependencies.cancellation.isCancellationRequested()).toBe(false);
            expect(harness.cacheClears).toEqual([]);
        } finally {
            if (!settled) harness.dependencies.cancellation.requestCancellation("discard");
            await download;
        }
    });

    it("returns the export snapshot only after the cache writer finishes", async () => {
        const tasks = [createDownloadTask()];
        const harness = createHarness();
        const started = createDeferred<void>();
        const finish = createDeferred<boolean>();
        harness.dependencies.cache.clearForTask = async () => {
            started.resolve();
            return finish.promise;
        };
        const download = harness.run(createOptions(tasks));
        await started.promise;
        expect(harness.result).toBeNull();
        finish.resolve(true);
        const result = await download;
        expect(result).toMatchObject({
            status: "ready",
            data: { chapters: [expect.objectContaining({ title: tasks[0].title })] }
        });
    });

    it("does not clear cached progress when export assembly fails", async () => {
        const tasks = [createDownloadTask()];
        const harness = createHarness();
        const options = createOptions(tasks);
        Object.defineProperty(options, "tags", {
            get() {
                throw new Error("export-metadata-invalid");
            }
        });
        await expect(harness.run(options)).resolves.toMatchObject({
            status: "failed",
            failure: { kind: "download", params: { detail: "export-metadata-invalid" } }
        });
        expect(harness.cacheClears).toEqual([]);
        expect(harness.result?.status).toBe("failed");
        expect(harness.ui.snapshots.at(-1)?.readyChapterCount).toBe(1);
    });

    it("returns cancellation explicitly without an export snapshot", async () => {
        const tasks = [createDownloadTask()];
        const harness = createHarness();
        harness.dependencies.cancellation.requestCancellation("flush");
        expect(await harness.run(createOptions(tasks))).toMatchObject({ status: "cancelled", outcome: "saved" });
        expect(harness.cacheClears).toEqual([]);
    });

    it("downloads a middle range by absolute index without counting or exporting outside cache", async () => {
        const tasks = Array.from({ length: 20 }, (_, order) => createDownloadTask(order + 100));
        const chapters = new Map<number, Chapter>([
            [0, createChapter(0)],
            [100, createChapter(100)],
            [101, createChapter(101)]
        ]);
        const harness = createHarness(chapters);

        await harness.run(
            createOptions(tasks, {
                selection: createChapterSelection(
                    tasks.map((task) => task.index),
                    120
                )
            })
        );

        expect(harness.processedIndexes).toEqual(Array.from({ length: 18 }, (_, order) => order + 102));
        expect(harness.exportData?.chapters).toHaveLength(20);
        expect(harness.exportData?.chapters[0]).toEqual(createChapter(100));
        expect(harness.exportData?.chapters.at(-1)).toEqual(createChapter(119));
        expect(harness.exportData?.exportContext.selection).toEqual({
            version: 2,
            mode: "selected",
            sourceTotalChapters: 120,
            selectedCount: 20,
            ranges: [{ startChapter: 101, endChapter: 120 }]
        });
        expect(harness.cacheClears).toEqual([]);
        expect(harness.cacheFinishes).toEqual([
            expect.objectContaining({ bookId: "100", taskId: "task-100", totalChapters: 120 })
        ]);
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            scheduledCount: 20,
            restoredCount: 2,
            readyChapterCount: 20,
            persistedCount: 20
        });
        expect(harness.events.ofType("task-started")[0]).toMatchObject({
            bookChapterCount: 3,
            meta: { totalChapters: 120 }
        });
    });

    it("retries an uncertain range writer close once before publishing export data", async () => {
        const tasks = [createDownloadTask(10), createDownloadTask(11)];
        const harness = createHarness();
        const finishForTask = vi
            .fn()
            .mockRejectedValueOnce(new DOMException("transaction aborted", "AbortError"))
            .mockResolvedValueOnce(true);
        harness.dependencies.cache.finishForTask = finishForTask;

        await harness.run(
            createOptions(tasks, {
                selection: createChapterSelection([10, 11], 20)
            })
        );

        expect(finishForTask).toHaveBeenCalledTimes(2);
        expect(harness.exportData?.chapters).toHaveLength(2);
        expect(harness.log).toHaveBeenCalledWith(expect.objectContaining({ code: "cache-write-retry" }));
    });

    it("waits for the protected queue before entering export preparation", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        const unlock = createDeferred<Awaited<ReturnType<typeof harness.dependencies.protectedChapterAuth.unlock>>>();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => "<protected>password form</protected>");
        harness.dependencies.protectedChapterDetector.isProtected = () => true;
        harness.ui.promptProtectedChapterPassword.mockResolvedValue({
            action: "submit",
            password: "fictional-password",
            rememberPassword: false
        });
        harness.dependencies.protectedChapterAuth.unlock = vi.fn(() => unlock.promise);

        const download = harness.run(createOptions(tasks));
        await vi.waitFor(() => expect(harness.dependencies.protectedChapterAuth.unlock).toHaveBeenCalledOnce());

        expect(harness.exportData).toBeNull();
        expect(harness.cacheClears).toHaveLength(0);
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            readyChapterCount: 0,
            protectedDetectedCount: 1,
            protectedPendingCount: 1,
            protectedResolvedCount: 0,
            protectedSkippedCount: 0
        });

        unlock.resolve({ kind: "unlocked", html: "<p>unlocked body</p>" });
        await download;
        expect(harness.result?.status).toBe("ready");
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            readyChapterCount: 1,
            protectedDetectedCount: 1,
            protectedPendingCount: 0,
            protectedResolvedCount: 1,
            protectedSkippedCount: 0
        });
    });

    it("retries one technical failure automatically, then requires an explicit reconnect decision", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => "<protected>password form</protected>");
        harness.dependencies.protectedChapterDetector.isProtected = () => true;
        harness.ui.promptProtectedChapterPassword
            .mockResolvedValueOnce({ action: "submit", password: "never-log-this", rememberPassword: true })
            .mockResolvedValueOnce({ action: "submit", password: "never-log-this", rememberPassword: true });
        harness.dependencies.protectedChapterAuth.unlock = vi
            .fn()
            .mockRejectedValueOnce(new Error("offline"))
            .mockRejectedValueOnce(new Error("still offline"))
            .mockResolvedValueOnce({ kind: "unlocked", html: "<p>unlocked body</p>" });

        await harness.run(createOptions(tasks));

        expect(harness.dependencies.protectedChapterAuth.unlock).toHaveBeenCalledTimes(3);
        expect(harness.ui.promptProtectedChapterPassword).toHaveBeenCalledTimes(2);
        expect(harness.ui.promptProtectedChapterPassword.mock.calls[1][0]).toMatchObject({
            retryConnection: true,
            initialPassword: "never-log-this"
        });
        expect(JSON.stringify(harness.log.mock.calls)).not.toContain("never-log-this");
        expect(harness.events.ofType("chapter-failed")).toContainEqual(
            expect.objectContaining({ stage: "protected-auth", code: "network-error" })
        );
    });

    it("does not automatically retry password rejection or protocol failures", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => "<protected>password form</protected>");
        harness.dependencies.protectedChapterDetector.isProtected = () => true;
        harness.ui.promptProtectedChapterPassword
            .mockResolvedValueOnce({ action: "submit", password: "wrong", rememberPassword: true })
            .mockResolvedValueOnce({ action: "submit", password: "right", rememberPassword: false })
            .mockResolvedValueOnce({ action: "submit", password: "right", rememberPassword: false });
        harness.dependencies.protectedChapterAuth.unlock = vi
            .fn()
            .mockResolvedValueOnce({ kind: "password-rejected", message: "密码不正确" })
            .mockResolvedValueOnce({ kind: "protocol-error", code: "token-invalid" })
            .mockResolvedValueOnce({ kind: "unlocked", html: "<p>unlocked body</p>" });

        await harness.run(createOptions(tasks));

        expect(harness.dependencies.protectedChapterAuth.unlock).toHaveBeenCalledTimes(3);
        expect(harness.ui.promptProtectedChapterPassword.mock.calls[1][0]).toMatchObject({
            message: "密码不正确",
            rememberPassword: false
        });
        expect(harness.ui.promptProtectedChapterPassword.mock.calls[1][0]).not.toHaveProperty("initialPassword");
        expect(harness.ui.promptProtectedChapterPassword.mock.calls[2][0]).toMatchObject({
            messageCode: "token-invalid",
            retryConnection: true
        });
        expect(harness.events.ofType("protected-chapter-password-rejected")).toEqual([
            expect.objectContaining({ task: expect.objectContaining({ index: 0 }) })
        ]);
    });

    it("re-prompts a skipped protected chapter during automatic retry", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => "<protected>password form</protected>");
        harness.dependencies.protectedChapterDetector.isProtected = () => true;
        harness.ui.promptProtectedChapterPassword
            .mockResolvedValueOnce({ action: "skip-current" })
            .mockResolvedValueOnce({ action: "submit", password: "fictional-password", rememberPassword: false });
        harness.dependencies.protectedChapterAuth.unlock = vi.fn(
            async (): Promise<ProtectedChapterUnlockResult> => ({
                kind: "unlocked",
                html: "<p>recovered protected body</p>"
            })
        );

        await harness.run(createOptions(tasks));

        expect(harness.ui.promptProtectedChapterPassword).toHaveBeenCalledTimes(2);
        expect(harness.ui.promptProtectedChapterPassword.mock.calls[1][0]).toMatchObject({
            task: tasks[0],
            pendingCount: 1
        });
        expect(harness.dependencies.protectedChapterAuth.unlock).toHaveBeenCalledOnce();
        expect(harness.ui.confirmIncompleteChapters).not.toHaveBeenCalled();
        expect(harness.ui.snapshots.at(-1)?.readyChapterCount).toBe(1);
        expect(harness.exportData?.chapters).toHaveLength(1);
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            readyChapterCount: 1,
            protectedDetectedCount: 1,
            protectedPendingCount: 0,
            protectedResolvedCount: 1,
            protectedSkippedCount: 0
        });
    });

    it("keeps skip-all scoped to the current protected retry round", async () => {
        const tasks = [createDownloadTask(0), createDownloadTask(1)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => "<protected>password form</protected>");
        harness.dependencies.protectedChapterDetector.isProtected = () => true;
        harness.ui.promptProtectedChapterPassword.mockResolvedValue({ action: "skip-all" });

        await harness.run(createOptions(tasks));

        expect(harness.ui.promptProtectedChapterPassword).toHaveBeenCalledTimes(2);
        expect(harness.dependencies.protectedChapterAuth.unlock).not.toHaveBeenCalled();
        expect(harness.ui.confirmIncompleteChapters).toHaveBeenCalledOnce();
        expect(harness.log).toHaveBeenCalledWith(expect.objectContaining({ code: "protected-chapter-retry-skipped" }));
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            protectedDetectedCount: 2,
            protectedPendingCount: 0,
            protectedResolvedCount: 0,
            protectedSkippedCount: 2
        });
    });

    it("re-prompts after an explicit missing-chapter retry starts a new round", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => "<protected>password form</protected>");
        harness.dependencies.protectedChapterDetector.isProtected = () => true;
        harness.ui.promptProtectedChapterPassword
            .mockResolvedValueOnce({ action: "skip-current" })
            .mockResolvedValueOnce({ action: "skip-all" })
            .mockResolvedValueOnce({ action: "submit", password: "fictional-password", rememberPassword: false });
        harness.ui.confirmIncompleteChapters.mockResolvedValue("retry");
        harness.dependencies.protectedChapterAuth.unlock = vi.fn(
            async (): Promise<ProtectedChapterUnlockResult> => ({
                kind: "unlocked",
                html: "<p>explicit retry body</p>"
            })
        );

        await harness.run(createOptions(tasks));

        expect(harness.ui.promptProtectedChapterPassword).toHaveBeenCalledTimes(3);
        expect(harness.ui.confirmIncompleteChapters).toHaveBeenCalledOnce();
        expect(harness.dependencies.protectedChapterAuth.unlock).toHaveBeenCalledOnce();
        expect(harness.exportData?.chapters[0].content).not.toContain("[章节缺失]");
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            readyChapterCount: 1,
            protectedDetectedCount: 1,
            protectedPendingCount: 0,
            protectedResolvedCount: 1,
            protectedSkippedCount: 0
        });
    });

    it("cancels cleanly while a protected retry prompt is pending", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => "<protected>password form</protected>");
        harness.dependencies.protectedChapterDetector.isProtected = () => true;
        harness.ui.promptProtectedChapterPassword
            .mockResolvedValueOnce({ action: "skip-current" })
            .mockImplementationOnce(
                (_prompt: ProtectedChapterPrompt, signal?: AbortSignal) =>
                    new Promise<ProtectedChapterDecision>((resolve) => {
                        if (signal?.aborted) {
                            resolve({ action: "cancel" });
                            return;
                        }
                        signal?.addEventListener("abort", () => resolve({ action: "cancel" }), { once: true });
                    })
            );

        const download = harness.run(createOptions(tasks));
        await vi.waitFor(() => expect(harness.ui.promptProtectedChapterPassword).toHaveBeenCalledTimes(2));

        harness.dependencies.cancellation.requestCancellation("flush");
        await download;

        expect(harness.exportData).toBeNull();
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            phase: "cancelled",
            cancellationRequested: true,
            protectedPendingCount: 0
        });
    });

    it("aborts protected authorization when its task is cancelled", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => "<protected>password form</protected>");
        harness.dependencies.protectedChapterDetector.isProtected = () => true;
        let cancelPendingAuthorization: (() => void) | undefined;
        harness.ui.promptProtectedChapterPassword.mockImplementationOnce(async () => {
            cancelPendingAuthorization = () => harness.dependencies.cancellation.requestCancellation("flush");
            return { action: "submit", password: "fictional-password", rememberPassword: false };
        });
        harness.dependencies.protectedChapterAuth.unlock = vi.fn(
            async (_task: DownloadTask, _password: string, signal?: AbortSignal) =>
                new Promise<ProtectedChapterUnlockResult>((_resolve, reject) => {
                    signal?.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), {
                        once: true
                    });
                })
        );

        const download = harness.run(createOptions(tasks));
        await vi.waitFor(() => expect(harness.dependencies.protectedChapterAuth.unlock).toHaveBeenCalledOnce());
        cancelPendingAuthorization?.();
        await download;

        expect(harness.dependencies.cancellation.requestCancellation).toHaveBeenCalledWith("flush");
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            phase: "cancelled",
            cancellationRequested: true,
            protectedPendingCount: 0
        });
    });

    it("starts resumed progress from valid cached chapters and only schedules missing chapters", async () => {
        const tasks = [createDownloadTask(0), createDownloadTask(1), createDownloadTask(2)];
        const harness = createHarness(
            new Map([
                [0, createChapter(0)],
                [1, createChapter(1)]
            ])
        );

        await harness.run(createOptions(tasks));

        expect(harness.fetcher.calls.map((task) => task.index)).toEqual([2]);
        expect(harness.processedIndexes).toEqual([2]);
        expect(harness.events.ofType("chapter-restored")).toHaveLength(2);
        expect(
            harness.ui.snapshots.find((snapshot) => snapshot.phase === "downloading" && snapshot.completedCount === 2)
        ).toMatchObject({ restoredCount: 2, readyChapterCount: 2 });
        expect(harness.dependencies.log).not.toHaveBeenCalledWith(
            expect.objectContaining({ code: "cache-restore-started", params: { count: 0 } })
        );
    });

    it("yields before the first cache hit and each remaining group of 25 hits", async () => {
        const tasks = Array.from({ length: 101 }, (_, index) => createDownloadTask(index));
        const chapters = new Map(Array.from({ length: 50 }, (_, i) => [2 * i + 1, createChapter(2 * i + 1)]));
        const harness = createHarness(chapters);
        const normalize = vi.spyOn(harness.dependencies.chapterProcessor, "normalizeCached");
        normalize.mockRejectedValueOnce(new MappingFontError("woff2-invalid", "woff2-signature-invalid"));
        const yields: number[] = [];
        harness.dependencies.scheduler.sleepWithAbort = async () => {
            if (harness.ui.snapshots.at(-1)?.phase === "restoring-cache") {
                yields.push(normalize.mock.calls.length);
            }
        };

        await harness.run(createOptions(tasks));

        expect(yields).toEqual([0, 25]);
        expect(normalize).toHaveBeenCalledTimes(50);
        expect(harness.result?.status).toBe("ready");
    });

    it.each([0, 25])("honors cancellation at the yield after %i cache hits", async (count) => {
        const tasks = Array.from({ length: 26 }, (_, index) => createDownloadTask(index));
        const chapters = new Map(tasks.map((task) => [task.index, createChapter(task.index)]));
        const harness = createHarness(chapters);
        const normalize = vi.spyOn(harness.dependencies.chapterProcessor, "normalizeCached");
        harness.dependencies.scheduler.sleepWithAbort = async () => {
            if (normalize.mock.calls.length === count) harness.dependencies.cancellation.requestCancellation();
        };

        await harness.run(createOptions(tasks));

        expect(normalize).toHaveBeenCalledTimes(count);
        expect(harness.fetcher.calls).toHaveLength(0);
        expect(harness.exportData).toBeNull();
        expect(harness.ui.snapshots).toContainEqual(expect.objectContaining({ phase: "cancelled" }));
    });

    it("asks for consent once and publishes a persistent summary for mapped chapters", async () => {
        const tasks = [createDownloadTask(0), createDownloadTask(1)];
        const harness = createHarness();
        harness.dependencies.chapterProcessor.process = async (_html, task) =>
            createMappedChapter(task.index, String(task.index + 1));

        await harness.run(createOptions(tasks));

        expect(harness.ui.confirmMappingFontDownload).toHaveBeenCalledOnce();
        expect(harness.ui.confirmMappingFontDownload).toHaveBeenCalledWith(
            expect.objectContaining({ task: tasks[0], chapterCount: 1, fontBytes: 64, inFlightLimit: 1 }),
            expect.any(AbortSignal)
        );
        expect(harness.ui.updateMappingFontWarning).toHaveBeenLastCalledWith({ chapterCount: 2, fontBytes: 128 });
        expect(harness.result?.status).toBe("ready");
    });

    it("stops without publishing export data when mapped chapter consent is rejected", async () => {
        const tasks = [createDownloadTask(0), createDownloadTask(1)];
        const harness = createHarness();
        harness.dependencies.chapterProcessor.process = async (_html, task) =>
            createMappedChapter(task.index, String(task.index + 1));
        harness.ui.confirmMappingFontDownload.mockResolvedValue(false);

        await harness.run(createOptions(tasks));

        expect(harness.fetcher.calls.map((task) => task.index)).toEqual([0]);
        expect(harness.exportData).toBeNull();
    });

    it("blocks export and reports chapters whose mapped font remains invalid after retry", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterProcessor.process = async () => {
            throw new MappingFontError("woff2-invalid", "woff2-signature-invalid");
        };

        await expect(harness.run(createOptions(tasks))).resolves.toMatchObject({
            status: "failed",
            failure: { kind: "mapping-font" }
        });

        expect(harness.result).toMatchObject({
            status: "failed",
            failure: {
                kind: "mapping-font",
                failures: [
                    expect.objectContaining({
                        task: tasks[0],
                        code: "woff2-invalid",
                        reason: "woff2-signature-invalid",
                        params: {}
                    })
                ]
            }
        });
        expect(harness.exportData).toBeNull();
    });

    it("retries an unexpected storage abort once and still completes", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        const putBatch = vi
            .fn()
            .mockRejectedValueOnce(new DOMException("transaction aborted", "AbortError"))
            .mockResolvedValueOnce(true);
        harness.dependencies.cache.putBatch = putBatch;

        await harness.run(createOptions(tasks));

        expect(putBatch).toHaveBeenCalledTimes(2);
        expect(harness.dependencies.log).toHaveBeenCalledWith(expect.objectContaining({ code: "cache-write-retry" }));
        expect(harness.result?.status).toBe("ready");
    });

    it("propagates a classified storage failure without turning it into user cancellation", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.cache.putBatch = vi.fn(async () => false);

        await expect(harness.run(createOptions(tasks))).resolves.toMatchObject({
            status: "failed",
            failure: { kind: "download", storageFailure: { reason: "ownership-lost", operation: "write" } }
        });

        expect(harness.dependencies.cancellation.requestCancellation).not.toHaveBeenCalled();
        expect(harness.exportData).toBeNull();
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            phase: "failed",
            storageFailure: { reason: "ownership-lost", operation: "write" }
        });
        expect(harness.events.ofType("cache-write-finished").at(-1)).toMatchObject({
            saved: false,
            failure: { reason: "ownership-lost", operation: "write" }
        });
        expect(harness.result).toMatchObject({
            status: "failed",
            failure: {
                kind: "download",
                code: "ownership-lost",
                params: { operation: "write" },
                storageFailure: expect.objectContaining({ reason: "ownership-lost", operation: "write" })
            }
        });
    });

    it("requires an explicit decision before exporting safe chapter placeholders", async () => {
        const tasks = [
            createDownloadTask(0, {
                title: "第 <script> 章",
                url: "https://www.esjzone.cc/forum/100/1.html?from=<unsafe>"
            })
        ];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => {
            throw new Error("offline");
        });

        await harness.run(createOptions(tasks));

        expect(harness.ui.confirmIncompleteChapters).toHaveBeenCalledOnce();
        expect(harness.ui.confirmIncompleteChapters).toHaveBeenCalledWith(
            { missingTasks: tasks, totalChapters: 1 },
            expect.any(AbortSignal)
        );
        expect(harness.exportData?.chapters[0].txtSegment).toContain("[章节缺失]");
        expect(harness.exportData?.chapters[0].txtSegment).toContain(
            "https://www.esjzone.cc/forum/100/1.html?from=%3Cunsafe%3E"
        );
        expect(harness.exportData?.chapters[0].content).toContain("第 &lt;script&gt; 章");
        expect(harness.exportData?.chapters[0].content).not.toContain("<script>");
        expect(harness.exportData?.exportContext.chapterSummary).toEqual({ totalCount: 1, missingCount: 1 });
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            phase: "export-ready",
            readyChapterCount: 0,
            failedCount: 1
        });
        expect(harness.events.ofType("incomplete-chapters-decided")).toEqual([
            expect.objectContaining({ decision: "export-with-placeholders", missingCount: 1 })
        ]);
    });

    it("recovers a missing chapter after the user requests another retry", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        const fetch = vi
            .fn()
            .mockRejectedValueOnce(new Error("main 1"))
            .mockRejectedValueOnce(new Error("main 2"))
            .mockRejectedValueOnce(new Error("main 3"))
            .mockRejectedValueOnce(new Error("automatic 1"))
            .mockRejectedValueOnce(new Error("automatic 2"))
            .mockRejectedValueOnce(new Error("automatic 3"))
            .mockResolvedValue("<p>recovered</p>");
        harness.dependencies.chapterFetcher.fetch = fetch;
        harness.ui.confirmIncompleteChapters.mockResolvedValue("retry");

        await harness.run(createOptions(tasks));

        expect(fetch).toHaveBeenCalledTimes(7);
        expect(harness.ui.confirmIncompleteChapters).toHaveBeenCalledOnce();
        expect(harness.exportData?.chapters[0].content).not.toContain("[章节缺失]");
        expect(harness.ui.snapshots.at(-1)).toMatchObject({ failedCount: 0, readyChapterCount: 1 });
        expect(harness.dependencies.log).toHaveBeenCalledWith({ code: "missing-chapter-retry-saved" });
    });

    it("offers another decision when an explicit retry still fails", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => {
            throw new Error("offline");
        });
        harness.ui.confirmIncompleteChapters
            .mockResolvedValueOnce("retry")
            .mockResolvedValueOnce("export-with-placeholders");

        await harness.run(createOptions(tasks));

        expect(harness.ui.confirmIncompleteChapters).toHaveBeenCalledTimes(2);
        expect(harness.events.ofType("incomplete-chapters-decided")).toEqual([
            expect.objectContaining({ decision: "retry", missingCount: 1 }),
            expect.objectContaining({ decision: "export-with-placeholders", missingCount: 1 })
        ]);
        expect(harness.exportData?.chapters[0].content).toContain("[章节缺失]");
    });

    it("keeps mapping font failures blocking after an explicit missing chapter retry", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi
            .fn()
            .mockRejectedValueOnce(new Error("main 1"))
            .mockRejectedValueOnce(new Error("main 2"))
            .mockRejectedValueOnce(new Error("main 3"))
            .mockRejectedValueOnce(new Error("automatic 1"))
            .mockRejectedValueOnce(new Error("automatic 2"))
            .mockRejectedValueOnce(new Error("automatic 3"))
            .mockResolvedValue("<p>mapped</p>");
        harness.dependencies.chapterProcessor.process = async () => {
            throw new MappingFontError("woff2-invalid", "woff2-signature-invalid");
        };
        harness.ui.confirmIncompleteChapters.mockResolvedValue("retry");

        await expect(harness.run(createOptions(tasks))).resolves.toMatchObject({
            status: "failed",
            failure: { kind: "mapping-font" }
        });

        expect(harness.ui.confirmIncompleteChapters).toHaveBeenCalledOnce();
        expect(harness.result).toMatchObject({
            status: "failed",
            failure: {
                kind: "mapping-font",
                failures: [
                    expect.objectContaining({
                        task: tasks[0],
                        code: "woff2-invalid",
                        reason: "woff2-signature-invalid",
                        params: {}
                    })
                ]
            }
        });
        expect(harness.exportData).toBeNull();
    });

    it("cancels and preserves the current cache when the user declines incomplete export", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => {
            throw new Error("offline");
        });
        harness.ui.confirmIncompleteChapters.mockResolvedValue("cancel");

        await harness.run(createOptions(tasks));

        expect(harness.dependencies.cancellation.requestCancellation).toHaveBeenCalledWith("flush");
        expect(harness.exportData).toBeNull();
        expect(harness.cacheClears).toHaveLength(0);
        expect(harness.ui.snapshots.at(-1)).toMatchObject({
            phase: "cancelled",
            cancellationOutcome: "saved",
            hasExportData: false
        });
    });

    it("settles an open incomplete chapter decision when cancellation wins the race", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterFetcher.fetch = vi.fn(async () => {
            throw new Error("offline");
        });
        harness.ui.confirmIncompleteChapters.mockImplementation(
            async (_detection, signal) =>
                new Promise<IncompleteChapterDecision>((resolve) => {
                    signal?.addEventListener("abort", () => resolve("cancel"), { once: true });
                })
        );

        const download = harness.run(createOptions(tasks));
        await vi.waitFor(() => expect(harness.ui.confirmIncompleteChapters).toHaveBeenCalledOnce());
        harness.dependencies.cancellation.requestCancellation("flush");
        await download;

        expect(harness.ui.snapshots.at(-1)).toMatchObject({ phase: "cancelled", cancellationOutcome: "saved" });
        expect(harness.exportData).toBeNull();
    });

    it("does not prompt for chapters that only retain image failures", async () => {
        const tasks = [createDownloadTask(0)];
        const harness = createHarness();
        harness.dependencies.chapterProcessor.process = async () => createChapter(0, { imageErrors: 1 });

        await harness.run(createOptions(tasks, { imageEnabled: true }));

        expect(harness.ui.confirmIncompleteChapters).not.toHaveBeenCalled();
        expect(harness.exportData?.chapters).toHaveLength(1);
    });
});

function createMappedChapter(index: number, family: string): Chapter {
    return createChapter(index, {
        content: `<section style="font-family: '${family}', sans-serif;"><p>Mapped body</p></section>`,
        mappingFont: {
            family,
            blob: new Blob([new Uint8Array(64)], { type: "font/woff2" }),
            mediaType: "font/woff2",
            sha256: family.padStart(64, "a")
        }
    });
}

function createOptions(tasks: DownloadTask[], overrides: Partial<DownloadOptions> = {}): DownloadOptions {
    return { ...createOptionsBase(tasks), ...overrides };
}

function createOptionsBase(tasks: DownloadTask[]) {
    return {
        bookId: "100",
        taskId: "task-100",
        bookName: "测试小说",
        rawBookName: "测试小说",
        author: "测试作者",
        introTxt: "测试简介\n",
        description: "测试描述",
        tags: [],
        pageUrl: "https://www.esjzone.cc/detail/100.html",
        sourcePageType: "detail" as const,
        imageEnabled: false,
        tasks
    };
}
