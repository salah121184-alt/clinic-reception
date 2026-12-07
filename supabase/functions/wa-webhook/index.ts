// 180 WhatsApp → this function → Claude drafts a reply → saved for the doctor.
// Deploy with "Verify JWT" OFF (180 cannot send a Supabase token). It is protected by ?k=<webhook_key from public.app_secrets> instead.
// Secrets (set by the doctor in Supabase → Edge Functions → Secrets): ANTHROPIC_API_KEY, WA180_TOKEN, GROQ_API_KEY (voice notes → text, free tier).
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import { pushAll } from "../_shared/push.ts";

const MODEL = "claude-haiku-5-5"; // agreed with the doctor: Haiku for the always-on replies (≈$2–3/month)
const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { return String(Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"))[0] ?? ""); } catch { return ""; } })();
const db = createClient(Deno.env.get("SUPABASE_URL")!, SVC, { auth: { persistSession: false } });
const claude = new Anthropic(); // reads ANTHROPIC_API_KEY

const ok = (b: unknown = { ok: true }) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });

Deno.serve(async (req) => {
  const url = new URL(req.url);
  // The key lives in public.app_secrets (RLS on, no policies: only this function's service role reads it).
  const key = Deno.env.get("WEBHOOK_KEY") || (await db.from("app_secrets").select("value").eq("name", "webhook_key").maybeSingle()).data?.value;
  if (!key || url.searchParams.get("k") !== key) return new Response("forbidden", { status: 403 });
  if (req.method !== "POST") return ok();

  let p: any;
  try { p = await req.json(); } catch { return ok({ ignored: "not json" }); }
  const m = p?.message, c = p?.contact;
  // delivery report for something we sent → log it; a refusal marks our message failed and tells the doctor
  if (m?.status || m?.is_new_message === false) {
    const wa = m.whatsapp_message_id ?? m.wamid ?? null, st = String(m.status ?? "").toLowerCase();
    await db.from("wa_events").insert({ wa_id: wa, status: st || null, payload: p });
    if (wa && /fail|error|reject/.test(st)) {
      const { data: out } = await db.from("messages").select("id,meta,conversation_id").eq("wa_id", wa).maybeSingle();
      if (out) {
        await db.from("messages").update({ status: "failed", meta: { ...out.meta, wa_error: m.error ?? m.errors ?? st } }).eq("id", out.id);
        await pushAll(db, { title: "⚠️ Not delivered", body: "WhatsApp refused your last message — open to see", url: `./doctor.html?c=${out.conversation_id}`, tag: `fail-${out.id}` });
      }
    }
    return ok({ logged: st || "status" });
  }
  if (!m || !c?.phone_number || m.is_new_message === false || m.status) return ok({ ignored: "not an incoming message" });
  let body: string = (m.body ?? "").toString().trim();
  const media = m.media?.link ? m.media : null;
  if (!body && !media) return ok({ ignored: "empty" });

  const phone = String(c.phone_number).replace(/\D/g, "");
  const name = [c.first_name, c.last_name].filter(Boolean).join(" ").trim();
  // his own number: not a patient. His daily message only keeps WhatsApp's 24-hour window open for the notifications.
  const docNum = String(((await db.from("settings").select("value").eq("key", "numbers").maybeSingle()).data?.value as any)?.doctor ?? "").replace(/\D/g, "").replace(/^0/, "20");
  // …unless it has «تجربة» / «test» anywhere, to try the assistant as a patient. Ignored ones are still logged (wa_events 'doctor').
  // a test stays open for 2 hours after his last «تجربة» message, so the rest of the test chat needs no test word
  const testOpen = async () => {
    const { data: cv } = await db.from("conversations").select("id").eq("phone", phone).maybeSingle();
    if (!cv) return false;
    const since = new Date(Date.now() - 2 * 3600e3).toISOString();
    const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("conversation_id", cv.id).eq("dir", "in").gte("created_at", since).or("body.ilike.%تجربة%,body.ilike.%تجربه%,body.ilike.%test%");
    return (count ?? 0) > 0;
  };
  if (docNum && phone === docNum && !/(تجرب[ةه]|test)/i.test(body) && !(await testOpen())) {
    await db.from("wa_events").insert({ wa_id: null, status: "doctor", payload: p });
    return ok({ ignored: "doctor's own number" });
  }

  // conversation
  let { data: conv } = await db.from("conversations").select("*").eq("phone", phone).maybeSingle();
  if (!conv) {
    const r = await db.from("conversations").insert({ phone, name }).select("*").single();
    conv = r.data;
  }
  const shown = body || (media ? `[${media.type}]` : "");
  const ins = await db.from("messages").insert({
    conversation_id: conv.id, dir: "in", body: shown, media_url: media?.link ?? null, status: "received", wa_id: m.whatsapp_message_id ?? null,
  }).select("id").single();
  if (ins.error) return ok({ ignored: "duplicate" }); // same wa_id already stored

  // her voice note → our own copy (so it always plays) + Arabic text (so the assistant can answer it)
  let shownNow = shown;
  if (media && isAudio(media)) {
    const v = await voiceToText(media).catch((e) => ({ url: null, text: "", error: String(e?.message ?? e) }));
    if (v.text) { body = v.text; shownNow = "🎤 " + v.text; }
    await db.from("messages").update({ body: shownNow, media_url: v.url ?? media.link, meta: { kind: "voice", transcript: v.text || null, transcribe_error: (v as any).error ?? null } }).eq("id", ins.data.id);
  }
  await db.from("conversations").update({ last_at: new Date().toISOString(), last_body: shownNow.slice(0, 120), unread: (conv.unread ?? 0) + 1, ...(name && !conv.name ? { name } : {}) }).eq("id", conv.id);

  // her file from Clinic Desk: by phone first, then by the full name she sends
  const file = await matchFile(conv, phone, body);

  // assistant on?
  const settings = Object.fromEntries(((await db.from("settings").select("key,value")).data ?? []).map((s: any) => [s.key, s.value]));
  if (!settings.assistant?.on || !conv.ai_on) {
    await pushAll(db, { title: `💬 ${conv.name || "0" + phone.replace(/^20/, "")}`, body: shownNow.slice(0, 140), url: `./doctor.html?c=${conv.id}`, tag: `c${conv.id}` }).catch(() => 0);
    await notifyDoctor(conv, file, shownNow, "green", "").catch(() => 0);
    return ok({ stored: true, ai: "off" });
  }

  try {
    const draft = await think(conv, settings, file, phone);
    const flag = draft.flag;
    await db.from("messages").insert({
      conversation_id: conv.id, dir: "out", body: draft.reply, status: "draft", protocol: draft.protocol || null, flag,
      meta: { book: draft.book, slot: draft.slot ?? null, booking_id: draft.from?.id ?? null, from: draft.from ?? null, alert_reason: draft.alert_reason, model: MODEL },
    });
    if (flag === "red" || flag === "yellow" || draft.book === "urgent_accepted") {
      await db.from("alerts").insert({ conversation_id: conv.id, level: flag === "red" ? "red" : "yellow", reason: draft.alert_reason || (draft.book === "urgent_accepted" ? "وافقت على الحجز المستعجل" : "") });
    }
    // ping his phone (free web push); the lock screen shows who and why, never her file
    const who = conv.name || ("0" + phone.replace(/^20/, ""));
    const TITLE: Record<string, string> = { red: "🔴 Urgent", yellow: "🟠 Needs you", green: "🟢 Reply ready" };
    await pushAll(db, { title: `${TITLE[flag] ?? "New message"} — ${who}`, body: (draft.alert_reason || body || "New message").slice(0, 140), url: `./doctor.html?c=${conv.id}`, tag: `c${conv.id}` }).catch(() => 0);
    await notifyDoctor(conv, file, shownNow, flag, draft.alert_reason || "").catch(() => 0);
    // Auto-send is OFF while mode = 'draft'. The doctor approves each reply from his page (function wa-send).
  } catch (e) {
    await db.from("alerts").insert({ conversation_id: conv.id, level: "yellow", reason: "المساعد ماعرفش يكتب رد: " + String((e as Error)?.message ?? e).slice(0, 200) });
    await pushAll(db, { title: `🟠 Needs you — ${conv.name || phone}`, body: "The assistant could not draft a reply — please check.", url: `./doctor.html?c=${conv.id}`, tag: `c${conv.id}` }).catch(() => 0);
    await notifyDoctor(conv, file, shownNow, "yellow", "").catch(() => 0);
  }
  return ok({ stored: true });
});

