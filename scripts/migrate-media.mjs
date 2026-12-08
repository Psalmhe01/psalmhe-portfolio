import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createR2 } from "../server/r2.mjs";
import { firebaseServices } from "../server/firebase.mjs";
import { processDeletion } from "../server/media.mjs";
import { rewriteGalleryMedia } from "../server/migration.mjs";
import { downloadCloudinary, privateCandidate, publicInventory } from "../server/cloudinaryImport.mjs";
import { photoRoot, sha256, storePhoto, uploadKey, variants } from "../server/photos.mjs";
import { manifestKey } from "../src/publicMedia.mjs";
import { MAX_PHOTO_BYTES, MEDIA_ID_PATTERN } from "../src/mediaSchema.mjs";

const { values, positionals: [command, ...extra] } = parseArgs({ allowPositionals: true, options: {
  scope: { type: "string", default: "all" }, journal: { type: "string", default: ".r2-migration.json" },
  apply: { type: "boolean" }, "pending-only": { type: "boolean" },
} });

const actions = ["inventory", "copy", "verify", "cutover", "rollback", "cleanup"];
const publicBucket = process.env.R2_PUBLIC_BUCKET;
const privateBucket = process.env.R2_PRIVATE_BUCKET;
const includePublic = values.scope !== "private";
const includePrivate = values.scope !== "public";
const journalPath = resolve(values.journal);
let storage;
let db;

function checkCommands() {
  if (extra.length || !actions.includes(command) || !["public", "private", "all"].includes(values.scope)) {
    throw new Error("Usage: migrate-media <inventory|copy|verify|cutover|rollback|cleanup> [--scope public|private|all] [--journal FILE] [--apply] [--pending-only]");
  }
  if (values["pending-only"] && (command !== "copy" || values.scope !== "private")) {
    throw new Error("--pending-only applies to private copy only. Use verify to check all recorded copies.");
  }
  if (["copy", "cutover", "rollback", "cleanup"].includes(command) && !values.apply) {
    throw new Error(`${command} writes data. Run inventory first and pass --apply to proceed.`);
  }
  if (["cutover", "rollback", "cleanup"].includes(command) && values.scope !== "private") {
    throw new Error(`${command} requires --scope private.`);
  }
  if (publicBucket && publicBucket === privateBucket) throw new Error("Public and private R2 buckets must be distinct.");
}

async function galleries() {
  return (await db.collection("galleries").get()).docs.filter(snapshot => !snapshot.data().redirectTo);
}

function legacyPhotos(snapshot) {
  return (snapshot.data().photos || []).filter(photo => !photo.mediaId);
}

function galleryCandidates(snapshots) {
  return snapshots.flatMap(snapshot => legacyPhotos(snapshot).map(photo => privateCandidate(snapshot, photo)));
}

async function loadJournal() {
  const target = { publicBucket, privateBucket, accountId: process.env.R2_ACCOUNT_ID, projectId: process.env.FIREBASE_PROJECT_ID };
  let previous;
  try {
    previous = JSON.parse(await readFile(journalPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { version: 1, target, public: {}, private: {}, manifests: {} };
  }
  if (previous.version !== 1) throw new Error("Unsupported migration journal.");
  for (const [name, value] of Object.entries(target)) {
    if (previous.target[name] && value && previous.target[name] !== value) {
      throw new Error(`The journal has a different ${name}.`);
    }
    if (value) previous.target[name] = value;
  }
  return previous;
}

async function saveJournal(journal) {
  const temporary = `${journalPath}.tmp`;
  await writeFile(temporary, JSON.stringify(journal, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, journalPath);
}

async function verifyPhoto(bucket, root, recorded) {
  if (!recorded) throw new Error("A photo is missing from the copy journal. Run copy first.");
  await Promise.all(Object.entries(variants(root)).map(async ([name, key]) => {
    const { bytes, type, disposition } = await storage.read(bucket, key, MAX_PHOTO_BYTES);
    if (recorded.hashes[name] !== sha256(bytes) ||
        (name === "original" ? (type !== recorded.type || !disposition?.startsWith("attachment;")) : type !== "image/webp")) {
      throw new Error("R2 photo failed integrity verification.");
    }
  }));
}

const COPY_BATCH_SIZE = 4;

async function copyPhoto(item, bucket, scope, journal) {
  const source = sha256(item.url);
  const recorded = journal[scope][item.root];
  if (recorded?.source === source) {
    try {
      await verifyPhoto(bucket, item.root, recorded);
      return null;
    } catch {
      // Repair missing or incorrect objects before opening them to readers.
    }
  }
  const original = await downloadCloudinary(item);
  const result = await storePhoto(storage, bucket, item.root, { ...original, isPublic: scope === "public" });
  const next = { ...result, type: item.type, source };
  await verifyPhoto(bucket, item.root, next);
  return next;
}

async function copyPhotos(items, bucket, scope, journal) {
  const failures = [];
  for (let offset = 0; offset < items.length; offset += COPY_BATCH_SIZE) {
    const batch = items.slice(offset, offset + COPY_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map(item => copyPhoto(item, bucket, scope, journal)));
    let checkpointChanged = false;
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        failures.push(result.reason);
      } else if (result.value) {
        journal[scope][batch[index].root] = result.value;
        checkpointChanged = true;
      }
    });
    if (checkpointChanged) await saveJournal(journal);
    const checked = offset + batch.length;
    if (checked % 20 === 0) console.log(`${scope}: checked ${checked}/${items.length}`);
  }
  if (failures.length > 0) {
    throw new Error(`${scope}: ${failures.length} photos failed verification or copy. ${failures[0].message}`, { cause: failures[0] });
  }
  console.log(`${scope}: ${items.length} photos copied or verified`);
}

