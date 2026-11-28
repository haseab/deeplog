import { createClient } from "@supabase/supabase-js";
export function collectionAdmin() {
  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: key, SUPABASE_STORAGE_BUCKET: bucket } = process.env;
  if (!url || !key || !bucket) throw new Error("Collection storage is not configured");
  return { client: createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }), bucket };
}
