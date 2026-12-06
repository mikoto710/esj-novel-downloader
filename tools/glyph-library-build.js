import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import JSZip from "jszip";
import getMeta from "../script-meta.js";

const profilesArchive = "resources/glyph-index.zip";
const releaseModule = "src/storage/glyph-release.ts";
const archiveDate = new Date("2000-01-01T00:00:00Z");

const licenses = {
    "ESJ-Novel-Downloader.txt": "LICENSE",
    "fontkit.txt": "node_modules/fontkit/LICENSE",
    "fflate.txt": "node_modules/fflate/LICENSE",
    "restructure.txt": "node_modules/restructure/LICENSE",
    "unicode-properties.txt": "node_modules/unicode-properties/LICENSE",
    "unicode-trie.txt": "node_modules/unicode-trie/LICENSE",
    "Unicode.txt": "tools/glyph-licenses/Unicode.txt",
    "Brotli.txt": "tools/glyph-licenses/Brotli.txt",
    "Apache-2.0.txt": "tools/glyph-licenses/Apache-2.0.txt"
};

const { version, namespace } = getMeta();
const worker = await build({
    entryPoints: ["tools/glyph-worker.js"],
    platform: "browser",
    format: "iife",
    target: "es2020",
    bundle: true,
    minify: true,
    write: false
});

const reference = await JSZip.loadAsync(await readFile(profilesArchive));
const profiles = reference.file("profiles.json");
if (!profiles) {
    throw new Error("Glyph index is missing profiles.json");
}

const zip = new JSZip();
const entry = { date: archiveDate, createFolders: false };
zip.file("manifest.json", JSON.stringify({ format: 1, version }), entry);
zip.file("profiles.json", await profiles.async("uint8array"), entry);
zip.file("worker.js", worker.outputFiles[0].contents, entry);
for (const [name, source] of Object.entries(licenses)) {
    zip.file(`LICENSES/${name}`, await readFile(source), entry);
}
const archive = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });

const fileName = `esj-glyph-library-${version}.zip`;
const url = `${namespace}/releases/download/v${version}/${fileName}`;
const sha256 = createHash("sha256").update(archive).digest("hex");
const source = `// 由 npm run build:glyph 生成
export const GLYPH_RELEASE = {
    version: ${JSON.stringify(version)},
    bytes: ${archive.byteLength},
    sha256: "${sha256}",
    url: ${JSON.stringify(url)}
};
`;

const verifyRelease = process.argv.includes("--check");
if (verifyRelease && (await readFile(releaseModule, "utf8")).replaceAll("\r\n", "\n") !== source) {
    throw new Error("字库发行信息与 ZIP 不符，请运行 npm run build:glyph 并提交更新");
}

await mkdir("dist", { recursive: true });
await writeFile(`dist/${fileName}`, archive);
if (!verifyRelease) {
    await writeFile(releaseModule, source);
}
