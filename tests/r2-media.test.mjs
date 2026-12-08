import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import test from "node:test";
import sharp from "sharp";
import { normalizeCloudinaryOriginal, privateCandidate } from "../server/cloudinaryImport.mjs";
import { firebaseServices } from "../server/firebase.mjs";
import { createMediaActions, processDeletion } from "../server/media.mjs";
import { rewriteGalleryMedia } from "../server/migration.mjs";
import { photoRoot, storePhoto, uploadKey, variants } from "../server/photos.mjs";
import { createR2 } from "../server/r2.mjs";
import { encryptGallery, newGalleryKey, unlockGallery } from "../src/galleryCrypto.mjs";

const password = "photo-test-password";
const otherId = "2".repeat(32);

test("Vercel can load the Firebase media server with require(ESM) disabled", () => {
  const module = new URL("../server/media.mjs", import.meta.url);
  assert.doesNotThrow(() => execFileSync(process.execPath, [
    "--no-experimental-require-module", "--input-type=module", "--eval", "await import(process.argv[1])", module.href,
  ], { stdio: "pipe" }));
});

test("large originals remain byte-for-byte identical, and WebP variants have the planned widths", async () => {
  const width = 2000;
  const height = 2000;
  const bytes = await sharp(randomBytes(width * height * 3), {
    raw: { width, height, channels: 3 },
  }).png({ compressionLevel: 0 }).toBuffer();
  assert.ok(bytes.length > 10_000_000);
  const saved = new Map();
  const storage = { async write(bucket, key, data, headers) { saved.set(key, { bucket, data, headers }); } };
  const root = photoRoot(otherId);
  const { original, preview, thumbnail } = variants(root);
  assert.deepEqual(
    (({ width, height }) => ({ width, height }))(await storePhoto(storage, "private-test", root, {
      bytes, type: "image/png", filename: "client photograph.png",
    })), { width, height },
  );
  assert.deepEqual(saved.get(original).data, bytes);
  assert.match(saved.get(original).headers.disposition, /attachment.*client%20photograph\.png/);
  assert.equal(saved.get(original).headers.cacheControl, "private, max-age=300");
  for (const [key, expectedWidth] of [[preview, 1600], [thumbnail, 400]]) {
    const metadata = await sharp(saved.get(key).data).metadata();
    assert.equal(metadata.width, expectedWidth);
    assert.equal(metadata.format, "webp");
  }
  await assert.rejects(() => storePhoto(storage, "private-test", "invalid", {
    bytes, type: "image/jpeg", filename: "incorrect.jpg",
  }), { message: "Unable to decode the original image." });
  assert.equal(saved.size, 3);
});

test("presigned uploads bind object path, content type, size, and create-only writes", async () => {
  const storage = createR2({ accountId: "test", accessKeyId: "example", secretAccessKey: "example" });
  const upload = await storage.authorizeUpload("private-test", "pending/id", "image/jpeg", 12_000_000, 900);
  const url = new URL(upload.url);
  assert.equal(url.pathname, "/private-test/pending/id");
  assert.equal(url.searchParams.get("X-Amz-Expires"), "900");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "content-length;content-type;host;if-none-match");
  assert.deepEqual(upload.headers, { "Content-Type": "image/jpeg", "If-None-Match": "*" });
});

test("migration resolves the original behind a transformed HEIC and preserves the gallery photo ID", () => {
  const source = "https://res.cloudinary.com/dwzx3jib2/image/upload/f_jpg/v123/clients/photograph.heic";
  assert.equal(normalizeCloudinaryOriginal(source).url, source.replace("/f_jpg/", "/"));
  assert.throws(() => normalizeCloudinaryOriginal(source.replace("dwzx3jib2", "other")));
  const snapshot = { id: "gallery", createTime: { seconds: 11, nanoseconds: 20 } };
  const candidate = privateCandidate(snapshot, { url: source, filename: "client.jpg", publicId: "photos/client" });
  assert.equal(candidate.filename, "client.heic");
  assert.equal(candidate.id, privateCandidate(snapshot, { url: source, filename: "client.jpg", publicId: "photos/client" }).id);
  assert.notEqual(candidate.id, privateCandidate({ ...snapshot, id: "other" }, { url: source, filename: "client.jpg", publicId: "photos/client" }).id);
});

