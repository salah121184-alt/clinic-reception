import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_KEY, RECEPTION_EMAIL } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TYPES = ['كشف جديد', 'متابعه', 'استشاره', 'استشاره + سونار'];
const SRC = ['مريضة قديمة', 'سوشيال / إعلان', 'ترشيح', 'واتساب'];
const FEES = ['ببلاش', '100', '300', '400'];
const BY = ['مريم', 'مياده'];
const NL = String.fromCharCode(10);
const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addD = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x };
const parse = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d) };

let DAYS = { 0: { arrive: '7:00', start: '7:30', pm: 'مساءً' }, 1: { arrive: '7:00', start: '7:30', pm: 'مساءً' }, 3: { arrive: '7:00', start: '7:30', pm: 'مساءً' }, 4: { arrive: '1:30', start: '1:30', pm: 'ظهراً' } };
let NUM = { assistant: '01108319899', clinic: '01550265700' };
const isClinic = k => String(parse(k).getDay()) in DAYS;
const T = key(new Date());
const prevClinic = (k, n) => { let d = parse(k), out = []; for (let i = 0; i < 21 && out.length < n; i++) { d = addD(d, -1); if (isClinic(key(d))) out.push(key(d)) } return out };
let sel = T, B = [], filt = 'all', editing = null, me = null;

const toArDigits = s => String(s).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
function dayName(k) { return k === T ? 'النهارده' : k === key(addD(parse(T), 1)) ? 'بكرة' : parse(k).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'numeric' }) }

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
  for (const s of st || []) { if (s.key === 'clinic_days') DAYS = s.value; if (s.key === 'numbers') NUM = s.value }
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
  const from = key(addD(parse(T), -10)), to = key(addD(parse(T), 60));
  const { data, error } = await sb.from('bookings').select('*').gte('day', from).lte('day', to).order('id');
  if (error) { toast('مش قادرة أوصل للسيرفر'); return }
  B = data;
}
async function loadDay(k) {
  if (B.some(b => b.day === k)) return;
  const { data } = await sb.from('bookings').select('*').eq('day', k);
  if (data) B.push(...data.filter(d => !B.some(b => b.id === d.id)));
}
function live() {
  sb.channel('bookings').on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, p => {
    if (p.eventType === 'DELETE') B = B.filter(b => b.id !== p.old.id);
    else { const i = B.findIndex(b => b.id === p.new.id); if (i >= 0) B[i] = p.new; else B.push(p.new) }
    if (!$('#veil').classList.contains('on')) render();
  }).subscribe();
}
const ok = (error, msg) => { if (error) { toast('حصلت مشكلة — جربي تاني'); console.error(error); return false } if (msg) toast(msg); return true };

