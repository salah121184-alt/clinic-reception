// The doctor approves (or writes) a reply → send it through 180 WhatsApp.
// Deploy with legacy "Verify JWT" OFF (it checks the login itself below). Only a signed-in user whose profile role is 'doctor' may send.
// Secret: WA180_TOKEN (set by the doctor).
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { return String(Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"))[0] ?? ""); } catch { return ""; } })();
const admin = createClient(URL_, SVC, { auth: { persistSession: false } });
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type, x-client-info", "access-control-allow-methods": "POST, OPTIONS" };
const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    // From Clinic Desk's Assistant tab (2026-12-07): the doctor's approved reply lands in public.outbox and a DB
    // trigger calls here with ?k=<webhook_key> and { outbox_id }. Same sending as below; bookings are made by Clinic Desk itself.
    const k = new URL(req.url).searchParams.get("k");
    if (k) {
      const key = (await admin.from("app_secrets").select("value").eq("name", "webhook_key").maybeSingle()).data?.value;
      if (!key || k !== key) return reply({ error: "forbidden" }, 403);
      return reply(await sendOutbox(Number((await req.json()).outbox_id)));
    }
    // who is calling?
    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u } = await admin.auth.getUser(jwt);
    if (!u?.user) return reply({ error: "not signed in" }, 401);
    const { data: prof } = await admin.from("profiles").select("role").eq("id", u.user.id).maybeSingle();
    if (prof?.role !== "doctor") return reply({ error: "doctor only" }, 403);

    const { message_id, conversation_id, body, media_url } = await req.json();
    const text = String(body ?? "").trim();
    // a voice note the doctor recorded: only files from our own public "voice" bucket
    const voice = media_url && String(media_url).startsWith(`${URL_}/storage/v1/object/public/voice/`) ? String(media_url) : null;
    if (media_url && !voice) return reply({ error: "bad media url" }, 400);
    if (!text && !voice) return reply({ error: "empty" }, 400);

    let msg: any = null, conv: any;
    if (message_id) {
      msg = (await admin.from("messages").select("*").eq("id", message_id).single()).data;
      if (!msg || msg.status !== "draft") return reply({ error: "already handled" }, 409);
      conv = (await admin.from("conversations").select("*").eq("id", msg.conversation_id).single()).data;
    } else {
      conv = (await admin.from("conversations").select("*").eq("id", conversation_id).single()).data;
    }
    if (!conv) return reply({ error: "no conversation" }, 404);

    // send through 180
    const base = ((await admin.from("settings").select("value").eq("key", "wa180").single()).data?.value?.base ?? "").replace(/\/$/, "");
    const token = Deno.env.get("WA180_TOKEN");
    if (!base || !token) return reply({ error: "180 is not connected (WA180_TOKEN)" }, 500);
    const r = voice
      ? await fetch(`${base}/contact/send-media-message`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ phone_number: conv.phone, media_type: "audio", media_url: voice, file_name: voice.split("/").pop() }),
      })
      : await fetch(`${base}/contact/send-message`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ phone_number: conv.phone, message_body: text }),
      });
    const res = await r.json().catch(() => ({}));
    if (!r.ok || res?.result === "failed") {
      if (msg && !voice) await admin.from("messages").update({ status: "failed", meta: { ...msg.meta, send_error: res } }).eq("id", msg.id);
      return reply({ error: "180 rejected the message", detail: res }, 502);
    }

    // WhatsApp's id for this message, so a later "failed" report from 180 can find it
    const wa_id = (JSON.stringify(res).match(/wamid\.[A-Za-z0-9_=\-+\/]+/) ?? [null])[0];
    if (msg && !voice) await admin.from("messages").update({ status: "sent", body: text, wa_id, meta: { ...msg.meta, edited: text !== msg.body, wa180: res } }).eq("id", msg.id);
    else await admin.from("messages").insert({ conversation_id: conv.id, dir: "out", body: voice ? "🎤" : text, media_url: voice, status: "sent", wa_id, meta: { by: "doctor", wa180: res, ...(voice ? { kind: "voice" } : {}) } });
    await admin.from("conversations").update({ last_at: new Date().toISOString(), last_body: voice ? "🎤 Voice note" : text.slice(0, 120), unread: 0 }).eq("id", conv.id);

    // booking the assistant proposed → queued for Clinic Desk (the real booking list), which adds / moves /
    // cancels it signed «المساعد» the next time the doctor's Clinic Desk page syncs
    const book = msg?.meta?.book, slot = msg?.meta?.slot, bid = msg?.meta?.booking_id;
    const kind = book === "normal" || book === "urgent_accepted" ? "book" : book === "move" ? "move" : book === "cancel" ? "cancel" : null;
    if (kind && (kind === "cancel" ? bid : slot?.day) && (kind === "book" || bid)) {
      const local = "0" + conv.phone.replace(/^20/, "");
      const home = (await admin.from("settings").select("value").eq("key", "bookings_home").maybeSingle()).data?.value;
      if (home === "reception") {
        // straight into the secretary app: she sees it at once (purple «حجز المساعد»)
        if (kind === "book") await admin.from("bookings").insert({ day: slot.day, name: conv.name || local, phone: local, type: "متابعه", src: "", booked_by: "المساعد", urgent: book === "urgent_accepted", conf_sent: true, patient_id: conv.patient_id ?? null });
        else if (kind === "move") await admin.from("bookings").update({ day: slot.day, status: "wait", turn: 0, no_show: false, remind_sent: false }).eq("id", Number(bid));
        else await admin.from("bookings").update({ deleted_at: new Date().toISOString() }).eq("id", Number(bid));
      } else {
        await admin.from("booking_requests").insert({
          kind, conversation_id: conv.id, phone: local, name: conv.name || null, patient_id: conv.patient_id ?? null,
          booking_id: kind === "book" ? null : bid, day: kind === "cancel" ? null : slot.day, urgent: book === "urgent_accepted",
        });
      }
    }
    return reply({ ok: true });
  } catch (e) {
    return reply({ error: String((e as Error)?.message ?? e) }, 500);
  }
});

