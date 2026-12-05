// Web push to the doctor's phone (the «مساعدي» web app on his iPhone home screen). Free: no Meta, no paid service.
// The VAPID key pair is made by the server itself the first time and kept in public.app_secrets (no client access).
import webpush from "npm:web-push@3.6.7";

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function vapidKeys(db: any): Promise<{ publicKey: string; privateKey: string }> {
  const { data } = await db.from("app_secrets").select("name,value").in("name", ["vapid_public", "vapid_private"]);
  const m = Object.fromEntries((data ?? []).map((r: any) => [r.name, r.value]));
  if (m.vapid_public && m.vapid_private) return { publicKey: m.vapid_public, privateKey: m.vapid_private };
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const raw = new Uint8Array([4, ...fromB64u(jwk.x!), ...fromB64u(jwk.y!)]);
  const keys = { publicKey: b64u(raw), privateKey: jwk.d! };
  // first writer wins, so two calls at once still agree on one pair
  await db.from("app_secrets").upsert([{ name: "vapid_public", value: keys.publicKey }, { name: "vapid_private", value: keys.privateKey }], { onConflict: "name", ignoreDuplicates: true });
  return vapidKeys(db);
}

/** Sends to every subscribed device; drops subscriptions the browser has thrown away. */
export async function pushAll(db: any, msg: { title: string; body: string; url?: string; tag?: string }) {
  const { data: subs } = await db.from("push_subs").select("id,sub");
  if (!subs?.length) return 0;
  const k = await vapidKeys(db);
  webpush.setVapidDetails("mailto:assistant@drmsalah.org", k.publicKey, k.privateKey);
  let sent = 0;
  await Promise.all(subs.map(async (s: any) => {
    try {
      await webpush.sendNotification(s.sub, JSON.stringify(msg), { TTL: 3600, urgency: "high" });
      sent++;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) await db.from("push_subs").delete().eq("id", s.id);
    }
  }));
  return sent;
}
