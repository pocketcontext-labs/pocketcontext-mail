import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { posix, relative, resolve } from "node:path";
import { deflateRawSync } from "node:zlib";

const devHotReload = process.env.DEV_HOT_RELOAD === "1" ? "1" : "0";
const define = {
  "process.env.DEV_HOT_RELOAD": JSON.stringify(devHotReload),
};

function resolveExtensionVersions(baseVersion) {
  const rawEnv = String(process.env.EXTENSION_VERSION ?? "").trim();
  if (!rawEnv) {
    return { version: baseVersion, versionName: undefined };
  }
  const cleanRaw = rawEnv.replace(/^v(?=\d)/i, "");
  // Chrome manifest.version accepts 1 to 4 dot-separated integers (0..65535).
  const match = cleanRaw.match(/^(\d+(?:\.\d+){0,3})/);
  if (!match) {
    return { version: baseVersion, versionName: cleanRaw };
  }
  const sanitized = match[1]
    .split(".")
    .map((part) => {
      const n = Number.parseInt(part, 10);
      return String(Number.isFinite(n) ? Math.max(0, Math.min(65535, n)) : 0);
    })
    .join(".");
  const versionName = cleanRaw !== sanitized ? cleanRaw : undefined;
  return { version: sanitized, versionName };
}

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(rootDir, currentDir = rootDir) {
  const out = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const abs = resolve(currentDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(rootDir, abs));
    } else if (entry.isFile()) {
      const rel = relative(rootDir, abs).split(/[\\/]+/).join(posix.sep);
      out.push({ abs, rel });
    }
  }
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

function buildDeterministicZip(srcDir) {
  const files = collectFiles(srcDir);
  if (files.length === 0) {
    throw new Error(`No files found in ${srcDir} to zip.`);
  }

  // Fixed DOS timestamp: 1980-01-01 00:00:00
  const DOS_TIME = 0x0000;
  const DOS_DATE = 0x0021;
  const UTF8_FLAG = 0x0800;
  const VERSION_NEEDED = 20;
  const VERSION_MADE_BY = (3 << 8) | 20; // Unix + ZIP 2.0
  const UNIX_FILE_ATTRS = (0o100644 << 16) >>> 0;

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const raw = readFileSync(file.abs);
    const nameBuf = Buffer.from(file.rel, "utf8");
    const checksum = crc32(raw);
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(VERSION_NEEDED, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DOS_TIME, 10);
    localHeader.writeUInt16LE(DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(VERSION_MADE_BY, 4);
    centralHeader.writeUInt16LE(VERSION_NEEDED, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_TIME, 12);
    centralHeader.writeUInt16LE(DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(UNIX_FILE_ATTRS, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/icons", { recursive: true });

for (const sz of [16, 48, 128]) {
  const src = `icons/icon${sz}.png`;
  if (!existsSync(src)) {
    throw new Error(`Missing ${src}; generate extension/icons/icon${sz}.png first.`);
  }
  cpSync(src, `dist/icons/icon${sz}.png`);
}

// Build passive content script as IIFE so it never leaks globals into Gmail Web.
await esbuild.build({
  entryPoints: {
    content: "src/content.ts",
  },
  bundle: true,
  format: "iife",
  target: "chrome120",
  outdir: "dist",
  minify: false,
  minifySyntax: true,
  sourcemap: false,
  define,
});

// Build service worker and popup as ESM modules.
await esbuild.build({
  entryPoints: {
    background: "src/background.ts",
    popup: "src/popup.ts",
  },
  bundle: true,
  format: "esm",
  target: "chrome120",
  outdir: "dist",
  minify: false,
  minifySyntax: true,
  sourcemap: false,
  define,
});

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const { version, versionName } = resolveExtensionVersions(String(manifest.version || "0.6.2"));
manifest.version = version;
if (versionName) {
  manifest.version_name = versionName;
} else {
  delete manifest.version_name;
}
writeFileSync("dist/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
cpSync("src/popup.html", "dist/popup.html");

mkdirSync("bundle", { recursive: true });
const zipBuf = buildDeterministicZip("dist");
if (
  zipBuf.length < 22 ||
  zipBuf.readUInt32LE(0) !== 0x04034b50 ||
  zipBuf.readUInt32LE(zipBuf.length - 22) !== 0x06054b50
) {
  throw new Error("Generated bundle/extension.zip failed ZIP structure validation.");
}
const zipPath = "bundle/extension.zip";
writeFileSync(zipPath, zipBuf);
const writtenSize = statSync(zipPath).size;
if (writtenSize === 0 || writtenSize !== zipBuf.length) {
  throw new Error(`Generated ${zipPath} has unexpected size: ${writtenSize}`);
}
const sha256 = createHash("sha256").update(zipBuf).digest("hex");

console.log(
  `Built PocketContext Mail Chrome extension v${manifest.version}${manifest.version_name ? ` (${manifest.version_name})` : ""} into extension/dist/ and extension/${zipPath} (${writtenSize} bytes, sha256=${sha256}, DEV_HOT_RELOAD=${devHotReload})`,
);
