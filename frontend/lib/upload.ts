import { supabase } from "./supabase";

// Uploads a data URL. Returns the public URL, or the storage path for private photos.
export async function uploadImage(src: string, folder: string, bucket: "public-images" | "photos" = "public-images") {
  if (!src.startsWith("data:")) return src;
  const path = `${folder}/${crypto.randomUUID()}.jpg`;
  const blob = await (await fetch(src)).blob();
  const { error } = await supabase.storage.from(bucket).upload(path, blob, { contentType: "image/jpeg" });
  if (error) throw error;
  return bucket === "photos" ? path : supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl;
}
