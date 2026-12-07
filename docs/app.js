import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_KEY, RECEPTION_EMAIL } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TYPES = ['كشف جديد', 'متابعه', 'استشاره', 'استشاره + سونار'];
// same list as Clinic Desk, so the monthly work report and the ads numbers keep matching
const SRC = ['إعلان فيسبوك', 'إعلان إنستجرام', 'تيك توك', 'ريلز / محتوى', 'صاحبة / قريبة', 'مريضة قديمة'];
const FEES = ['ببلاش', '100', '300', '400'];
const BY = ['مريم', 'مياده'];
const NL = String.fromCharCode(10);
const CHECK_DAYS = 3, BIN_DAYS = 30;
const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addD = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x };
const parse = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d) };
const plus = (k, n) => key(addD(parse(k), n));

let DAYS = { 0: { arrive: '7:00', start: '7:30', pm: 'مساءً' }, 1: { arrive: '7:00', start: '7:30', pm: 'مساءً' }, 3: { arrive: '7:00', start: '7:30', pm: 'مساءً' }, 4: { arrive: '1:30', start: '1:30', pm: 'ظهراً' } };
let NUM = { assistant: '01108319899', clinic: '01550265700' };
let CAP = 30;
const isClinic = k => String(parse(k).getDay()) in DAYS;
const T = key(new Date());
const prevClinic = (k, n) => { let d = parse(k), out = []; for (let i = 0; i < 21 && out.length < n; i++) { d = addD(d, -1); if (isClinic(key(d))) out.push(key(d)) } return out };
let sel = T, B = [], filt = 'all', editing = null, me = null;

const toArDigits = s => String(s).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
function dayName(k) { return k === T ? 'النهارده' : k === plus(T, 1) ? 'بكرة' : k === plus(T, 2) ? 'بعد بكرة' : parse(k).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'numeric' }) }

// ---------- auth ----------
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showLogin();
  const { data: prof } = await sb.from('profiles').select('name,role').eq('id', session.user.id).maybeSingle();
  if (!prof) { await sb.auth.signOut(); return showLogin('الحساب ده مش متسجل في العيادة') }
  me = { ...prof };
  if (prof.role === 'secretary') {
    const n = localStorage.getItem('rc_name');
    if (!BY.includes(n)) { $('#login').hidden = true; $('#app').hidden = true; $('#pick').hidden = false; return }
    me.name = n;
  }
  $('#login').hidden = true; $('#pick').hidden = true; $('#app').hidden = false;
  $('#who').textContent = `${me.name} · تغيير`;
  const { data: st } = await sb.from('settings').select('key,value');
  for (const s of st || []) { if (s.key === 'clinic_days') DAYS = s.value; if (s.key === 'numbers') NUM = s.value; if (s.key === 'capacity') CAP = +s.value?.per_day || 0 }
  if (!isClinic(sel)) sel = nextClinic(T);
  await load(); newForm(); render(); live();
}
function nextClinic(k) { let d = parse(k); for (let i = 0; i < 14; i++) { if (isClinic(key(d))) return key(d); d = addD(d, 1) } return k }
function showLogin(msg = '') { $('#app').hidden = true; $('#pick').hidden = true; $('#login').hidden = false; $('#lerr').textContent = msg }
$('#loginf').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; $('#lerr').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: RECEPTION_EMAIL, password: f.pass.value });
  if (error) { $('#lerr').textContent = 'الباسورد غلط'; return }
  boot();
});
const clearName = () => localStorage.setItem('rc_name', '');
const out = async () => { clearName(); await sb.auth.signOut(); location.reload() };
$('#out').onclick = out; $('#out2').onclick = out;
$('#who').onclick = () => { if (me?.role !== 'secretary') return; clearName(); location.reload() };
$$('#pick [data-n]').forEach(b => b.onclick = () => { localStorage.setItem('rc_name', b.dataset.n); location.reload() });

