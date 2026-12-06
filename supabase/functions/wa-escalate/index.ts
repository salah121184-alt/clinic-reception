// A woman with a danger sign got only the holding reply; if the doctor has not answered her in 30 minutes,
// tell him on his own WhatsApp (his words 2026-12-06). Called every 5 minutes by pg_cron with ?k=<webhook_key>.
// Deploy with "Verify JWT" OFF.
import { createClient } from "npm:@supabase/supabase-js@2";

const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { return String(Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"))[0] ?? ""); } catch { return ""; } })();
const db = createClient(Deno.env.get("SUPABASE_URL")!, SVC, { auth: { persistSession: false } });
const ok = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
const WAIT_MIN = 30;

Deno.serve(async (req) => {
  const key = (await db.from("app_secrets").select("value").eq("name", "webhook_key").maybeSingle()).data?.value;
  if (!key || new URL(req.url).searchParams.get("k") !== key) return new Response("forbidden", { status: 403 });

  const settings = Object.fromEntries(((await db.from("settings").select("key,value").in("key", ["numbers", "wa180"])).data ?? []).map((s: any) => [s.key, s.value]));
  const doctor = String(settings.numbers?.doctor ?? "").replace(/\D/g, "").replace(/^0/, "20");
  const base = String(settings.wa180?.base ?? "").replace(/\/$/, "");
  const token = Deno.env.get("WA180_TOKEN");
  if (!doctor || !base || !token) return ok({ skipped: "no doctor number / 180" });

  const before = new Date(Date.now() - WAIT_MIN * 60e3).toISOString();
  const since = new Date(Date.now() - 24 * 3600e3).toISOString(); // older ones are not news any more
  const { data: alerts } = await db.from("alerts").select("id,conversation_id,reason,created_at")
    .eq("level", "red").eq("done", false).is("escalated_at", null).lte("created_at", before).gte("created_at", since).order("created_at");

  const sent: number[] = [];
  for (const a of alerts ?? []) {
    // did he answer her after the alert? then nothing to do
    const { count } = await db.from("messages").select("id", { count: "exact", head: true })
      .eq("conversation_id", a.conversation_id).eq("dir", "out").eq("status", "sent").gt("created_at", a.created_at);
    if (count) { await db.from("alerts").update({ escalated_at: new Date().toISOString() }).eq("id", a.id); continue; }
    const { data: conv } = await db.from("conversations").select("name,phone").eq("id", a.conversation_id).maybeSingle();
    const who = conv?.name || (conv?.phone ? "0" + String(conv.phone).replace(/^20/, "") : "مريضة");
    const mins = Math.round((Date.now() - Date.parse(a.created_at)) / 60e3);
    const text = `🔴 حالة مستنياك من ${mins} دقيقة\n${who}\n${a.reason || "علامة خطر"}\nافتح «مساعدي» ورد عليها.`;
    const r = await fetch(`${base}/contact/send-message`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ phone_number: doctor, message_body: text }),
    });
    const res = await r.json().catch(() => ({}));
    const good = r.ok && res?.result !== "failed";
    await db.from("alerts").update({ escalated_at: new Date().toISOString(), escalate_result: good ? "sent" : JSON.stringify(res).slice(0, 300) }).eq("id", a.id);
    if (good) sent.push(a.id);
  }
  return ok({ checked: alerts?.length ?? 0, sent });
});