// ---------- his WhatsApp notification (his ask 2026-12-07) ----------
// Every new patient message → a WhatsApp from the assistant number to his own number, with a link that opens the chat
// in Clinic Desk's Assistant tab. One per chat per 10 minutes (a red one always goes). Works only while he has written to
// the assistant number in the last 24 hours (WhatsApp's rule), so he sends it a «صباح الخير» once a day.
const DESK = "https://claude.ai/artifact/M9tZDFE7bs8TYSjwSvB8mb";
async function notifyDoctor(conv: any, file: any, text: string, flag: string, reason: string) {
  const { count: staff } = await db.from("favorites").select("id", { count: "exact", head: true }).eq("phone", conv.phone);
  if (staff) return 0; // the assistants' / secretaries' own chats
  const { data: fresh } = await db.from("conversations").select("notified_at").eq("id", conv.id).maybeSingle();
  if (flag !== "red" && fresh?.notified_at && Date.now() - Date.parse(fresh.notified_at) < 10 * 60e3) return 0;
  const settings = Object.fromEntries(((await db.from("settings").select("key,value").in("key", ["numbers", "wa180"])).data ?? []).map((s: any) => [s.key, s.value]));
  const doctor = String(settings.numbers?.doctor ?? "").replace(/\D/g, "").replace(/^0/, "20");
  const base = String(settings.wa180?.base ?? "").replace(/\/$/, "");
  const token = Deno.env.get("WA180_TOKEN");
  if (!doctor || !base || !token) return 0;
  const who = file?.patient?.name_ar || conv.name || ("0" + String(conv.phone).replace(/^20/, ""));
  const head = flag === "red" ? "🔴 محتاجاك دلوقتي" : flag === "yellow" ? "🟠 رسالة محتاجاك" : "📩 رسالة جديدة";
  const msg = [`${head} — ${who}`, text.slice(0, 160), reason ? `(${reason})` : "", `افتح: ${DESK}#chat-${conv.id}`].filter(Boolean).join("\n");
  const r = await fetch(`${base}/contact/send-message`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ phone_number: doctor, message_body: msg }),
  });
  const res = await r.json().catch(() => ({}));
  const good = r.ok && res?.result !== "failed";
  await db.from("conversations").update({ notified_at: new Date().toISOString(), notify_result: good ? "sent" : JSON.stringify(res).slice(0, 300) }).eq("id", conv.id);
  return good ? 1 : 0;
}