async function sendOutbox(id: number) {
  const { data: ob } = await admin.from("outbox").select("*").eq("id", id).maybeSingle();
  if (!ob || ob.status !== "queued") return { skipped: "not queued" };
  const fail = async (result: unknown) => { await admin.from("outbox").update({ status: "failed", result: JSON.stringify(result).slice(0, 500) }).eq("id", id); return { error: result }; };
  const { data: conv } = await admin.from("conversations").select("*").eq("id", ob.conversation_id).single();
  if (!conv) return fail("no conversation");
  const base = ((await admin.from("settings").select("value").eq("key", "wa180").single()).data?.value?.base ?? "").replace(/\/$/, "");
  const token = Deno.env.get("WA180_TOKEN");
  if (!base || !token) return fail("180 is not connected");
  const text = String(ob.body).trim();
  const r = await fetch(`${base}/contact/send-message`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ phone_number: conv.phone, message_body: text }),
  });
  const res = await r.json().catch(() => ({}));
  if (!r.ok || res?.result === "failed") return fail(res);
  const wa_id = (JSON.stringify(res).match(/wamid\.[A-Za-z0-9_=\-+\/]+/) ?? [null])[0];
  const draft = ob.message_id ? (await admin.from("messages").select("*").eq("id", ob.message_id).maybeSingle()).data : null;
  let mid: number | null = null;
  if (draft && draft.status === "draft") {
    await admin.from("messages").update({ status: "sent", body: text, wa_id, meta: { ...draft.meta, edited: text !== draft.body, by: "desk", ...(ob.meta ?? {}), wa180: res } }).eq("id", draft.id);
    mid = draft.id;
  } else {
    mid = (await admin.from("messages").insert({ conversation_id: conv.id, dir: "out", body: text, status: "sent", wa_id, meta: { by: "desk", ...(ob.meta ?? {}), wa180: res } }).select("id").single()).data?.id ?? null;
  }
  // older drafts of this chat are answered now
  await admin.from("messages").update({ status: "discarded" }).eq("conversation_id", conv.id).eq("status", "draft");
  await admin.from("conversations").update({ last_at: new Date().toISOString(), last_body: text.slice(0, 120), unread: 0 }).eq("id", conv.id);
  await admin.from("alerts").update({ done: true }).eq("conversation_id", conv.id).eq("done", false);
  await admin.from("outbox").update({ status: "sent", sent_at: new Date().toISOString(), result: mid ? String(mid) : null }).eq("id", id);
  return { ok: true, message_id: mid };
}
