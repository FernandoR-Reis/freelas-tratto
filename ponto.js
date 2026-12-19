// Página do ponto do colaborador fixo. Ele entra pelo link pessoal (?t=<token>) que o
// gerente manda; o token fica guardado neste aparelho para as próximas vezes.
import { DIAS_CURTOS, SEMANA, fmtDur } from './lib/escala.js';

const $ = id => document.getElementById(id);
const TOKEN_KEY = 'turno.ponto.token';
const params = new URLSearchParams(location.search);
let token = params.get('t') || '';
try {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else token = localStorage.getItem(TOKEN_KEY) || '';
} catch (e) {}

let view = null, busy = false, escView = 'mes', selDay = null, farState = null;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = iso => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
const short = t => (t.endsWith(':00') ? String(+t.slice(0, 2)) : t.replace(':', 'h'));
const dm = d => d.slice(8, 10) + '/' + d.slice(5, 7);
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 2600); }
function message(text, isError) { const m = $('msg'); m.textContent = text || ''; m.classList.toggle('err', !!isError); m.classList.toggle('hidden', !text); }

async function api(body) {
  const res = await fetch('/api/ponto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, t: token }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || 'Não foi possível concluir. Tente de novo.'); e.status = res.status; e.data = data; throw e; }
  return data;
}

async function load(silent) {
  if (!token) { message('Abra o link do ponto que o seu gerente enviou.', true); return; }
  try {
    view = await api({ action: 'me' });
    if (!selDay) selDay = view.today;
    message('');
    $('content').classList.remove('hidden');
    render();
  } catch (e) {
    if (!silent || !view) { message(e.message, true); if (e.status === 404 || e.status === 403) $('content').classList.add('hidden'); }
  }
}

// ---------- tela ----------
const ACT = {
  entrada: { label: 'Registrar entrada', cls: '' },
  pausa: { label: 'Iniciar pausa', cls: 'accent' },
  volta: { label: 'Voltar da pausa', cls: 'warn' },
  saida: { label: 'Registrar saída', cls: 'out' }
};
const MARK_LABEL = { entrada: 'Entrada', pausa: 'Início da pausa', volta: 'Fim da pausa', saida: 'Saída' };

function fillButton(tipo, sub) {
  const a = ACT[tipo];
  return `<div class="fb-wrap"><button class="fillbtn ${a.cls}" data-act="${tipo}">
      <span class="fb-lbl">${a.label}</span><span class="fb-fill" aria-hidden="true"></span><span class="fb-lbl2" aria-hidden="true">${a.label}</span>
    </button>${sub ? `<div class="fb-sub">${esc(sub)}</div>` : ''}</div>`;
}

function render() {
  const v = view, h = v.hoje;
  $('hello').textContent = 'Olá, ' + (v.nome.split(' ')[0] || '');
  $('sub').textContent = [v.empresa, v.cargo || v.setor].filter(Boolean).join(' · ');
  $('turnoLbl').textContent = v.workday === v.today ? 'Seu turno hoje' : 'Seu turno de ontem (ainda aberto)';
  $('turno').textContent = h.turno ? h.turno.label : h.st === 'V' ? 'Férias' : 'Folga';
  $('turnoSub').textContent = h.turno ? (h.turno.dobra ? 'Dobra · o intervalo entre os horários é o seu descanso' : h.turno.interv ? `Pausa de ${h.turno.interv} min` : 'Sem pausa') + (h.chg ? ' · horário trocado' : '') : '';

  $('loc').className = 'loc' + (v.local ? '' : ' muted');
  $('loc').textContent = v.local ? `📍 A localização é conferida quando você registra (até ${v.raio} m do restaurante).` : '📍 O restaurante ainda não cadastrou o local do ponto.';

  const acts = v.actions;
  const next = acts[0];
  let sub = '';
  if (next === 'entrada' && h.turno) sub = v.marks.length ? 'Próximo horário da escala' : `Seu turno começa às ${h.turno.per[0].ini}`;
  if (next === 'pausa') sub = 'Trabalhando desde ' + hm(v.marks.filter(m => m.tipo === 'entrada' || m.tipo === 'volta').slice(-1)[0].em);
  if (next === 'volta') sub = 'Em pausa desde ' + hm(v.marks.slice(-1)[0].em);
  $('actions').innerHTML = fillButton(next, sub) + acts.slice(1).map(t => `<button class="btn ${ACT[t].cls}" data-act="${t}">${ACT[t].label}</button>`).join('');

  renderFar();
  $('today').classList.toggle('hidden', !v.marks.length);
  $('timeline').innerHTML = v.marks.map(m => `<div><b>${hm(m.em)}</b><span>${MARK_LABEL[m.tipo]}</span><span class="spacer"></span><span class="sub">${m.pendente ? '⚠ aguardando o gerente' : m.fonte === 'wifi' ? '📶 Wi-Fi' : m.fonte === 'gerente' ? '✎ gerente' : '📍 ok'}</span></div>`).join('');

  renderEscala();
  const r = v.resumo;
  $('resumo').innerHTML = `<b>Este mês:</b> ${r.dias} dia${r.dias === 1 ? '' : 's'} trabalhado${r.dias === 1 ? '' : 's'} · ${r.faltas} falta${r.faltas === 1 ? '' : 's'} · banco de horas <b class="${r.saldo < 0 ? 'neg' : 'pos'}">${fmtDur(r.saldo, true)}</b>`;
  renderNotif();
}

function renderFar() {
  const box = $('far');
  if (!farState) { box.classList.add('hidden'); return; }
  const { tipo, dist, semGps } = farState;
  box.classList.remove('hidden');
  box.innerHTML = `<b>${semGps ? 'Não conseguimos ver a sua localização.' : `Você está a ${dist >= 1000 ? (dist / 1000).toFixed(1).replace('.', ',') + ' km' : dist + ' m'} do restaurante.`}</b>
    <div class="sub">${semGps ? 'Ative a localização do navegador para este site e tente de novo.' : `O ponto é aceito a até ${view.raio} m.`}</div>
    <div class="row" style="margin-top:10px"><button class="btn" data-retry="${tipo}">Tentar de novo</button>
    <button class="btn ghost" data-force="${tipo}">Registrar mesmo assim<br><small>vai para o gerente aprovar</small></button></div>`;
}

const ST_CLS = { P: 'feito', A: 'feito', F: 'falta', J: 'falta', L: 'off', V: 'vac', E: 'trab', N: 'trab', S: 'feito' };
function renderEscala() {
  document.querySelectorAll('#escView button').forEach(b => b.classList.toggle('on', b.dataset.v === escView));
  const v = view;
  if (escView === 'semana') {
    $('escala').innerHTML = `<div class="mini-week">${v.week.map(d => `<div class="${d.date === v.today ? 't' : ''}"><span>${DIAS_CURTOS[d.wd]} ${dm(d.date)}</span><span>${d.turno ? d.turno.label : d.st === 'V' ? 'férias' : 'folga'}</span></div>`).join('')}</div>`;
    return;
  }
  const days = v.month.days;
  const lead = (days[0].wd + 6) % 7;
  let cal = SEMANA.map(w => `<span class="mh">${DIAS_CURTOS[w][0]}</span>`).join('') + '<span></span>'.repeat(lead);
  const total = days.reduce((a, d) => a + (d.turno ? d.turno.prev : 0), 0);
  const nDias = days.filter(d => d.turno).length;
  days.forEach(d => {
    const past = d.date < v.today;
    const cls = past ? ST_CLS[d.st] || 'feito' : d.st === 'V' ? 'vac' : d.turno ? 'trab' : 'off';
    const txt = d.st === 'V' ? 'fér' : !d.turno ? 'folga' : short(d.turno.per[0].ini) + (d.turno.dobra ? '+' : '');
    cal += `<button class="md ${cls}${d.date === v.today ? ' hoje' : ''}${d.date === selDay ? ' sel' : ''}" data-day="${d.date}"><b>${+d.date.slice(8)}</b><span>${txt}</span></button>`;
  });
  const sd = days.find(d => d.date === selDay) || days[0];
  const real = sd.date <= v.today && sd.ent ? `<div>Registrado: <b>${sd.ent} → ${sd.sai || '…'}</b>${sd.st === 'A' ? ' <span class="pill warn">atraso</span>' : ''}${sd.pendente ? ' <span class="pill warn">aguardando gerente</span>' : ''}</div>`
    : sd.st === 'F' ? '<div><span class="pill bad">Falta</span></div>' : sd.st === 'J' ? '<div><span class="pill bad">Falta justificada</span></div>' : '';
  $('escala').innerHTML = `<div class="row" style="justify-content:space-between;margin:2px 0 6px"><b>${new Date(v.month.start + 'T12:00:00').toLocaleDateString('pt-BR', { month: 'long' })}</b><span class="sub">${nDias} dias · ${fmtDur(total)}</span></div>
    <div class="mcal">${cal}</div>
    <div class="mdet"><b>${DIAS_CURTOS[sd.wd]}, ${dm(sd.date)}${sd.date === v.today ? ' · hoje' : ''}</b>
      <div>${sd.turno ? `Escala: <b>${sd.turno.label}</b>${sd.turno.dobra ? ' <span class="pill blue">dobra</span>' : ''}` : sd.st === 'V' ? 'Férias' : 'Folga'}${sd.chg ? ' <span class="pill">trocado</span>' : ''}</div>${real}</div>
    <div class="mleg"><span><i class="feito"></i>trabalhado</span><span><i class="trab"></i>escalado</span><span><i class="falta"></i>falta</span><span><i class="off"></i>folga</span><span>+ = dobra</span></div>`;
}

// ---------- registrar ----------
function position() {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
  });
}

