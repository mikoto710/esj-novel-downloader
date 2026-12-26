import { createStorageError } from "../storage/cache/storage-error";
import type { DownloadCancellationMode, DownloadCancellationPort, DownloadSchedulerPort } from "./contracts";

export const CANCELLATION_CACHE_FLUSH_TIMEOUT_MS = 10_000;

/**
 * 为单次下载创建取消控制器，首次取消后只允许从保存升级为丢弃
 */
export function createDownloadCancellation(): DownloadCancellationPort {
    const controller = new AbortController();
    const listeners = new Set<(mode: DownloadCancellationMode) => void>();
    let requestedAt: number | null = null;
    let mode: DownloadCancellationMode = "flush";
    return {
        signal: controller.signal,
        get mode() {
            return mode;
        },
        get requestedAt() {
            return requestedAt;
        },
        isCancellationRequested: () => requestedAt !== null,
        requestCancellation(next = "flush") {
            if (requestedAt !== null && (mode === "discard" || next !== "discard")) {
                return;
            }

            // 先固定意图再中止网络；缓存 writer 使用独立信号完成有界保存
            mode = next;
            requestedAt ??= Date.now();
            controller.abort();
            listeners.forEach((listener) => listener(mode));
        },
        subscribeCancellation(listener) {
            listeners.add(listener);
            if (requestedAt !== null) {
                listener(mode);
            }
            return () => listeners.delete(listener);
        }
    };
}

/**
 * 从首次取消计时，允许调用方停止等待未返回的操作
 */
export function createCancellationDeadline(
    cancellation: DownloadCancellationPort,
    schedule: DownloadSchedulerPort["schedule"]
) {
    const controller = new AbortController();
    const { signal } = controller;
    const requestSignal = cancellation.signal;
    let cancelTimer: (() => void) | undefined;
    const start = () => {
        if (cancelTimer || signal.aborted) {
            return;
        }
        const now = Date.now();
        const remaining = (cancellation.requestedAt ?? now) + CANCELLATION_CACHE_FLUSH_TIMEOUT_MS - now;
        const expire = () => controller.abort(createStorageError("flush-timeout", "flush"));
        if (remaining <= 0) {
            expire();
        } else {
            cancelTimer = schedule(remaining, expire);
        }
    };
    const unsubscribe = requestSignal
        ? () => requestSignal.removeEventListener("abort", start)
        : cancellation.subscribeCancellation(start);
    if (requestSignal?.aborted) {
        start();
    } else {
        requestSignal?.addEventListener("abort", start, { once: true });
    }

    return {
        signal,
        async wait<T>(pending: Promise<T>): Promise<T> {
            let onDeadline!: () => void;
            const expired = new Promise<never>((_resolve, reject) => {
                onDeadline = () => reject(signal.reason);
                if (signal.aborted) {
                    onDeadline();
                } else {
                    signal.addEventListener("abort", onDeadline, { once: true });
                }
            });
            try {
                return await Promise.race([expired, pending]);
            } finally {
                signal.removeEventListener("abort", onDeadline);
            }
        },
        dispose(): void {
            unsubscribe();
            cancelTimer?.();
        }
    };
}

export type CancellationDeadline = ReturnType<typeof createCancellationDeadline>;
