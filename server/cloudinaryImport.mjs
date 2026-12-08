import { CLOUDINARY_DELIVERY, cloudinaryList, listedOriginal, PORTFOLIO_TAGS, PUBLIC_IMAGES, staticRoot, cloudinaryOriginal } from "../src/publicMedia.mjs";
import { MAX_PHOTO_BYTES, photoType } from "../src/mediaSchema.mjs";
import { photoRoot, sha256 } from "./photos.mjs";

async function readUrl(url, signal = AbortSignal.timeout(60_000)) {
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) throw new Error(`Cloudinary responded with HTTP ${response.status}.`);
  return response;
}

export function normalizeCloudinaryOriginal(raw) {
  const prefix = `${CLOUDINARY_DELIVERY}/upload/`;
  if (typeof raw !== "string" || !raw.startsWith(prefix)) throw new Error("Unexpected Cloudinary delivery URL.");
  const url = new URL(raw);
  if (!url.href.startsWith(prefix) || url.search || url.hash) throw new Error("Invalid Cloudinary delivery URL.");
  const path = url.href.slice(prefix.length)
    .replace(/^(?:(?:(?:f|q|c|w|h|fl)_[a-z0-9:.,_-]+)\/)+/i, "");
  const filename = decodeURIComponent(path.split("/").at(-1));
  const type = photoType(filename);
  if (!type) throw new Error("Unsupported Cloudinary image format.");
  return { url: cloudinaryOriginal(path), filename, type };
}

export async function publicInventory() {
  const collections = {};
  const items = new Map(Object.entries(PUBLIC_IMAGES).map(([alias, path]) => {
    const root = staticRoot(alias);
    return [root, { ...normalizeCloudinaryOriginal(cloudinaryOriginal(path)), root }];
  }));
  for (const tag of PORTFOLIO_TAGS) {
    const list = await (await readUrl(cloudinaryList(tag))).json();
    if (!Array.isArray(list.resources) || list.resources.length > 1000) throw new Error(`Invalid Cloudinary collection ${tag}.`);
    collections[tag] = list.resources.map(resource => {
      if (typeof resource.public_id !== "string" || !Number.isSafeInteger(resource.version)) {
        throw new Error(`Invalid Cloudinary resource in ${tag}.`);
      }
      const source = normalizeCloudinaryOriginal(listedOriginal(resource));
      const id = sha256(source.url).slice(0, 32);
      const root = photoRoot(id);
      items.set(root, { ...source, root });
      return { id, filename: source.filename };
    });
  }
  return { items: [...items.values()], collections };
}

export function privateCandidate(snapshot, photo) {
  const source = normalizeCloudinaryOriginal(photo.downloadUrl || photo.url);
  if (typeof photo.publicId !== "string" || !photo.publicId.length || photo.publicId.length > 250) {
    throw new Error("Invalid legacy photo ID.");
  }
  const filename = source.type === "image/heic" && photo.filename
    ? photo.filename.replace(/\.(?:jpg|jpeg)$/i, ".heic")
    : photo.filename || source.filename;
  const id = sha256(JSON.stringify([snapshot.id, snapshot.createTime.seconds, snapshot.createTime.nanoseconds,
    photo.publicId, source.url, filename])).slice(0, 32);
  return { ...source, filename, id, root: photoRoot(id) };
}

export async function downloadCloudinary(item) {
  const response = await readUrl(item.url);
  const size = Number(response.headers.get("content-length"));
  if (size > MAX_PHOTO_BYTES) throw new Error("Cloudinary original exceeds 50 MB.");
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PHOTO_BYTES) throw new Error("Cloudinary original exceeds 50 MB.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return { bytes: Buffer.concat(chunks, total), type: item.type, filename: item.filename };
}
