// Página do freela para confirmar os turnos da semana (/confirmar/<código>).
const $ = id => document.getElementById(id);
const code = (location.pathname.match(/\/confirmar\/([a-z0-9]{6,16})\/?$/) || [])[1] || new URLSearchParams(location.search).get('c') || '';
const DIA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const DIA_MIN = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const hora = t => { if (!/^\d\d:\d\d$/.test(t || '')) return ''; const [h, m] = t.split(':'); return m === '00' ? +h + 'h' : +h + 'h' + m; };
const money = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dateOf = s => { const [y, m, d] = s.data.split('-').map(Number); return new Date(y, m - 1, d); };
const pad = n => String(n).padStart(2, '0');

function el(tag, attrs, ...kids){
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})){ if (k === 'onclick') e.onclick = v; else if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v); }
  kids.flat().forEach(k => k != null && e.append(k));
  return e;
}

async function api(body){
  const r = await fetch('/api/confirmar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Não foi possível carregar agora. Tente de novo em instantes.');
  return j;
}

let turnos = [];
const editing = new Set();

function card(t){
  const d = dateOf(t);
  const head = [
    el('div', { class: 'day' }, DIA[d.getDay()] + ', ' + pad(d.getDate()) + '/' + pad(d.getMonth() + 1)),
    el('div', { class: 'meta' }, [t.funcao, hora(t.inicio) && hora(t.inicio) + '–' + hora(t.fim)].filter(Boolean).join(' · ')),
    t.valor != null ? el('div', { class: 'meta' }, money(t.valor)) : null
  ];
  const box = el('div', { class: 'card' }, head);
  if (t.resposta && !editing.has(t.id)){
    const yes = t.resposta === 'sim';
    box.append(el('div', { class: 'done' },
      el('div', { class: 'ic ' + (yes ? 'y' : 'n'), 'aria-hidden': 'true' }, yes ? '✓' : '✗'),
      el('b', null, yes ? 'Presença confirmada' : 'Resposta enviada'),
      el('p', null, yes ? 'Te esperamos ' + (d.getDay() === 0 || d.getDay() === 6 ? 'no ' : 'na ') + DIA_MIN[d.getDay()] + (hora(t.inicio) ? ', às ' + hora(t.inicio) : '') + '.' : 'Tudo bem, avisamos a equipe.'),
      t.aberto ? el('button', { type: 'button', class: 'chg', onclick: () => { editing.add(t.id); render(); } }, 'Mudei de ideia') : null));
    return box;
  }
  if (!t.aberto){
    box.append(el('div', { class: 'closed' }, 'Esse turno já começou.'));
    return box;
  }
  const err = el('div', { class: 'err', role: 'alert' });
  const answer = async (resposta, btns) => {
    btns.forEach(b => { b.disabled = true; }); err.textContent = '';
    try {
      const r = await api({ action: 'responder', escalaId: t.id, resposta });
      Object.assign(t, r.turno); editing.delete(t.id); render();
    } catch (e){ err.textContent = e.message; btns.forEach(b => { b.disabled = false; }); }
  };
  const yes = el('button', { type: 'button', class: 'b-yes' }, '✓ Vou');
  const no = el('button', { type: 'button', class: 'b-no' }, '✗ Não vou');
  yes.onclick = () => answer('sim', [yes, no]);
  no.onclick = () => answer('nao', [yes, no]);
  box.append(el('div', { class: 'btns' }, yes, no), err);
  return box;
}

function render(){
  const list = $('list'); list.textContent = '';
  turnos.forEach(t => list.append(card(t)));
  const pend = turnos.filter(t => !t.resposta && t.aberto).length;
  $('lead').textContent = !turnos.length ? '' : pend ? (turnos.length > 1 ? 'Responda cada dia. Leva 10 segundos.' : 'Toque em uma opção para responder.') : 'Obrigado! Se algo mudar, é só voltar neste link.';
}

async function load(){
  if (!code){ $('msg').textContent = 'Este link de confirmação não existe ou expirou.'; return; }
  try {
    const d = await api({ action: 'ver' });
    turnos = d.turnos || [];
    if (d.empresa){ $('empresa').textContent = d.empresa; document.title = d.empresa + ' · Confirmar turno'; }
    const nome = d.nome ? d.nome.split(' ')[0] : '';
    $('title').textContent = !turnos.length ? 'Nenhum turno nesta semana' : (nome ? nome + ', você' : 'Você') + (turnos.length > 1 ? ' vai trabalhar nestes dias?' : ' vai trabalhar?');
    if (!turnos.length) $('lead').textContent = 'Sua escala mudou. Fale com a equipe.';
    $('msg').classList.add('hidden'); $('content').classList.remove('hidden');
    render();
  } catch (e){ $('msg').textContent = e.message; }
}
load();
