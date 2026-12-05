import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_KEY, DOCTOR_EMAIL } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FLAG = { red: 'خطر', yellow: 'محتاج رأيك', green: 'من البنك' };
const BOOK = { normal: 'هيحجزها', urgent_offer: 'عرض مستعجل', urgent_accepted: 'حجز مستعجل' };
const when = t => new Date(t).toLocaleString('ar-EG', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const local = p => '0' + String(p || '').replace(/^20/, '');

let tab = 'need', open = null, CONV = [], DRAFTS = [], ALERTS = [], PAT = {}, settings = {};

// ---------- auth ----------
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showLogin();
  const { data: prof } = await sb.from('profiles').select('role').eq('id', session.user.id).maybeSingle();
  if (prof?.role !== 'doctor') { await sb.auth.signOut(); return showLogin('الحساب ده مش حساب الدكتور') }
  $('#login').hidden = true; $('#app').hidden = false;
  await loadAll(); live(); setupPush(); openFromLink(location.href);
}
function showLogin(msg = '') { $('#app').hidden = true; $('#login').hidden = false; $('#lerr').textContent = msg }
$('#loginf').addEventListener('submit', async e => {
  e.preventDefault(); $('#lerr').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: DOCTOR_EMAIL, password: e.target.pass.value });
  if (error) { $('#lerr').textContent = 'الباسورد غلط'; return }
  boot();
});
$('#out').onclick = async () => { await sb.auth.signOut(); location.reload() };