test("R2 share envelopes carry media IDs without storage or rollback URLs", async () => {
  const access = await newGalleryKey(password);
  const gallery = { slug: "client", name: "Client", photos: [
    { publicId: "legacy", url: "https://legacy.example/photo.jpg" },
    { publicId: "migrated", mediaId: otherId, url: "https://legacy.example/private.jpg", legacyMedia: "private" },
  ] };
  const snapshot = await encryptGallery(gallery, access);
  const unlocked = await unlockGallery("client", password, snapshot);
  assert.equal(unlocked.key, access.key);
  assert.deepEqual(unlocked.gallery.photos, [gallery.photos[0], { publicId: "migrated", mediaId: otherId }]);
  await assert.rejects(unlockGallery("client", "incorrect", snapshot));
});

test("private upload, access, encryption and deletion work with Firestore transactions", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  process.env.FIREBASE_PROJECT_ID = "demo-portfolio";
  const { db } = firebaseServices();
  const slug = `test-media-${randomBytes(6).toString("hex")}`;
  const ref = db.collection("galleries").doc(slug);
  const shareRef = db.collection("galleryShares").doc(slug);
  const access = await newGalleryKey(password);
  const legacy = { publicId: "legacy", filename: "legacy.jpg",
    url: "https://res.cloudinary.com/dwzx3jib2/image/upload/v123/old.jpg" };
  await ref.create({ slug, name: "Test", revision: 1, access, coverPhotoId: "legacy", photos: [legacy] });

  const objects = new Map();
  let failDelete = false;
  const storage = {
    async authorizeUpload(bucket, key) { assert.equal(bucket, "private-test"); return { url: key }; },
    async signGet(bucket, key, seconds) { assert.equal(bucket, "private-test"); return `https://example.test/${key}?ttl=${seconds}`; },
    async read(bucket, key) { assert.equal(bucket, "private-test"); return objects.get(key); },
    async write(bucket, key, bytes, { type }) { assert.equal(bucket, "private-test"); objects.set(key, { bytes, type }); },
    async remove(bucket, keys) {
      assert.equal(bucket, "private-test");
      if (failDelete) throw new Error("Simulated storage outage.");
      keys.forEach(key => objects.delete(key));
    },
  };
  const media = createMediaActions({ db, storage, bucket: "private-test", verifyAdmin: async token => token === "photographer" });
  const admin = "Bearer photographer";
  const bytes = await sharp({ create: { width: 800, height: 600, channels: 3, background: "blue" } }).jpeg().toBuffer();
  const start = { action: "start", slug, filename: "client.jpg", size: bytes.length };
  await assert.rejects(media(start), { status: 403 });
  await assert.rejects(media({ action: "display", slug, galleryKey: "incorrect" }), { status: 403 });
  const { id, url } = await media(start, admin);
  assert.equal(url, uploadKey(id));
  objects.set(url, { bytes, type: "image/jpeg" });
  assert.deepEqual(await media({ action: "finish", slug, id }, admin), { saved: true });
  assert.deepEqual(await media({ action: "finish", slug, id }, admin), { saved: true });
  const { gallery } = await unlockGallery(slug, password, (await shareRef.get()).data());
  assert.equal(gallery.coverPhotoId, "legacy");
  assert.deepEqual(gallery.photos.map(photo => photo.publicId), ["legacy", id]);
  const { urls } = await media({ action: "display", slug, galleryKey: access.key });
  assert.match(urls[id].url, /preview\.webp/);
  assert.match(urls[id].thumbnailUrl, /thumbnail\.webp/);
  assert.equal(urls[id].downloadUrl, undefined);
  const downloads = await media({ action: "downloads", slug, ids: [id, otherId], galleryKey: access.key });
  assert.deepEqual(Object.keys(downloads.urls), [id]);
  assert.match(downloads.urls[id].downloadUrl, /original\?ttl=300$/);
  assert.deepEqual(objects.get(variants(photoRoot(id)).original).bytes, bytes);

  const beforeCutover = await ref.get();
  const candidate = privateCandidate(beforeCutover, legacy);
  await assert.rejects(rewriteGalleryMedia(db, beforeCutover, { copies: {}, verifiedRoots: new Set() }));
  const verified = { copies: { [candidate.root]: { width: 900, height: 600 } },
    verifiedRoots: new Set([candidate.root]) };
  assert.equal(await rewriteGalleryMedia(db, beforeCutover, verified), 1);
  assert.equal(await rewriteGalleryMedia(db, beforeCutover, verified), 0);
  const afterCutover = (await unlockGallery(slug, password, (await shareRef.get()).data())).gallery;
  assert.equal(afterCutover.coverPhotoId, "legacy");
  assert.deepEqual(afterCutover.photos.map(photo => photo.mediaId), [candidate.id, id]);
  assert.equal(afterCutover.photos[0].url, undefined);
  assert.equal(await rewriteGalleryMedia(db, beforeCutover, { rollback: true }), 1);
  assert.deepEqual((await ref.get()).data().photos.map(photo => photo.mediaId || photo.publicId), ["legacy", id]);

  const renamedSlug = `${slug}-renamed`;
  const renamedRef = db.collection("galleries").doc(renamedSlug);
  const renamedShare = db.collection("galleryShares").doc(renamedSlug);
  const backups = db.collection("mediaMigrationBackups");
  await backups.doc(slug).set({ originals: { [id]: legacy } });
  const pending = await media(start, admin);
  objects.set(pending.url, { bytes, type: "image/jpeg" });
  const rename = { action: "rename-gallery", slug, name: "Renamed Test Gallery", newSlug: renamedSlug };
  await assert.rejects(media(rename), { status: 403 });
  await assert.rejects(media({ ...rename, newSlug: "occupied/link" }, admin), { status: 400 });
  await renamedRef.create({ slug: renamedSlug, name: "Already occupied" });
  await assert.rejects(media(rename, admin), { status: 409 });
  await renamedRef.delete();

  assert.deepEqual(await media(rename, admin), { slug: renamedSlug });
  assert.deepEqual((await ref.get()).data(), { redirectTo: renamedSlug });
  assert.deepEqual((await shareRef.get()).data(), { redirectTo: renamedSlug });
  assert.deepEqual((await backups.doc(renamedSlug).get()).data().originals, { [id]: legacy });
  assert.equal((await backups.doc(slug).get()).exists, false);
  assert.deepEqual(await media({ action: "finish", slug, id: pending.id }, admin), { saved: true });
  const renamed = (await unlockGallery(renamedSlug, password, (await renamedShare.get()).data())).gallery;
  assert.equal(renamed.name, "Renamed Test Gallery");
  assert.equal(renamed.coverPhotoId, "legacy");
  assert.deepEqual(renamed.photos.map(photo => photo.publicId), ["legacy", id, pending.id]);
  const fromOldLink = await media({ action: "display", slug, galleryKey: access.key });
  assert.equal(Object.keys(fromOldLink.urls).length, 2);

  assert.deepEqual(await media({ ...rename, slug: renamedSlug, newSlug: slug }, admin), { slug });
  assert.deepEqual((await renamedRef.get()).data(), { redirectTo: slug });
  assert.equal((await backups.doc(slug).get()).exists, true);
  await media({ action: "delete-photo", slug, photoId: pending.id }, admin);
  await db.collection("mediaUploads").doc(pending.id).delete();

  await assert.rejects(media({ action: "delete-photo", slug, photoId: id, galleryKey: access.key }), { status: 403 });
  failDelete = true;
  await media({ action: "delete-photo", slug, photoId: id }, admin);
  assert.deepEqual((await ref.get()).data().photos, [legacy]);
  const job = (await db.collection("mediaDeletions").where("mediaIds", "array-contains", id).get()).docs[0];
  assert.ok(job.exists);
  failDelete = false;
  await processDeletion(storage, "private-test", job.ref, job.data().mediaIds);
  assert.equal(objects.has(variants(photoRoot(id)).original), false);
  assert.equal((await job.ref.get()).exists, false);
  await media({ action: "delete-gallery", slug }, admin);
  assert.equal((await ref.get()).exists, false);
  assert.equal((await shareRef.get()).exists, false);
  assert.equal((await renamedRef.get()).exists, false);
  assert.equal((await renamedShare.get()).exists, false);
  await db.collection("mediaUploads").doc(id).delete();
});