// ---------- data ----------
async function load() {
  const from = plus(T, -10), to = plus(T, 60);
  const bk = await sb.from('bookings').select('*').gte('day', from).lte('day', to).is('deleted_at', null).order('id');
  if (bk.error) { toast('مش قادرة أوصل للسيرفر'); return }
  B = bk.data;
}
async function loadDay(k) {
  if (B.some(b => b.day === k)) return;
  const { data } = await sb.from('bookings').select('*').eq('day', k).is('deleted_at', null);
  if (data) B.push(...data.filter(d => !B.some(b => b.id === d.id)));
}
function live() {
  sb.channel('bookings').on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, p => {
    if (p.eventType === 'DELETE' || p.new?.deleted_at) B = B.filter(b => b.id !== (p.old?.id ?? p.new.id));
    else { const i = B.findIndex(b => b.id === p.new.id); if (i >= 0) B[i] = p.new; else B.push(p.new) }
    if (!$('#veil').classList.contains('on')) render();
  }).subscribe();
}
const ok = (error, msg) => { if (error) { toast('حصلت مشكلة — جربي تاني'); console.error(error); return false } if (msg) toast(msg); return true };

// ---------- form ----------
const pills = (name, opts, val) => `<div class="pills" data-name="${name}">${opts.map(o => `<button type="button" class="pill ${o === val ? 'on' : ''}" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
function formHTML(b, isEdit) {
  const custom = b.paid && !FEES.includes(b.paid) ? b.paid : '';
  const src = SRC.includes(b.src) || !b.src ? SRC : [...SRC, b.src];
  return `
  <div class="f"><label>اسم الحالة</label><input name="name" value="${esc(b.name)}" autocomplete="off" required></div>
  <div class="f"><label>رقم التليفون</label><input name="phone" class="num" value="${esc(b.phone)}" inputmode="tel" dir="ltr" style="text-align:right"><div class="known" data-known></div></div>
  ${isEdit ? `<div class="f"><label>اليوم — غيّريه عشان تنقلي الحجز</label><input type="date" name="day" value="${esc(b.day)}"></div>` : ''}
  <div class="f"><label>نوع الكشف</label>${pills('type', TYPES, b.type)}</div>
  <div class="f"><label>عرفتينا منين؟</label>${pills('src', src, b.src)}</div>
  <div class="f"><label>دفعت كام</label><div class="money">${pills('paid', FEES, b.paid)}<input name="paidx" class="num" inputmode="numeric" placeholder="مبلغ تاني" value="${esc(custom)}"></div></div>
  <div class="f"><label>الحجز باسم</label>${pills('by', BY.includes(b.booked_by) || !b.booked_by ? BY : [...BY, b.booked_by], b.booked_by)}</div>
  <div class="f"><label>ملاحظات</label><input name="notes" value="${esc(b.notes)}" autocomplete="off" placeholder="اختياري"></div>
  <button class="btn" type="submit">${isEdit ? 'حفظ التعديل' : 'احجز'}</button>
  ${isEdit ? `<button class="btn sec" type="button" data-del>مسح الحجز</button>` : '<div class="hint">ممكن تسيبي «دفعت كام» فاضي وتكمّليه لما تحضر.</div>'}`;
}
function read(f) {
  const g = n => f.querySelector(`[data-name="${n}"] .pill.on`)?.dataset.v || '';
  const x = f.paidx.value.trim().replace(/[^\d]/g, '');
  return { ...(f.day && f.day.value ? { day: f.day.value } : {}), name: f.name.value.trim(), phone: f.phone.value.replace(/\s/g, ''), type: g('type'), src: g('src'), paid: x || g('paid'), booked_by: g('by'), notes: f.notes.value.trim() };
}
let phoneT;
function wire(f, onSave) {
  f.addEventListener('click', e => {
    const p = e.target.closest('.pill'); if (!p) return;
    const grp = p.parentElement; const was = p.classList.contains('on');
    [...grp.children].forEach(c => c.classList.remove('on'));
    if (!((grp.dataset.name === 'paid' || grp.dataset.name === 'src') && was)) p.classList.add('on');
    if (grp.dataset.name === 'paid') f.paidx.value = '';
  });
  f.paidx.addEventListener('input', () => f.querySelectorAll('[data-name="paid"] .pill').forEach(c => c.classList.remove('on')));
  f.phone.addEventListener('input', () => {
    clearTimeout(phoneT); const ph = f.phone.value.replace(/\s/g, ''); const box = f.querySelector('[data-known]');
    if (ph.length < 11) { box.textContent = ''; return }
    phoneT = setTimeout(async () => {
      const { data } = await sb.from('bookings').select('name,day').eq('phone', ph).order('day', { ascending: false }).limit(1);
      const k = data?.[0]; box.textContent = k ? `✓ مسجّلة قبل كده: ${k.name}` : '';
      if (k && !f.name.value) f.name.value = k.name;
    }, 300);
  });
  let busy = false;
  f.addEventListener('submit', async e => { e.preventDefault(); if (busy) return; const d = read(f); if (!d.name) { f.name.focus(); return } busy = true; try { await onSave(d) } finally { busy = false } });
}
function blank() { return { name: '', phone: '', type: 'متابعه', src: '', paid: '', notes: '', booked_by: me?.role === 'secretary' && BY.includes(me.name) ? me.name : 'مريم' } }
function newForm() {
  const f = $('#newf'); f.innerHTML = formHTML(blank(), false);
  wire(f, async d => {
    const active = B.filter(b => b.day === sel && !b.no_show).length;
    if (CAP && active >= CAP && !confirm(`العدد اكتمل (${active} من ${CAP}). تحجزي برضه؟`)) return;
    const { data, error } = await sb.from('bookings').insert({ ...d, day: sel }).select().single();
    if (!ok(error, `اتحجز لـ ${d.name} · ${dayName(sel)} ✓`)) return;
    if (!B.some(b => b.id === data.id)) B.push(data);
    newForm(); render();
  });
}

