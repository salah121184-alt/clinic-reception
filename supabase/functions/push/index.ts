// GET  → { publicKey } for subscribing (public by design).
// POST { test: true } with the doctor's login → sends a test notification to his devices.
// Deploy with Verify JWT OFF; POST checks the doctor itself.
import { createClient } from "npm:@supabase/supabase-js@2";
import { pushAll, vapidKeys } from "../_shared/push.ts";

const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { return String(Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"))[0] ?? ""); } catch { return ""; } })();
const db = createClient(Deno.env.get("SUPABASE_URL")!, SVC, { auth: { persistSession: false } });
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, x-client-info, apikey, content-type", "access-control-allow-methods": "GET, POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method === "GET") return json({ publicKey: (await vapidKeys(db)).publicKey });

  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: u } = await db.auth.getUser(jwt);
  if (!u?.user) return json({ error: "not signed in" }, 401);
  const { data: prof } = await db.from("profiles").select("role").eq("id", u.user.id).maybeSingle();
  if (prof?.role !== "doctor") return json({ error: "doctor only" }, 403);

  const sent = await pushAll(db, { title: "🟢 My Assistant is on", body: "You will be notified as soon as a patient writes.", url: "./doctor.html", tag: "test" });
  return json({ sent });
});
