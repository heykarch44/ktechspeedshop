/**
 * Build responsive WebP (and a JPEG fallback) from catalog cover images.
 * Never upscales. Always reads the current file at the catalog path
 * (restored originals when we have them), never a previously compressed derivative.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDTHS = [480, 800, 1200, 1600, 2400, 3200];
const FALLBACK_MAX = 2560;
const outDir = path.join(root, "public", "images", "opt");
const manifestPath = path.join(root, "src", "data", "image-manifest.json");

function imagePathsFrom(file) {
  const text = fs.readFileSync(file, "utf8");
  return [...text.matchAll(/\/images\/[A-Za-z0-9_./-]+/g)].map((m) => m[0]);
}

function coversFromCatalog() {
  const files = [
    path.join(root, "src", "data", "catalog.ts"),
    path.join(root, "src", "data", "site.ts"),
  ];
  const covers = files.flatMap(imagePathsFrom);
  return [...new Set(covers)].filter((src) => fs.existsSync(publicFile(src)));
}

function publicFile(src) {
  if (!src.startsWith("/")) throw new Error(`Expected root-relative cover, got ${src}`);
  return path.join(root, "public", src.replaceAll("/", path.sep));
}

/** Prefer a restored camera original when one exists under assets/originals. */
function sourceFile(src) {
  const underImages = src.replace(/^\/images\//, "");
  const original = path.join(root, "assets", "originals", underImages.replaceAll("/", path.sep));
  if (fs.existsSync(original)) return original;
  return publicFile(src);
}

function basenameNoExt(src) {
  return path.basename(src, path.extname(src));
}

function widthsFor(nativeWidth) {
  const list = WIDTHS.filter((w) => w < nativeWidth);
  list.push(nativeWidth);
  return [...new Set(list)].sort((a, b) => a - b);
}

function needsRebuild(dest, input) {
  return !fs.existsSync(dest) || fs.statSync(input).mtimeMs > fs.statSync(dest).mtimeMs;
}

async function processOne(src) {
  const input = sourceFile(src);
  const publicPath = publicFile(src);
  const img = sharp(input, { failOn: "none" });
  const meta = await img.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) {
    console.warn(`[optimize-images] no dimensions for ${src}`);
    return null;
  }

  const stem = basenameNoExt(src);
  const isPhoto = [".jpg", ".jpeg", ".tif", ".tiff"].includes(path.extname(src).toLowerCase())
    || src.includes("/builds/")
    || src.includes("/shop/")
    || src.includes("/journal/");
  const webpQuality = isPhoto ? 88 : 90;

  const srcsetParts = [];
  for (const w of widthsFor(width)) {
    const file = `${stem}-${w}.webp`;
    const dest = path.join(outDir, file);
    if (needsRebuild(dest, input)) {
      await sharp(input, { failOn: "none" })
        .rotate()
        .resize({ width: w, withoutEnlargement: true })
        .webp({ quality: webpQuality, effort: 5, smartSubsample: false })
        .toFile(dest);
    }
    srcsetParts.push(`/images/opt/${file} ${w}w`);
  }

  const fbW = Math.min(width, FALLBACK_MAX);
  const fbFile = `${stem}-${fbW}.jpg`;
  const fbDest = path.join(outDir, fbFile);
  if (needsRebuild(fbDest, input)) {
    await sharp(input, { failOn: "none" })
      .rotate()
      .resize({ width: fbW, withoutEnlargement: true })
      .jpeg({ quality: 92, mozjpeg: true })
      .toFile(fbDest);
  }
  const fbMeta = await sharp(fbDest).metadata();

  if (path.resolve(input) !== path.resolve(publicPath) && width > FALLBACK_MAX) {
    const pubMeta = fs.existsSync(publicPath) ? await sharp(publicPath, { failOn: "none" }).metadata() : {};
    if ((pubMeta.width ?? 0) > FALLBACK_MAX || needsRebuild(publicPath, input)) {
      await sharp(input, { failOn: "none" })
        .rotate()
        .resize({ width: FALLBACK_MAX, withoutEnlargement: true })
        .jpeg({ quality: 92, mozjpeg: true })
        .toFile(publicPath);
    }
  }

  return {
    src: `/images/opt/${fbFile}`,
    original: src,
    width: fbMeta.width ?? fbW,
    height: fbMeta.height ?? Math.round((height / width) * fbW),
    nativeWidth: width,
    nativeHeight: height,
    webpSrcset: srcsetParts.join(", "),
  };
}

fs.mkdirSync(outDir, { recursive: true });
const covers = coversFromCatalog();
const manifest = {};
for (const src of covers) {
  const entry = await processOne(src);
  if (entry) {
    manifest[src] = entry;
    console.log(`  ${src}  ${entry.nativeWidth}x${entry.nativeHeight}`);
  }
}

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`[optimize-images] ${Object.keys(manifest).length} images`);
