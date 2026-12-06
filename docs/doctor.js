import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_KEY, DOCTOR_EMAIL } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FLAG = { red: 'Urgent', yellow: 'Needs you', green: 'From the bank' };
const BOOK = { normal: 'Will book', urgent_offer: 'Urgent offer', urgent_accepted: 'Urgent booking' };
const when = t => new Date(t).toLocaleString('en-GB', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const local = p => '0' + String(p || '').replace(/^20/, '');

let tab = 'need', open = null, CONV = [], DRAFTS = [], ALERTS = [], PAT = {}, FAV = [], settings = {};

// ---------- auth ----------
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showLogin();
  const { data: prof } = await sb.from('profiles').select('role').eq('id', session.user.id).maybeSingle();
  if (prof?.role !== 'doctor') { await sb.auth.signOut(); return showLogin('This is not the doctor account') }
  $('#login').hidden = true; $('#app').hidden = false;
  await loadAll(); live(); setupPush(); openFromLink(location.href);
}
function showLogin(msg = '') { $('#app').hidden = true; $('#login').hidden = false; $('#lerr').textContent = msg }
$('#loginf').addEventListener('submit', async e => {
  e.preventDefault(); $('#lerr').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: DOCTOR_EMAIL, password: e.target.pass.value });
  if (error) { $('#lerr').textContent = 'Wrong password'; return }
  boot();
});
$('#out').onclick = async () => { await sb.auth.signOut(); location.reload() };

// ---------- data ----------
async function loadAll() {
  const [s, c, d, a, f] = await Promise.all([
    sb.from('settings').select('key,value'),
    sb.from('conversations').select('*').order('last_at', { ascending: false }).limit(200),
    sb.from('messages').select('*').eq('status', 'draft').order('created_at', { ascending: false }),
    sb.from('alerts').select('*').eq('done', false).order('created_at', { ascending: false }),
    sb.from('favorites').select('*').order('sort'),
  ]);
  FAV = f.data || [];
  settings = Object.fromEntries((s.data || []).map(x => [x.key, x.value]));
  CONV = c.data || []; DRAFTS = d.data || []; ALERTS = a.data || [];
  const pids = [...new Set(CONV.map(x => x.patient_id).filter(Boolean))];
  PAT = {};
  if (pids.length) { const { data: ps } = await sb.from('patients').select('*').in('id', pids); for (const x of ps || []) PAT[x.id] = x }
  render();
}
let t; function live() {
  const again = () => { clearTimeout(t); t = setTimeout(async () => { await loadAll(); if (open) openChat(open, true) }, 400) };
  sb.channel('doc').on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, again)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'alerts' }, again)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, again).subscribe();
}
const conv = id => CONV.find(c => c.id === id) || {};
// her name from her Clinic Desk file when the number matches; else her WhatsApp name; else the number
const nameOf = c => { const p = c.patient_id && PAT[c.patient_id]; return (p && (p.name_ar || p.name)) || c.name || local(c.phone) || 'No name' };

async function send(payload, btn) {
  btn && (btn.disabled = true);
  const { data, error } = await sb.functions.invoke('wa-send', { body: payload });
  btn && (btn.disabled = false);
  if (error || data?.error) { alert('Not sent: ' + (data?.error || error?.message || '')); return false }
  return true;
}