// ---------- data ----------
async function loadAll() {
  const [s, c, d, a] = await Promise.all([
    sb.from('settings').select('key,value'),
    sb.from('conversations').select('*').order('last_at', { ascending: false }).limit(200),
    sb.from('messages').select('*').eq('status', 'draft').order('created_at', { ascending: false }),
    sb.from('alerts').select('*').eq('done', false).order('created_at', { ascending: false }),
  ]);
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

async function send(payload, btn) {
  btn && (btn.disabled = true);
  const { data, error } = await sb.functions.invoke('wa-send', { body: payload });
  btn && (btn.disabled = false);
  if (error || data?.error) { alert('ماتبعتتش: ' + (data?.error || error?.message || '')); return false }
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
        <button class="link" data-unlink="${c.id}" style="margin-inline-start:auto">مش هي؟</button></div>
      ${s.alerts ? `<div class="danger">⚠ ${esc(s.alerts)}</div>` : ''}
      ${w !== null ? `<div class="preg">حامل · الأسبوع ${w}${s.pregnancy.edd ? ' · الولادة المتوقعة ' + esc(s.pregnancy.edd) : ''}</div>` : (s.episode?.kind ? `<div class="preg">${esc(s.episode.kind)}</div>` : '')}
      ${row('السن', s.age)}${row('Obstetric', s.obstetricHx)}${row('Medical', s.medicalHx)}${row('Surgical', s.surgicalHx)}${row('Risk', (s.risks || []).join('، '))}
      ${lv.date ? `<div class="lbl">آخر زيارة ${esc(lv.date)}</div>${row('الشكوى', lv.complaint)}${row('السونار', lv.ultrasound)}${row('العلاج', lv.rx)}${row('ملاحظات', lv.notes)}` : ''}
      ${s.nextVisit ? row('الزيارة الجاية', s.nextVisit + (s.nextNotes ? ' — ' + s.nextNotes : '')) : ''}</div>`;
  }
  const cand = (c.candidates || []).map(x => `<button class="btn ghost sm" data-link="${c.id}" data-pid="${esc(x.id)}">${esc(x.name_ar || x.name)}${x.name_ar && x.name ? ' · ' + esc(x.name) : ''}</button>`).join('');
  return `<div class="file none"><div class="ph">${cand ? 'يمكن تكون واحدة من دول — اختار ملفها:' : (c.name_asked ? 'مالقيناش ملفها برقمها — المساعد سألها على اسمها.' : 'مالقيناش ملفها برقمها.')}</div>
    ${cand ? `<div class="acts" style="justify-content:flex-start">${cand}</div>` : ''}
    <div class="srch"><input placeholder="دوّر على ملفها بالاسم أو الرقم…" data-q="${c.id}"><div class="res" data-r="${c.id}"></div></div></div>`;
}
function wireFiles(root) {
  root.querySelectorAll('[data-link]').forEach(b => b.onclick = async () => { await sb.from('conversations').update({ patient_id: b.dataset.pid, candidates: [] }).eq('id', +b.dataset.link); await loadAll(); if (open) openChat(open, true) });
  root.querySelectorAll('[data-unlink]').forEach(b => b.onclick = async () => { await sb.from('conversations').update({ patient_id: null }).eq('id', +b.dataset.unlink); await loadAll(); if (open) openChat(open, true) });
  root.querySelectorAll('[data-q]').forEach(inp => { let tm; inp.oninput = () => { clearTimeout(tm); tm = setTimeout(async () => {
    const q = inp.value.trim(), box = root.querySelector(`[data-r="${inp.dataset.q}"]`); if (q.length < 3) { box.innerHTML = ''; return }
    const { data } = await sb.rpc('find_patients', { q, n: 6 });
    box.innerHTML = (data || []).map(x => `<button class="btn ghost sm" data-link="${inp.dataset.q}" data-pid="${esc(x.id)}">${esc(x.name_ar || x.name)}${x.name_ar ? ' · ' + esc(x.name) : ''} <span class="ph num">${esc((x.phones || [])[0] || '')}</span></button>`).join('') || '<span class="ph">مفيش</span>';
    wireFiles(box);
  }, 300) } });
}

// ---------- render ----------
function render() {
  const n = DRAFTS.length + ALERTS.filter(a => !DRAFTS.some(d => d.conversation_id === a.conversation_id)).length;
  $('#needn').hidden = !n; $('#needn').textContent = n;
  $('#master').checked = !!settings.assistant?.on;
  $('#mlbl').textContent = settings.assistant?.on ? 'المساعد شغال (مسودات بس)' : 'المساعد واقف';
  $('#v-need').hidden = tab !== 'need'; $('#v-chats').hidden = tab !== 'chats';
  if (tab === 'need') renderNeed(); else if (!open) renderList();
}

async function renderNeed() {
  const v = $('#v-need');
  const lone = ALERTS.filter(a => !DRAFTS.some(d => d.conversation_id === a.conversation_id));
  if (!DRAFTS.length && !lone.length) { v.innerHTML = '<div class="empty">مفيش حاجة محتاجاك دلوقتي 🤍</div>'; return }
  // her latest messages for each draft
  const ids = [...new Set(DRAFTS.map(d => d.conversation_id))];
  const { data: ins } = ids.length ? await sb.from('messages').select('conversation_id,body,created_at').in('conversation_id', ids).eq('dir', 'in').order('created_at', { ascending: false }).limit(60) : { data: [] };
  v.innerHTML = DRAFTS.map(d => {
    const c = conv(d.conversation_id), m = d.meta || {};
    const hers = (ins || []).filter(x => x.conversation_id === d.conversation_id && x.created_at <= d.created_at).slice(0, 3).reverse();
    const al = ALERTS.find(a => a.conversation_id === d.conversation_id);
    return `<div class="card" data-d="${d.id}">
      <div class="head"><span class="nm">${esc(c.name || 'من غير اسم')}</span><span class="ph num">${esc(local(c.phone))}</span>
        <span class="chip ${d.flag || 'green'}">${FLAG[d.flag] || ''}</span>${d.protocol ? `<span class="chip p">${esc(d.protocol)}</span>` : ''}
        ${m.book && m.book !== 'none' ? `<span class="chip book">${BOOK[m.book]}${m.slot ? ' · ' + esc(m.slot.label) : ''}</span>` : ''}
        <span class="ph" style="margin-inline-start:auto">${when(d.created_at)}</span></div>
      ${al?.reason || m.alert_reason ? `<div class="lbl">ليه محتاجاك: ${esc(al?.reason || m.alert_reason)}</div>` : ''}
      ${fileCard(c)}
      <div class="lbl">هي كتبت</div>${hers.map(h => `<div class="her">${esc(h.body)}</div>`).join('')}
      <div class="lbl">المساعد عايز يرد</div><textarea>${esc(d.body)}</textarea>
      <div class="acts"><button class="btn ghost" data-a="chat">افتح المحادثة</button><button class="btn ghost" data-a="drop">مش هبعت</button><button class="btn" data-a="send">ابعت</button></div>
    </div>`;
  }).join('') + lone.map(a => {
    const c = conv(a.conversation_id);
    return `<div class="card alert" data-al="${a.id}"><div><span class="chip ${a.level}">${a.level === 'red' ? 'خطر' : 'تنبيه'}</span> <span class="nm">${esc(c.name || local(c.phone))}</span><div class="ph">${esc(a.reason)}</div></div>
      <div class="acts" style="margin:0"><button class="btn ghost" data-a="chat">افتح</button><button class="btn ghost" data-a="done">خلاص</button></div></div>`;
  }).join('');
  wireFiles(v);
  $$('#v-need [data-d]').forEach(card => {
    const d = DRAFTS.find(x => x.id == card.dataset.d);
    card.querySelector('[data-a=send]').onclick = async e => { if (await send({ message_id: d.id, body: card.querySelector('textarea').value }, e.target)) { await closeAlerts(d.conversation_id); loadAll() } };
    card.querySelector('[data-a=drop]').onclick = async () => { await sb.from('messages').update({ status: 'discarded' }).eq('id', d.id); loadAll() };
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
  if (!CONV.length) { v.innerHTML = '<div class="empty">لسه مفيش محادثات على رقم المساعد</div>'; return }
  v.innerHTML = `<div class="list">${CONV.map(c => `<button data-c="${c.id}"><div class="t"><div class="nm">${esc(c.name || local(c.phone))}</div><div class="s">${esc(c.last_body)}</div></div>
    ${c.ai_on ? '' : '<span class="chip p">المساعد مقفول</span>'}${c.unread ? `<span class="badge">${c.unread}</span>` : ''}<span class="ph">${when(c.last_at)}</span></button>`).join('')}</div>`;
  $$('#v-chats [data-c]').forEach(b => b.onclick = () => openChat(+b.dataset.c));
}

async function openChat(id, quiet) {
  open = id; const c = conv(id), v = $('#v-chats');
  const { data: ms } = await sb.from('messages').select('*').eq('conversation_id', id).order('created_at').limit(300);
  if (!quiet && c.unread) sb.from('conversations').update({ unread: 0 }).eq('id', id);
  const keep = v.querySelector('#rbox')?.value || '';
  v.innerHTML = `<div class="card"><div class="head"><button class="link" id="back">→ رجوع</button><span class="nm">${esc(c.name || 'من غير اسم')}</span><span class="ph num">${esc(local(c.phone))}</span>
      <label class="sw" style="margin-inline-start:auto"><input type="checkbox" id="aiOne" ${c.ai_on ? 'checked' : ''}><i></i><span>المساعد في المحادثة دي</span></label></div>
    ${fileCard(c)}
    <div class="thread">${(ms || []).map(m => `<div class="b ${m.dir === 'in' ? 'in' : m.status === 'sent' ? 'out' : m.status}">${esc(m.body)}<small>${when(m.created_at)}${m.status === 'draft' ? ' · مسودة مستنياك' : m.status === 'discarded' ? ' · ماتبعتتش' : m.status === 'failed' ? ' · فشلت' : ''}</small></div>`).join('')}</div>
    <textarea id="rbox" placeholder="اكتب ردك هنا…">${esc(keep)}</textarea>
    <div class="acts"><button class="btn" id="rsend">ابعت</button></div></div>`;
  wireFiles(v);
  $('#back').onclick = () => { open = null; renderList() };
  $('#aiOne').onchange = async e => { await sb.from('conversations').update({ ai_on: e.target.checked }).eq('id', id); loadAll() };
  $('#rsend').onclick = async e => { const body = $('#rbox').value.trim(); if (!body) return; if (await send({ conversation_id: id, body }, e.target)) { $('#rbox').value = ''; await closeAlerts(id); openChat(id) } };
  window.scrollTo(0, document.body.scrollHeight);
}

function setTab() { $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab)); render() }
$$('#tabs button').forEach(b => b.onclick = () => { tab = b.dataset.t; open = null; setTab() });
$('#master').onchange = async e => {
  const value = { ...(settings.assistant || { mode: 'draft' }), on: e.target.checked };
  const { error } = await sb.from('settings').update({ value }).eq('key', 'assistant');
  if (error) alert('ماتحفظش'); loadAll();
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
function sheet(html) { const el = $('#sheet'); el.innerHTML = html + '<div class="acts"><button class="btn ghost" id="shx">تمام</button></div>'; el.hidden = false; $('#shx').onclick = () => el.hidden = true }

async function setupPush() {
  clearBadge();
  const bell = $('#bell'); bell.hidden = false;
  const reg = pushOK ? await navigator.serviceWorker.register('./sw.js') : null;
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  const on = !!sub && Notification.permission === 'granted';
  bell.classList.toggle('on', on); bell.textContent = on ? '🔔 الإشعارات شغالة' : '🔕 شغّل الإشعارات';
  if (on) sb.from('push_subs').upsert({ endpoint: sub.endpoint, sub: sub.toJSON(), ua: navigator.userAgent.slice(0, 160) }, { onConflict: 'endpoint' });
  bell.onclick = async () => {
    if (isIOS && !standalone) return sheet(`<b>عشان الإشعارات توصلك على الأيفون:</b><ol>
      <li>افتح الصفحة دي من <b>Safari</b>.</li><li>دوس زرار المشاركة <b>⬆︎</b> تحت.</li>
      <li>اختار <b>Add to Home Screen</b> ثم <b>Add</b>.</li><li>افتح «مساعدي» من الأيقونة الجديدة، وادخل بالباسورد، ودوس 🔕 تاني.</li></ol>`);
    if (!pushOK) return sheet('الجهاز ده مش بيدعم الإشعارات من المتصفح.');
    if (on) return testPush(bell);
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return sheet('الإشعارات اتقفلت. افتحها من: الإعدادات ← الإشعارات ← مساعدي ← Allow Notifications.');
    bell.disabled = true;
    try {
      const { data: k } = await sb.functions.invoke('push', { method: 'GET' });
      const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(k.publicKey) });
      const { error } = await sb.from('push_subs').upsert({ endpoint: s.endpoint, sub: s.toJSON(), ua: navigator.userAgent.slice(0, 160) }, { onConflict: 'endpoint' });
      if (error) throw error;
      await setupPush(); await testPush($('#bell'));
    } catch (e) { sheet('ماقدرتش أشغّل الإشعارات: ' + esc(e?.message || e)) }
    finally { bell.disabled = false }
  };
}
async function testPush(btn) {
  btn.disabled = true;
  const { data, error } = await sb.functions.invoke('push', { body: { test: true } });
  btn.disabled = false;
  sheet(error || !data?.sent ? 'الإشعار التجريبي ماوصلش. جرّب تقفل الأبلكيشن وتفتحه تاني.' : 'بعتلك إشعار تجريبي 🔔 — لو وصلك يبقى كله تمام.<br><span class="ph">وعشان يرن حتى في وضع عدم الإزعاج: الإعدادات ← Focus ← Do Not Disturb ← Apps ← ضيف «مساعدي».</span>');
}

boot();
