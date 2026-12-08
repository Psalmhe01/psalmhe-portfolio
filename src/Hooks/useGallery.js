import { useState, useEffect, useRef } from "react";
import { db } from "../firebase";
import { doc, collection, onSnapshot } from "firebase/firestore";
import { openGallery, getGalleryRedirect, createGalleryRecord, updateGalleryRecord, removeGalleryPhoto, removeGallery } from "../galleryStore";
import useGalleryMedia from "./useGalleryMedia";
import { SLUG_PATTERN } from "../mediaSchema.mjs";

export function slugify(str) {
  return str.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
const adminGallery = snapshot => ({ ...snapshot.data(), id: snapshot.id, slug: snapshot.id, needsMigration: !snapshot.data().access });
export function useGallery(slug, admin = false) {
  const [record, setGallery] = useState(null);
  const [accessKey, setAccessKey] = useState(null);
  const [loading, setLoading] = useState(Boolean(slug));
  const [error, setError] = useState(null);
  const [redirect, setRedirect] = useState(null);
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setGallery(null); setAccessKey(null); setError(null); setLoading(Boolean(slug)); setRedirect(null);
    if (!slug) return;
    if (!admin) {
      getGalleryRedirect(slug).then(target => {
        if (generation.current === current && target) setRedirect({ from: slug, target });
      }).catch(() => {}).finally(() => {
        if (generation.current === current) setLoading(false);
      });
      return () => { generation.current++; };
    }
    const unsubscribe = onSnapshot(doc(db, "galleries", slug), snapshot => {
      const target = snapshot.data()?.redirectTo;
      if (target !== slug && SLUG_PATTERN.test(target || "")) {
        setGallery(null); setError(null); setRedirect({ from: slug, target });
      } else if (snapshot.exists()) { setGallery(adminGallery(snapshot)); setError(null); }
      else { setGallery(null); setError("Gallery not found."); }
      setLoading(false);
    }, () => { setError("Unable to load gallery."); setLoading(false); });
    return () => { generation.current++; unsubscribe(); };
  }, [slug, admin]);
  const media = useGalleryMedia(record?.slug === slug ? record : null, accessKey, admin);
  return { ...media, access: { key: accessKey, admin }, loading, error,
    redirectTo: redirect?.from === slug ? redirect.target : null, updateGallery, deletePhoto: deletePhotoFromGallery,
    unlock: async password => {
      const current = generation.current;
      const result = await openGallery(slug, password);
      if (current === generation.current) {
        if (result.redirectTo) {
          setRedirect({ from: slug, target: result.redirectTo });
        } else {
          setGallery(result.gallery);
          setAccessKey(result.key);
        }
      }
    }
  };
}
export function useAllGalleries() {
  const [galleries, setGalleries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  useEffect(() => onSnapshot(collection(db, "galleries"), snapshot => {
    setGalleries(snapshot.docs.filter(record => !record.data().redirectTo).map(adminGallery));
    setLoading(false); setError(null);
  }, () => { setError("Unable to load galleries."); setLoading(false); }), []);
  return { galleries, loading, error };
}
export async function createGallery({ name, clientEmail = "", password }) {
  const slug = slugify(name);
  await createGalleryRecord({ name, clientEmail, password, slug });
  return slug;
}
export const updateGallery = updateGalleryRecord;
export const deletePhotoFromGallery = removeGalleryPhoto;
export const deleteGallery = removeGallery;
