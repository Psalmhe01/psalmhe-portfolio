import { createHash } from "node:crypto";
import sharp from "sharp";

const MAX_PIXELS = 64_000_000;
const PRIVATE_CACHE = "private, max-age=300";
const PUBLIC_CACHE = "public, max-age=31536000, immutable";

export class InvalidImageError extends Error {}

export const sha256 = value => createHash("sha256").update(value).digest("hex");
export const uploadKey = id => `pending/${id}`;
export const photoRoot = id => `photos/${id}`;
export const variants = root => ({
  original: `${root}/original`, preview: `${root}/preview.webp`, thumbnail: `${root}/thumbnail.webp`,
});
export const signedExpiry = seconds => Date.now() + seconds * 1000;

export async function makeDerivatives(bytes, type) {
  let source = sharp(bytes, { limitInputPixels: MAX_PIXELS });
  const metadata = await source.metadata();
  const allowed = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp", "image/heic": "heif" };
  if (metadata.format !== allowed[type] || !metadata.width || !metadata.height) throw new Error("Invalid photo format.");
  const { width, height } = metadata.autoOrient ?? metadata;
  if (width * height > MAX_PIXELS) throw new Error("Photo exceeds the pixel limit.");
  if (type === "image/heic") {
    const { default: decode } = await import("heic-decode");
    // libheif applies the container's orientation while decoding the primary image.
    const image = await decode({ buffer: bytes });
    source = sharp(image.data, {
      raw: { width: image.width, height: image.height, channels: 4 }, limitInputPixels: MAX_PIXELS,
    });
  } else {
    source = source.autoOrient();
  }

  const preview = await source.clone().resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  const thumbnail = await source.resize({ width: 400, withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
  return { preview, thumbnail, width, height };
}

function attachment(filename) {
  const escaped = encodeURIComponent(filename.toWellFormed()).replace(/['()*]/g,
    character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="photo"; filename*=UTF-8''${escaped}`;
}

export async function storePhoto(storage, bucket, root, { bytes, type, filename, isPublic = false }) {
  let processed;
  try {
    processed = await makeDerivatives(bytes, type);
  } catch (error) {
    throw new InvalidImageError("Unable to decode the original image.", { cause: error });
  }
  const { preview, thumbnail, width, height } = processed;
  const keys = variants(root);
  const images = { original: bytes, preview, thumbnail };
  const hashes = Object.fromEntries(Object.entries(images).map(([name, data]) => [name, sha256(data)]));
  const writes = await Promise.allSettled(Object.entries(images).map(([name, data]) => storage.write(bucket, keys[name], data, {
    type: name === "original" ? type : "image/webp",
    disposition: name === "original" ? attachment(filename) : undefined,
    cacheControl: isPublic ? PUBLIC_CACHE : PRIVATE_CACHE,
    metadata: { sha256: hashes[name] },
  })));
  const failed = writes.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
  return { width, height, hashes };
}