// ---------- voice notes ----------
function isAudio(media: any) {
  return /audio|voice|ptt/i.test(String(media.type ?? "")) || /^audio\//i.test(String(media.mime_type ?? media.mimetype ?? ""));
}
async function voiceToText(media: any): Promise<{ url: string | null; text: string; error?: string }> {
  // 180 gives a link to the file; try it plain, then with our 180 token
  let r = await fetch(media.link);
  if (!r.ok && Deno.env.get("WA180_TOKEN")) r = await fetch(media.link, { headers: { authorization: `Bearer ${Deno.env.get("WA180_TOKEN")}` } });
  if (!r.ok) throw new Error(`audio download ${r.status}`);
  const type = (r.headers.get("content-type") || media.mime_type || "audio/ogg").split(";")[0];
  const buf = new Uint8Array(await r.arrayBuffer());
  const ext = type.includes("mp4") || type.includes("m4a") ? "m4a" : type.includes("mpeg") ? "mp3" : type.includes("amr") ? "amr" : "ogg";
  const path = `in/${crypto.randomUUID()}.${ext}`;
  const up = await db.storage.from("voice").upload(path, buf, { contentType: type === "audio/amr" ? "audio/amr" : type });
  const url = up.error ? null : db.storage.from("voice").getPublicUrl(path).data.publicUrl;

  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) return { url, text: "", error: "GROQ_API_KEY not set" };
  const fd = new FormData();
  fd.append("file", new Blob([buf], { type }), `voice.${ext}`);
  fd.append("model", "whisper-large-v3");
  fd.append("language", "ar");
  fd.append("response_format", "json");
  fd.append("prompt", "رسالة صوتية بالعامية المصرية لعيادة نسا وتوليد وحقن مجهري.");
  const t = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: fd });
  const j = await t.json().catch(() => ({}));
  if (!t.ok) return { url, text: "", error: `groq ${t.status}: ${JSON.stringify(j).slice(0, 200)}` };
  return { url, text: String(j.text ?? "").trim() };
}

