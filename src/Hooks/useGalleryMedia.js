import { useCallback, useEffect, useMemo, useState } from "react";
import { mediaRequest } from "../mediaClient";

export default function useGalleryMedia(gallery, key, admin = false) {
  const [state, setState] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const slug = gallery?.slug;
  const ids = JSON.stringify(gallery?.photos?.filter(photo => photo.mediaId).map(photo => photo.mediaId) || []);

  useEffect(() => {
    if (!slug || ids === "[]" || (!key && !admin)) return;
    const controller = new AbortController();
    let timeout;
    async function refresh() {
      try {
        const result = await mediaRequest("display", slug, { galleryKey: key }, { admin, signal: controller.signal });
        if (controller.signal.aborted) return;
        setState({ slug, ids, key, admin, urls: result.urls });
        timeout = setTimeout(refresh, Math.max(1000, result.expiresAt - Date.now() - 60_000));
      } catch (error) {
        if (controller.signal.aborted) return;
        setState(previous => ({
          slug, ids, key, admin, error: error.message,
          urls: error.status !== 403 && previous?.slug === slug && previous.key === key && previous.admin === admin
            ? previous.urls : {},
        }));
        if (error.status !== 403) timeout = setTimeout(refresh, 30_000);
      }
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [slug, ids, key, admin, attempt]);

  const current = state?.slug === slug && state?.key === key && state?.admin === admin ? state : null;
  const hydrated = useMemo(() => {
    if (!gallery || ids === "[]") return gallery;
    return { ...gallery, photos: gallery.photos.map(photo => photo.mediaId
      ? { ...photo, ...current?.urls[photo.mediaId] }
      : photo) };
  }, [gallery, ids, current]);
  const retryMedia = useCallback(() => setAttempt(value => value + 1), []);
  return { gallery: hydrated, mediaError: current?.error, mediaLoading: ids !== "[]" && current?.ids !== ids, retryMedia };
}
