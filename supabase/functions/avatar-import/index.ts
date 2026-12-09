// Supabase Edge Function: avatar-import
// Maintenance only (cron secret): fetch an image from a URL on workmanager-florentin.com and set it as a person's photo.
// POST { userId, url }  header x-cron-secret
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://nwetajywazzpxkdknqsf.supabase.co";
const SECRET_KEY = Deno.env.get("SB_SECRET_KEY")!;
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const admin = createClient(SUPABASE_URL, SECRET_KEY);
  const secret = req.headers.get("x-cron-secret");
  const { data: ok } = secret ? await admin.rpc("check_cron_secret", { p_secret: secret }) : { data: false };
  if (ok !== true) return json({ error: "Unauthorized" }, 401);
  const { userId, url } = await req.json().catch(() => ({}));
  if (!userId || !/^https:\/\/workmanager-florentin\.com\//.test(String(url || ""))) return json({ error: "bad input" }, 400);
  const res = await fetch(url);
  if (!res.ok) return json({ error: `fetch ${res.status}` }, 400);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const type = res.headers.get("content-type") || "image/jpeg";
  if (!type.startsWith("image/")) return json({ error: "not an image: " + type }, 400);
  const { data: prof } = await admin.from("profiles").select("avatar_path").eq("id", userId).single();
  const path = `${userId}/${Date.now()}.jpg`;
  const { error: upErr } = await admin.storage.from("avatars").upload(path, bytes, { contentType: "image/jpeg", upsert: true });
  if (upErr) return json({ error: upErr.message }, 500);
  const { error } = await admin.from("profiles").update({ avatar_path: path }).eq("id", userId);
  if (error) return json({ error: error.message }, 500);
  if (prof?.avatar_path) await admin.storage.from("avatars").remove([prof.avatar_path]);
  return json({ ok: true, path, size: bytes.length });
});
