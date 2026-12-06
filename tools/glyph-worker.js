import { unzipSync } from "fflate";
import { matchGlyphs } from "./glyph-matcher.js";

let profiles;

self.onmessage = async ({ data }) => {
    const { id } = data;
    try {
        if (data.archive) {
            const files = unzipSync(new Uint8Array(data.archive), { filter: ({ name }) => name === "profiles.json" });
            profiles = JSON.parse(new TextDecoder().decode(files["profiles.json"]));
            self.postMessage({ id, result: Array.isArray(profiles) && profiles.length > 0 ? true : null });
            return;
        }
        const result = await matchGlyphs(new Uint8Array(await data.font.arrayBuffer()), data.characters, profiles);
        self.postMessage({ id, result });
    } catch {
        self.postMessage({ id, result: null });
    }
};
