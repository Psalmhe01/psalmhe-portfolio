import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { isAdminUser } from "../src/adminAccess.js";

export function firebaseServices() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error("FIREBASE_PROJECT_ID is missing.");
  const key = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const app = getApps()[0] || initializeApp({
    projectId, credential: key ? cert(JSON.parse(key)) : applicationDefault(),
  });
  return { db: getFirestore(app), auth: getAuth(app) };
}

export async function isPhotographer(auth, token) {
  if (!token) return false;
  try {
    const claims = await auth.verifyIdToken(token);
    return isAdminUser({ email: claims.email, emailVerified: claims.email_verified });
  } catch {
    return false;
  }
}

export function galleryQuery(db, slug) {
  return db.collection("galleries").doc(slug);
}

export async function publishGallery(transaction, reference, gallery) {
  const { encryptGallery } = await import("../src/galleryCrypto.js");
  const next = { ...gallery, slug: reference.id, revision: (gallery.revision || 0) + 1 };
  if (next.access) {
    const share = await encryptGallery(next, next.access);
    transaction.set(reference.firestore.collection("galleryShares").doc(reference.id), { ...share, revision: next.revision });
  }
  transaction.set(reference, next);
}

export { FieldValue };
