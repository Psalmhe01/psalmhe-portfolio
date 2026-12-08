import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  DISPLAY_SECONDS, DOWNLOAD_SECONDS, MAX_GALLERY_PHOTOS, MAX_PHOTO_BYTES, MEDIA_ID_PATTERN, SLUG_PATTERN, photoType,
} from "../src/mediaSchema.mjs";
import { FieldValue, galleryQuery, publishGallery } from "./firebase.mjs";
import { InvalidImageError, photoRoot, signedExpiry, storePhoto, uploadKey, variants } from "./photos.mjs";

const UPLOAD_SECONDS = 15 * 60;
const FINISH_SECONDS = 60 * 60;
const PROCESSING_SECONDS = 180;

export class MediaError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function galleryKeyMatches(actual, submitted) {
  if (typeof actual !== "string" || typeof submitted !== "string" ||
      !/^[A-Za-z0-9+/]{43}=$/.test(actual) || !/^[A-Za-z0-9+/]{43}=$/.test(submitted)) return false;
  return timingSafeEqual(Buffer.from(actual), Buffer.from(submitted));
}

async function resolveGallery(db, slug, read = ref => ref.get()) {
  const ref = galleryQuery(db, slug);
  const snapshot = await read(ref);
  const redirect = snapshot.data()?.redirectTo;
  if (!SLUG_PATTERN.test(redirect || "")) return { ref, snapshot };
  const target = galleryQuery(db, redirect);
  return { ref: target, snapshot: await read(target) };
}

const galleryMediaCreation = snapshot => snapshot.data()?.mediaCreatedAt ?? snapshot.createTime;

export async function renameGallery(db, slug, name, newSlug) {
  const title = typeof name === "string" ? name.trim() : "";
  if (!title || title.length > 99) throw new MediaError(400, "Enter a gallery name up to 99 characters.");
  if (typeof newSlug !== "string" || !SLUG_PATTERN.test(newSlug)) {
    throw new MediaError(400, "Use 1–99 lowercase letters, numbers or hyphens for the link.");
  }
  const source = galleryQuery(db, slug);
  const target = galleryQuery(db, newSlug);
  const shares = db.collection("galleryShares");
  const backups = db.collection("mediaMigrationBackups");

  return db.runTransaction(async transaction => {
    const snapshot = await transaction.get(source);
    const gallery = snapshot.data();
    if (!gallery || gallery.redirectTo) throw new MediaError(404, "Gallery not found. Reopen it and try again.");
    if (slug === newSlug) {
      if (gallery.name !== title) await publishGallery(transaction, source, { ...gallery, name: title });
      return { slug: newSlug };
    }

    const aliases = gallery.aliasSlugs || [];
    const [destination, destinationShare, backup, destinationBackup] = await Promise.all([
      transaction.get(target), transaction.get(shares.doc(newSlug)),
      transaction.get(backups.doc(slug)), transaction.get(backups.doc(newSlug)),
    ]);
    const isPreviousLink = aliases.includes(newSlug) && destination.data()?.redirectTo === slug &&
      destinationShare.data()?.redirectTo === slug;
    if ((!isPreviousLink && (destination.exists || destinationShare.exists)) || destinationBackup.exists) {
      throw new MediaError(409, "That gallery link is already in use.");
    }

    const aliasSlugs = [...new Set([...aliases, slug])].filter(alias => alias !== newSlug);
    await publishGallery(transaction, target, {
      ...gallery, name: title, aliasSlugs, mediaCreatedAt: galleryMediaCreation(snapshot),
    });
    for (const alias of aliasSlugs) {
      // Reserve past links in the same collection used to check new gallery names.
      transaction.set(galleryQuery(db, alias), { redirectTo: newSlug });
      transaction.set(shares.doc(alias), { redirectTo: newSlug });
    }
    if (backup.exists) {
      transaction.set(backups.doc(newSlug), backup.data());
      transaction.delete(backups.doc(slug));
    }
    return { slug: newSlug };
  });
}

export async function processDeletion(storage, bucket, ref, mediaIds) {
  const keys = [...new Set(mediaIds)].filter(id => MEDIA_ID_PATTERN.test(id))
    .flatMap(id => Object.values(variants(photoRoot(id))));
  for (let offset = 0; offset < keys.length; offset += 900) {
    await storage.remove(bucket, keys.slice(offset, offset + 900));
  }
  await ref.delete();
}