async function copyPublic(journal) {
  const { items, collections } = await publicInventory();
  await copyPhotos(items, publicBucket, "public", journal);
  for (const [tag, photos] of Object.entries(collections)) {
    const bytes = Buffer.from(JSON.stringify({ version: 1, photos }));
    const hash = sha256(bytes);
    await storage.write(publicBucket, manifestKey(tag), bytes, {
      type: "application/json", cacheControl: "public, max-age=60", metadata: { sha256: hash },
    });
    journal.manifests[tag] = hash;
    await saveJournal(journal);
  }
}

async function verifyPublic(journal) {
  const publicBase = process.env.VITE_R2_PUBLIC_BASE_URL?.replace(/\/+$/, "");
  if (publicBase && new URL(publicBase).protocol !== "https:") throw new Error("The public R2 URL must use HTTPS.");
  const { items, collections } = await publicInventory();
  for (const item of items) {
    await verifyPhoto(publicBucket, item.root, journal.public[item.root]);
    if (publicBase) {
      const publicPreview = await fetch(`${publicBase}/${variants(item.root).preview}`, {
        method: "HEAD", signal: AbortSignal.timeout(30_000),
      });
      if (!publicPreview.ok || !publicPreview.headers.get("content-type")?.startsWith("image/webp")) {
        throw new Error("A public portfolio preview is unavailable on the configured media host.");
      }
    }
  }
  for (const [tag, photos] of Object.entries(collections)) {
    const key = manifestKey(tag);
    const expected = sha256(JSON.stringify({ version: 1, photos }));
    const { bytes, type } = await storage.read(publicBucket, key, 2_000_000);
    if (journal.manifests[tag] !== expected || sha256(bytes) !== expected || type !== "application/json") {
      throw new Error(`R2 collection ${tag} failed integrity verification. Run copy again.`);
    }
    if (publicBase) {
      const response = await fetch(`${publicBase}/${key}`, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok || sha256(Buffer.from(await response.arrayBuffer())) !== expected) {
        throw new Error(`The public media host returned an incorrect manifest for ${tag}.`);
      }
    }
  }
  console.log(`public: verified ${items.length} photos and ${Object.keys(collections).length} collections`);
}

async function verifyPrivate(snapshots, journal) {
  const roots = new Set(galleryCandidates(snapshots).map(item => item.root));
  for (const snapshot of snapshots) {
    for (const photo of snapshot.data().photos || []) {
      const root = photoRoot(photo.mediaId);
      if (photo.mediaId && journal.private[root]) roots.add(root);
    }
  }
  const paths = [...roots];
  for (let offset = 0; offset < paths.length; offset += COPY_BATCH_SIZE) {
    await Promise.all(paths.slice(offset, offset + COPY_BATCH_SIZE).map(root => verifyPhoto(privateBucket, root, journal.private[root])));
  }
  console.log(`private: verified ${roots.size} gallery photos`);
  return roots;
}

async function changePrivate(command, journal) {
  const snapshots = await galleries();
  const verifiedRoots = command === "cutover" ? await verifyPrivate(snapshots, journal) : null;
  let updated = 0;
  for (const snapshot of snapshots) {
    updated += await rewriteGalleryMedia(db, snapshot, {
      rollback: command === "rollback", copies: journal?.private, verifiedRoots,
    });
  }
  console.log(`private: ${updated} references updated`);
}

async function cleanup() {
  const pendingJobs = await db.collection("mediaDeletions").get();
  for (const job of pendingJobs.docs) await processDeletion(storage, privateBucket, job.ref, job.data().mediaIds);
  const expired = await db.collection("mediaUploads").where("expiresAt", "<", new Date(Date.now() - 300_000)).get();
  for (const job of expired.docs) {
    if (!MEDIA_ID_PATTERN.test(job.id)) throw new Error("Unexpected upload ID.");
    const keys = [uploadKey(job.id)];
    if (!job.data().finished) keys.push(...Object.values(variants(photoRoot(job.id))));
    await storage.remove(privateBucket, keys);
    await job.ref.delete();
  }
  console.log(`private: completed ${pendingJobs.size} queued deletions and cleared ${expired.size} expired uploads`);
}

async function main() {
  checkCommands();
  if (includePrivate) ({ db } = firebaseServices());
  if (command === "inventory") {
    if (includePublic) {
      const { items, collections } = await publicInventory();
      console.log(`public: ${items.length} photos, ${Object.keys(collections).length} collections`);
    }
    if (includePrivate) {
      const snapshots = await galleries();
      console.log(`private: ${galleryCandidates(snapshots).length} legacy photos across ${snapshots.length} galleries`);
    }
    return;
  }
  if (command !== "rollback") {
    if ((includePublic && !publicBucket) || (includePrivate && !privateBucket)) throw new Error("The selected R2 bucket is missing.");
    storage = createR2();
  }
  if (command === "cleanup") return cleanup();
  const journal = command === "rollback" ? null : await loadJournal();
  if (command === "copy") {
    if (includePublic) await copyPublic(journal);
    if (includePrivate) {
      const candidates = galleryCandidates(await galleries());
      const items = values["pending-only"]
        ? candidates.filter(item => journal.private[item.root]?.source !== sha256(item.url))
        : candidates;
      await copyPhotos(items, privateBucket, "private", journal);
    }
  } else if (command === "verify") {
    if (includePublic) await verifyPublic(journal);
    if (includePrivate) await verifyPrivate(await galleries(), journal);
  } else {
    await changePrivate(command, journal);
  }
}

main().catch(error => {
  console.error("Migration failed.", error.$metadata ? `R2 HTTP ${error.$metadata.httpStatusCode}` : error.message);
  process.exitCode = 1;
});