// ---------- form ----------
const pills = (name, opts, val) => `<div class="pills" data-name="${name}">${opts.map(o => `<button type="button" class="pill ${o === val ? 'on' : ''}" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
function formHTML(b, isEdit) {
  const custom = b.paid && !FEES.includes(b.paid) ? b.paid : '';
  return `
  <div class="f"><label>اسم الحالة</label><input name="name" value="${esc(b.name)}" autocomplete="off" required></div>
  <div class="f"><label>رقم التليفون</label><input name="phone" class="num" value="${esc(b.phone)}" inputmode="tel" dir="ltr" style="text-align:right"><div class="known" data-known></div></div>
  ${isEdit ? `<div class="f"><label>اليوم — غيّريه عشان تنقلي الحجز</label><input type="date" name="day" value="${esc(b.day)}"></div>` : ''}
  <div class="f"><label>نوع الكشف</label>${pills('type', TYPES, b.type)}</div>
  <div class="f"><label>جاية منين</label>${pills('src', SRC, b.src)}</div>
  <div class="f"><label>دفعت كام</label><div class="money">${pills('paid', FEES, b.paid)}<input name="paidx" class="num" inputmode="numeric" placeholder="مبلغ تاني" value="${esc(custom)}"></div></div>
  <div class="f"><label>الحجز باسم</label>${pills('by', BY.includes(b.booked_by) || !b.booked_by ? BY : [...BY, b.booked_by], b.booked_by)}</div>
  <button class="btn" type="submit">${isEdit ? 'حفظ التعديل' : 'احجز'}</button>
  ${isEdit ? `<button class="btn sec" type="button" data-del>إلغاء الحجز</button>` : '<div class="hint">ممكن تسيبي «دفعت كام» فاضي وتكمّليه لما تحضر.</div>'}`;
}
function read(f) {
  const g = n => f.querySelector(`[data-name="${n}"] .pill.on`)?.dataset.v || '';
  const x = f.paidx.value.trim().replace(/[^\d]/g, '');
  return { ...(f.day && f.day.value ? { day: f.day.value } : {}), name: f.name.value.trim(), phone: f.phone.value.replace(/\s/g, ''), type: g('type'), src: g('src'), paid: x || g('paid'), booked_by: g('by') };
}
let phoneT;
function wire(f, onSave) {
  f.addEventListener('click', e => {
    const p = e.target.closest('.pill'); if (!p) return;
    const grp = p.parentElement; const was = p.classList.contains('on');
    [...grp.children].forEach(c => c.classList.remove('on'));
    if (!(grp.dataset.name === 'paid' && was)) p.classList.add('on');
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
function blank() { return { name: '', phone: '', type: 'متابعه', src: 'مريضة قديمة', paid: '', booked_by: me?.role === 'secretary' && BY.includes(me.name) ? me.name : 'مريم' } }
function newForm() {
  const f = $('#newf'); f.innerHTML = formHTML(blank(), false);
  wire(f, async d => {
    const { data, error } = await sb.from('bookings').insert({ ...d, day: sel }).select().single();
    if (!ok(error, `اتحجز لـ ${d.name} · ${dayName(sel)} ✓`)) return;
    if (!B.some(b => b.id === data.id)) B.push(data);
    newForm(); render();
  });
}

// ---------- messages (sent from the secretary's own WhatsApp) ----------
const first = n => (n || '').trim().split(/\s+/)[0] || '';
const confirmText = b => {
  const h = DAYS[String(parse(b.day).getDay())] || DAYS['0'];
  return ['تم تسجيل حجزك بنجاح 🌸', '', `👩 الاسم: ${b.name}`, `📆 اليوم: ${dayName(b.day)}`,
    `⏰ الحضور من الساعة ${toArDigits(h.arrive)} ${h.pm}`, '', `🔔 يبدأ د/ محمد صلاح الكشف من الساعة ${toArDigits(h.start)} ${h.pm} ويتم الدخول بأسبقية الحضور`,
    '', 'برجاء الالتزام بالميعاد', 'وفي حالة الإلغاء يرجى الإبلاغ مسبقاً', 'حيث يتم حجز عدد معين من الحالات يومياً', '', 'نشكرك لتعاونكم 🤍'].join(NL);
};
const lastClinic = () => prevClinic(T, 1)[0];
const checkText = b => [`🌸 صباح الخير يا ${first(b.name)}`, '', 'ده فريق سكرتارية عيادة د. محمد صلاح.',
  (b.day === lastClinic() ? 'حابين نطمن عليكِ بعد زيارتك امبارح،' : 'حابين نطمن عليكِ بعد زيارتك الأخيرة،'), 'ونتمنى تكوني بخير 🤍', '',
  'في حالة أي استفسار طبي،', 'برجاء التواصل مع مساعد د. محمد على الرقم ده:', `📱 ${NUM.assistant}`, `https://wa.me/2${NUM.assistant}`, 'وهيرد عليكِ في خلال دقايق إن شاء الله.', '',
  '⚠️ في حالات الطوارئ،', 'برجاء عدم الاعتماد على الواتساب،', 'والتوجّه فورًا إلى مستشفى الأمل،', 'وهما هيتواصلوا مع الدكتور على الفور.', '', 'نتمنالك تمام الصحة 🌷'].join(NL);
const wa = (ph, t) => 'https://wa.me/' + String(ph).replace(/\D/g, '').replace(/^0/, '20') + '?text=' + encodeURIComponent(t);
function waBtn(b) {
  if (b.booked_by === 'المساعد') return '<span class="sent">التأكيد اتبعت من المساعد</span>';
  if (b.status === 'wait' && b.phone) return `<a class="wa ${b.conf_sent ? 'done' : ''}" href="${wa(b.phone, confirmText(b))}" target="_blank" rel="noopener" data-sent="conf_sent:${b.id}">${b.conf_sent ? '✓ التأكيد' : 'ابعتي التأكيد'}</a>`;
  return '';
}

// ---------- render ----------
const stTxt = { wait: '', ok: 'حضرت', in: 'عند الدكتور', done: 'خلصت' };
const fee = p => p === '' ? 'لسه مدفعتش' : p === 'ببلاش' ? 'ببلاش' : `دفعت ${p}`;
function renderChk() {
  const ds = prevClinic(T, 3); if (isClinic(T) && new Date().getHours() >= 23) ds.unshift(T);
  const C = B.filter(b => ds.includes(b.day) && b.status !== 'wait' && b.phone).sort((a, b) => (a.chk_sent ? 1 : 0) - (b.chk_sent ? 1 : 0) || b.day.localeCompare(a.day));
  const left = C.filter(b => !b.chk_sent).length;
  $('#chkleft').textContent = left; $('#chkn').textContent = left ? '· ' + left : ''; $('#chkdone').textContent = `اتبعت ${C.length - left} من ${C.length}`;
  $('#chklist').innerHTML = C.length ? C.map(b => `<div class="row">
    <div class="turn num ${b.chk_sent ? 'ok' : ''}">${b.chk_sent ? '✓' : '·'}</div>
    <div><div class="nm">${esc(b.name)}</div><div class="meta"><span>${esc(b.type)}</span><span class="num" dir="ltr">${esc(b.phone)}</span><span>${b.day === lastClinic() ? 'حضرت امبارح' : 'حضرت ' + esc(dayName(b.day))}</span></div></div>
    <div class="acts"><a class="wa ${b.chk_sent ? 'done' : ''}" href="${wa(b.phone, checkText(b))}" target="_blank" rel="noopener" data-sent="chk_sent:${b.id}">${b.chk_sent ? '✓ اتبعتت' : 'ابعتي الرسالة'}</a></div>
  </div>`).join('') : '<div class="empty">مفيش رسايل النهارده</div>';
}
function render() {
  const q = $('#q').value.trim();
  const D = B.filter(b => b.day === sel);
  const rows = D.filter(b => filt === 'all' || (filt === 'wait' ? b.status === 'wait' : b.status !== 'wait')).filter(b => !q || b.name.includes(q) || b.phone.includes(q))
    .sort((a, b) => (a.turn || 999) - (b.turn || 999) || a.id - b.id);
  $('#list').innerHTML = rows.length ? rows.map(b => `<div class="row">
    <div class="turn num ${b.status}">${b.turn || '·'}</div>
    <div><div class="nm">${esc(b.name)}</div><div class="meta">${b.booked_by === 'المساعد' ? '<span class="ai">حجز المساعد</span>' : ''}${b.urgent ? '<span class="urg">مستعجل</span>' : ''}<span>${esc(b.type)}</span><span class="num" dir="ltr">${esc(b.phone)}</span><span>${esc(b.src)}</span><span class="paid">${esc(fee(b.paid))}</span></div></div>
    <div class="acts">${waBtn(b)}${b.status === 'wait' && sel === T ? `<button class="go" data-here="${b.id}">حضرت</button>` : `<span class="state ${b.status}">${stTxt[b.status] || ''}</span>`}<button class="ed" data-edit="${b.id}">تعديل</button></div>
  </div>`).join('') : '<div class="empty">مفيش حجوزات هنا</div>';
  const n = D.length, came = D.filter(b => b.status !== 'wait').length;
  $('#total').textContent = n; $('#tot2').textContent = n; $('#came').textContent = came;
  $('#cash').textContent = D.reduce((s, b) => s + (+b.paid || 0), 0).toLocaleString('en');
  $('#totlbl').textContent = sel === T ? 'حجز النهارده' : sel === key(addD(parse(T), 1)) ? 'حجز بكرة' : 'حجز يوم ' + dayName(sel);
  $('#lh').textContent = sel === T ? 'قايمة اليوم' : 'قايمة ' + dayName(sel);
  $('#fh').textContent = sel === T ? 'حجز جديد' : 'حجز جديد · ' + dayName(sel);
  const h = DAYS[String(parse(sel).getDay())];
  $('#dayname').textContent = parse(sel).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' }) + (h ? ' · الحضور من ' + h.arrive + ' ' + h.pm : '');
  renderDays(); renderChk();
  $('#mix').innerHTML = TYPES.map(t => `<span>${esc(t)}<b class="num">${D.filter(b => b.type === t).length}</b></span>`).join('');
}
function renderDays() {
  const ks = [...Array(14)].map((_, i) => key(addD(parse(T), i))); if (!ks.includes(sel)) ks.push(sel);
  $('#days').innerHTML = ks.map(k => {
    const d = parse(k), c = B.filter(b => b.day === k).length;
    if (!isClinic(k)) return `<button class="dy off" disabled><small>${esc(d.toLocaleDateString('ar-EG', { weekday: 'long' }))}</small><b class="num">${d.getDate()}</b><i>مفيش عيادة</i></button>`;
    return `<button class="dy ${k === sel ? 'on' : ''}" data-day="${k}"><small>${k === T ? 'النهارده' : k === key(addD(parse(T), 1)) ? 'بكرة' : esc(d.toLocaleDateString('ar-EG', { weekday: 'long' }))}</small><b class="num">${d.getDate()}</b><i>${c ? c + ' حجز' : 'فاضي'}</i></button>`
  }).join('') + `<label class="dy pick"><span>📅</span><small style="color:inherit">يوم تاني</small><input type="date" id="pick"></label>`;
  $('#pick').closest('label').onclick = () => { try { $('#pick').showPicker() } catch (e) { } };
  $('#pick').onchange = async e => { const v = e.target.value; if (!v) return; if (!isClinic(v)) { toast('مفيش عيادة اليوم ده'); return } sel = v; filt = 'all'; await loadDay(v); render() };
  $('#days .dy.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

// ---------- actions ----------
document.addEventListener('click', async e => {
  const sn = e.target.closest('[data-sent]');
  if (sn) { const [k, id] = sn.dataset.sent.split(':'); const b = B.find(x => x.id == id); if (b && !b[k]) { b[k] = true; setTimeout(render, 50); const { error } = await sb.from('bookings').update({ [k]: true }).eq('id', b.id); ok(error) } }
  const dy = e.target.closest('[data-day]'); if (dy) { sel = dy.dataset.day; render(); return }
  const h = e.target.closest('[data-here]');
  if (h) {
    h.disabled = true; const b = B.find(x => x.id == h.dataset.here);
    const { data: t, error } = await sb.rpc('mark_arrived', { b_id: b.id });
    if (ok(error, `${b.name} · دور ${t} — وصلت عند الدكتور`)) { b.turn = t; b.status = 'ok'; render() } else h.disabled = false;
  }
  const ed = e.target.closest('[data-edit]');
  if (ed) {
    editing = B.find(x => x.id == ed.dataset.edit); const f = $('#editf'); f.innerHTML = formHTML(editing, true);
    wire(f, async d => {
      if (d.day && !isClinic(d.day)) { toast('مفيش عيادة اليوم ده — اختاري أحد أو اتنين أو أربع أو خميس'); return }
      const mv = d.day && d.day !== editing.day; const upd = { ...d, ...(mv ? { turn: 0, status: 'wait', conf_sent: false } : {}) };
      const { error } = await sb.from('bookings').update(upd).eq('id', editing.id);
      if (!ok(error, mv ? `اتنقل الحجز لـ ${dayName(d.day)} ✓` : 'اتحفظ التعديل ✓')) return;
      Object.assign(editing, upd); close(); render();
    });
    f.querySelector('[data-del]').onclick = async () => {
      if (!confirm(`إلغاء حجز ${editing.name}؟`)) return;
      const { error } = await sb.from('bookings').delete().eq('id', editing.id);
      if (!ok(error, 'اتلغى الحجز')) return;
      B = B.filter(x => x !== editing); close(); render();
    };
    $('#veil').classList.add('on'); f.name.focus();
  }
});
function close() { $('#veil').classList.remove('on'); editing = null; render() }
$('#close').onclick = close; $('#veil').onclick = e => { if (e.target.id === 'veil') close() };
document.addEventListener('keydown', e => { if (e.key === 'Escape' && editing) close() });
$$('#flt button').forEach(b => b.onclick = () => { $$('#flt button').forEach(x => x.classList.remove('on')); b.classList.add('on'); filt = b.dataset.f; render() });
$('#q').oninput = render;
$$('#tabs button').forEach(b => b.onclick = () => { $$('#tabs button').forEach(x => x.classList.remove('on')); b.classList.add('on'); $('#v-book').hidden = b.dataset.t !== 'book'; $('#v-chk').hidden = b.dataset.t !== 'chk'; window.scrollTo(0, 0) });
let tt; function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('on'), 2200) }
addEventListener('offline', () => $('#offnet').style.display = 'block');
addEventListener('online', async () => { $('#offnet').style.display = 'none'; if (me) { await load(); render() } });
boot();
