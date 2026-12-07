// Sending a WhatsApp message from the assistant number (01108319899).
// Since 2026-12-07 straight through Meta's Cloud API when the doctor has set the secret META_WA_TOKEN
// (settings.meta.phone_number_id names the number); otherwise through 180 WhatsApp as before (WA180_TOKEN).
export const GRAPH = "https://graph.facebook.com/v23.0";

/** Meta's key: the Edge secret META_WA_TOKEN, or (since 2026-12-07) the one he pasted in Clinic Desk → public.app_secrets 'meta_wa_token'. */
// deno-lint-ignore no-explicit-any
export async function metaToken(db: any): Promise<string | null> {
  const env = Deno.env.get("META_WA_TOKEN");
  if (env) return env;
  return (await db.from("app_secrets").select("value").eq("name", "meta_wa_token").maybeSingle()).data?.value ?? null;
}

export type SendResult = { ok: boolean; res: unknown; via: "meta" | "180" | "none" };

// deno-lint-ignore no-explicit-any
async function settingsOf(db: any) {
  const rows = (await db.from("settings").select("key,value").in("key", ["meta", "wa180"])).data ?? [];
  // deno-lint-ignore no-explicit-any
  return Object.fromEntries(rows.map((s: any) => [s.key, s.value]));
}

/** Text, or a voice note when audioUrl is given (a public link). `to` = 20xxxxxxxxxx. */
// deno-lint-ignore no-explicit-any
export async function sendWA(db: any, to: string, text: string, audioUrl?: string | null): Promise<SendResult> {
  const s = await settingsOf(db);
  const meta = await metaToken(db), pid = s.meta?.phone_number_id;
  if (meta && pid) {
    const body = audioUrl
      ? { messaging_product: "whatsapp", to, type: "audio", audio: { link: audioUrl } }
      : { messaging_product: "whatsapp", to, type: "text", text: { body: text, preview_url: true } };
    const r = await fetch(`${GRAPH}/${pid}/messages`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${meta}` }, body: JSON.stringify(body),
    });
    // deno-lint-ignore no-explicit-any
    const res: any = await r.json().catch(() => ({}));
    return { ok: r.ok && !res?.error, res, via: "meta" };
  }
  const base = String(s.wa180?.base ?? "").replace(/\/$/, ""), token = Deno.env.get("WA180_TOKEN");
  if (!base || !token) return { ok: false, res: "WhatsApp is not connected (META_WA_TOKEN / WA180_TOKEN)", via: "none" };
  const r = audioUrl
    ? await fetch(`${base}/contact/send-media-message`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ phone_number: to, media_type: "audio", media_url: audioUrl, file_name: audioUrl.split("/").pop() }),
    })
    : await fetch(`${base}/contact/send-message`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ phone_number: to, message_body: text }),
    });
  // deno-lint-ignore no-explicit-any
  const res: any = await r.json().catch(() => ({}));
  return { ok: r.ok && res?.result !== "failed", res, via: "180" };
}

/** WhatsApp's id of the message we sent (both providers put a wamid somewhere in the answer). */
export const wamidOf = (res: unknown) => (JSON.stringify(res ?? "").match(/wamid\.[A-Za-z0-9_=\-+\/]+/) ?? [null])[0];