export function createMediaActions({ db, storage, bucket, verifyAdmin }) {
  if (!bucket) throw new Error("R2_PRIVATE_BUCKET is missing.");
  const uploads = db.collection("mediaUploads");
  const deletions = db.collection("mediaDeletions");

  return async ({ action, slug, galleryKey, ids, filename, size, id, photoId, name, newSlug }, authorization) => {
    const read = action === "display" || action === "downloads";
    const admin = await verifyAdmin(authorization?.startsWith("Bearer ") ? authorization.slice(7) : null);
    if (!read && !admin) throw new MediaError(403, "Photographer access required.");
    if (action === "rename-gallery") return renameGallery(db, slug, name, newSlug);

    if (read) {
      const { snapshot } = await resolveGallery(db, slug);
      const gallery = snapshot.data();
      if (!gallery || gallery.redirectTo || (!admin && !galleryKeyMatches(gallery.access?.key, galleryKey))) {
        throw new MediaError(403, "Gallery access expired. Reopen the gallery to continue.");
      }
      if (action === "downloads" && (!Array.isArray(ids) || ids.length > 30 ||
          ids.some(value => typeof value !== "string" || !MEDIA_ID_PATTERN.test(value)))) {
        throw new MediaError(400, "Invalid photo selection.");
      }
      const wanted = new Set(ids);
      const photos = (gallery.photos || []).filter(photo => MEDIA_ID_PATTERN.test(photo.mediaId) &&
        (action === "display" || wanted.has(photo.mediaId)));
      const seconds = action === "display" ? DISPLAY_SECONDS : DOWNLOAD_SECONDS;
      const expiresAt = signedExpiry(seconds);
      const signed = [];
      // Batch the signing work for galleries with hundreds of photographs.
      for (let offset = 0; offset < photos.length; offset += 30) {
        signed.push(...await Promise.all(photos.slice(offset, offset + 30).map(async photo => {
          const keys = variants(photoRoot(photo.mediaId));
          if (action === "downloads") {
            return [photo.mediaId, { downloadUrl: await storage.signGet(bucket, keys.original, seconds) }];
          }
          const [url, thumbnailUrl] = await Promise.all([
            storage.signGet(bucket, keys.preview, seconds), storage.signGet(bucket, keys.thumbnail, seconds),
          ]);
          return [photo.mediaId, { url, thumbnailUrl }];
        })));
      }
      return { urls: Object.fromEntries(signed), expiresAt };
    }

    if (action === "start") {
      const type = typeof filename === "string" && photoType(filename);
      if (!type || filename.length > 240 || /[\\/\u0000-\u001f]/.test(filename) ||
          !Number.isSafeInteger(size) || size <= 0 || size > MAX_PHOTO_BYTES) {
        throw new MediaError(400, "Choose a JPG, PNG, WebP or HEIC photo up to 50 MB.");
      }
      const { snapshot } = await resolveGallery(db, slug);
      if (!snapshot.exists || snapshot.data().redirectTo) throw new MediaError(404, "Gallery not found.");
      if ((snapshot.data().photos || []).length >= MAX_GALLERY_PHOTOS) {
        throw new MediaError(409, "This gallery already has 500 photos.");
      }
      const uploadId = randomBytes(16).toString("hex");
      const upload = await storage.authorizeUpload(bucket, uploadKey(uploadId), type, size, UPLOAD_SECONDS);
      await uploads.doc(uploadId).create({
        slug, filename, size, type, galleryCreatedAt: galleryMediaCreation(snapshot), expiresAt: new Date(signedExpiry(FINISH_SECONDS)),
      });
      return { id: uploadId, ...upload };
    }

    if (action === "finish") {
      if (typeof id !== "string" || !MEDIA_ID_PATTERN.test(id)) throw new MediaError(400, "Invalid upload.");
      const uploadRef = uploads.doc(id);
      const upload = (await uploadRef.get()).data();
      if (!upload || upload.slug !== slug) throw new MediaError(404, "Upload not found.");
      if (upload.finished) return { saved: true };
      if (upload.expiresAt.toMillis() <= Date.now()) throw new MediaError(410, "Upload expired. Select the photo again.");
      const { snapshot: gallerySnapshot } = await resolveGallery(db, slug);
      if (!galleryMediaCreation(gallerySnapshot)?.isEqual(upload.galleryCreatedAt)) {
        throw new MediaError(404, "Gallery no longer exists.");
      }
      if ((gallerySnapshot.data().photos || []).length >= MAX_GALLERY_PHOTOS) {
        throw new MediaError(409, "This gallery already has 500 photos.");
      }

      const alreadySaved = await db.runTransaction(async transaction => {
        const current = (await transaction.get(uploadRef)).data();
        if (!current) throw new MediaError(404, "Upload not found.");
        if (current.finished) return true;
        if (current.processingUntil?.toMillis() > Date.now()) {
          throw new MediaError(409, "The photo is still processing. Please retry.");
        }
        transaction.update(uploadRef, { processingUntil: new Date(signedExpiry(PROCESSING_SECONDS)) });
        return false;
      });
      if (alreadySaved) return { saved: true };
      try {
        await finishPhoto(storage, bucket, db, slug, uploadRef, id, upload);
      } finally {
        await uploadRef.update({ processingUntil: FieldValue.delete() }).catch(() => {});
      }
      return { saved: true };
    }

    if (action === "delete-photo" || action === "delete-gallery") {
      const all = action === "delete-gallery";
      if (!all && (typeof photoId !== "string" || !photoId || photoId.length > 250)) {
        throw new MediaError(400, "Invalid photo.");
      }
      const job = deletions.doc();
      const mediaIds = await db.runTransaction(async transaction => {
        const { ref, snapshot } = await resolveGallery(db, slug, target => transaction.get(target));
        if (!snapshot.exists || snapshot.data().redirectTo) return [];
        const gallery = snapshot.data();
        const photos = gallery.photos || [];
        const removed = photos.filter(photo => all || photo.publicId === photoId);
        if (all) {
          transaction.delete(ref);
          transaction.delete(db.collection("galleryShares").doc(ref.id));
          transaction.delete(db.collection("mediaMigrationBackups").doc(ref.id));
          for (const alias of gallery.aliasSlugs || []) {
            transaction.delete(galleryQuery(db, alias));
            transaction.delete(db.collection("galleryShares").doc(alias));
          }
        } else if (removed.length) {
          await publishGallery(transaction, ref, {
            ...gallery, photos: photos.filter(photo => photo.publicId !== photoId),
            coverPhotoId: gallery.coverPhotoId === photoId ? null : gallery.coverPhotoId || null,
          });
        }
        const ids = removed.map(photo => photo.mediaId).filter(id => MEDIA_ID_PATTERN.test(id));
        if (ids.length) transaction.create(job, { mediaIds: ids, createdAt: new Date() });
        return ids;
      });
      if (mediaIds.length) {
        try {
          await processDeletion(storage, bucket, job, mediaIds);
        } catch {
          console.warn("R2 deletion queued for retry.");
        }
      }
      return { deleted: true };
    }

    throw new MediaError(400, "Unknown media request.");
  };
}

