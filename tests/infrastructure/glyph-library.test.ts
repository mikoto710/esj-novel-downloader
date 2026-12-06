import { createHash } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUserscriptApiMocks } from "../support/gm";

async function buildRelease(version: string, manifestVersion = version) {
    const zip = new JSZip();
    zip.file("manifest.json", JSON.stringify({ format: 1, version: manifestVersion }));
    zip.file("profiles.json", JSON.stringify([{ test: true }]));
    zip.file("worker.js", "self.onmessage = () => {}");
    const archive = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    return {
        archive,
        metadata: {
            version,
            bytes: archive.byteLength,
            sha256: createHash("sha256").update(new Uint8Array(archive)).digest("hex"),
            url: `https://example.test/releases/v${version}.zip`
        }
    };
}

type Release = Awaited<ReturnType<typeof buildRelease>>;

async function useRelease(release: Release) {
    vi.resetModules();
    vi.doMock("../../src/storage/glyph-release", () => ({ GLYPH_RELEASE: release.metadata }));
    return import("../../src/storage/glyph-library");
}

function serveRelease(archive: ArrayBuffer, status = 200) {
    vi.stubGlobal(
        "GM_xmlhttpRequest",
        vi.fn((request: Tampermonkey.Request<unknown>) => {
            const response: Tampermonkey.Response<unknown> = {
                status,
                statusText: status === 200 ? "OK" : "Failed",
                response: new Blob([archive]),
                responseText: "",
                responseXML: null,
                responseHeaders: "",
                finalUrl: String(request.url),
                readyState: 4,
                context: undefined
            };
            request.onload?.call(response, response);
            return { abort() {} };
        })
    );
}

describe("glyph library installation", () => {
    beforeEach(() => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("navigator", {
            locks: {
                request: (
                    _name: string,
                    optionsOrAction: LockOptions | (() => Promise<unknown>),
                    action?: () => Promise<unknown>
                ) => {
                    if (typeof optionsOrAction === "function") {
                        return optionsOrAction();
                    }
                    optionsOrAction.signal?.throwIfAborted();
                    return action!();
                }
            }
        });
        const { setValue } = getUserscriptApiMocks();
        vi.stubGlobal("GM", { setValue });
    });

    it("persists a verified release until removed", async () => {
        const release = await buildRelease("1.5.4");
        const library = await useRelease(release);
        expect(await library.getInstalledGlyphLibrary()).toBeNull();

        try {
            serveRelease(release.archive);
            await library.installGlyphLibrary();
            expect(await library.getInstalledGlyphLibrary()).toEqual({
                version: "1.5.4",
                bytes: release.archive.byteLength
            });
        } finally {
            await library.removeGlyphLibrary();
        }
        expect(await library.getInstalledGlyphLibrary()).toBeNull();
    });

    it("keeps the installed version when an update is corrupted and accepts a valid retry", async () => {
        const previous = await buildRelease("1.5.4");
        const current = await buildRelease("1.5.5");

        const initial = await useRelease(previous);
        serveRelease(previous.archive);
        await initial.installGlyphLibrary();
        expect(GM_xmlhttpRequest).toHaveBeenCalledWith(expect.objectContaining({ url: previous.metadata.url }));

        const library = await useRelease(current);
        try {
            const tampered = current.archive.slice(0);
            new Uint8Array(tampered)[0] = 0;
            serveRelease(tampered);
            await expect(library.installGlyphLibrary()).rejects.toThrow(/checksum/);
            const offline = await library.openGlyphLibrary();
            expect(offline?.version).toBe("1.5.4");

            serveRelease(current.archive);
            await library.installGlyphLibrary();
            expect(GM_xmlhttpRequest).toHaveBeenCalledWith(expect.objectContaining({ url: current.metadata.url }));
            expect((await library.getInstalledGlyphLibrary())?.version).toBe("1.5.5");
            expect(offline?.version).toBe("1.5.4");
            offline?.close();
        } finally {
            await library.removeGlyphLibrary();
        }
    });

    it("rejects a download of the wrong size or manifest version", async () => {
        const release = await buildRelease("1.5.4", "1.5.3");
        const library = await useRelease(release);

        serveRelease(release.archive.slice(1));
        await expect(library.installGlyphLibrary()).rejects.toThrow(/size/);

        serveRelease(release.archive);
        await expect(library.installGlyphLibrary()).rejects.toThrow(/manifest/);

        expect(await library.getInstalledGlyphLibrary()).toBeNull();
    });

    it("can cancel an active library download and try again", async () => {
        const release = await buildRelease("1.5.4");
        const library = await useRelease(release);
        const started = Promise.withResolvers<void>();
        const abort = vi.fn();
        vi.stubGlobal(
            "GM_xmlhttpRequest",
            vi.fn(() => {
                started.resolve();
                return { abort };
            })
        );

        const controller = new AbortController();
        const install = library.installGlyphLibrary(controller.signal);
        await started.promise;
        controller.abort();
        await expect(install).rejects.toThrow();
        expect(abort).toHaveBeenCalledOnce();
        expect(await library.getInstalledGlyphLibrary()).toBeNull();

        try {
            serveRelease(release.archive);
            await library.installGlyphLibrary();
            expect((await library.getInstalledGlyphLibrary())?.version).toBe("1.5.4");
        } finally {
            await library.removeGlyphLibrary();
        }
    });
});