async function mark(tipo, force) {
  if (busy) return;
  busy = true;
  $('loc').className = 'loc chk'; $('loc').textContent = '⏳ Conferindo sua localização…';
  try {
    const pos = view.local ? await position() : null;
    const r = await api({ action: 'marcar', tipo, force: !!force, ...(pos || {}) });
    if (r.needsConfirm) {
      farState = { tipo, dist: r.dist, semGps: r.dist == null };
      render();
      return;
    }
    farState = null;
    view = r.view;
    render();
    toast(r.pendente ? `${MARK_LABEL[tipo]} registrada · aguardando o gerente aprovar` : `${MARK_LABEL[tipo]} registrada às ${hm(view.marks.slice(-1)[0].em)}`);
  } catch (e) {
    toast(e.message);
    if (e.data && e.data.view) view = e.data.view;
    render();
  } finally { busy = false; }
}

$('app').addEventListener('click', e => {
  const act = e.target.closest('[data-act]');
  if (act) {
    // o botão com preenchimento termina a animação antes de seguir
    if (act.classList.contains('fillbtn')) { act.dataset.pressed = 'true'; setTimeout(() => mark(act.dataset.act), 450); }
    else mark(act.dataset.act);
    return;
  }
  const retry = e.target.closest('[data-retry]'); if (retry) { mark(retry.dataset.retry); return; }
  const force = e.target.closest('[data-force]'); if (force) { mark(force.dataset.force, true); return; }
  const day = e.target.closest('[data-day]'); if (day) { selDay = day.dataset.day; renderEscala(); return; }
  const ev = e.target.closest('#escView button'); if (ev) { escView = ev.dataset.v; renderEscala(); return; }
  if (e.target.closest('#notifOn')) enableNotif();
  if (e.target.closest('#notifOff')) disableNotif();
});

