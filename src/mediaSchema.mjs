export const MAX_PHOTO_BYTES = 50_000_000;
export const MAX_GALLERY_PHOTOS = 500;
export const MAX_BATCH_FILES = MAX_GALLERY_PHOTOS;
export const DISPLAY_SECONDS = 15 * 60;
export const DOWNLOAD_SECONDS = 5 * 60;
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,98}$/;
export const MEDIA_ID_PATTERN = /^[a-f0-9]{32}$/;

const PHOTO_TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
  webp: "image/webp", heic: "image/heic", heif: "image/heic",
};

export function photoType(filename) {
  const extension = /\.([a-z]+)$/i.exec(filename)?.[1].toLowerCase();
  return Object.hasOwn(PHOTO_TYPES, extension) ? PHOTO_TYPES[extension] : undefined;
}

export function photoFields(photo) {
  const keys = ["publicId", "filename", "width", "height",
    ...(photo.mediaId ? ["mediaId"] : ["url", "thumbnailUrl", "downloadUrl"])];
  return Object.fromEntries(keys.filter(key => photo[key] !== undefined).map(key => [key, photo[key]]));
}
