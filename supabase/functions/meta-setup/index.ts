// One-time Meta setup helper (2026-12-07). Protected by ?k=<webhook_key>. Never returns the key itself.
// ?get=<graph path> reads; ?sub=<waba id> subscribes the app to that WhatsApp account.
import { createClient } from "npm:@supabase/supabase-js@2";
import { GRAPH, metaToken } from "../_shared/wa.ts";
const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { return String(Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"))[0] ?? ""); } catch { return ""; } })();
const db = createClient(Deno.env.get("SUPABASE_URL")!, SVC, { auth: { persistSession: false } });
const j = (b: unknown, s = 200) => new Response(JSON.stringify(b, null, 1), { status: s, headers: { "content-type": "application/json" } });
Deno.serve(async (req) => {
  const url = new URL(req.url);
  const key = (await db.from("app_secrets").select("value").eq("name", "webhook_key").maybeSingle()).data?.value;
  if (!key || url.searchParams.get("k") !== key) return j({ error: "forbidden" }, 403);
  const t = await metaToken(db);
  if (!t) return j({ error: "no meta key" });
  const h = { authorization: `Bearer ${t}` };
  const get = url.searchParams.get("get"), sub = url.searchParams.get("sub");
  if (get && !/access_token|input_token/i.test(get)) { const r = await fetch(`${GRAPH}/${get}`, { headers: h }); return j({ status: r.status, body: await r.json().catch(() => null) }); }
  if (sub && /^\d+$/.test(sub)) {
    // ?cb=1: Meta sends this WhatsApp account's messages for our app straight to wa-webhook
    const cb = url.searchParams.get("cb") === "1"
      ? JSON.stringify({ override_callback_uri: `${Deno.env.get("SUPABASE_URL")}/functions/v1/wa-webhook?k=${key}`, verify_token: "drmsalah-assistant" }) : undefined;
    const p = await fetch(`${GRAPH}/${sub}/subscribed_apps`, { method: "POST", headers: { ...h, ...(cb ? { "content-type": "application/json" } : {}) }, body: cb });
    const a = await fetch(`${GRAPH}/${sub}/subscribed_apps`, { headers: h });
    return j({ post: { status: p.status, body: await p.json().catch(() => null) }, now: await a.json().catch(() => null) });
  }
  return j({ ok: true });
});
