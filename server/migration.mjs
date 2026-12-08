import { publishGallery } from "./firebase.mjs";
import { privateCandidate } from "./cloudinaryImport.mjs";

export function rewriteGalleryMedia(db, snapshot, { rollback, copies, verifiedRoots }) {
  const ref = snapshot.ref;
  const backupRef = db.collection("mediaMigrationBackups").doc(ref.id);
  return db.runTransaction(async tx => {
    const [current, backup] = await Promise.all([tx.get(ref), tx.get(backupRef)]);
    if (!current.exists) return 0;
    const gallery = current.data();
    const originals = { ...(backup.data()?.originals || {}) };
    let changed = 0;
    const photos = (gallery.photos || []).map(photo => {
      if (rollback) {
        const original = originals[photo.mediaId];
        if (!original) return photo;
        delete originals[photo.mediaId];
        changed++;
        return original;
      }
      if (photo.mediaId) return photo;
      const item = privateCandidate(current, photo);
      const copied = copies[item.root];
      if (!copied || !verifiedRoots.has(item.root)) throw new Error("A gallery changed after verification. Run copy and retry.");
      originals[item.id] = photo;
      changed++;
      return { publicId: photo.publicId, mediaId: item.id, filename: item.filename, width: copied.width, height: copied.height };
    });
    if (!changed) return 0;
    await publishGallery(tx, ref, { ...gallery, photos });
    if (Object.keys(originals).length) tx.set(backupRef, { originals });
    else tx.delete(backupRef);
    return changed;
  });
}