// ---------- her file ----------
const weeks = lmp => { const w = Math.floor((Date.now() - new Date(lmp)) / 6048e5); return w >= 0 && w <= 44 ? w : null };
function fileCard(c) {
  const p = c.patient_id && PAT[c.patient_id];
  if (p) {
    const s = p.summary || {}, lv = s.lastVisit || {}, w = s.pregnancy?.lmp ? weeks(s.pregnancy.lmp) : null;
    const row = (k, v) => v ? `<div><span class="ph">${k}:</span> ${esc(v)}</div>` : '';
    return `<div class="file"><div class="head" style="margin:0"><span class="nm">📁 ${esc(p.name_ar || p.name)}</span><span class="ph">${esc(p.name_ar ? p.name : '')}</span>
        <button class="link" data-unlink="${c.id}" style="margin-inline-start:auto">Not her?</button></div>
      ${s.alerts ? `<div class="danger">⚠ ${esc(s.alerts)}</div>` : ''}
      ${w !== null ? `<div class="preg">Pregnant · ${w} weeks${s.pregnancy.edd ? ' · EDD ' + esc(s.pregnancy.edd) : ''}</div>` : (s.episode?.kind ? `<div class="preg">${esc(s.episode.kind)}</div>` : '')}
      ${row('Age', s.age)}${row('Obstetric', s.obstetricHx)}${row('Medical', s.medicalHx)}${row('Surgical', s.surgicalHx)}${row('Risk', (s.risks || []).join(', '))}
      ${lv.date ? `<div class="lbl">Last visit ${esc(lv.date)}</div>${row('Complaint', lv.complaint)}${row('U/S', lv.ultrasound)}${row('Rx', lv.rx)}${row('Notes', lv.notes)}` : ''}
      ${s.nextVisit ? row('Next visit', s.nextVisit + (s.nextNotes ? ' — ' + s.nextNotes : '')) : ''}</div>`;
  }
  const cand = (c.candidates || []).map(x => `<button class="btn ghost sm" data-link="${c.id}" data-pid="${esc(x.id)}">${esc(x.name_ar || x.name)}${x.name_ar && x.name ? ' · ' + esc(x.name) : ''}</button>`).join('');
  return `<div class="file none"><div class="ph">${cand ? 'Could be one of these — pick her file:' : (c.name_asked ? 'No file for this number — the assistant asked her full name.' : 'No file for this number.')}</div>
    ${cand ? `<div class="acts" style="justify-content:flex-start">${cand}</div>` : ''}
    <div class="srch"><input placeholder="Find her file by name or number…" data-q="${c.id}"><div class="res" data-r="${c.id}"></div></div></div>`;
}
function wireFiles(root) {
  root.querySelectorAll('[data-link]').forEach(b => b.onclick = async () => { await sb.from('conversations').update({ patient_id: b.dataset.pid, candidates: [] }).eq('id', +b.dataset.link); await loadAll(); if (open) openChat(open, true) });
  root.querySelectorAll('[data-unlink]').forEach(b => b.onclick = async () => { await sb.from('conversations').update({ patient_id: null }).eq('id', +b.dataset.unlink); await loadAll(); if (open) openChat(open, true) });
  root.querySelectorAll('[data-q]').forEach(inp => { let tm; inp.oninput = () => { clearTimeout(tm); tm = setTimeout(async () => {
    const q = inp.value.trim(), box = root.querySelector(`[data-r="${inp.dataset.q}"]`); if (q.length < 3) { box.innerHTML = ''; return }
    const { data } = await sb.rpc('find_patients', { q, n: 6 });
    box.innerHTML = (data || []).map(x => `<button class="btn ghost sm" data-link="${inp.dataset.q}" data-pid="${esc(x.id)}">${esc(x.name_ar || x.name)}${x.name_ar ? ' · ' + esc(x.name) : ''} <span class="ph num">${esc((x.phones || [])[0] || '')}</span></button>`).join('') || '<span class="ph">No match</span>';
    wireFiles(box);
  }, 300) } });
}

// ---------- render ----------
function render() {
  const n = new Set(DRAFTS.map(d => d.conversation_id)).size + ALERTS.filter(a => !DRAFTS.some(d => d.conversation_id === a.conversation_id)).length;
  $('#needn').hidden = !n; $('#needn').textContent = n;
  $('#master').checked = !!settings.assistant?.on;
  $('#mlbl').textContent = settings.assistant?.on ? 'Assistant on (drafts only)' : 'Assistant off';
  $('#v-need').hidden = tab !== 'need'; $('#v-chats').hidden = tab !== 'chats';
  if (tab === 'need') renderNeed(); else if (!open) renderList();
}

