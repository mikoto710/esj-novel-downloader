export type GlyphMatcher = (font: Blob, characters: string) => Promise<Record<string, string | null> | null>;

type WorkerRequest = { archive: ArrayBuffer } | { font: Blob; characters: string };

type WorkerResult = true | Awaited<ReturnType<GlyphMatcher>>;

const workerTimeout = 60_000;

/**
 * 启动已校验的离线 Worker，初始化与匹配失败时返回 null
 */
export async function startGlyphWorker(
    source: Uint8Array,
    archive: ArrayBuffer,
    signal: AbortSignal
): Promise<GlyphMatcher | null> {
    const url = URL.createObjectURL(new Blob([new Uint8Array(source)], { type: "text/javascript" }));
    try {
        const worker = new Worker(url);
        const pending = new Map<number, (result: WorkerResult) => void>();
        let sequence = 0;
        let stopped = false;

        const stop = () => {
            if (stopped) {
                return;
            }
            stopped = true;
            signal.removeEventListener("abort", stop);
            worker.terminate();
            for (const resolve of pending.values()) {
                resolve(null);
            }
            pending.clear();
        };

        worker.onmessage = ({ data }: MessageEvent<{ id: number; result: WorkerResult }>) => {
            pending.get(data.id)?.(data.result);
            pending.delete(data.id);
        };
        worker.onerror = stop;
        worker.onmessageerror = stop;
        signal.addEventListener("abort", stop, { once: true });

        const request = (message: WorkerRequest): Promise<WorkerResult> => {
            if (stopped) {
                return Promise.resolve(null);
            }
            return new Promise((resolve) => {
                const id = ++sequence;
                const timer = setTimeout(stop, workerTimeout);
                pending.set(id, (result) => {
                    clearTimeout(timer);
                    resolve(result);
                });
                try {
                    const transfer = "archive" in message ? [message.archive] : [];
                    worker.postMessage({ id, ...message }, transfer);
                } catch {
                    stop();
                }
            });
        };

        if ((await request({ archive })) !== true) {
            stop();
            return null;
        }
        return async (font, characters) => {
            const result = await request({ font, characters });
            return result === true ? null : result;
        };
    } finally {
        URL.revokeObjectURL(url);
    }
}
