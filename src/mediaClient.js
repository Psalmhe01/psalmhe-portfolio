import { auth } from "./firebase";

export const useR2Uploads = import.meta.env.VITE_R2_UPLOADS === "true";

export async function mediaRequest(action, slug, input = {}, { admin = false, signal } = {}) {
  const token = admin && await auth.currentUser?.getIdToken();
  if (admin && !token) throw new Error("Photographer access required.");
  const response = await fetch("/api/media", {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ ...input, action, slug }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    const error = new Error(body?.error || "Media is temporarily unavailable. Please retry.");
    error.status = response.status;
    throw error;
  }
  return body;
}

export function uploadOriginal({ url, headers }, file, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.timeout = 12 * 60 * 1000;
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = event => onProgress(event.loaded);
    request.onerror = request.ontimeout = () => reject(new Error("Could not reach photo storage."));
    request.onload = () => {
      if ((request.status >= 200 && request.status < 300) || request.status === 412) {
        onProgress(file.size);
        resolve();
      } else {
        const error = new Error("Could not upload the original photo.");
        error.status = request.status;
        reject(error);
      }
    };
    request.send(file);
  });
}

export function makeDownloadResolver(slug, access, photos) {
  const pending = photos.filter(photo => photo.mediaId).map(photo => photo.mediaId);
  let batch = { expiresAt: 0, urls: {} };
  return async photo => {
    if (!photo.mediaId) return photo.downloadUrl || photo.url;
    if (batch.expiresAt < Date.now() + 15_000 || !batch.urls[photo.mediaId]) {
      const index = pending.indexOf(photo.mediaId);
      const ids = index < 0 ? [photo.mediaId] : pending.slice(index, index + 30);
      batch = await mediaRequest("downloads", slug, { galleryKey: access.key, ids }, { admin: access.admin });
    }
    const url = batch.urls[photo.mediaId]?.downloadUrl;
    if (!url) throw new Error("Photo unavailable.");
    return url;
  };
}
