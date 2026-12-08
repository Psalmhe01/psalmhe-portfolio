import { CLOUDINARY_DELIVERY, PUBLIC_IMAGES, cloudinaryList, cloudinaryOriginal, listedOriginal, manifestKey, staticRoot } from "./publicMedia.mjs";

const base = import.meta.env.VITE_R2_PUBLIC_BASE_URL?.replace(/\/+$/, "");
const useR2 = Boolean(base) || import.meta.env.VITE_R2_PUBLIC_MEDIA === "true";
const asset = key => base ? `${base}/${key}` : `/api/media?public=${encodeURIComponent(key)}`;

export function publicImage(alias) {
  return useR2 ? asset(`${staticRoot(alias)}/preview.webp`) : cloudinaryOriginal(PUBLIC_IMAGES[alias]);
}

export const publicBackground = alias => `url("${publicImage(alias)}")`;

export async function loadPortfolioPhotos(tag, signal) {
  const response = await fetch(useR2 ? asset(manifestKey(tag)) : cloudinaryList(tag), { signal });
  if (!response.ok) throw new Error("Unable to load collection");
  const data = await response.json();
  if (useR2) {
    if (data.version !== 1 || !Array.isArray(data.photos)) throw new Error("Invalid collection response");
    return data.photos.map(({ id, filename }) => {
      if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid collection photo");
      const path = `photos/${id}`;
      return {
        url: asset(`${path}/preview.webp`), thumbnailUrl: asset(`${path}/thumbnail.webp`),
        gridUrl: asset(`${path}/thumbnail.webp`),
        downloadUrl: asset(`${path}/original`), filename,
      };
    });
  }
  if (!Array.isArray(data.resources)) throw new Error("Invalid collection response");
  return data.resources.map(resource => {
    const url = listedOriginal(resource);
    const path = url.slice(CLOUDINARY_DELIVERY.length + "/upload/".length);
    return {
      url, thumbnailUrl: `${CLOUDINARY_DELIVERY}/upload/c_fill,w_144,h_144,q_auto,f_auto/${path}`,
      downloadUrl: `${CLOUDINARY_DELIVERY}/upload/fl_attachment/${path}`,
    };
  });
}
