import { createR2 } from "../server/r2.mjs";
import { SLUG_PATTERN } from "../src/mediaSchema.mjs";
import { PORTFOLIO_TAGS, PUBLIC_IMAGES, manifestKey, staticRoot } from "../src/publicMedia.mjs";

let actions;
let mediaErrorType;
let publicStorage;
const response = (body, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
});

async function publicMedia(request) {
  const key = new URL(request.url).searchParams.get("public");
  const bucket = process.env.R2_PUBLIC_BUCKET;
  if (!key || !bucket || bucket === process.env.R2_PRIVATE_BUCKET) return response({ error: "Media unavailable." }, 404);
  const isManifest = PORTFOLIO_TAGS.some(tag => manifestKey(tag) === key);
  const isPhoto = /^photos\/[a-f0-9]{32}\/(?:preview\.webp|thumbnail\.webp|original)$/.test(key) ||
    Object.keys(PUBLIC_IMAGES).some(alias => key === `${staticRoot(alias)}/preview.webp`);
  if (!isManifest && !isPhoto) return response({ error: "Media unavailable." }, 404);
  if (!publicStorage) publicStorage = createR2();
  if (isManifest) {
    const { bytes } = await publicStorage.read(bucket, key, 2_000_000);
    return new Response(bytes, {
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60, s-maxage=60" },
    });
  }
  const location = await publicStorage.signGet(bucket, key, 3600);
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "public, max-age=300, s-maxage=300" } });
}

export default {
  async fetch(request) {
    if (request.method === "GET") {
      try {
        return await publicMedia(request);
      } catch (error) {
        if (error.$metadata?.httpStatusCode === 404) return response({ error: "Media unavailable." }, 404);
        return response({ error: "Media is temporarily unavailable. Please retry." }, 503);
      }
    }
    if (request.method !== "POST") return response({ error: "Invalid method." }, 405);
    if (request.headers.get("sec-fetch-site") === "cross-site") return response({ error: "Request denied." }, 403);
    let body;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return response({ error: "Invalid media request." }, 400);
    }
    if (!body || typeof body.slug !== "string" || !SLUG_PATTERN.test(body.slug)) {
      return response({ error: "Invalid gallery." }, 400);
    }

    try {
      if (!actions) {
        const [{ firebaseServices, isPhotographer }, { createMediaActions, MediaError }] = await Promise.all([
          import("../server/firebase.mjs"), import("../server/media.mjs"),
        ]);
        mediaErrorType = MediaError;
        const { db, auth } = firebaseServices();
        actions = createMediaActions({
          db, storage: createR2(), bucket: process.env.R2_PRIVATE_BUCKET,
          verifyAdmin: token => isPhotographer(auth, token),
        });
      }
      return response(await actions(body, request.headers.get("authorization")));
    } catch (error) {
      if (mediaErrorType && error instanceof mediaErrorType) return response({ error: error.message }, error.status);
      // Storage SDK errors can include object paths. Keep request data and credentials out of logs.
      const action = ["start", "finish", "display", "downloads", "rename-gallery", "delete-photo", "delete-gallery"].includes(body.action)
        ? body.action : "unknown";
      const code = typeof error.code === "number" ||
        (typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)) ? error.code : undefined;
      console.error("Gallery media request failed", { action, code, name: error.name, status: error.$metadata?.httpStatusCode });
      return response({ error: "Media is temporarily unavailable. Please retry." }, 503);
    }
  },
};