async function finishPhoto(storage, bucket, db, slug, uploadRef, id, upload) {
  let original;
  try {
    original = await storage.read(bucket, uploadKey(id), upload.size);
  } catch (error) {
    if (error.$metadata?.httpStatusCode === 404) throw new MediaError(409, "The original has not reached R2. Please retry.");
    throw error;
  }
  if (original.bytes.length !== upload.size || original.type !== upload.type) {
    throw new MediaError(400, "The upload does not match the selected file.");
  }
  let photo;
  try {
    const { width, height } = await storePhoto(storage, bucket, photoRoot(id), { ...original, filename: upload.filename });
    photo = { publicId: id, mediaId: id, filename: upload.filename, width, height };
  } catch (error) {
    if (error instanceof InvalidImageError) {
      throw new MediaError(422, "This photo could not be decoded. Check the file and try again.");
    }
    throw error;
  }

  await db.runTransaction(async transaction => {
    const [currentUpload, { ref, snapshot: currentGallery }] = await Promise.all([
      transaction.get(uploadRef), resolveGallery(db, slug, target => transaction.get(target)),
    ]);
    if (currentUpload.data()?.finished) return;
    if (!currentUpload.exists || !galleryMediaCreation(currentGallery)?.isEqual(upload.galleryCreatedAt)) {
      throw new MediaError(404, "Gallery or upload no longer exists.");
    }
    const gallery = currentGallery.data();
    const photos = gallery.photos || [];
    if (photos.length >= MAX_GALLERY_PHOTOS) throw new MediaError(409, "This gallery already has 500 photos.");
    await publishGallery(transaction, ref, { ...gallery, photos: [...photos, photo] });
    transaction.update(uploadRef, { finished: true });
  });
}