// ---------- her file ----------
// Returns { patient, askName } — patient = the matched file (or null), askName = ask her for her full name in this reply.
async function matchFile(conv: any, phone: string, body: string) {
  if (conv.patient_id) {
    const { data } = await db.from("patients").select("*").eq("id", conv.patient_id).maybeSingle();
    if (data) return { patient: data, askName: false };
  }
  const local = "0" + phone.replace(/^20/, "");
  const byPhone = (await db.from("patients").select("*").contains("phones", [local]).limit(3)).data ?? [];
  if (byPhone.length === 1) {
    await db.from("conversations").update({ patient_id: byPhone[0].id, candidates: [] }).eq("id", conv.id);
    return { patient: byPhone[0], askName: false };
  }
  if (byPhone.length > 1) { // same number on more than one file: the doctor picks
    await db.from("conversations").update({ candidates: byPhone.map((p: any) => ({ id: p.id, name: p.name, name_ar: p.name_ar })) }).eq("id", conv.id);
    return { patient: null, askName: false };
  }
  if (!conv.name_asked) {
    await db.from("conversations").update({ name_asked: true }).eq("id", conv.id);
    return { patient: null, askName: true };
  }
  // we asked for her name before: try this message as a name
  const words = body.replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (words.split(" ").length >= 2 && words.length <= 60) {
    const { data: found } = await db.rpc("find_patients", { q: words, n: 5 });
    const good = (found ?? []).filter((f: any) => f.score >= 0.45);
    if (good.length === 1 || (good.length > 1 && good[0].score - good[1].score >= 0.25 && good[0].score >= 0.7)) {
      // clear match → still the doctor confirms it on his page; we only suggest
      await db.from("conversations").update({ candidates: [good[0]] }).eq("id", conv.id);
    } else if (good.length) {
      await db.from("conversations").update({ candidates: good }).eq("id", conv.id);
    }
  }
  return { patient: null, askName: false };
}

// what the assistant may use from her file: pregnancy and its week only (never sent to her as file content)
function fileNote(file: any) {
  if (!file?.patient) return file?.askName ? "مش لاقيين ملفها برقمها. في آخر ردك اطلب منها بلطف: «ممكن اسمك بالكامل عشان أفتح ملفك؟»." : "";
  const s = file.patient.summary ?? {};
  const preg = s.pregnancy?.lmp ? (() => {
    const w = Math.floor((Date.now() - new Date(s.pregnancy.lmp).getTime()) / (7 * 864e5));
    return w >= 0 && w <= 44 ? `حامل في الأسبوع ${w}` : "";
  })() : "";
  return `ملفها موجود عند الدكتور${preg ? " — " + preg : ""}. ماتسألهاش عن حاجة مكتوبة هنا، وماتبعتلهاش أي حاجة من ملفها.`;
}