// ---------- messages (sent from the secretary's own WhatsApp) ----------
const first = n => (n || '').trim().split(/\s+/)[0] || '';
const ya = n => first(n) ? ` يا ${first(n)}` : '';
const confirmText = b => {
  const h = DAYS[String(parse(b.day).getDay())] || DAYS['0'];
  return ['تم تسجيل حجزك بنجاح 🌸', '', `👩 الاسم: ${b.name}`, `📆 اليوم: ${dayName(b.day)}`,
    `⏰ الحضور من الساعة ${toArDigits(h.arrive)} ${h.pm}`, '', `🔔 يبدأ د/ محمد صلاح الكشف من الساعة ${toArDigits(h.start)} ${h.pm} ويتم الدخول بأسبقية الحضور`,
    '', 'برجاء الالتزام بالميعاد', 'وفي حالة الإلغاء يرجى الإبلاغ مسبقاً', 'حيث يتم حجز عدد معين من الحالات يومياً', '', 'نشكرك لتعاونكم 🤍'].join(NL);
};
const lastClinic = () => prevClinic(T, 1)[0];
const checkText = b => [`🌸 صباح الخير${ya(b.name)}`, '', 'ده فريق سكرتارية عيادة د. محمد صلاح.',
  (b.day === lastClinic() ? 'حابين نطمن عليكِ بعد زيارتك امبارح،' : 'حابين نطمن عليكِ بعد زيارتك الأخيرة،'), 'ونتمنى تكوني بخير 🤍', '',
  'في حالة أي استفسار طبي،', 'برجاء التواصل مع مساعد د. محمد على الرقم ده:', `📱 ${NUM.assistant}`, `https://wa.me/2${NUM.assistant}`, 'وهيرد عليكِ في خلال دقايق إن شاء الله.', '',
  `📆 ولو حابة تحجزي ميعاد، ابعتيلنا هنا على رقم الحجز ${NUM.clinic}`, '',
  '⚠️ في حالات الطوارئ،', 'برجاء عدم الاعتماد على الواتساب،', 'والتوجّه فورًا إلى مستشفى الأمل،', 'وهما هيتواصلوا مع الدكتور على الفور.', '', 'نتمنالك تمام الصحة 🌷'].join(NL);
// Reminders (his plan 2026-12-07): Friday morning → Sunday + Monday bookings; Monday morning → Wednesday + Thursday.
// Saturday / Tuesday still show the same list so a missed morning can catch up. A booking made on or after the send day is skipped: its confirmation is fresh.
const longDay = k => parse(k).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
function remindPlan() {
  const w = parse(T).getDay();
  const back = { 5: 0, 6: 1, 1: 0, 2: 1 }[w]; if (back === undefined) return null;
  const send = plus(T, -back);
  const targets = [2, 3].map(n => plus(send, n)).filter(isClinic);
  return { send, targets };
}
const remindText = b => {
  const h = DAYS[String(parse(b.day).getDay())] || DAYS['0'];
  return [`🌸 صباح الخير${ya(b.name)}`, 'بنفكرك بميعادك عند د/ محمد صلاح', `📆 يوم ${longDay(b.day)}`,
    `⏰ الحضور من الساعة ${toArDigits(h.arrive)} ${h.pm}، والدخول بأسبقية الحضور`, '', 'لو حابة تأجلي أو تلغي، ابعتيلنا هنا.', 'نشوفك على خير 🤍'].join(NL);
};
const rebookText = name => [`أهلاً${ya(name)} 🌸`, 'كان عندك حجز النهارده عند د. محمد صلاح ومقدرناش نشوفك.', 'لو تحبي نحجزلك ميعاد تاني ابعتيلنا اليوم المناسب.'].join(NL);

