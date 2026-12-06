import type { Chapter } from "../content/model";
import { recoverChapter, type RecoveredChapter, type RecoveryBatch } from "../export/text-recovery";
import { GLYPH_RELEASE, installGlyphLibrary, openGlyphLibrary } from "../storage/glyph-library";
import { askRecovery, showRecoveryProgress } from "../ui/dialogs/recovery-prompt";
import { t } from "../ui/locale";
import { formatMappingFontBytes } from "../ui/messages/mapping-font";

// 章节对象属于原始结果，同一字库版本可跨格式复用；原结果释放时一起回收
const recovered = new WeakMap<Chapter, { version: string; entry: RecoveredChapter }>();

async function obtainGlyphLibrary(owner?: Element) {
    const installed = await openGlyphLibrary();
    if (installed) {
        return installed;
    }
    let failure = "";
    while (owner?.isConnected !== false) {
        const size = formatMappingFontBytes(GLYPH_RELEASE.bytes, 2);
        const accepted = await askRecovery(
            t(failure ? "recovery.installFailed" : "recovery.install"),
            [failure || t("recovery.installPrompt", { version: GLYPH_RELEASE.version, size })],
            [{ text: t(failure ? "recovery.retry" : "recovery.install"), value: true, primary: true }],
            owner
        );
        if (!accepted) {
            return null;
        }
        const progress = showRecoveryProgress(null, owner);
        try {
            if (progress.isCancelled()) {
                return null;
            }
            await installGlyphLibrary(progress.signal);
            const library = progress.isCancelled() ? null : await openGlyphLibrary();
            if (progress.isCancelled()) {
                library?.close();
                return null;
            }
            return library;
        } catch (error) {
            if (progress.isCancelled()) {
                return null;
            }
            failure = error instanceof Error ? error.message : String(error);
        } finally {
            progress.close();
        }
    }
    return null;
}

/**
 * 取得经用户同意的字库，按本次选章还原并在取消时释放字体解码资源
 */
export async function prepareTextRecovery(
    chapters: readonly Chapter[],
    owner?: Element
): Promise<RecoveryBatch | null> {
    const library = await obtainGlyphLibrary(owner);
    if (!library) {
        return null;
    }
    const { version } = library;
    const total = chapters.filter((c) => c.mappingFont && recovered.get(c)?.version !== version).length;
    const progress = total ? showRecoveryProgress(total, owner) : null;
    const isCancelled = () => progress?.isCancelled() ?? owner?.isConnected === false;
    const stop = () => library.close();
    progress?.signal.addEventListener("abort", stop, { once: true });
    try {
        let done = 0;
        const entries: RecoveredChapter[] = [];
        for (const [index, chapter] of chapters.entries()) {
            if (isCancelled()) {
                return null;
            }
            const cached = recovered.get(chapter);
            if (cached?.version === version) {
                entries.push(cached.entry);
            } else if (chapter.mappingFont) {
                progress?.update(done, chapter.title);
                const entry = await recoverChapter(chapter, (font, chars) => library.match(font, chars), index);
                if (isCancelled()) {
                    return null;
                }
                recovered.set(chapter, { version, entry });
                entries.push(entry);
                progress?.update(++done, chapter.title);
            } else {
                entries.push({ chapter, status: "ordinary", doubts: [] });
            }
        }
        return { version, entries };
    } catch (error) {
        if (isCancelled()) {
            return null;
        }
        throw error;
    } finally {
        progress?.signal.removeEventListener("abort", stop);
        progress?.close();
        library.close();
    }
}