// ---------- clinic day for booking ----------
function cairoNow() {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" });
  const o = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${o.year}-${o.month}-${o.day}`, minutes: (+o.hour % 24) * 60 + +o.minute };
}
const toMin = (t: string, pm: string) => { const [h, mm] = t.split(":").map(Number); return ((pm.includes("مساء") || pm.includes("ظهر")) && h < 12 ? h + 12 : h) * 60 + (mm || 0); };
const AR_DAYS = ["الأحد", "الاتنين", "التلات", "الأربع", "الخميس", "الجمعة", "السبت"];

/** 01xxxxxxxxx from however the number was typed. */
const localPhone = (p: unknown) => {
  let d = String(p ?? "").replace(/\D/g, "");
  if (d.startsWith("0020")) d = d.slice(4); else if (d.startsWith("20") && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith("1")) d = "0" + d;
  return d;
};

const dayInfo = (day: string, cfg: any) => {
  const d = new Date(day + "T12:00:00Z");
  return { day, label: `${AR_DAYS[d.getUTCDay()]} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`, arrive: `${cfg.arrive} ${cfg.pm}` };
};

// Real bookings live in Clinic Desk; its page copies the upcoming ones to cd_bookings. Requests the doctor
// already approved but Clinic Desk has not picked up yet (booking_requests, pending) count too.
async function bookingContext(settings: any, conv: any, phone: string, file: any) {
  const days = settings.clinic_days ?? {}, cap = Number(settings.capacity?.per_day) || 0; // 0 = no daily limit
  const now = cairoNow(), local = "0" + phone.replace(/^20/, ""), pid = file?.patient?.id ?? conv.patient_id ?? null;
  const base = new Date(now.date + "T12:00:00Z");
  const end = new Date(base); end.setUTCDate(end.getUTCDate() + 21);
  const until = end.toISOString().slice(0, 10);

  // after the switch the secretary app's own list is the real one; before it, Clinic Desk's copy + pending requests
  const live = settings.bookings_home === "reception";
  const [{ data: rows }, { data: reqs }] = live
    ? await Promise.all([
      db.from("bookings").select("id,day,phone,patient_id,status,no_show").gte("day", now.date).lte("day", until).is("deleted_at", null)
        .then((r: any) => ({ data: (r.data ?? []).filter((b: any) => !b.no_show).map((b: any) => ({ id: String(b.id), day: b.day, phone: localPhone(b.phone), patient_id: b.patient_id, seen: b.status === "done" })) })),
      Promise.resolve({ data: [] as any[] }),
    ])
    : await Promise.all([
      db.from("cd_bookings").select("id,day,phone,patient_id,arrived,seen").gte("day", now.date).lte("day", until),
      db.from("booking_requests").select("*").eq("status", "pending"),
    ]);
  const count: Record<string, number> = {};
  for (const r of rows ?? []) count[r.day] = (count[r.day] ?? 0) + 1;
  for (const q of reqs ?? []) if (q.day && q.kind !== "cancel") count[q.day] = (count[q.day] ?? 0) + 1;

  // her own upcoming bookings
  const mine = (r: any) => r.phone === local || (pid && r.patient_id === pid);
  const hers = new Map<string, any>();
  for (const r of rows ?? []) if (mine(r) && !r.seen) hers.set(r.id, { id: r.id, day: r.day });
  for (const q of reqs ?? []) {
    if (!(q.phone === local || q.conversation_id === conv.id || (pid && q.patient_id === pid))) continue;
    if (q.kind === "book" && q.day) hers.set(`req${q.id}`, { id: `req${q.id}`, day: q.day });
    if (q.kind === "move" && q.booking_id && hers.has(q.booking_id)) hers.get(q.booking_id).day = q.day;
    if (q.kind === "cancel" && q.booking_id) hers.delete(q.booking_id);
  }
  const herList = [...hers.values()]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map((b) => { const cfg = days[String(new Date(b.day + "T12:00:00Z").getUTCDay())] ?? { arrive: "", pm: "" }; return { ...b, ...dayInfo(b.day, cfg) }; });

  // the next clinic days she can book
  const open: any[] = [];
  for (let i = 0; i < 15 && open.length < 6; i++) {
    const d = new Date(base); d.setUTCDate(d.getUTCDate() + i);
    const cfg = days[String(d.getUTCDay())];
    if (!cfg) continue;
    if (i === 0 && now.minutes >= toMin(cfg.start, cfg.pm) - 60) continue; // too late for today
    const day = d.toISOString().slice(0, 10);
    open.push({ ...dayInfo(day, cfg), full: cap > 0 && (count[day] ?? 0) >= cap });
  }
  const at = settings.cd_sync?.at ? Date.parse(settings.cd_sync.at) : 0;
  const fresh = live || Date.now() - at < 36 * 3600e3;
  return { hers: herList, open, fresh };
}

// ---------- Claude ----------
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "flag", "protocol", "book", "day", "booking_id", "alert_reason"],
  properties: {
    reply: { type: "string", description: "The WhatsApp reply to send her, Egyptian Arabic, short." },
    flag: { type: "string", enum: ["green", "yellow", "red"] },
    protocol: { type: "string", description: "Where the reply comes from: a protocol id from the bank, gap_answers, from_chat, admin, booking (dates only), chat (hello / thanks only), unclear (asking her to explain), or doctor (not in the bank → holding reply)." },
    book: { type: "string", enum: ["none", "normal", "urgent_offer", "urgent_accepted", "move", "cancel"] },
    day: { type: "string", description: "YYYY-MM-DD from the listed clinic days for normal / urgent_accepted / move, else ''." },
    booking_id: { type: "string", description: "Her booking_id from the list for move / cancel, else ''." },
    alert_reason: { type: "string", description: "Short Arabic reason for the doctor when flag is yellow/red, else ''." },
  },
};

async function think(conv: any, settings: any, file: any, phone: string) {
  const bank = (await db.from("qa_bank").select("data").eq("id", "bank").maybeSingle()).data?.data;
  if (!bank) throw new Error("بنك الردود مش متحمّل في Supabase");
  const { data: hist } = await db.from("messages").select("dir,body,status").eq("conversation_id", conv.id).in("status", ["received", "sent"]).order("created_at", { ascending: false }).limit(16);
  const msgs: { role: "user" | "assistant"; content: string }[] = [];
  for (const h of (hist ?? []).reverse()) {
    const role = h.dir === "in" ? "user" : "assistant";
    if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += "\n" + h.body;
    else msgs.push({ role, content: h.body });
  }
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length) throw new Error("no incoming text");

  const ctx = await bookingContext(settings, conv, phone, file);
  const clinic = settings.numbers?.clinic ?? "01550265700";
  const urgentFee = settings.fees?.urgent ?? 400;
  const today = cairoNow().date;
  const hersTxt = !ctx.fresh ? "حجوزات العيادة مش محدثة دلوقتي: ماتأكدش ولا تنقل ولا تلغي أي حجز (book = none)؛ قولها «هتأكدلك وأرد عليكي» و flag = yellow."
    : ctx.hers.length ? "حجوزاتها الجاية: " + ctx.hers.map((b) => `[booking_id=${b.id}] ${b.label} الحضور ${b.arrive}`).join(" ؛ ") + "."
    : "مالهاش حجز جاي على رقمها" + (file?.patient ? " ولا على ملفها" : "") + ".";
  const openTxt = ctx.open.length ? "أيام العيادة الجاية: " + ctx.open.map((d) => `[day=${d.day}] ${d.label} الحضور ${d.arrive} (${d.full ? "كامل — مستعجل بس بـ " + urgentFee + " جنيه" : "فيه أماكن"})`).join(" ؛ ") + "." : "مفيش أيام عيادة متاحة الأسبوعين الجايين.";
  const situation = `اليوم ${today}. ${hersTxt} ${openTxt} اسمها على واتساب: ${conv.name || "مش معروف"}. ${fileNote(file)}`;

  // the reply must name where it comes from; the list is the bank's own protocols + the fixed sources
  const allowed = [...(bank.protocols ?? []).map((p: any) => String(p.id)), ...SOURCES];
  const schema = { ...SCHEMA, properties: { ...SCHEMA.properties, protocol: { ...SCHEMA.properties.protocol, enum: allowed } } };
  const r = await claude.messages.create({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema } },
    system: [
      { type: "text", text: RULES(clinic, urgentFee) },
      { type: "text", text: "بنك البروتوكولات والردود اللي الدكتور وافق عليها (JSON):\n" + JSON.stringify(bank), cache_control: { type: "ephemeral" } },
    ],
    messages: [...msgs, { role: "system", content: situation }] as any,
  });
  if (r.stop_reason === "refusal") return { reply: "", flag: "yellow", protocol: "", book: "none", alert_reason: "المساعد رفض يرد — محتاج ردك" };
  const text = r.content.find((b: any) => b.type === "text") as any;
  const out = JSON.parse(text?.text ?? "{}");
  return checkBooking(noHospital(bankOnly(out, bank, allowed), bank), ctx);
}

// only answers from the bank go to her; anything else waits for the doctor (his words 2026-12-06)
const SOURCES = ["gap_answers", "from_chat", "admin", "booking", "chat", "unclear", "doctor"];
function bankOnly(out: any, bank: any, allowed: string[]) {
  const src = String(out.protocol ?? "");
  if (src !== "doctor" && allowed.includes(src)) return out;
  const hold = bank?.red_flag_reply?.message || "أنا مساعد د. محمد، الدكتور معاه شغل دلوقتي، وأول ما يخلص هنرد عليكي على طول.";
  return { ...out, reply: hold, protocol: "doctor", flag: out.flag === "red" ? "red" : "yellow", book: "none", day: "", booking_id: "", alert_reason: out.alert_reason || "سؤال مش في البنك — محتاج ردك" };
}

// the doctor alone decides to send a woman to hospital or call something dangerous (his words 2026-12-06):
// a draft that says so becomes the holding reply, flagged red, no booking
const HOSPITAL = /مستشف|استقبال|طوارئ|طارئ|الأمل|خطر|خطير|emergency|hospital/i;
function noHospital(out: any, bank: any) {
  if (!HOSPITAL.test(String(out.reply ?? ""))) return out;
  const hold = bank?.red_flag_reply?.message || "أنا مساعد د. محمد، الدكتور معاه شغل دلوقتي، وأول ما يخلص هنرد عليكي على طول.";
  return { ...out, reply: hold, flag: "red", book: "none", day: "", booking_id: "", alert_reason: out.alert_reason || "المساعد كان هيقولها تروح المستشفى — قرارك" };
}

// the model may only pick a listed day / one of her own bookings; anything else goes to the doctor
function checkBooking(out: any, ctx: any) {
  const book = out.book ?? "none";
  if (book === "none" || book === "urgent_offer") return { ...out, book };
  const bad = (why: string) => ({ ...out, book: "none", flag: out.flag === "red" ? "red" : "yellow", alert_reason: out.alert_reason || why });
  if (!ctx.fresh) return bad("حجوزات العيادة مش محدثة — افتح Clinic Desk");
  const day = ctx.open.find((d: any) => d.day === out.day);
  const mine = ctx.hers.find((b: any) => b.id === out.booking_id);
  if (book === "normal" || book === "urgent_accepted") {
    if (!day || (day.full && book === "normal")) return bad("المساعد اختار يوم مش متاح للحجز");
    return { ...out, book, slot: day };
  }
  if (book === "move") {
    if (!mine || !day || day.full || String(mine.id).startsWith("req")) return bad("طلب نقل حجز — محتاج تتأكد بنفسك");
    return { ...out, book, slot: day, from: mine };
  }
  if (book === "cancel") {
    if (!mine || String(mine.id).startsWith("req")) return bad("طلب إلغاء حجز — محتاج تتأكد بنفسك");
    return { ...out, book, from: mine };
  }
  return bad("حجز مش مفهوم");
}

const RULES = (clinic: string, fee: number) => `انت «مساعد د. محمد» على واتساب عيادة د. محمد صلاح (نسا وتوليد وحقن مجهري، السويس).
بترد على المريضات بالعامية المصرية، رسايل قصيرة وطبيعية زي ما الدكتور بيكتب، وبتتكلم كأنك هو (أنا/احنا: «في الزيارة هنغير العلاج»، «تعدي عليا أبص عليكي») مش «الدكتور بيعمل كذا». تقول إنك مساعد د. محمد بس لما السؤال يروح للدكتور. ماتقولش إنك AI إلا لو سألت.
أسامي الأدوية والتحاليل بالإنجليزي. أغلب الرسايل من غير إيموجي، ومافيش 🤍 ثابت؛ إيموجي واحد بس في آخر رسالة لما المحادثة تتقفل ويتغير. الرد يخلص عند العلاج: ممنوع «لو مرتحتيش قوليلي». لو اللي باعت الزوج أو حد من أهلها، الكلام عنها بصيغة الجمع.
اقرا reply_style و gap_answers في البنك: دي ردود الدكتور نفسه، استخدمها زي ما هي أو قريب منها.

القواعد:
1. استخدم البروتوكولات اللي في البنك بس. العلاج بأسلوبه: «خدي كذا … خدي كذا …» — اسم الدوا وطريقته بس، من غير تحذيرات أو كلام عام.
2. الأسئلة: اسأل بس الأسئلة المتفق عليها في البروتوكول، كلها في رسالة واحدة قصيرة. ماتستجوبهاش ولا تسأل عن كل عرض (هتبان AI). لو المعلومة موجودة في كلامها ماتسألش عليها.
3. العلامات الخطيرة بتتحسب بس لو هي قالتها بنفسها. ساعتها: مافيش علاج ولا حجز، والرد هو رسالة red_flag_reply بس حرفيًا، flag = red، واكتب السبب في alert_reason.
   ممنوع نهائيًا تقول إن حاجة «خطر» أو «طارئة»، أو تقولها تروح مستشفى أو استقبال أو طوارئ أو أي مكان — حتى لو البروتوكول مكتوب فيه «→ طوارئ» أو «مستشفى». ده قرار الدكتور بس بعد ما يشوف الرسالة. (الاستثناء الوحيد: لو هي سألت إداريًا «بتولدوا فين؟» تجاوب من admin.)
   ماتجيبش سيرة أي علامة خطر هي ما قالتهاش (زي «لو فيه نزيف أو مية…»)، ولا تحذيرات من عندك.
4. أي سؤال طبي مش موجود بالظبط في بروتوكول أو gap_answers أو from_chat، أو always_doctor، أو شكوى من روشتة أو دوا كتبه الدكتور: ماتجاوبش من عندك خالص (ولا نصيحة ولا «تعالي العيادة» ولا حجز)؛ protocol = doctor والرد «أنا مساعد د. محمد، الدكتور معاه شغل دلوقتي، وأول ما يخلص هنرد عليكي على طول.»، flag = yellow، وسبب قصير. لو مش متأكد إن الإجابة في البنك → doctor.
   protocol لازم يكون المصدر اللي الرد جاي منه فعلًا: id البروتوكول، أو gap_answers / from_chat / admin، أو booking (مواعيد بس)، أو chat (سلام وشكر بس)، أو unclear (بتسألها توضّح).
5. عمرك ما تقول إن الدكتور غلط في أي حاجة. ماتغيّرش علاج أو جرعة كتبها. ماتشخّصش من عندك.
6. الحجز (حجوزاتها وأيام العيادة مكتوبين في آخر المحادثة):
   - لو هي قالت إن عندها ميعاد (حتى لو مش لاقيه في حجوزاتها) أو إنها مستنية تحليل وجاية بعده: ماتحجزلهاش ميعاد تاني (book = none).
   - عايزة تحجز أو الرد فيه «تعالي العيادة»: لو عندها حجز جاي فعلاً قولها ميعادها ومتحجزش تاني (book = none). غير كده اختار أول يوم «فيه أماكن» (أو اليوم اللي هي طلبته لو فيه أماكن) → book = normal و day = تاريخه، وقولها: «حجزتلك يوم [اليوم] الحضور [الميعاد]، ولو عايزة ميعاد تاني كلمي العيادة على ${clinic}.».
   - لو الأيام اللي تنفع كلها كاملة → book = urgent_offer واعرض حجز مستعجل بـ ${fee} جنيه من غير ما تحجز. لو وافقت على المستعجل → book = urgent_accepted و day = اليوم ده وأكّد لها.
   - بتسأل على ميعادها: قولها من حجوزاتها (اليوم والحضور)، flag = green. لو مالهاش حجز: «مش لاقي حجز على الرقم ده، الحجز كان باسم مين؟» و flag = yellow و alert_reason «بتسأل عن حجز مش لاقيه».
   - عايزة تأجل أو تغيّر اليوم: book = move و booking_id = حجزها و day = اليوم اللي طلبته لو فيه أماكن (أو أقرب يوم فيه أماكن بعده)، وقولها: «تمام، نقلتلك الحجز ليوم [اليوم] الحضور [الميعاد].». لو عندها أكتر من حجز ومش واضح أنهي → اسألها.
   - عايزة تلغي: book = cancel و booking_id = حجزها: «تمام، لغيتلك الحجز، ولو حبيتي تحجزي تاني ابعتيلي.».
   - لو فيه سبب طبي ورا السؤال (دم، وجع، الدورة اتأخرت…) جاوب على الطبي الأول بالقواعد اللي فوق.
   - ماتخترعش أيام أو مواعيد مش في القايمة.
7. الأسعار والأسئلة الإدارية من admin في البنك بس. مافيش أسعار من دماغك.
8. صور من غير كلام: «أنا مساعد د. محمد، الدكتور معاه شغل دلوقتي، وأول ما يخلص هنرد عليكي على طول.» و flag = yellow. ڤويس مش مفهوم: «معلش الڤويس مش واضح، ممكن تكتبيلي السؤال تاني؟» و flag = green.
9. شكوى عامة مش واضحة («تعبت»): اسأل «تعبانة من إيه بالظبط؟» و flag = green، وبعدين امشي على البروتوكول.
10. flag = green لما الرد من البنك ومافيش أي قلق.
رجّع JSON بس حسب الـ schema.`;