// WhatsApp Desktop on Windows turns newer emoji in a wa.me link into "?": the link gets older symbols, the copy button keeps the real ones
const SAFE = { '💬': '•', '🌸': '✿', '🌷': '❀', '🤍': '♡', '👩': '•', '📆': '•', '🔔': '•', '📱': '•' };
const linkSafe = t => [...t].map(c => SAFE[c] ?? ((c.codePointAt(0) ?? 0) > 0xffff ? '' : c)).join('');
const wa = (ph, t) => 'https://wa.me/' + String(ph).replace(/\D/g, '').replace(/^0/, '20') + '?text=' + encodeURIComponent(linkSafe(t));
let COPY = [];
const cp = t => { COPY.push(t); return `<button class="cp" type="button" data-copy="${COPY.length - 1}" title="نسخ الرسالة بالإيموجي">📋</button>` };
// a WhatsApp button + copy; data-sent marks the booking field when she opens it
const waPair = (ph, t, label, sentKey, done) => `<a class="wa ${done ? 'done' : ''}" href="${wa(ph, t)}" target="_blank" rel="noopener" data-sent="${sentKey}">${done ? '✓ ' + label : label}</a>${cp(t)}`;
function waBtn(b) {
  if (b.booked_by === 'المساعد') return '<span class="sent">التأكيد اتبعت من المساعد</span>';
  if (b.status === 'wait' && !b.no_show && b.phone) return waPair(b.phone, confirmText(b), b.conf_sent ? 'التأكيد' : 'ابعتي التأكيد', `conf_sent:${b.id}`, b.conf_sent);
  return '';
}

const came = b => b.status !== 'wait';