async function renderNeed() {
  const v = $('#v-need');
  const lone = ALERTS.filter(a => !DRAFTS.some(d => d.conversation_id === a.conversation_id));
  if (!DRAFTS.length && !lone.length) { v.innerHTML = '<div class="empty">Nothing needs you right now 🤍</div>'; return }
  // her latest messages for each draft
  const ids = [...new Set(DRAFTS.map(d => d.conversation_id))];
  const { data: ins } = ids.length ? await sb.from('messages').select('conversation_id,body,created_at').in('conversation_id', ids).eq('dir', 'in').order('created_at', { ascending: false }).limit(60) : { data: [] };
  // one card per chat: her newest draft, worst flag of the chat, older drafts counted (they go away when this one is sent/discarded)
  const groups = ids.map(id => DRAFTS.filter(d => d.conversation_id === id));
  const RANK = { red: 3, yellow: 2, green: 1 };
  v.innerHTML = groups.map(g => {
    const d = g[0], c = conv(d.conversation_id), m = d.meta || {};
    const flag = g.reduce((f, x) => (RANK[x.flag] || 0) > (RANK[f] || 0) ? x.flag : f, d.flag);
    const why = g.map(x => x.meta?.alert_reason).find(Boolean);
    const hers = (ins || []).filter(x => x.conversation_id === d.conversation_id && x.created_at <= d.created_at).slice(0, Math.min(8, g.length + 2)).reverse();
    const al = ALERTS.find(a => a.conversation_id === d.conversation_id);
    return `<div class="card" data-d="${d.id}">
      <div class="head"><span class="nm">${esc(nameOf(c))}</span><span class="ph num">${esc(local(c.phone))}</span>
        <span class="chip ${flag || 'green'}">${FLAG[flag] || ''}</span>${g.length > 1 ? `<span class="chip p">${g.length} messages</span>` : ''}${d.protocol ? `<span class="chip p">${esc(d.protocol)}</span>` : ''}
        ${m.book && m.book !== 'none' ? `<span class="chip book">${BOOK[m.book]}${m.slot ? ' · ' + esc(m.slot.label) : ''}</span>` : ''}
        <span class="ph" style="margin-inline-start:auto">${when(d.created_at)}</span></div>
      ${al?.reason || why ? `<div class="lbl">Why: ${esc(al?.reason || why)}</div>` : ''}
      ${fileCard(c)}
      <div class="lbl">She wrote</div>${hers.map(h => `<div class="her" dir="auto">${esc(h.body)}</div>`).join('')}
      <div class="lbl">Suggested reply</div><textarea dir="auto">${esc(d.body)}</textarea>
      <div class="acts"><button class="btn ghost" data-a="chat">Open chat</button><button class="btn ghost" data-a="drop">Discard</button><button class="btn" data-a="send">Send</button></div>
    </div>`;
  }).join('') + lone.map(a => {
    const c = conv(a.conversation_id);
    return `<div class="card alert" data-al="${a.id}"><div><span class="chip ${a.level}">${a.level === 'red' ? 'Urgent' : 'Alert'}</span> <span class="nm">${esc(nameOf(c))}</span><div class="ph" dir="auto">${esc(a.reason)}</div></div>
      <div class="acts" style="margin:0"><button class="btn ghost" data-a="chat">Open</button><button class="btn ghost" data-a="done">Done</button></div></div>`;
  }).join('');
  wireFiles(v);
  $$('#v-need [data-d]').forEach(card => {
    const d = DRAFTS.find(x => x.id == card.dataset.d);
    const older = DRAFTS.filter(x => x.conversation_id === d.conversation_id && x.id !== d.id).map(x => x.id);
    const dropOlder = () => older.length ? sb.from('messages').update({ status: 'discarded' }).in('id', older) : null;
    card.querySelector('[data-a=send]').onclick = async e => { if (await send({ message_id: d.id, body: card.querySelector('textarea').value }, e.target)) { await dropOlder(); await closeAlerts(d.conversation_id); loadAll() } };
    card.querySelector('[data-a=drop]').onclick = async () => { await sb.from('messages').update({ status: 'discarded' }).eq('id', d.id); await dropOlder(); loadAll() };
    card.querySelector('[data-a=chat]').onclick = () => { tab = 'chats'; setTab(); openChat(d.conversation_id) };
  });
  $$('#v-need [data-al]').forEach(card => {
    const a = ALERTS.find(x => x.id == card.dataset.al);
    card.querySelector('[data-a=done]').onclick = async () => { await sb.from('alerts').update({ done: true }).eq('id', a.id); loadAll() };
    card.querySelector('[data-a=chat]').onclick = () => { tab = 'chats'; setTab(); openChat(a.conversation_id) };
  });
}
async function closeAlerts(cid) { await sb.from('alerts').update({ done: true }).eq('conversation_id', cid).eq('done', false) }

