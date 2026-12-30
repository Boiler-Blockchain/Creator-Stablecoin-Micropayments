"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Category, ContentItem } from "./types";
import { supabase } from "./supabase";
import { uploadImage } from "./upload";

export type PostInput = { title: string; description: string; category: Category; label: string; price: number; image: string; gallery: string[] };

type Ctx = {
  posts: ContentItem[];
  loaded: boolean;
  getPost: (id: number) => ContentItem | undefined;
  addPost: (input: PostInput) => Promise<void>;
  updatePost: (id: number, input: PostInput) => Promise<void>;
  deletePost: (id: number) => Promise<void>;
  storageFull: boolean;
};

const ContentContext = createContext<Ctx | null>(null);

export function ContentProvider({ children }: { children: ReactNode }) {
  const [posts, setPosts] = useState<ContentItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const paths = useRef(new Map<string, string>()); // signed URL -> storage path

  const refresh = useCallback(async () => {
    const { data: rows } = await supabase.from("posts").select("*, profiles!posts_creator_id_fkey(display_name, username)").order("created_at", { ascending: false });
    // The database only returns photos this user is allowed to see.
    const { data: photos } = await supabase.from("post_photos").select("*");
    const signed = photos?.length
      ? (await supabase.storage.from("photos").createSignedUrls(photos.map((p) => p.path), 3600)).data ?? []
      : [];
    const urls = new Map(signed.map((s) => [s.path, s.signedUrl]));
    signed.forEach((s) => s.signedUrl && s.path && paths.current.set(s.signedUrl, s.path));
    setPosts((rows ?? []).map((r: any) => ({
      id: r.id, title: r.title, description: r.description, category: r.category, label: r.label,
      price: Number(r.price), image: r.cover_url, createdAt: r.created_at, userCreated: true,
      creator: r.profiles?.display_name ?? "", creatorHandle: r.profiles?.username ?? "",
      gallery: (photos ?? []).filter((p) => p.post_id === r.id).map((p) => urls.get(p.path)).filter(Boolean) as string[],
    })));
    setLoaded(true);
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener("data-changed", refresh);
    const { data } = supabase.auth.onAuthStateChange(() => { setTimeout(refresh, 0); });
    return () => { window.removeEventListener("data-changed", refresh); data.subscription.unsubscribe(); };
  }, [refresh]);

  const save = useCallback(async (input: PostInput, id?: number) => {
    const uid = (await supabase.auth.getSession()).data.session?.user.id;
    if (!uid) throw new Error("Log in first.");
    const row = {
      title: input.title.trim(), description: input.description.trim(), category: input.category,
      label: input.label, price: input.price, cover_url: await uploadImage(input.image, uid),
    };
    const q = id ? supabase.from("posts").update(row).eq("id", id) : supabase.from("posts").insert(row);
    const { data, error } = await q.select("id").single();
    if (error) throw error;

    const keep: string[] = [];
    for (const src of input.gallery) {
      const old = paths.current.get(src);
      if (old) { keep.push(old); continue; }
      const path = await uploadImage(src, `${uid}/${data.id}`, "photos");
      const res = await supabase.from("post_photos").insert({ post_id: data.id, path });
      if (res.error) throw res.error;
      keep.push(path);
    }
    if (id) {
      const { data: all } = await supabase.from("post_photos").select("path").eq("post_id", id);
      const gone = (all ?? []).map((p) => p.path).filter((p) => !keep.includes(p));
      if (gone.length) {
        await supabase.storage.from("photos").remove(gone);
        await supabase.from("post_photos").delete().in("path", gone);
      }
    }
    await refresh();
  }, [refresh]);

  const deletePost = useCallback(async (id: number) => {
    const { data } = await supabase.from("post_photos").select("path").eq("post_id", id);
    if (data?.length) await supabase.storage.from("photos").remove(data.map((p) => p.path));
    const { error } = await supabase.from("posts").delete().eq("id", id);
    if (error) window.alert(error.message);
    await refresh();
  }, [refresh]);

  return (
    <ContentContext.Provider value={{
      posts, loaded, getPost: (id) => posts.find((p) => p.id === id),
      addPost: (input) => save(input), updatePost: (id, input) => save(input, id), deletePost, storageFull: false,
    }}>
      {children}
    </ContentContext.Provider>
  );
}

export function useContent() {
  const ctx = useContext(ContentContext);
  if (!ctx) throw new Error("useContent must be used inside <ContentProvider>");
  return ctx;
}