// ---------- render ----------
const stTxt = { wait: '', ok: 'حضرت', in: 'عند الدكتور', done: 'خلصت' };
const fee = p => !p ? 'لسه مدفعتش' : p === 'ببلاش' ? 'ببلاش' : `دفعت ${p}`;
function renderChk() {
  const ds = prevClinic(T, CHECK_DAYS); if (isClinic(T) && new Date().getHours() >= 23) ds.unshift(T);
  const C = B.filter(b => ds.includes(b.day) && came(b) && b.phone).sort((a, b) => (a.chk_sent ? 1 : 0) - (b.chk_sent ? 1 : 0) || b.day.localeCompare(a.day));
  const left = C.filter(b => !b.chk_sent).length;
  const rl = renderRem(); $('#chkleft').textContent = left; $('#chkn').textContent = left + rl ? '· ' + (left + rl) : ''; $('#chkdone').textContent = `اتبعت ${C.length - left} من ${C.length}`;
  $('#chklist').innerHTML = C.length ? C.map(b => `<div class="row">
    <div class="turn num ${b.chk_sent ? 'ok' : ''}">${b.chk_sent ? '✓' : '·'}</div>
    <div><div class="nm">${esc(b.name)}</div><div class="meta"><span>${esc(b.type)}</span>${b.case_kind ? `<span>${esc(b.case_kind)}</span>` : ''}<span class="num" dir="ltr">${esc(b.phone)}</span><span>${b.day === lastClinic() ? 'حضرت امبارح' : 'حضرت ' + esc(dayName(b.day))}</span></div></div>
    <div class="acts">${waPair(b.phone, checkText(b), b.chk_sent ? 'اتبعتت' : 'ابعتي الرسالة', `chk_sent:${b.id}`, b.chk_sent)}</div>
  </div>`).join('') : '<div class="empty">مفيش رسايل النهارده</div>';
}
function renderRem() {
  const P = remindPlan();
  if (!P || !P.targets.length) { $('#remwhen').textContent = 'التذكيرات بتتبعت الجمعة الصبح (للأحد والاتنين) والاتنين الصبح (للأربع والخميس).'; $('#remlist').innerHTML = '<div class="empty">مفيش تذكيرات النهارده</div>'; $('#remdone').textContent = ''; return 0 }
  const start = parse(P.send).getTime();
  const R = B.filter(b => P.targets.includes(b.day) && b.phone && !b.no_show && b.status === 'wait' && !(b.created_at && Date.parse(b.created_at) >= start))
    .sort((a, b) => (a.remind_sent ? 1 : 0) - (b.remind_sent ? 1 : 0) || a.day.localeCompare(b.day) || a.id - b.id);
  const left = R.filter(b => !b.remind_sent).length;
  $('#remwhen').textContent = 'حجوزات ' + P.targets.map(k => parse(k).toLocaleDateString('ar-EG', { weekday: 'long' })).join(' و');
  $('#remdone').textContent = R.length ? `اتبعت ${R.length - left} من ${R.length}` : '';
  $('#remlist').innerHTML = R.length ? R.map(b => `<div class="row">
    <div class="turn num ${b.remind_sent ? 'ok' : ''}">${b.remind_sent ? '✓' : '·'}</div>
    <div><div class="nm">${esc(b.name)}</div><div class="meta"><span>${esc(longDay(b.day))}</span><span>${esc(b.type)}</span><span class="num" dir="ltr">${esc(b.phone)}</span></div></div>
    <div class="acts">${waPair(b.phone, remindText(b), b.remind_sent ? 'اتبعت' : 'ابعتي التذكير', `remind_sent:${b.id}`, b.remind_sent)}</div>
  </div>`).join('') : '<div class="empty">مفيش حجوزات محتاجة تذكير</div>';
  return left;
}
function render() {
  COPY = [];
  const q = $('#q').value.trim();
  const D = B.filter(b => b.day === sel);
  const rows = D.filter(b => filt === 'all' || (filt === 'wait' ? !came(b) : came(b))).filter(b => !q || b.name.includes(q) || (b.phone || '').includes(q))
    .sort((a, b) => (a.no_show ? 1 : 0) - (b.no_show ? 1 : 0) || (a.turn || 999) - (b.turn || 999) || a.id - b.id);
  $('#list').innerHTML = rows.length ? rows.map(b => `<div class="row ${b.no_show ? 'gone' : ''}">
    <div class="turn num ${b.status}">${b.turn || '·'}</div>
    <div><div class="nm">${esc(b.name)}${b.patient_id ? ' <span class="file">ملف ✓</span>' : ''}</div><div class="meta">${b.booked_by === 'المساعد' ? '<span class="ai">حجز المساعد</span>' : ''}${b.urgent ? '<span class="urg">مستعجل</span>' : ''}<span>${esc(b.type)}</span><span class="num" dir="ltr">${esc(b.phone)}</span>${b.src ? `<span>${esc(b.src)}</span>` : ''}<span class="paid">${esc(fee(b.paid))}</span>${b.booked_by && b.booked_by !== 'المساعد' ? `<span>${esc(b.booked_by)}</span>` : ''}${b.notes ? `<span class="note">· ${esc(b.notes)}</span>` : ''}</div></div>
    <div class="acts">${waBtn(b)}${b.no_show
      ? `<span class="state gone">ماجاتش</span>${b.phone ? waPair(b.phone, rebookText(b.name), 'احجزي تاني', `rebook_sent:${b.id}`, b.rebook_sent) : ''}<button class="ed" data-noshow="${b.id}">رجّعيها</button>`
      : !came(b) && sel === T ? `<button class="go" data-here="${b.id}">حضرت</button><button class="ed" data-noshow="${b.id}">ماجاتش</button>`
      : !came(b) && sel < T ? `<button class="ed" data-noshow="${b.id}">ماجاتش</button>`
      : `<span class="state ${b.status}">${stTxt[b.status] || ''}</span>`}<button class="ed" data-edit="${b.id}">تعديل</button></div>
  </div>`).join('') : '<div class="empty">مفيش حجوزات هنا</div>';
  const n = D.length, active = D.filter(b => !b.no_show).length, cameN = D.filter(came).length;
  $('#total').textContent = active; $('#cap').textContent = CAP ? `/ ${CAP}` : ''; $('#tot2').textContent = active; $('#came').textContent = cameN;
  $('#full').hidden = !(CAP && active >= CAP);
  if (document.activeElement !== $('#capin')) $('#capin').value = CAP || '';
  $('#cash').textContent = D.reduce((s, b) => s + (+b.paid || 0), 0).toLocaleString('en');
  $('#totlbl').textContent = sel === T ? 'حجز النهارده' : sel === plus(T, 1) ? 'حجز بكرة' : 'حجز يوم ' + dayName(sel);
  $('#lh').textContent = sel === T ? 'قايمة اليوم' : 'قايمة ' + dayName(sel);
  $('#fh').textContent = sel === T ? 'حجز جديد' : 'حجز جديد · ' + dayName(sel);
  const h = DAYS[String(parse(sel).getDay())];
  $('#dayname').textContent = parse(sel).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' }) + (h ? ' · الحضور من ' + h.arrive + ' ' + h.pm : '');
  renderDays(); renderChk();
  $('#mix').innerHTML = TYPES.map(t => `<span>${esc(t)}<b class="num">${D.filter(b => b.type === t && !b.no_show).length}</b></span>`).join('') + (n > active ? `<span>ماجاتش<b class="num">${n - active}</b></span>` : '');
}
function renderDays() {
  const ks = [...Array(14)].map((_, i) => plus(T, i)); if (!ks.includes(sel)) ks.push(sel);
  $('#days').innerHTML = ks.map(k => {
    const d = parse(k), c = B.filter(b => b.day === k && !b.no_show).length;
    if (!isClinic(k)) return `<button class="dy off" disabled><small>${esc(d.toLocaleDateString('ar-EG', { weekday: 'long' }))}</small><b class="num">${d.getDate()}</b><i>مفيش عيادة</i></button>`;
    return `<button class="dy ${k === sel ? 'on' : ''} ${CAP && c >= CAP ? 'fullday' : ''}" data-day="${k}"><small>${k === T ? 'النهارده' : k === plus(T, 1) ? 'بكرة' : esc(d.toLocaleDateString('ar-EG', { weekday: 'long' }))}</small><b class="num">${d.getDate()}</b><i>${c ? c + (CAP && c >= CAP ? ' · كامل' : ' حجز') : 'فاضي'}</i></button>`
  }).join('') + `<label class="dy pick"><span>📅</span><small style="color:inherit">يوم تاني</small><input type="date" id="pickday"></label>`;
  $('#pickday').closest('label').onclick = () => { try { $('#pickday').showPicker() } catch (e) { } };
  $('#pickday').onchange = async e => { const v = e.target.value; if (!v) return; if (!isClinic(v)) { toast('مفيش عيادة اليوم ده'); return } sel = v; filt = 'all'; await loadDay(v); render() };
  $('#days .dy.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

// ---------- bin ----------
async function openBin() {
  const { data, error } = await sb.from('bookings').select('*').not('deleted_at', 'is', null).gte('deleted_at', new Date(Date.now() - BIN_DAYS * 864e5).toISOString()).order('deleted_at', { ascending: false });
  if (!ok(error)) return;
  $('#eh').textContent = 'المحذوفات';
  $('#editf').innerHTML = (data || []).length ? data.map(b => `<div class="row"><div></div><div><div class="nm">${esc(b.name)}</div><div class="meta"><span>${esc(dayName(b.day))}</span><span>${esc(b.type)}</span><span class="num" dir="ltr">${esc(b.phone)}</span></div></div><div class="acts"><button class="go" type="button" data-restore="${b.id}">رجّعي</button></div></div>`).join('')
    : `<div class="empty">مفيش حجوزات اتمسحت آخر ${BIN_DAYS} يوم</div>`;
  $('#veil').classList.add('on');
}

// ---------- actions ----------
document.addEventListener('click', async e => {
  const c = e.target.closest('[data-copy]');
  if (c) { try { await navigator.clipboard.writeText(COPY[+c.dataset.copy]); toast('اتنسخت ✓') } catch { toast('مقدرتش أنسخ') } return }
  const sn = e.target.closest('[data-sent]');
  if (sn) { const [k, id] = sn.dataset.sent.split(':'); const b = B.find(x => x.id == id); if (b && !b[k]) { b[k] = true; setTimeout(render, 50); const { error } = await sb.from('bookings').update({ [k]: true }).eq('id', b.id); ok(error) } }
  const dy = e.target.closest('[data-day]'); if (dy) { sel = dy.dataset.day; render(); return }
  const ns = e.target.closest('[data-noshow]');
  if (ns) {
    const b = B.find(x => x.id == ns.dataset.noshow); const v = !b.no_show;
    const { error } = await sb.from('bookings').update({ no_show: v }).eq('id', b.id);
    if (ok(error, v ? `${b.name} · ماجاتش` : `${b.name} · رجعت للقايمة`)) { b.no_show = v; render() }
    return;
  }
  const h = e.target.closest('[data-here]');
  if (h) {
    h.disabled = true; const b = B.find(x => x.id == h.dataset.here);
    const { data: t, error } = await sb.rpc('mark_arrived', { b_id: b.id });
    if (ok(error, `${b.name} · دور ${t} — وصلت عند الدكتور`)) { b.turn = t; b.status = 'ok'; b.arrived_at = new Date().toISOString(); render() } else h.disabled = false;
  }
  const rsto = e.target.closest('[data-restore]');
  if (rsto) {
    const { data, error } = await sb.from('bookings').update({ deleted_at: null }).eq('id', rsto.dataset.restore).select().single();
    if (!ok(error, 'رجع الحجز ✓')) return;
    if (!B.some(b => b.id === data.id)) B.push(data);
    close(); return;
  }
  const ed = e.target.closest('[data-edit]');
  if (ed) {
    editing = B.find(x => x.id == ed.dataset.edit); const f = $('#editf'); $('#eh').textContent = 'تعديل الحجز'; f.innerHTML = formHTML(editing, true);
    wire(f, async d => {
      if (d.day && !isClinic(d.day)) { toast('مفيش عيادة اليوم ده — اختاري أحد أو اتنين أو أربع أو خميس'); return }
      const mv = d.day && d.day !== editing.day; const upd = { ...d, ...(mv ? { turn: 0, status: 'wait', conf_sent: false, remind_sent: false, no_show: false } : {}) };
      const { error } = await sb.from('bookings').update(upd).eq('id', editing.id);
      if (!ok(error, mv ? `اتنقل الحجز لـ ${dayName(d.day)} ✓` : 'اتحفظ التعديل ✓')) return;
      Object.assign(editing, upd); close(); render();
    });
    f.querySelector('[data-del]').onclick = async () => {
      if (!confirm(`تمسحي حجز ${editing.name}؟ (هيروح المحذوفات وتقدري ترجّعيه)`)) return;
      const { error } = await sb.from('bookings').update({ deleted_at: new Date().toISOString() }).eq('id', editing.id);
      if (!ok(error, 'اتمسح الحجز — موجود في المحذوفات')) return;
      B = B.filter(x => x !== editing); close(); render();
    };
    $('#veil').classList.add('on'); f.name.focus();
  }
});
function close() { $('#veil').classList.remove('on'); editing = null; render() }
$('#close').onclick = close; $('#veil').onclick = e => { if (e.target.id === 'veil') close() };
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#veil').classList.contains('on')) close() });
$('#bin').onclick = openBin;
$('#capin').onchange = async e => {
  const v = +String(e.target.value).replace(/\D/g, '') || 0;
  const { error } = await sb.from('settings').update({ value: { per_day: v } }).eq('key', 'capacity');
  if (ok(error, v ? `الحد ${v} في اليوم ✓` : 'من غير حد')) { CAP = v; render() }
};
$$('#flt button').forEach(b => b.onclick = () => { $$('#flt button').forEach(x => x.classList.remove('on')); b.classList.add('on'); filt = b.dataset.f; render() });
$('#q').oninput = render;
$$('#tabs button').forEach(b => b.onclick = () => { $$('#tabs button').forEach(x => x.classList.remove('on')); b.classList.add('on'); for (const t of ['book', 'chk']) $('#v-' + t).hidden = b.dataset.t !== t; window.scrollTo(0, 0) });
let tt; function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('on'), 2200) }
addEventListener('offline', () => $('#offnet').style.display = 'block');
addEventListener('online', async () => { $('#offnet').style.display = 'none'; if (me) { await load(); render() } });
boot();