function renderList() {
  const v = $('#v-chats');
  const isFav = c => FAV.some(f => f.phone === c.phone);
  const favs = FAV.length ? `<div class="lbl">★ Favorites</div><div class="favs">${FAV.map(f => `<button class="btn ghost sm" data-fav="${esc(f.phone)}" dir="auto">${esc(f.name)}</button>`).join('')}</div>` : '';
  if (!CONV.length) { v.innerHTML = favs + '<div class="empty">No chats yet on the assistant number</div>'; wireFavs(); return }
  v.innerHTML = favs + `<div class="list">${CONV.map(c => `<button data-c="${c.id}"><div class="t"><div class="nm">${isFav(c) ? '★ ' : ''}${esc(nameOf(c))}</div><div class="s" dir="auto">${esc(c.last_body)}</div></div>
    ${c.ai_on || isFav(c) ? '' : '<span class="chip p">Assistant off</span>'}${c.unread ? `<span class="badge">${c.unread}</span>` : ''}<span class="ph">${when(c.last_at)}</span></button>`).join('')}</div>`;
  $$('#v-chats [data-c]').forEach(b => b.onclick = () => openChat(+b.dataset.c));
  wireFavs();
}
// a favorite: open the chat, or start one (the database names it and keeps the assistant off for staff)
function wireFavs() {
  $$('#v-chats [data-fav]').forEach(b => b.onclick = async () => {
    const phone = b.dataset.fav;
    let c = CONV.find(x => x.phone === phone);
    if (!c) {
      const { data, error } = await sb.from('conversations').insert({ phone }).select('*').single();
      if (error) return alert('Could not open the chat: ' + error.message);
      CONV.unshift(data); c = data;
    }
    openChat(c.id);
  });
}