// ---------- notificações (lembrete do turno, saída esquecida, escala nova) ----------
const swReady = 'serviceWorker' in navigator ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null) : Promise.resolve(null);
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
let notifOn = false;
const b64ToBytes = b64 => { const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, c => c.charCodeAt(0)); };
async function currentSub() { const reg = await swReady; return reg && reg.pushManager ? reg.pushManager.getSubscription() : null; }
async function renderNotif() {
  const box = $('notif');
  const supported = 'PushManager' in window && 'Notification' in window;
  if (!supported) {
    box.innerHTML = isIos && !standalone
      ? '<b>🔔 Lembretes do turno</b><div class="sub">No iPhone: toque em <b>Compartilhar</b> → <b>Adicionar à Tela de Início</b> e abra o ponto pelo ícone. Aí dá para ativar os lembretes.</div>'
      : '<b>🔔 Lembretes do turno</b><div class="sub">Este navegador não recebe notificações.</div>';
    return;
  }
  const sub = await currentSub().catch(() => null);
  notifOn = !!sub && Notification.permission === 'granted';
  box.innerHTML = notifOn
    ? '<div class="row"><span>🔔 <b>Lembretes ativos</b> neste celular</span><span class="spacer"></span><button class="btn sm" id="notifOff">Desativar</button></div>'
    : `<b>🔔 Ativar lembretes</b><div class="sub">Aviso antes do turno, se esquecer a saída e quando sair a escala nova.</div><button class="btn primary" id="notifOn" style="margin-top:10px;width:100%">Ativar neste celular</button>`;
}
async function enableNotif() {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return toast('Permita as notificações para receber os lembretes.');
    const reg = await swReady; if (!reg) return toast('Este navegador não recebe notificações.');
    const { publicKey } = await api({ action: 'key' });
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
    await api({ action: 'subscribe', subscription: sub.toJSON() });
    toast('Lembretes ativados'); renderNotif();
  } catch (e) { toast(e.message || 'Não foi possível ativar.'); }
}
async function disableNotif() {
  try {
    const sub = await currentSub();
    if (sub) { await api({ action: 'unsubscribe', endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    toast('Lembretes desativados'); renderNotif();
  } catch (e) { toast('Não foi possível desativar.'); }
}

// atualiza ao voltar para a página e a cada minuto
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(true); });
setInterval(() => { if (document.visibilityState === 'visible' && !busy && !farState) load(true); }, 60000);
// Aberto pelo ícone da tela de início, o token já está salvo: tira da barra de endereço.
// No navegador ele fica no endereço, porque "Adicionar à Tela de Início" usa esse endereço.
if (params.get('t') && standalone) history.replaceState(null, '', location.pathname);
load();