async function openChat(id, quiet) {
  open = id; const c = conv(id), v = $('#v-chats');
  const { data: ms } = await sb.from('messages').select('*').eq('conversation_id', id).order('created_at').limit(300);
  if (!quiet && c.unread) sb.from('conversations').update({ unread: 0 }).eq('id', id);
  const keep = v.querySelector('#rbox')?.value || '';
  v.innerHTML = `<div class="card"><div class="head"><button class="link" id="back">← Back</button><span class="nm">${esc(nameOf(c))}</span><span class="ph num">${esc(local(c.phone))}</span>
      <label class="sw" style="margin-inline-start:auto"><input type="checkbox" id="aiOne" ${c.ai_on ? 'checked' : ''}><i></i><span>Assistant in this chat</span></label></div>
    ${fileCard(c)}
    <div class="thread">${(ms || []).map(m => `<div class="b ${m.dir === 'in' ? 'in' : m.status === 'sent' ? 'out' : m.status}" dir="auto">${m.media_url && /^https:\/\//.test(m.media_url) && (m.meta?.kind === 'voice' || /audio|voice|\[audio\]|🎤/i.test(m.body)) ? `<audio controls preload="none" src="${esc(m.media_url)}"></audio>${m.meta?.transcript ? `<div class="tr">“${esc(m.meta.transcript)}”</div>` : m.dir === 'in' ? '<div class="tr ph">(no text — listen)</div>' : ''}` : esc(m.body)}<small>${when(m.created_at)}${m.status === 'draft' ? ' · draft waiting for you' : m.status === 'discarded' ? ' · not sent' : m.status === 'failed' ? ' · failed' : ''}</small></div>`).join('')}</div>
    <textarea id="rbox" dir="auto" placeholder="Type your reply…">${esc(keep)}</textarea>
    <div class="acts"><span id="vstat" class="ph" style="margin-inline-end:auto"></span><button class="btn ghost" id="vrec" title="Record a voice note">🎤 Voice</button><button class="btn" id="rsend">Send</button></div></div>`;
  wireFiles(v);
  $('#back').onclick = () => { open = null; renderList() };
  $('#aiOne').onchange = async e => { await sb.from('conversations').update({ ai_on: e.target.checked }).eq('id', id); loadAll() };
  $('#rsend').onclick = async e => { const body = $('#rbox').value.trim(); if (!body) return; if (await send({ conversation_id: id, body }, e.target)) { $('#rbox').value = ''; await closeAlerts(id); openChat(id) } };
  wireVoice(id);
  window.scrollTo(0, document.body.scrollHeight);
}

// ---------- voice notes: record → listen → send as MP3 (WhatsApp rejects iPhone's own m4a recordings) ----------
let rec = null, lameP = null;
const loadLame = () => lameP ??= new Promise((ok, no) => { const s = document.createElement('script'); s.src = './vendor/lame.min.js?v=1'; s.onload = ok; s.onerror = no; document.head.append(s) });
function toMp3(parts, rate) {
  const n = parts.reduce((a, p) => a + p.length, 0), pcm = new Int16Array(n);
  let i = 0; for (const p of parts) for (const v of p) pcm[i++] = Math.max(-1, Math.min(1, v)) * 0x7fff;
  const enc = new lamejs.Mp3Encoder(1, rate, 64), out = [];
  for (let k = 0; k < n; k += 1152) { const b = enc.encodeBuffer(pcm.subarray(k, k + 1152)); if (b.length) out.push(new Uint8Array(b)) }
  const e = enc.flush(); if (e.length) out.push(new Uint8Array(e));
  return new Blob(out, { type: 'audio/mpeg' });
}
function wireVoice(id) {
  const btn = $('#vrec'), stat = $('#vstat');
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !navigator.mediaDevices?.getUserMedia) { btn.disabled = true; btn.title = 'This browser cannot record'; return }
  btn.onclick = async () => {
    if (rec) return rec.stop();
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }) } catch { return sheet('Microphone is blocked. Allow it in Settings → Safari (or the app) → Microphone.') }
    loadLame().catch(() => {});
    const ctx = new AC(), src = ctx.createMediaStreamSource(stream), node = ctx.createScriptProcessor(4096, 1, 1), parts = [], t0 = Date.now();
    node.onaudioprocess = e => parts.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    src.connect(node); node.connect(ctx.destination);
    const tick = setInterval(() => { stat.textContent = `● Recording ${Math.floor((Date.now() - t0) / 1000)}s`; }, 250);
    btn.textContent = '■ Stop'; btn.classList.add('rec');
    rec = { stop: async () => {
      rec = null; clearInterval(tick); node.disconnect(); src.disconnect(); stream.getTracks().forEach(t => t.stop());
      const rate = ctx.sampleRate; ctx.close();
      btn.textContent = '🎤 Voice'; btn.classList.remove('rec'); stat.textContent = '';
      if ((Date.now() - t0) < 800) return;
      try { await loadLame() } catch { return alert('Could not load the recorder, check the internet and try again') }
      const blob = toMp3(parts, rate), url = URL.createObjectURL(blob);
      sheet(`<b>Voice note · ${Math.round((Date.now() - t0) / 1000)}s</b><audio controls src="${url}" style="width:100%;margin:10px 0"></audio>
        <div class="acts"><button class="btn" id="vsend">Send voice note</button></div>`);
      $('#vsend').onclick = async e => {
        e.target.disabled = true; e.target.textContent = 'Sending…';
        const path = `${crypto.randomUUID()}.mp3`;
        const up = await sb.storage.from('voice').upload(path, blob, { contentType: 'audio/mpeg' });
        if (up.error) { e.target.disabled = false; e.target.textContent = 'Send voice note'; return alert('Upload failed: ' + up.error.message) }
        const media_url = sb.storage.from('voice').getPublicUrl(path).data.publicUrl;
        if (await send({ conversation_id: id, media_url }, null)) { $('#sheet').hidden = true; await closeAlerts(id); openChat(id) }
        else { e.target.disabled = false; e.target.textContent = 'Send voice note' }
      };
    } };
  };
}

function setTab() { $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab)); render() }
$$('#tabs button').forEach(b => b.onclick = () => { tab = b.dataset.t; open = null; setTab() });
$('#master').onchange = async e => {
  const value = { ...(settings.assistant || { mode: 'draft' }), on: e.target.checked };
  const { error } = await sb.from('settings').update({ value }).eq('key', 'assistant');
  if (error) alert('Not saved'); loadAll();
};

// ---------- deep link from a notification: doctor.html?c=<conversation id> ----------
function openFromLink(href) {
  const id = +new URL(href, location.href).searchParams.get('c');
  if (!id) return;
  history.replaceState(null, '', location.pathname);
  tab = 'chats'; $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
  $('#v-need').hidden = true; $('#v-chats').hidden = false;
  openChat(id);
}
navigator.serviceWorker?.addEventListener('message', e => e.data?.open && openFromLink(e.data.open));
const clearBadge = () => { navigator.clearAppBadge?.().catch(() => {}); navigator.serviceWorker?.ready.then(r => r.getNotifications()).then(ns => ns.forEach(n => n.close())).catch(() => {}) };
document.addEventListener('visibilitychange', () => { if (!document.hidden) clearBadge() });

// ---------- notifications on his phone (free web push) ----------
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushOK = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64 = s => { const p = '='.repeat((4 - s.length % 4) % 4), r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, c => c.charCodeAt(0)) };
function sheet(html) { const el = $('#sheet'); el.innerHTML = html + '<div class="acts"><button class="btn ghost" id="shx">OK</button></div>'; el.hidden = false; $('#shx').onclick = () => el.hidden = true }

async function setupPush() {
  clearBadge();
  const bell = $('#bell'); bell.hidden = false;
  const reg = pushOK ? await navigator.serviceWorker.register('./sw.js') : null;
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  const on = !!sub && Notification.permission === 'granted';
  bell.classList.toggle('on', on); bell.textContent = on ? '🔔 Notifications on' : '🔕 Turn on notifications';
  if (on) sb.from('push_subs').upsert({ endpoint: sub.endpoint, sub: sub.toJSON(), ua: navigator.userAgent.slice(0, 160) }, { onConflict: 'endpoint' });
  bell.onclick = async () => {
    if (isIOS && !standalone) return sheet(`<b>To get notifications on iPhone:</b><ol>
      <li>Open this page in <b>Safari</b>.</li><li>Tap the Share button <b>⬆︎</b>.</li>
      <li>Choose <b>Add to Home Screen</b> → <b>Add</b>.</li><li>Open the new icon, sign in, and tap 🔕 again.</li></ol>`);
    if (!pushOK) return sheet('This device does not support web notifications.');
    if (on) return testPush(bell);
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return sheet('Notifications are blocked. Turn them on in Settings → Notifications → My Assistant → Allow Notifications.');
    bell.disabled = true;
    try {
      const { data: k } = await sb.functions.invoke('push', { method: 'GET' });
      const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(k.publicKey) });
      const { error } = await sb.from('push_subs').upsert({ endpoint: s.endpoint, sub: s.toJSON(), ua: navigator.userAgent.slice(0, 160) }, { onConflict: 'endpoint' });
      if (error) throw error;
      await setupPush(); await testPush($('#bell'));
    } catch (e) { sheet('Could not turn on notifications: ' + esc(e?.message || e)) }
    finally { bell.disabled = false }
  };
}
async function testPush(btn) {
  btn.disabled = true;
  const { data, error } = await sb.functions.invoke('push', { body: { test: true } });
  btn.disabled = false;
  sheet(error || !data?.sent ? 'The test notification did not go out. Close the app and open it again.' : 'Test notification sent 🔔 — if it arrived, you are all set.<br><span class="ph">To ring during Do Not Disturb: Settings → Focus → Do Not Disturb → Apps → add My Assistant.</span>');
}

boot();
