import { createClient } from '@supabase/supabase-js';
import { createTeam } from './team.js';
import { createPonto } from './gestao-ponto.js';

(function(){
  const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
  const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
  const EMAIL_TO = ['tatiana.feltran@ativosassessoria.com'];
  const EMAIL_CC = ['joao.zippy@gmail.com', 'fernando.zippy4@gmail.com', 'pedrot.zippy@gmail.com'];

  // ---------- state ----------
  const state = { freelas: {}, escalas: {}, envios: {}, confirmacoes: {}, recusas: {}, fixos: {}, turnos: {}, ponto: {}, loadedF:false, loadedE:false };
  let db = null;
  let supabase = null;
  // empresa aberta agora; cada empresa só enxerga os próprios dados
  let companyId = null, companyName = '', companies = [], isCompanyAdmin = false;
  let senderName = 'Equipe'; // nome de quem está usando a página (assinatura dos e-mails)
  const today = new Date(); today.setHours(0,0,0,0);
  let calMode = 'semana';
  try { const m = localStorage.getItem('freelas-tratto-mode'); if (m === 'mes' || m === 'semana') calMode = m; } catch(e){}
  let viewMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  let viewWeek = mondayOf(today);
  let payMonday = defaultPayMonday();
  let editingShift = null, editingFreela = null, submitAct = 'close';

  // ---------- helpers ----------
  const $ = id => document.getElementById(id);
  const appendAll = (el, ...kids) => el.append(...kids.flat().filter(k => k != null && k !== false));
  function h(tag, attrs, ...kids){
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs){
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()){
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const pad = n => String(n).padStart(2,'0');
  const ymd = d => d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
  const parse = s => { const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); };
  function addDays(d, n){ const x = new Date(d); x.setDate(x.getDate()+n); return x; }
  const DOW = ['dom','seg','ter','qua','qui','sex','sáb'];
  const DIA = ['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'];
  const fmtShort = d => DOW[d.getDay()] + ' ' + pad(d.getDate()) + '/' + pad(d.getMonth()+1);
  const fmtDM = d => pad(d.getDate()) + '/' + pad(d.getMonth()+1);
  const money = v => Number(v).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
  // nome + primeiro sobrenome (pula da/de/do/dos/das/e)
  function nameSurname(full){
    const cap = w => w ? w.charAt(0).toLocaleUpperCase('pt-BR') + w.slice(1).toLocaleLowerCase('pt-BR') : '';
    const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '';
    const sur = parts.slice(1).find(w => !/^(da|de|do|dos|das|e|di|du)$/i.test(w));
    return cap(parts[0]) + (sur ? ' ' + cap(sur) : '');
  }
  const firstName = n => (n||'').trim().split(/\s+/)[0] || '?';
  const hhmm = t => { if (!t) return ''; const [hh,mm] = t.split(':'); return mm === '00' ? (+hh)+'h' : (+hh)+'h'+mm; };
  const timeRange = s => hhmm(s.inicio) + '–' + hhmm(s.fim);
  const MES = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
  function mondayKeyOf(dateStr){ return ymd(mondayOf(parse(dateStr))); }
  function mondayOf(d){ const x = new Date(d); x.setHours(0,0,0,0); return addDays(x, -((x.getDay()+6)%7)); }
  const ROLES = ['Cozinha', 'Salão', 'Bar'];
  const TIMES = []; for (let i = 0; i < 96; i++) TIMES.push(pad(Math.floor(i/4)) + ':' + pad((i%4)*15));
  const DEFAULT_IN = '18:00', DEFAULT_OUT = '00:00', DEFAULT_VALUE = 120;
  const onlyDigits = s => String(s||'').replace(/\D/g, '');
  const cpfFmt = s => { const d = onlyDigits(s).slice(0,11); return d.length === 11 ? d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : d; };
  // telefone: (xx) xxxxx-xxxx
  function phoneDigits(v){ let d = onlyDigits(v); if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2); return d.slice(0, 11); }
  function phoneFmt(v){
    const d = phoneDigits(v);
    if (d.length <= 2) return d.length ? '(' + d : '';
    if (d.length <= 6) return '(' + d.slice(0,2) + ') ' + d.slice(2);
    if (d.length <= 10) return '(' + d.slice(0,2) + ') ' + d.slice(2,6) + '-' + d.slice(6);
    return '(' + d.slice(0,2) + ') ' + d.slice(2,7) + '-' + d.slice(7);
  }
  const normKey = (tipo, v) => tipo === 'Telefone' ? phoneFmt(v) : tipo === 'CPF' ? cpfFmt(v) : String(v||'').trim();
  function maskPhoneInput(el){ const pos = el.value.length; el.value = phoneFmt(el.value); }
  function applyKeyMask(typeSel, input){ if (typeSel.value === 'Telefone') input.value = phoneFmt(input.value); input.placeholder = typeSel.value === 'Telefone' ? '(19) 99999-9999' : typeSel.value === 'CPF' ? '000.000.000-00' : typeSel.value === 'CNPJ' ? '00.000.000/0000-00' : typeSel.value === 'E-mail' ? 'nome@email.com' : ''; }
  const titularOf = f => (f && f.recebeTerceiro && f.titular) ? f.titular : ((f && f.nome) || '');
  const isMiss = s => s.presenca === 'faltou';
  const cashPart = s => s.caixa ? (s.valor || 0) : Math.min(s.valor || 0, Math.max(0, Number(s.caixaValor) || 0));
  const transferPart = s => (s.valor || 0) - cashPart(s);
  const roleRank = r => r === 'Salão' ? 0 : r === 'Cozinha' ? 1 : r === 'Bar' ? 2 : 3;
  const roleCls = r => r === 'Salão' ? ' sal' : r === 'Cozinha' ? ' coz' : r === 'Bar' ? ' bar' : '';
  const isActive = f => f && f.ativo !== false;
  function keyError(tipo, chave){
    const c = String(chave||'').trim(), d = onlyDigits(c);
    if (!c) return 'Informe a chave Pix';
    if (tipo === 'CPF' && d.length !== 11) return 'Chave CPF precisa ter 11 números (tem ' + d.length + ')';
    if (tipo === 'CNPJ' && d.length !== 14) return 'Chave CNPJ precisa ter 14 números (tem ' + d.length + ')';
    if (tipo === 'Telefone' && !(d.length === 10 || d.length === 11 || ((d.length === 12 || d.length === 13) && d.startsWith('55')))) return 'Telefone precisa ter DDD + número (10 ou 11 números)';
    if (tipo === 'E-mail' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) return 'E-mail da chave Pix inválido';
    return '';
  }
  const isPast = s => parse(s.data) <= today;
  // presença: compareceu | faltou | (vazio = a confirmar)

  // Pagamento: toda segunda-feira, referente aos dias trabalhados de segunda a domingo anteriores.
  function payDayFor(dateStr){
    const d = parse(dateStr); const dow = d.getDay();
    return addDays(d, ((1 - dow + 7) % 7) || 7);
  }
  function defaultPayMonday(){
    const dow = today.getDay();
    return dow === 1 ? new Date(today) : addDays(today, ((1 - dow + 7) % 7));
  }

  function toast(msg){ const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(()=>t.classList.remove('show'), 2000); }
  function setStatus(msg, err){ const s = $('status'); s.textContent = msg || ''; s.className = 'status' + (err ? ' err' : ''); }

  async function copy(text, label){
    try { await navigator.clipboard.writeText(text); toast(label || 'Chave Pix copiada'); }
    catch(e){ toast('Não deu para copiar — selecione manualmente'); }
  }

  const freelaName = id => (state.freelas[id] && state.freelas[id].nome) || 'Freela removido';
  const shiftsList = () => Object.entries(state.escalas).map(([id, s]) => Object.assign({id}, s));
  function byDateMap(){
    const m = {};
    shiftsList().forEach(s => { (m[s.data] = m[s.data] || []).push(s); });
    Object.values(m).forEach(a => a.sort((x,y) => roleRank(x.funcao) - roleRank(y.funcao) || freelaName(x.freelaId).localeCompare(freelaName(y.freelaId), 'pt-BR')));
    return m;
  }
  function payMap(){
    const p = {};
    shiftsList().filter(s => !isMiss(s)).forEach(s => { const k = ymd(payDayFor(s.data)); const x = p[k] = p[k] || {people:new Set(), unpaid:0}; x.people.add(s.freelaId); if (!s.pago) x.unpaid++; });
    return p;
  }
  function payTag(dateObj, pay){
    if (!pay) return null;
    return h('button', {type:'button', class:'paytag' + (pay.unpaid && dateObj < today ? ' late' : ''), title:'Ver pagamentos desta segunda',
      onclick: e => { e.stopPropagation(); payMonday = new Date(dateObj); renderPayments(); showTab('pagamentos'); }},
      pay.unpaid ? ('💰 pagar ' + pay.people.size) : '✓ pago');
  }

  // ---------- tabs ----------
  // Equipes agrupa Fixos e Freelas; o botão "Equipes" abre a última das duas que foi usada.
  const TABS = ['calendario','fixos','freelas','ponto','pagamentos','analises'];
  const TEAM_TABS = ['fixos','freelas'];
  let lastTeam = 'fixos';
  try { const t = localStorage.getItem('turno.team'); if (TEAM_TABS.includes(t)) lastTeam = t; } catch(e){}
  function showTab(name){
    if (name === 'equipes') name = lastTeam;
    if (!TABS.includes(name)) name = 'calendario';
    if (TEAM_TABS.includes(name) && name !== lastTeam){ lastTeam = name; try { localStorage.setItem('turno.team', name); } catch(e){} }
    TABS.forEach(t => $('view-'+t).classList.toggle('hidden', t !== name));
    document.querySelectorAll('#tabs button[data-tab]').forEach(b => b.classList.toggle('on',
      b.dataset.tab === name || (b.dataset.tab === 'equipes' && TEAM_TABS.includes(name))));
    // Invite / password-reset links carry the session in the hash; leave it for Supabase to read.
    const authHash = /(access_token|error_code|error_description)=/.test(location.hash);
    if (!authHash && location.hash !== '#'+name) history.replaceState(null, '', '#'+name);
  }
  $('tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); });
  window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));
  document.addEventListener('click', e => { const b = e.target.closest('button[data-team]'); if (b) showTab(b.dataset.team); });
  // barra lateral minimizável; a escolha fica salva neste navegador
  function setSidebarMini(mini){
    $('sidebar').classList.toggle('mini', mini);
    const t = $('sbToggle'); t.title = mini ? 'Expandir menu' : 'Minimizar menu'; t.setAttribute('aria-expanded', String(!mini));
    try { localStorage.setItem('tratto.sidebarMini', mini ? '1' : '0'); } catch(e){}
  }
  let sidebarMini = false;
  try { sidebarMini = localStorage.getItem('tratto.sidebarMini') === '1'; } catch(e){}
  setSidebarMini(sidebarMini);
  $('sbToggle').addEventListener('click', () => setSidebarMini(!$('sidebar').classList.contains('mini')));

  // ---------- calendar ----------
  function renderCalendar(){
    document.querySelectorAll('#calMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === calMode));
    $('weekView').classList.toggle('hidden', calMode !== 'semana');
    $('monthView').classList.toggle('hidden', calMode !== 'mes');
    if (calMode === 'semana') renderWeek(); else renderMonth();
    if (selectMode) updateSelBar();
  }
  $('calMode').addEventListener('click', e => {
    const b = e.target.closest('button[data-mode]'); if (!b) return;
    calMode = b.dataset.mode;
    try { localStorage.setItem('freelas-tratto-mode', calMode); } catch(e){}
    renderCalendar();
  });
  $('prevPeriod').onclick = () => { if (calMode === 'semana') viewWeek = addDays(viewWeek, -7); else viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth()-1, 1); renderCalendar(); };
  $('nextPeriod').onclick = () => { if (calMode === 'semana') viewWeek = addDays(viewWeek, 7); else viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth()+1, 1); renderCalendar(); };
  $('todayBtn').onclick = () => { viewWeek = mondayOf(today); viewMonth = new Date(today.getFullYear(), today.getMonth(), 1); renderCalendar(); };

  function renderWeek(){
    const start = viewWeek, end = addDays(viewWeek, 6);
    const sameMonth = start.getMonth() === end.getMonth();
    $('periodTitle').textContent = sameMonth
      ? (start.getDate() + ' a ' + end.getDate() + ' de ' + MES[end.getMonth()] + ' ' + end.getFullYear())
      : (start.getDate() + ' ' + MES[start.getMonth()] + ' a ' + end.getDate() + ' ' + MES[end.getMonth()] + ' ' + end.getFullYear());
    const byDate = byDateMap(), pays = payMap();
    const wk = $('week'); wk.textContent = '';
    let tot = 0, yes = 0, no = 0, pend = 0;
    for (let i = 0; i < 7; i++){
      const d = addDays(start, i), key = ymd(d);
      const items = byDate[key] || [];
      const isToday = +d === +today;
      items.forEach(s => { tot++; if (s.presenca === 'compareceu') yes++; else if (s.presenca === 'faltou') no++; else if (isPast(s)) pend++; });
      const body = h('div', {class:'wbody', title: selectMode ? '' : 'Marcar freela em ' + fmtDM(d)},
        items.map(s => {
          const sel = selected.has(s.id);
          const info = (isMiss(s) ? 'faltou' : (s.presenca === 'compareceu' ? '✓ veio · ' : '') + (s.valor == null ? 'sem valor' : money(s.valor) + (s.caixa ? ' · 💵 caixa' : cashPart(s) > 0 ? ' · 💵 ' + money(cashPart(s)) + ' caixa' : '')))
            + (s.excesso ? ' · ⚠️' : '');
          return h('div', {class:'wcard' + roleCls(s.funcao) + (s.pago ? ' paid' : '') + (isMiss(s) ? ' miss' : '') + (sel ? ' selected' : ''), role:'button', tabindex:'0',
              title: freelaName(s.freelaId) + ' · ' + (s.funcao || '') + ' · ' + timeRange(s) + (s.excesso ? '\n⚠️ Acima do limite: ' + s.excesso.motivo + (s.excesso.obs ? ' (' + s.excesso.obs + ')' : '') + ' · ' + (s.excesso.por || '') : ''),
              onclick: e => { e.stopPropagation(); if (selectMode) toggleSel(s.id); else openShiftOrReplace(s.id); }},
            h('span', {class:'selmark'}, sel ? '✓' : ''),
            h('div', {class:'wn', title: freelaName(s.freelaId)}, freelaName(s.freelaId)),
            h('div', {class:'wf ln'}, (s.funcao || 'sem função') + ' · ' + timeRange(s)),
            h('div', {class:'wh ln', style: s.valor == null && !isMiss(s) ? 'color:var(--warn)' : ''}, info),
            isMiss(s) ? null : h('div', {class:'wst ln'}, confStatus(s)),
            selectMode || isMiss(s) ? null : confFlip(s));
        }),
        selectMode ? null : h('div', {class:'hintadd'}, '+ marcar'));
      body.addEventListener('click', () => { if (!selectMode) openDayModal(key); });
      const head = h('div', {class:'whead', onclick: () => { if (selectMode) selectDay(items); else openDayModal(key); }, title: selectMode ? 'Selecionar todos do dia' : ''},
        h('div', {class:'r1'}, h('span', {class:'d'}, DOW[d.getDay()]), h('span', {class:'n'}, fmtDM(d)), d.getDay() === 1 ? payTag(d, pays[key]) : null),
        h('span', {class:'cnt'}, items.length ? items.length + (items.length > 1 ? ' freelas' : ' freela') : 'nenhum freela'));
      wk.append(h('div', {class:'wcol' + (isToday ? ' today' : '') + (d < today ? ' past' : '') + (items.length ? '' : ' noshift')}, head, body));
    }
    wk.classList.toggle('selecting', selectMode);
    const decl = shiftsList().filter(x => x.data >= ymd(start) && x.data <= ymd(end) && x.confirmacao === 'nao' && !isPast(x)).length;
    const sum = $('weekSum'); sum.textContent = '';
    const lb = limitBox(ymd(start)); if (lb) sum.append(lb);
    if (tot) sum.append(...[
      h('span', {class:'pill', style:'background:var(--chip)'}, tot + (tot > 1 ? ' freelas marcados' : ' freela marcado')),
      h('span', {class:'pill ok'}, yes + (yes === 1 ? ' compareceu' : ' compareceram')),
      h('span', {class:'pill bad'}, no + ' falt' + (no === 1 ? 'ou' : 'aram')),
      pend ? h('a', {class:'pill pend', style:'cursor:pointer', title:'Marcar quem veio, em Pagamentos', onclick: () => goToAttendance(ymd(start))}, pend + ' sem presença marcada →') : null,
      decl ? h('span', {class:'pill bad', style:'outline:1px dashed #c0392b'}, decl + (decl === 1 ? ' avisou que não vai' : ' avisaram que não vão') + ' — substituir') : null].filter(Boolean));
  }
  // presença (veio/faltou) é marcada em Pagamentos, no bloco "Quem veio trabalhar"
  function goToAttendance(dateStr){
    payMonday = payDayFor(dateStr); renderPayments(); showTab('pagamentos');
    const box = $('attBox'); if (box && box.firstChild) box.scrollIntoView({block:'start', behavior:'smooth'});
  }
  // ícones ShieldCheck / ShieldX (lucide), desenhados inline
  const SHIELD = 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z';
  function shieldIcon(kind){
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({viewBox:'0 0 24 24', width:'14', height:'14', fill:'none', stroke:'currentColor', 'stroke-width':'2', 'stroke-linecap':'round', 'stroke-linejoin':'round', 'aria-hidden':'true'})) svg.setAttribute(k, v);
    const paths = kind === 'check' ? [SHIELD, 'm9 12 2 2 4-4'] : [SHIELD, 'm14.5 9.5-5 5', 'm9.5 9.5 5 5'];
    for (const d of paths){ const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); }
    return svg;
  }
  function attButtons(s){
    const mk = (cls, v, label, icon, tip) => h('button', {type:'button', class:'pbtn ' + cls + (s.presenca === v ? ' on' : ''), title: tip, 'aria-pressed': String(s.presenca === v),
      onclick: e => { e.stopPropagation(); setPresence(s.id, s.presenca === v ? null : v); }}, h('span', null, label), shieldIcon(icon));
    return h('div', {class:'patt' + (s.presenca ? ' decided' : '')},
      mk('y', 'compareceu', 'Veio', 'check', 'Marcar que veio'), mk('n', 'faltou', 'Faltou', 'x', 'Marcar falta'));
  }
  async function setPresence(id, v, quiet){
    if (!db) return toast('Sem conexão com os dados');
    const s = state.escalas[id]; if (!s) return;
    if (v === 'faltou' && s.pago) return toast('Esse turno já está marcado como pago — desmarque o pagamento antes');
    try {
      await db.collection('escalas').doc(id).update({ presenca: v, presencaEm: v ? new Date().toISOString() : null });
      if (!quiet) toast(v === 'compareceu' ? 'Presença confirmada' : v === 'faltou' ? 'Falta registrada no cadastro' : 'Presença desmarcada');
    } catch(err){ handleWriteError(err); }
  }

  function renderMonth(){
    $('periodTitle').textContent = viewMonth.toLocaleDateString('pt-BR', {month:'long', year:'numeric'});
    const cal = $('cal'); cal.textContent = '';
    ['seg','ter','qua','qui','sex','sáb','dom'].forEach(d => cal.append(h('div', {class:'dow'}, d)));
    let cur = mondayOf(viewMonth);
    const last = new Date(viewMonth.getFullYear(), viewMonth.getMonth()+1, 0);
    const end = addDays(mondayOf(last), 6);
    const byDate = byDateMap(), pays = payMap();
    while (cur <= end){
      const key = ymd(cur);
      const isOut = cur.getMonth() !== viewMonth.getMonth();
      const isToday = +cur === +today;
      const items = byDate[key] || [];
      const cell = h('div', {class:'day' + (isOut?' out':'') + (isToday?' today':''), title:'Marcar freela em '+fmtDM(cur)});
      cell.addEventListener('click', e => { if (selectMode) return; if (e.target === cell || e.target.closest('.num') && !e.target.closest('.paytag')) openDayModal(key); });
      cell.append(
        h('div', {class:'num'}, h('b', null, cur.getDate()), cur.getDay() === 1 ? payTag(new Date(cur), pays[key]) : null),
        ...items.map(s => h('button', {type:'button', class:'chip' + roleCls(s.funcao) + (s.pago?' paid':'') + (isMiss(s)?' miss':'') + (s.confirmacao === 'nao' && !isPast(s) ? ' declined' : ''), title: freelaName(s.freelaId)+' · '+(s.funcao||'')+' · '+timeRange(s),
          onclick: e => { e.stopPropagation(); if (selectMode) toggleSel(s.id); else openShiftOrReplace(s.id); }, style: selected.has(s.id) ? 'outline:2px solid var(--accent)' : ''},
          (selected.has(s.id) ? '✓ ' : '') + firstName(freelaName(s.freelaId)), ' ', h('span', {class:'t'}, timeRange(s))))
      );
      cal.append(cell);
      cur = addDays(cur, 1);
    }
    const ml = $('monthList'); ml.textContent = '';
    const monthKeys = Object.keys(byDate).filter(k => { const d = parse(k); return d.getMonth() === viewMonth.getMonth() && d.getFullYear() === viewMonth.getFullYear(); }).sort();
    if (!monthKeys.length){
      ml.append(h('div', {class:'empty'}, state.loadedE ? 'Nenhum freela marcado neste mês. Clique em um dia para marcar.' : ''));
      return;
    }
    ml.append(h('h3', null, 'Escala do mês'));
    monthKeys.forEach(k => {
      ml.append(h('div', {class:'ml-day'},
        h('div', {class:'ml-date'}, fmtShort(parse(k))),
        h('div', {class:'ml-items'}, byDate[k].map(s => h('div', {class:'ml-item', onclick: () => openShift(s.id)},
          h('span', null, freelaName(s.freelaId)), h('span', {class:'t'}, (s.funcao ? s.funcao + ' · ' : '') + timeRange(s) + (s.valor != null ? ' · '+money(s.valor) : '') + (s.pago ? ' · pago' : '')),
          presencePill(s)
        )))
      ));
    });
  }

  // ---------- shift modal ----------
  function presencePill(s){
    if (s.presenca === 'compareceu') return h('span', {class:'pill ok'}, 'compareceu');
    if (s.presenca === 'faltou') return h('span', {class:'pill bad'}, 'faltou');
    if (isPast(s)) return h('span', {class:'pill pend'}, 'a confirmar');
    return null;
  }
  function fillFreelaSelect(selected){
    const sel = $('sFreela'); sel.textContent = '';
    const list = Object.entries(state.freelas).filter(([id, f]) => isActive(f) || id === selected).sort((a,b) => a[1].nome.localeCompare(b[1].nome, 'pt-BR'));
    sel.append(h('option', {value:''}, list.length ? 'Escolha…' : '—'));
    list.forEach(([id, f]) => sel.append(h('option', {value:id}, f.nome + (isActive(f) ? '' : ' (inativo)'))));
    if (selected && !state.freelas[selected]) sel.append(h('option', {value:selected}, 'Freela removido'));
    sel.value = selected || '';
    $('noFreelaMsg').classList.toggle('hidden', list.length > 0);
  }
  function fillRoles(current){
    const sel = $('sRole'); sel.textContent = '';
    sel.append(h('option', {value:''}, 'Escolha…'));
    const opts = ROLES.slice();
    if (current && !opts.includes(current)) opts.push(current);
    opts.forEach(r => sel.append(h('option', {value:r}, r)));
    sel.value = current || '';
  }
  function fillTimes(sel, current){
    sel.textContent = '';
    const opts = TIMES.slice();
    if (current && !opts.includes(current)) { opts.push(current); opts.sort(); }
    opts.forEach(t => sel.append(h('option', {value:t}, t)));
    sel.value = current;
  }
  function updatePayHint(){
    const v = $('sDate').value;
    $('sPayHint').textContent = v ? ('Pagamento na segunda, ' + fmtDM(payDayFor(v)) + '.') : '';
    $('sConfField').classList.toggle('hidden', !v || parse(v) < today);
  }
  $('sDate').addEventListener('change', updatePayHint);
  // ao escolher a pessoa, sugere função e valor da última escala dela
  $('sFreela').addEventListener('change', () => {
    if (editingShift) return;
    const id = $('sFreela').value;
    const ff = state.freelas[id]; $('sPayMode').value = ff && ff.sempreCaixa ? 'caixa' : 'pix'; syncOther();
    if (ff && ROLES.includes(ff.funcaoPadrao)) $('sRole').value = ff.funcaoPadrao;
    const prev = shiftsList().filter(s => s.freelaId === id).sort((a,b) => b.data.localeCompare(a.data))[0];
    if (!prev) return;
    if (!$('sRole').value && ROLES.includes(prev.funcao)) $('sRole').value = prev.funcao;
    if ($('sValue').value === '' && prev.valor != null) $('sValue').value = prev.valor;
  });
  function syncOther(){
    const mode = $('sPayMode').value, cash = mode === 'caixa';
    $('sCashValWrap').classList.toggle('hidden', mode !== 'parcial');
    $('sOtherWrap').classList.toggle('hidden', cash); $('sOtherFields').classList.toggle('hidden', cash || !$('sOther').checked);
    if (mode === 'parcial'){
      const v = Number($('sValue').value) || 0, c = Number($('sCashVal').value) || 0;
      $('sCashRest').textContent = c > 0 && c < v ? 'Pix: ' + money(v - c) : c >= v && v ? 'é o valor todo — use "valor total"' : '';
    }
  }
  $('sOther').addEventListener('change', syncOther);
  $('sPayMode').addEventListener('change', () => { if ($('sPayMode').value === 'parcial' && !$('sCashVal').value) $('sCashVal').focus(); syncOther(); });
  $('sCashVal').addEventListener('input', syncOther);
  $('sValue').addEventListener('input', syncOther);
  function openShift(id, dateStr){
    editingShift = id;
    const s = id ? state.escalas[id] : null;
    $('shiftModalTitle').textContent = s ? 'Editar escala' : 'Marcar freela';
    fillFreelaSelect(s ? s.freelaId : '');
    fillRoles(s ? (s.funcao || '') : '');
    $('sDate').value = s ? s.data : dateStr;
    fillTimes($('sStart'), s ? s.inicio : DEFAULT_IN);
    fillTimes($('sEnd'), s ? s.fim : DEFAULT_OUT);
    $('sValue').value = s ? (s.valor != null ? s.valor : '') : DEFAULT_VALUE;
    const o = s && s.pagTerceiro;
    $('sPayMode').value = s ? (s.caixa ? 'caixa' : (Number(s.caixaValor) > 0 ? 'parcial' : 'pix')) : 'pix';
    $('sCashVal').value = s && Number(s.caixaValor) > 0 ? s.caixaValor : '';
    $('sOther').checked = !!o;
    $('sHolder').value = o ? (o.titular || '') : '';
    $('sHolderCpf').value = o && o.cpf ? cpfFmt(o.cpf) : '';
    $('sKeyType').value = o ? (o.tipoChave || 'CPF') : 'CPF';
    $('sKey').value = o ? (o.chave || '') : '';
    applyKeyMask($('sKeyType'), $('sKey'));
    syncOther();
    modalConf = s && s.confirmacao ? s.confirmacao : ''; paintConf();
    $('sDelete').classList.toggle('hidden', !s);
    $('sAgain').classList.toggle('hidden', !!s);
    updatePayHint();
    openModal('shiftModal');
  }
  // ---------- limite semanal de gasto com freelas ----------
  // O admin define o limite (seg a dom) e os motivos em Empresa. Quem marcar acima do limite
  // escolhe um motivo; ele fica gravado no turno (campo excesso) e os gestores recebem um push.
  const DEFAULT_REASONS = ['Evento ou reserva grande', 'Feriado ou data especial', 'Cobrir falta ou atestado', 'Funcionário de férias ou folga', 'Movimento acima do esperado', 'Outro'];
  // Motivos que o admin pode ligar/desligar em Empresa (os padrões vêm marcados).
  const REASON_CATALOG = ['Evento ou reserva grande', 'Feriado ou data especial', 'Cobrir falta ou atestado', 'Funcionário de férias ou folga',
    'Movimento acima do esperado', 'Data comemorativa (Dia das Mães, Natal…)', 'Treinamento de freela novo', 'Delivery acima do esperado',
    'Limpeza pesada ou inventário', 'Manutenção ou reforma', 'Outro'];
  // Máscara de dinheiro: os dígitos entram como centavos (180000 → 1.800,00).
  const fmtMoneyInput = n => Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function maskMoneyInput(el){ const d = el.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 10); el.value = d ? fmtMoneyInput(Number(d) / 100) : ''; }
  const moneyInputValue = el => { const d = el.value.replace(/\D/g, ''); return d ? Number(d) / 100 : null; };
  const companySettings = () => (companies.find(c => c.id === companyId) || {}).settings || {};
  function weeklyLimit(){ const v = Number(companySettings().weeklyLimit); return v > 0 ? v : null; }
  function limitReasons(){ const r = companySettings().overLimitReasons; return Array.isArray(r) && r.length ? r : DEFAULT_REASONS; }
  const isOtherReason = r => /^outr[oa]s?\b/i.test(String(r || '').trim());
  const shiftCost = s => isMiss(s) ? 0 : (Number(s.valor) || 0);
  function weekSpend(wk){ return shiftsList().filter(s => mondayKeyOf(s.data) === wk).reduce((a, s) => a + shiftCost(s), 0); }
  // Semanas que passam do limite com estas mudanças (turnos novos sem id, editados com id) e que ficam mais caras do que antes.
  function weeksOverLimit(changed){
    const limit = weeklyLimit(); if (!limit) return [];
    const ids = new Set(changed.filter(x => x.id).map(x => x.id));
    const weeks = [...new Set(changed.map(x => mondayKeyOf(x.data)))];
    return weeks.map(wk => {
      const base = shiftsList().filter(s => mondayKeyOf(s.data) === wk);
      const before = base.reduce((a, s) => a + shiftCost(s), 0);
      const after = base.filter(s => !ids.has(s.id)).reduce((a, s) => a + shiftCost(s), 0)
        + changed.filter(x => mondayKeyOf(x.data) === wk).reduce((a, x) => a + shiftCost(x), 0);
      return { wk, before, after, limit };
    }).filter(w => w.after > w.limit && w.after > w.before);
  }
  const weekLabel = wk => { const m = parse(wk); return fmtDM(m) + ' a ' + fmtDM(addDays(m, 6)); };
  let excessResolve = null;
  // Pede o motivo. Resolve com o objeto excesso (para gravar no turno) ou null se cancelar.
  function askExcess(weeks){
    const w = weeks.reduce((a, b) => (b.after - b.limit > a.after - a.limit ? b : a));
    $('excessInfo').textContent = '';
    $('excessInfo').append(
      h('div', {class:'lrow'}, h('span', null, 'Semana de ' + weekLabel(w.wk)), h('b', null, money(w.after) + ' de ' + money(w.limit))),
      h('div', {class:'limit-bar'}, h('i', {style:'width:100%'})),
      h('div', {class:'lwhy'}, 'Passa ' + money(w.after - w.limit) + ' do limite' + (weeks.length > 1 ? ' (e também em outra' + (weeks.length > 2 ? 's ' + (weeks.length - 1) + ' semanas' : ' semana') + ')' : '') + '.'));
    const list = $('excessReasons'); list.textContent = '';
    limitReasons().forEach((r, i) => list.append(h('label', null, h('input', {type:'radio', name:'excessReason', value: r, onchange: syncExcessNote}), r)));
    $('excessNote').value = ''; syncExcessNote();
    openModal('excessModal');
    return new Promise(resolve => { excessResolve = data => resolve(data ? Object.assign(data, { semana: w.wk, total: w.after, limite: w.limit }) : null); });
  }
  function syncExcessNote(){
    const r = (document.querySelector('input[name="excessReason"]:checked') || {}).value;
    $('excessNoteField').classList.toggle('hidden', !isOtherReason(r));
  }
  function finishExcess(data){ const f = excessResolve; excessResolve = null; if (f) f(data); }
  $('excessForm').addEventListener('submit', e => {
    e.preventDefault();
    const motivo = (document.querySelector('input[name="excessReason"]:checked') || {}).value;
    if (!motivo) return toast('Escolha o motivo');
    const obs = $('excessNote').value.trim();
    if (isOtherReason(motivo) && obs.length < 3) return toast('Explique o motivo');
    closeModal('excessModal');
    finishExcess({ motivo, obs: isOtherReason(motivo) ? obs : '', por: senderName, porId: activeUserId, em: new Date().toISOString() });
  });
  // Fechar a janela sem confirmar = cancelar o salvamento.
  new MutationObserver(() => { if (!$('excessModal').classList.contains('open') && excessResolve) finishExcess(null); })
    .observe($('excessModal'), { attributes: true, attributeFilter: ['class'] });
  // Avisa os gestores (push). O servidor confere o limite com os dados do banco.
  async function alertOverLimit(escalaIds){
    try {
      await fetch('/api/limit-alert', { method:'POST', headers:{'Content-Type':'application/json', 'Authorization':'Bearer ' + await currentAccessToken()},
        body: JSON.stringify({ companyId, escalaIds }) });
    } catch(e){}
  }
  function limitBox(wk){
    const limit = weeklyLimit(); if (!limit) return null;
    const spent = weekSpend(wk), pct = spent / limit;
    const reasons = [...new Set(shiftsList().filter(s => mondayKeyOf(s.data) === wk && s.excesso && s.excesso.motivo)
      .map(s => s.excesso.motivo + (s.excesso.obs ? ' (' + s.excesso.obs + ')' : '') + ' · ' + firstName(s.excesso.por || '')))];
    return h('div', {class:'limit-box' + (spent > limit ? ' over' : pct >= 0.85 ? ' near' : '')},
      h('div', {class:'lrow'}, h('span', null, 'Gasto da semana'), h('b', null, money(spent) + ' de ' + money(limit))),
      h('div', {class:'limit-bar'}, h('i', {style:'width:' + Math.min(100, Math.round(pct * 100)) + '%'})),
      spent > limit ? h('div', {class:'lwhy'}, '⚠️ ' + money(spent - limit) + ' acima do limite' + (reasons.length ? ' — ' + reasons.join('; ') : ''))
        : h('div', {class:'lwhy'}, 'Restam ' + money(limit - spent)));
  }

  $('shiftForm').addEventListener('click', e => { const b = e.target.closest('button[data-act]'); if (b) submitAct = b.dataset.act; });
  $('shiftForm').addEventListener('submit', async e => {
    e.preventDefault();
    const act = (e.submitter && e.submitter.dataset.act) || submitAct; submitAct = 'close';
    if (!db) return toast('Sem conexão com os dados');
    const freelaId = $('sFreela').value;
    if (!freelaId) return toast('Escolha a pessoa');
    const funcao = $('sRole').value;
    if (!funcao) return toast('Escolha a função: Cozinha ou Salão');
    const valor = $('sValue').value === '' ? null : Number($('sValue').value);
    const prev = editingShift ? (state.escalas[editingShift] || {}) : {};
    const data = $('sDate').value;
    const presenca = parse(data) > today ? null : (prev.presenca || null);
    let pagTerceiro = null;
    const mode = $('sPayMode').value;
    let caixa = mode === 'caixa', caixaValor = null;
    if (mode === 'parcial'){
      caixaValor = Number($('sCashVal').value) || 0;
      if (caixaValor <= 0) return toast('Informe quanto foi pago no caixa');
      if (valor == null) return toast('Informe o valor do freela');
      if (caixaValor >= valor){ caixa = true; caixaValor = null; }
    }
    if (!caixa && $('sOther').checked){
      pagTerceiro = { titular: $('sHolder').value.trim(), cpf: onlyDigits($('sHolderCpf').value), tipoChave: $('sKeyType').value, chave: normKey($('sKeyType').value, $('sKey').value) };
      if (!pagTerceiro.titular) return toast('Informe o nome atrelado à chave');
      if (pagTerceiro.cpf.length !== 11) return toast('CPF de quem recebe precisa ter 11 números');
      const ke = keyError(pagTerceiro.tipoChave, pagTerceiro.chave); if (ke) return toast(ke);
    }
    const body = { freelaId, data, inicio: $('sStart').value, fim: $('sEnd').value, valor, funcao, presenca, pagTerceiro, caixa, caixaValor,
      pago: caixa ? true : (prev.caixa ? false : !!prev.pago), atualizado: new Date().toISOString() };
    if (caixa) body.pagoEm = prev.caixa && prev.pagoEm ? prev.pagoEm : new Date().toISOString();
    else if (!prev.caixa && prev.pagoEm) body.pagoEm = prev.pagoEm;
    if (presenca && prev.presencaEm) body.presencaEm = prev.presencaEm;
    const confNew = parse(data) < today ? (prev.confirmacao || null) : (modalConf || null);
    if (confNew !== (prev.confirmacao || null)){ body.confirmacao = confNew; body.confirmacaoEm = new Date().toISOString(); body.confirmacaoManual = true; }
    else { if (prev.confirmacao !== undefined) body.confirmacao = prev.confirmacao; if (prev.confirmacaoEm) body.confirmacaoEm = prev.confirmacaoEm; if (prev.confirmacaoManual) body.confirmacaoManual = true; }
    if (prev.trocadoEm) body.trocadoEm = prev.trocadoEm;
    const over = weeksOverLimit([{ id: editingShift, data, valor, presenca }]);
    let newExcess = false;
    if (over.length){
      const excesso = await askExcess(over); if (!excesso) return;
      body.excesso = excesso; newExcess = true;
    } else if (prev.excesso && mondayKeyOf(prev.data) === mondayKeyOf(data)) body.excesso = prev.excesso;
    try {
      let savedId = editingShift;
      if (editingShift) await db.collection('escalas').doc(editingShift).set(body);
      else savedId = (await db.collection('escalas').add(body)).id;
      if (newExcess) alertOverLimit([savedId]);
      toast(newExcess ? 'Escala salva · gestores avisados do excesso' : 'Escala salva');
      if (act === 'again'){
        openShift(null, data);
        $('sFreela').focus();
      } else closeModal('shiftModal');
    } catch(err){ handleWriteError(err); }
  });
  let delArmS = false;
  $('sDelete').addEventListener('click', async () => {
    if (!delArmS){ delArmS = true; $('sDelete').textContent = 'Confirmar exclusão'; setTimeout(()=>{ delArmS=false; $('sDelete').textContent='Excluir'; }, 3000); return; }
    delArmS = false; $('sDelete').textContent = 'Excluir';
    try { await db.collection('escalas').doc(editingShift).delete(); closeModal('shiftModal'); toast('Escala excluída'); }
    catch(err){ handleWriteError(err); }
  });
  $('goCadastro').addEventListener('click', () => { closeModal('shiftModal'); showTab('freelas'); openFreela(null); });

  // ---------- freelas ----------
  let detailId = null;
  function statsFor(id){
    const list = shiftsList().filter(s => s.freelaId === id);
    const st = { total: list.length, veio: 0, faltou: 0, aConfirmar: 0, futuros: 0, pago: 0, aPagar: 0, list };
    list.forEach(s => {
      if (s.presenca === 'compareceu') st.veio++;
      else if (s.presenca === 'faltou') st.faltou++;
      else if (isPast(s)) st.aConfirmar++; else st.futuros++;
      if (!isMiss(s) && s.valor != null){ if (s.pago) st.pago += s.valor; else st.aPagar += s.valor; }
    });
    return st;
  }
  function renderFreelas(){
    $('freelaIndex').classList.toggle('hidden', !!detailId);
    $('freelaDetail').classList.toggle('hidden', !detailId);
    if (detailId){
      if (!state.freelas[detailId] && state.loadedF){ detailId = null; return renderFreelas(); }
      return renderFreelaDetail(detailId);
    }
    const q = $('search').value.trim().toLowerCase();
    const qd = onlyDigits(q);
    const list = $('freelaList'); list.textContent = '';
    const entries = Object.entries(state.freelas).filter(([,f]) => (activeFilter === 'todos' || (activeFilter === 'ativos') === isActive(f)) && (!q || f.nome.toLowerCase().includes(q) || (qd && onlyDigits(f.cpf).includes(qd)))).sort((a,b) => a[1].nome.localeCompare(b[1].nome, 'pt-BR'));
    if (!entries.length){
      list.append(h('div', {class:'empty'}, !state.loadedF ? '' : q ? 'Ninguém encontrado.' : activeFilter === 'inativos' ? 'Nenhum freela inativo.' : Object.keys(state.freelas).length ? 'Nenhum freela nesta lista.' : 'Nenhum freela cadastrado. Clique em “+ Novo freela”.'));
      return;
    }
    entries.forEach(([id, f]) => {
      const st = statsFor(id);
      list.append(h('div', {class:'card', style: isActive(f) ? '' : 'opacity:.7'},
        h('div', {class:'row'}, h('div', {class:'name link', onclick: () => openDetail(id)}, f.nome), f.funcaoPadrao ? h('span', {class:'pill', style:'background:' + (f.funcaoPadrao === 'Salão' ? 'var(--sal-bg);color:var(--sal)' : 'var(--coz-bg);color:var(--coz)')}, f.funcaoPadrao) : null, isActive(f) ? null : h('span', {class:'pill', style:'background:var(--chip);color:var(--muted)'}, 'inativo'), st.faltou ? h('span', {class:'pill bad'}, st.faltou + ' falta' + (st.faltou===1?'':'s')) : null),
        h('dl', {class:'kv'},
          h('dt', null, 'CPF'), h('dd', null, f.cpf ? cpfFmt(f.cpf) : h('span', {class:'pill pend'}, 'CPF pendente')),
          h('dt', null, 'Pix (' + (f.tipoChave||'—') + ')'),
          h('dd', null, h('span', {class:'pix'}, h('code', null, f.chave ? normKey(f.tipoChave, f.chave) : '—'), f.chave ? h('button', {type:'button', class:'btn sm', onclick: () => copy(normKey(f.tipoChave, f.chave))}, 'Copiar') : null)),
          h('dt', null, 'Telefone'), h('dd', null, f.telefone ? phoneFmt(f.telefone) : h('span', {class:'pill pend'}, 'Telefone pendente')),
          f.recebeTerceiro ? [h('dt', null, 'Recebe no nome de'), h('dd', null, f.titular || '—')] : null),
        h('div', {class:'row', style:'margin-top:10px'},
          h('span', {class:'sub'}, st.total + ' escala' + (st.total===1?'':'s')), h('div', {class:'spacer'}),
          h('button', {type:'button', class:'btn sm', onclick: () => openDetail(id)}, 'Ver ficha'),
          h('button', {type:'button', class:'btn sm', onclick: () => openFreela(id)}, 'Editar'))
      ));
    });
  }
  function openDetail(id){ detailId = id; renderFreelas(); window.scrollTo(0, 0); }
  function renderFreelaDetail(id){
    const box = $('freelaDetail'); box.textContent = '';
    const f = state.freelas[id]; if (!f) return;
    const st = statsFor(id);
    const recN = Object.values(state.recusas).filter(r => r.freelaId === id).length;
    const hist = st.list.slice().sort((a,b) => b.data.localeCompare(a.data) || (b.inicio||'').localeCompare(a.inicio||''));
    appendAll(box,
      h('div', {class:'row'}, h('button', {type:'button', class:'back', onclick: () => { detailId = null; renderFreelas(); }}, '‹ Todos os freelas'),
        h('div', {class:'spacer'}),
        h('button', {type:'button', class:'btn sm', onclick: () => openFreela(id)}, 'Editar cadastro'),
        isActive(f) ? h('button', {type:'button', class:'btn sm primary', onclick: () => { openShift(null, ymd(today)); fillFreelaSelect(id); $('sFreela').dispatchEvent(new Event('change')); }}, '+ Marcar com essa pessoa') : null),
      h('h2', {style:'margin:14px 0 4px;font-size:22px'}, f.nome, ' ', isActive(f) ? h('span', {class:'pill ok', style:'vertical-align:middle'}, 'ativo') : h('span', {class:'pill', style:'vertical-align:middle;background:var(--chip);color:var(--muted)'}, 'inativo')),
      h('dl', {class:'kv', style:'font-size:14px'},
        h('dt', null, 'CPF'), h('dd', null, f.cpf ? cpfFmt(f.cpf) : h('span', {class:'pill pend'}, 'CPF pendente')),
        h('dt', null, 'Pix (' + (f.tipoChave||'—') + ')'),
        h('dd', null, h('span', {class:'pix'}, h('code', null, f.chave ? normKey(f.tipoChave, f.chave) : '—'), f.chave ? h('button', {type:'button', class:'btn sm', onclick: () => copy(normKey(f.tipoChave, f.chave))}, 'Copiar') : null)),
        h('dt', null, 'Telefone'), h('dd', null, f.telefone ? phoneFmt(f.telefone) : h('span', {class:'pill pend'}, 'Telefone pendente')),
        h('dt', null, 'Nome atrelado à chave'), h('dd', null, titularOf(f) + (f.recebeTerceiro ? ' (outra pessoa' + (f.titularCpf ? ', CPF ' + cpfFmt(f.titularCpf) : '') + ')' : ''))),
      h('div', {class:'stats'},
        h('div', {class:'stat'}, h('div', {class:'l'}, 'Vezes marcado'), h('div', {class:'v'}, st.total)),
        h('div', {class:'stat'}, h('div', {class:'l'}, 'Compareceu'), h('div', {class:'v', style:'color:var(--ok)'}, st.veio)),
        h('div', {class:'stat'}, h('div', {class:'l'}, 'Faltas'), h('div', {class:'v', style: st.faltou ? 'color:#c0392b' : ''}, st.faltou)),
        h('div', {class:'stat'}, h('div', {class:'l'}, 'Avisou que não ia'), h('div', {class:'v', style: recN ? 'color:#c0392b' : ''}, recN)),
        h('div', {class:'stat'}, h('div', {class:'l'}, 'Total pago'), h('div', {class:'v'}, money(st.pago)))),
      recN ? h('div', {class:'sub', style:'margin-top:-6px'}, 'Recusas: ' + Object.values(state.recusas).filter(r => r.freelaId === id).sort((a,b) => b.data.localeCompare(a.data)).map(r => DIA[parse(r.data).getDay()].slice(0,3).toLowerCase() + ' ' + fmtDM(parse(r.data)) + ' (' + (r.funcao || '—') + ')').join(' · ')) : null,
      st.aConfirmar ? h('div', {class:'alert'}, st.aConfirmar + ' turno' + (st.aConfirmar>1?'s':'') + ' ainda sem confirmação de presença.') : null,
      h('h3', {style:'margin:18px 0 0;font-size:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em'}, 'Histórico'),
      hist.length ? h('div', {style:'overflow-x:auto'}, h('table', {class:'hist'},
        h('thead', null, h('tr', null, ['Dia','Função','Horário','Valor','Confirmação','Presença','Pagamento'].map(c => h('th', null, c)))),
        h('tbody', null, hist.map(s => h('tr', {class:'click', onclick: () => openShift(s.id)},
          h('td', null, fmtShort(parse(s.data)) + '/' + parse(s.data).getFullYear()),
          h('td', null, s.funcao || '—'),
          h('td', null, timeRange(s)),
          h('td', null, s.valor != null ? money(s.valor) : '—'),
          h('td', null, confirmPill(s) || h('span', {class:'sub'}, '—')),
          h('td', null, presencePill(s) || h('span', {class:'sub'}, 'agendado')),
          h('td', null, isMiss(s) ? h('span', {class:'sub'}, 'não se aplica') : s.caixa ? h('span', {class:'pill ok'}, '💵 caixa') : (cashPart(s) > 0 && !s.pago) ? h('span', {class:'sub'}, money(cashPart(s)) + ' caixa + Pix seg ' + fmtDM(payDayFor(s.data))) : (cashPart(s) > 0 && s.pago) ? h('span', {class:'pill ok'}, 'pago (' + money(cashPart(s)) + ' caixa)') : s.pago ? h('span', {class:'pill ok'}, 'pago') : h('span', {class:'sub'}, 'seg ' + fmtDM(payDayFor(s.data))))
        ))))) : h('div', {class:'empty'}, 'Ainda não foi marcado nenhuma vez.')
    );
  }
  $('search').addEventListener('input', renderFreelas);
  let activeFilter = 'ativos';
  $('activeFilter').addEventListener('click', e => { const b = e.target.closest('button[data-f]'); if (!b) return; activeFilter = b.dataset.f;
    document.querySelectorAll('#activeFilter button').forEach(x => x.classList.toggle('on', x === b)); renderFreelas(); });
  $('addFreelaBtn').onclick = () => openFreela(null);

  function syncHolder(){ const on = $('fOther').checked; $('fHolderField').classList.toggle('hidden', !on); $('fHolderCpfField').classList.toggle('hidden', !on); $('fHolder').required = on; }
  $('fOther').addEventListener('change', syncHolder);
  function syncCashReq(){ const c = $('fCash').checked; $('fCpf').required = !c; $('fKey').required = !c; }
  $('fCash').addEventListener('change', syncCashReq);
  function maskCpf(el){ el.addEventListener('input', () => { const d = onlyDigits(el.value).slice(0,11);
    let out = d; if (d.length > 9) out = d.replace(/(\d{3})(\d{3})(\d{3})(\d{1,2})/, '$1.$2.$3-$4'); else if (d.length > 6) out = d.replace(/(\d{3})(\d{3})(\d{1,3})/, '$1.$2.$3'); else if (d.length > 3) out = d.replace(/(\d{3})(\d{1,3})/, '$1.$2');
    el.value = out; }); }
  maskCpf($('fCpf')); maskCpf($('fHolderCpf')); maskCpf($('sHolderCpf'));
  $('fPhone').addEventListener('input', () => maskPhoneInput($('fPhone')));
  // chave Pix puxa do telefone/CPF já preenchidos
  let keyAuto = '';
  function autoKey(force){
    const t = $('fKeyType').value; if (t !== 'Telefone' && t !== 'CPF') return;
    const src = t === 'Telefone' ? phoneFmt($('fPhone').value) : cpfFmt($('fCpf').value);
    const cur = $('fKey').value;
    if (force || !cur || cur === keyAuto){ $('fKey').value = src; keyAuto = src; }
  }
  $('fKeyType').addEventListener('change', () => autoKey(true));
  $('fPhone').addEventListener('input', () => autoKey(false));
  $('fCpf').addEventListener('input', () => autoKey(false));
  [['fKeyType','fKey'],['sKeyType','sKey']].forEach(([t, k]) => {
    $(k).addEventListener('input', () => { if ($(t).value === 'Telefone') maskPhoneInput($(k)); });
    $(t).addEventListener('change', () => applyKeyMask($(t), $(k)));
  });
  function openFreela(id){
    editingFreela = id;
    const f = id ? state.freelas[id] : null;
    $('freelaModalTitle').textContent = f ? 'Editar freela' : 'Novo freela';
    $('fName').value = f ? f.nome : '';
    $('fNick').value = f ? (f.apelido || '') : '';
    $('fRole').value = f && ROLES.includes(f.funcaoPadrao) ? f.funcaoPadrao : '';
    $('fCpf').value = f && f.cpf ? cpfFmt(f.cpf) : '';
    $('fKeyType').value = f ? (f.tipoChave || 'CPF') : 'CPF';
    $('fKey').value = f ? normKey(f.tipoChave, f.chave) : '';
    $('fPhone').value = f && f.telefone ? phoneFmt(f.telefone) : '';
    applyKeyMask($('fKeyType'), $('fKey')); keyAuto = '';
    $('fOther').checked = !!(f && (f.recebeTerceiro || (f.titular && f.titular !== f.nome)));
    $('fHolder').value = f ? (f.titular || '') : '';
    $('fHolderCpf').value = f && f.titularCpf ? cpfFmt(f.titularCpf) : '';
    syncHolder();
    $('fActive').checked = f ? isActive(f) : true;
    $('fCash').checked = !!(f && f.sempreCaixa); syncCashReq();
    $('fDelete').classList.toggle('hidden', !f);
    openModal('freelaModal');
    setTimeout(() => { if (!$('freelaModal').contains(document.activeElement)) $('fName').focus(); }, 50);
  }
  $('freelaForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!db) return toast('Sem conexão com os dados');
    const cpf = onlyDigits($('fCpf').value);
    const other = $('fOther').checked;
    const body = { nome: $('fName').value.trim(), apelido: $('fNick').value.trim(), funcaoPadrao: $('fRole').value, cpf, telefone: onlyDigits($('fPhone').value), tipoChave: $('fKeyType').value, chave: normKey($('fKeyType').value, $('fKey').value),
      recebeTerceiro: other, titular: other ? $('fHolder').value.trim() : '', titularCpf: other ? onlyDigits($('fHolderCpf').value) : '', ativo: $('fActive').checked, sempreCaixa: $('fCash').checked, atualizado: new Date().toISOString() };
    if (!body.nome) return toast('Informe o nome');
    if (cpf.length !== 11 && !(body.sempreCaixa && !cpf)) return toast('CPF precisa ter 11 números');
    if (!(body.telefone.length === 10 || body.telefone.length === 11)) return toast('Telefone precisa ter DDD + número (10 ou 11 números)');
    if (other && !body.titular) return toast('Informe o nome atrelado à chave');
    if (other && body.titularCpf.length !== 11) return toast('CPF de quem recebe precisa ter 11 números');
    const ke = (body.sempreCaixa && !body.chave) ? '' : keyError(body.tipoChave, body.chave); if (ke) return toast(ke);
    const dup = cpf && Object.entries(state.freelas).find(([fid, x]) => fid !== editingFreela && onlyDigits(x.cpf) === cpf);
    if (dup) return toast('Já existe um freela com esse CPF: ' + dup[1].nome);
    try {
      if (editingFreela) await db.collection('freelas').doc(editingFreela).set(body);
      else await db.collection('freelas').add(body);
      closeModal('freelaModal'); toast('Freela salvo');
    } catch(err){ handleWriteError(err); }
  });
  let delArmF = false;
  $('fDelete').addEventListener('click', async () => {
    const n = shiftsList().filter(s => s.freelaId === editingFreela).length;
    if (!delArmF){ delArmF = true; $('fDelete').textContent = n ? ('Excluir mesmo? (' + n + ' escalas)') : 'Confirmar exclusão'; setTimeout(()=>{ delArmF=false; $('fDelete').textContent='Excluir'; }, 3500); return; }
    delArmF = false; $('fDelete').textContent = 'Excluir';
    try { await db.collection('freelas').doc(editingFreela).delete(); closeModal('freelaModal'); if (detailId === editingFreela) detailId = null; toast('Freela excluído'); renderFreelas(); }
    catch(err){ handleWriteError(err); }
  });

  // ---------- payments ----------
  function groupForMonday(monday){
    const startD = addDays(monday, -7), endD = addDays(monday, -1);
    const s0 = ymd(startD), s1 = ymd(endD);
    const all = shiftsList().filter(s => s.data >= s0 && s.data <= s1);
    const shifts = all.filter(s => !isMiss(s));
    const misses = all.filter(isMiss);
    const groups = {};
    shifts.forEach(s => {
      const g = groups[s.freelaId] = groups[s.freelaId] || { freelaId: s.freelaId, shifts: [] };
      g.shifts.push(s);
    });
    return { startD, endD, shifts, misses, groups: Object.values(groups).sort((a,b) => freelaName(a.freelaId).localeCompare(freelaName(b.freelaId), 'pt-BR')) };
  }
  function renderPayments(){
    const m = payMonday;
    const isDefault = +m === +defaultPayMonday();
    $('payTitle').textContent = 'Segunda, ' + m.toLocaleDateString('pt-BR', {day:'2-digit', month:'long'}) + (+m === +today ? ' (hoje)' : '');
    const { startD, endD, shifts, misses, groups } = groupForMonday(m);
    $('payRange').textContent = 'Dias trabalhados de ' + fmtShort(startD) + ' a ' + fmtShort(endD);
    $('thisWeekBtn').classList.toggle('hidden', isDefault);

    // atrasados
    const late = {};
    shiftsList().forEach(s => { if (s.pago || isMiss(s)) return; const p = payDayFor(s.data); if (p < today && +p !== +m){ const k = ymd(p); (late[k] = late[k] || new Set()).add(s.freelaId); } });
    const la = $('lateAlert'); la.textContent = '';
    const lateKeys = Object.keys(late).sort();
    if (lateKeys.length){
      const total = lateKeys.reduce((n,k) => n + late[k].size, 0);
      la.append(h('div', {class:'alert'}, '⚠ ' + total + ' pagamento' + (total>1?'s':'') + ' de semanas anteriores ainda sem marcar como pago: ',
        lateKeys.map((k,i) => [i ? ', ' : '', h('a', {onclick: () => { payMonday = parse(k); renderPayments(); }}, 'seg ' + fmtDM(parse(k)) + ' (' + late[k].size + ')')])));
    }

    const badgeCount = groupForMonday(defaultPayMonday()).groups.filter(g => g.shifts.some(s => !s.pago)).length;
    const badge = $('payBadge'); badge.textContent = badgeCount; badge.classList.toggle('hidden', !badgeCount);

    const pend = groups.filter(g => g.shifts.some(s => !s.pago)).length;
    let total = 0, totalPend = 0;
    shifts.forEach(s => { if (s.valor != null){ total += s.valor; if (!s.pago) totalPend += transferPart(s); } });
    const st = $('payStats'); st.textContent = '';
    st.append(
      h('div', {class:'stat'}, h('div', {class:'l'}, 'Pessoas a pagar'), h('div', {class:'v'}, pend + (groups.length ? ' de ' + groups.length : ''))),
      h('div', {class:'stat'}, h('div', {class:'l'}, 'Total da semana'), h('div', {class:'v'}, money(total))),
      h('div', {class:'stat'}, h('div', {class:'l'}, 'Falta pagar'), h('div', {class:'v'}, money(totalPend)))
    );

    const list = $('payList'); list.textContent = '';
    if (!shifts.length && !misses.length){
      list.append(h('div', {class:'empty'}, state.loadedE ? 'Nenhum freela trabalhou nesse período.' : ''));
    }
    if (misses.length){
      list.append(h('div', {class:'card', style:'opacity:.8'},
        h('div', {class:'name'}, 'Faltas nesta semana (não entram no pagamento)'),
        h('div', {class:'shifts'}, misses.sort((a,b) => a.data.localeCompare(b.data)).map(s => freelaName(s.freelaId) + ' – ' + fmtShort(parse(s.data)) + ' (' + (s.funcao||'') + ')').join('  ·  '))));
    }
    renderAttendance(shifts.concat(misses));
    renderEmail(m, startD, endD, shifts);
  }
  // conferência de presença para o pagamento: veio / faltou por turno da semana
  let attOpen = false;
  function renderAttendance(all){
    const box = $('attBox'); box.textContent = '';
    const list = all.filter(isPast).sort((a,b) => a.data.localeCompare(b.data) || (a.inicio||'').localeCompare(b.inicio||'') || freelaName(a.freelaId).localeCompare(freelaName(b.freelaId), 'pt-BR'));
    if (!list.length) return;
    const pend = list.filter(s => !s.presenca);
    const veio = list.filter(s => s.presenca === 'compareceu').length, falt = list.length - veio - pend.length;
    const done = !pend.length;
    const open = !done || attOpen;
    const byDay = {}; list.forEach(s => (byDay[s.data] = byDay[s.data] || []).push(s));
    const bulk = pend.length ? h('button', {type:'button', class:'btn sm', title:'Marca como "veio" todos que ainda estão sem presença',
      onclick: async e => { e.target.disabled = true; for (const s of pend) await setPresence(s.id, 'compareceu', true); toast(pend.length + (pend.length === 1 ? ' presença marcada' : ' presenças marcadas')); }},
      'Todos os pendentes vieram') : null;
    box.append(h('div', {class:'email att' + (done ? ' done' : '')},
      h('div', {class:'email-head'},
        h('h3', null, done ? '✓ Presença conferida' : 'Quem veio trabalhar?'),
        h('span', {class:'sub'}, veio + (veio === 1 ? ' veio' : ' vieram') + (falt ? ' · ' + falt + (falt === 1 ? ' faltou' : ' faltaram') : '') + (pend.length ? ' · ' + pend.length + ' sem marcar' : '')),
        h('span', {style:'flex:1'}), bulk,
        done ? h('button', {type:'button', class:'btn sm', onclick: () => { attOpen = !attOpen; renderPayments(); }}, attOpen ? 'Fechar' : 'Ver / corrigir') : null),
      open ? h('div', {class:'att-body'},
        done ? null : h('p', {class:'sub', style:'margin:0 0 8px'}, 'Marque quem veio e quem faltou. Só entra no pagamento quem veio; a falta fica registrada no cadastro do freela.'),
        Object.keys(byDay).sort().map(k => h('div', {class:'att-day'},
          h('div', {class:'att-date'}, DIA[parse(k).getDay()] + ' ' + fmtDM(parse(k))),
          byDay[k].map(s => h('div', {class:'att-row' + roleCls(s.funcao)},
            h('div', {class:'att-who'}, h('b', null, freelaName(s.freelaId)), h('span', {class:'sub'}, (s.funcao || 'sem função') + ' · ' + timeRange(s))),
            confirmPill(s, true) || h('span', {class:'pill pend'}, 'sem resposta'),
            attButtons(s)))))) : null));
  }
  async function setWeekPaid(shifts, paid, btn){
    if (!db) return toast('Sem conexão com os dados');
    btn.disabled = true;
    try {
      for (const s of shifts){
        if (s.caixa || !!s.pago === paid) continue;
        await db.collection('escalas').doc(s.id).update({ pago: paid, pagoEm: paid ? new Date().toISOString() : null });
      }
      toast(paid ? 'Semana marcada como paga' : 'Pagamento desmarcado');
    } catch(err){ handleWriteError(err); }
    btn.disabled = false;
  }
  $('prevWeek').onclick = () => { payMonday = addDays(payMonday, -7); renderPayments(); };
  $('nextWeek').onclick = () => { payMonday = addDays(payMonday, 7); renderPayments(); };
  $('thisWeekBtn').onclick = () => { payMonday = defaultPayMonday(); renderPayments(); };

  // ---------- e-mail ----------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  // dados de pagamento de um turno: do próprio turno (outra pessoa só neste dia), do cadastro (outra pessoa) ou do freela
  function payDest(s){
    const f = state.freelas[s.freelaId] || {};
    const o = s.pagTerceiro;
    if (o) return { nome: o.titular || '', cpf: onlyDigits(o.cpf), tipo: o.tipoChave || '', chave: normKey(o.tipoChave, o.chave), terceiro: 'turno' };
    if (f.recebeTerceiro) return { nome: f.titular || '', cpf: onlyDigits(f.titularCpf), tipo: f.tipoChave || '', chave: normKey(f.tipoChave, f.chave), terceiro: 'cadastro' };
    return { nome: f.nome || '', cpf: onlyDigits(f.cpf), tipo: f.tipoChave || '', chave: normKey(f.tipoChave, f.chave), terceiro: null };
  }
  // uma linha por pessoa (ou por destino de pagamento, se a pessoa pediu para receber em outro nome)
  function paymentLines(shifts){
    const open = shifts.filter(s => !s.pago && (s.valor == null || transferPart(s) > 0)).slice().sort((a,b) => a.data.localeCompare(b.data));
    const map = new Map();
    open.forEach(s => {
      const d = payDest(s);
      const k = s.freelaId + '|' + d.cpf + '|' + d.chave;
      if (!map.has(k)) map.set(k, { freelaId: s.freelaId, f: state.freelas[s.freelaId] || {}, dest: d, shifts: [], valor: 0, semValor: false });
      const L = map.get(k); L.shifts.push(s); if (s.valor != null) L.valor += transferPart(s); else L.semValor = true;
    });
    return [...map.values()].sort((a,b) => (a.f.nome||'').localeCompare(b.f.nome||'', 'pt-BR'));
  }
  function cashGroups(shifts){
    const m = new Map();
    shifts.filter(s => cashPart(s) > 0 && !isMiss(s)).sort((a,b) => a.data.localeCompare(b.data)).forEach(s => {
      if (!m.has(s.freelaId)) m.set(s.freelaId, { freelaId: s.freelaId, f: state.freelas[s.freelaId] || {}, shifts: [], valor: 0 });
      const g = m.get(s.freelaId); g.shifts.push(s); g.valor += cashPart(s); if (!s.caixa) g.parcial = true;
    });
    return [...m.values()].sort((a,b) => (a.f.nome||'').localeCompare(b.f.nome||'', 'pt-BR'));
  }
  function dayBreakdown(shifts){
    const by = {};
    shifts.forEach(s => { const x = by[s.data] = by[s.data] || { data: s.data, v: 0, people: new Set() }; x.v += (s.valor || 0); x.people.add(s.freelaId); });
    return Object.values(by).sort((a,b) => a.data.localeCompare(b.data));
  }
  function buildEmail(m, startD, endD, lines, days, cash){
    const total = lines.reduce((n,L) => n + L.valor, 0);
    const cashTotal = cash.reduce((n,g) => n + g.valor, 0);
    const geral = total + cashTotal;
    const people = new Set(lines.map(L => L.freelaId).concat(cash.map(g => g.freelaId))).size;
    const turnos = new Set(lines.flatMap(L => L.shifts.map(x => x.id)).concat(cash.flatMap(g => g.shifts.map(x => x.id)))).size;
    const subject = 'Pagamento freelas ' + companyName + ' – segunda ' + fmtDM(m);
    const intro = 'Olá, Tati, tudo bem?';
    const line = 'Seguem os pagamentos de freelas da ' + companyName + ' referentes aos dias ' + fmtDM(startD) + ' a ' + fmtDM(endD) + ', para pagamento na segunda-feira, ' + fmtDM(m) + '.';
    const cols = ['Nome completo','CPF','Chave Pix','Diárias','Valor'];
    const th = 'style="border:1px solid #cfcfcf;padding:6px 10px;background:#f2f2f2;text-align:left;font-weight:bold"';
    const td = 'style="border:1px solid #cfcfcf;padding:6px 10px;text-align:left"';
    const tdr = 'style="border:1px solid #cfcfcf;padding:6px 10px;text-align:right;white-space:nowrap"';
    const dayTxt = x => DIA[parse(x.data).getDay()] + ' (' + fmtDM(parse(x.data)) + ')';
    const ppl = n => n + (n === 1 ? ' pessoa' : ' pessoas');
    const maxDay = Math.max(1, ...days.map(x => x.v));
    const html =
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222">' +
      '<p>' + esc(intro) + '</p><p>' + esc(line) + '</p>' +
      '<table style="border-collapse:collapse;font-size:13px"><thead><tr>' + cols.map(c => '<th ' + th + '>' + esc(c) + '</th>').join('') + '</tr></thead><tbody>' +
      lines.map(L => '<tr><td ' + td + '>' + esc(L.dest.nome) + '</td><td ' + td + '>' + esc(cpfFmt(L.dest.cpf)) + '</td><td ' + td + '>' + esc(L.dest.chave) + '</td><td ' + tdr + '>' + L.shifts.length + '</td><td ' + tdr + '>' + esc(money(L.valor)) + '</td></tr>').join('') +
      '</tbody></table>' +
      (cash.length ? '<p style="margin:22px 0 6px"><b>Pagos em dinheiro (caixa)</b> <span style="color:#777">— já pagos, não precisam de transferência</span></p>' +
        '<table style="border-collapse:collapse;font-size:13px"><thead><tr><th ' + th + '>Nome</th><th ' + th + '>Diárias</th><th ' + th + '>Valor</th></tr></thead><tbody>' +
        cash.map(g => '<tr><td ' + td + '>' + esc(g.f.nome || 'Freela removido') + '</td><td ' + tdr + '>' + g.shifts.length + '</td><td ' + tdr + '>' + esc(money(g.valor)) + '</td></tr>').join('') + '</tbody></table>' +
        '<p style="margin:10px 0 0">Transferências: ' + esc(money(total)) + ' · Dinheiro (caixa): ' + esc(money(cashTotal)) + ' · <b>Total geral: ' + esc(money(geral)) + '</b></p>' : '') +
      '<p style="margin-top:22px"><b>Resumo da semana</b></p>' +
      '<p style="margin:4px 0">Total gasto com freelas: <b>' + esc(money(geral)) + '</b> · ' + esc(ppl(people)) + ' · ' + turnos + (turnos === 1 ? ' turno' : ' turnos') + '</p>' +
      '<p style="margin:14px 0 6px;color:#555">Investido por dia</p>' +
      '<table style="border-collapse:collapse;font-size:13px" cellpadding="0" cellspacing="0"><tbody>' +
      days.map(x => { const w = Math.max(3, Math.round(x.v / maxDay * 260));
        return '<tr><td style="padding:5px 12px 5px 0;white-space:nowrap">' + esc(dayTxt(x)) + '</td>' +
          '<td style="padding:5px 0;width:270px"><div style="background:#a8472f;height:16px;width:' + w + 'px;border-radius:0 4px 4px 0"></div></td>' +
          '<td style="padding:5px 0 5px 10px;white-space:nowrap"><b>' + esc(money(x.v)) + '</b> <span style="color:#777">· ' + esc(ppl(x.people.size)) + '</span></td></tr>'; }).join('') +
      '</tbody></table>' +
      '<p style="margin-top:22px">Obrigado!</p><p>' + esc(senderName) + '</p></div>';
    const text = intro + '\n\n' + line + '\n\n' + cols.join(' | ') + '\n' +
      lines.map(L => [L.dest.nome, cpfFmt(L.dest.cpf), L.dest.chave, L.shifts.length, money(L.valor)].join(' | ')).join('\n') +
      (cash.length ? '\n\nPagos em dinheiro (caixa) — já pagos\n' + cash.map(g => (g.f.nome || 'Freela removido') + ' | ' + g.shifts.length + ' | ' + money(g.valor)).join('\n') +
        '\nTransferências: ' + money(total) + ' · Dinheiro (caixa): ' + money(cashTotal) + ' · Total geral: ' + money(geral) : '') +
      '\n\nResumo da semana\nTotal gasto com freelas: ' + money(geral) + ' · ' + ppl(people) + ' · ' + turnos + (turnos === 1 ? ' turno' : ' turnos') + '\n' +
      days.map(x => dayTxt(x) + ': ' + money(x.v) + ' · ' + ppl(x.people.size)).join('\n') +
      '\n\nObrigado!\n' + senderName;
    return { subject, html, text, total, cashTotal, geral, people, turnos };
  }
  function renderEmail(m, startD, endD, shifts){
    const box = $('emailBox'); box.textContent = '';
    const key = ymd(m);
    const sent = state.envios[key];
    const sentTxt = sent ? ('E-mail enviado em ' + new Date(sent.enviadoEm).toLocaleString('pt-BR', {day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'}) + (sent.total != null ? ' · ' + money(sent.total) : '') + '. ') : '';
    const lines = paymentLines(shifts);
    if (!lines.length){
      if (shifts.length){
        const undo = h('button', {type:'button', class:'btn sm', onclick: () => setWeekPaid(shifts, false, undo)}, 'Desfazer pagamento');
        box.append(h('div', {class:'okbox', style:'display:flex;align-items:center;gap:10px;flex-wrap:wrap'}, '✓ ' + sentTxt + 'Semana marcada como paga.', undo));
      }
      return;
    }
    const open = lines.flatMap(L => L.shifts);
    const cash = cashGroups(shifts);
    const problems = [];
    cash.forEach(g => g.shifts.forEach(s => {
      const who = (g.f.nome || 'Freela removido') + ' (' + fmtShort(parse(s.data)) + ', caixa)';
      if (s.valor == null) problems.push({ text: who + ': sem valor', act: () => openShift(s.id) });
      if (s.presenca !== 'compareceu') problems.push({ text: who + ': confirmar se compareceu ou faltou', act: () => goToAttendance(s.data) });
    }));
    lines.forEach(L => {
      const nm = L.f.nome || 'Freela removido';
      const editDest = () => { if (L.dest.terceiro === 'turno') openShift(L.shifts.find(s => s.pagTerceiro).id); else if (state.freelas[L.freelaId]) openFreela(L.freelaId); };
      L.shifts.forEach(s => {
        const who = nm + ' (' + fmtShort(parse(s.data)) + ')';
        if (s.valor == null) problems.push({ text: who + ': sem valor', act: () => openShift(s.id) });
        if (s.presenca !== 'compareceu') problems.push({ text: who + ': confirmar se compareceu ou faltou', act: () => goToAttendance(s.data) });
      });
      if (!L.dest.chave) problems.push({ text: nm + ': sem chave Pix', act: editDest });
      if (L.dest.cpf.length !== 11) problems.push({ text: nm + ': ' + (L.dest.terceiro ? 'falta o CPF de quem recebe (' + (L.dest.nome || 'outra pessoa') + ')' : 'falta o CPF'), act: editDest });
      if (!L.dest.nome) problems.push({ text: nm + ': falta o nome de quem recebe', act: editDest });
    });
    const seen = new Set(); const uniq = problems.filter(p => !seen.has(p.text) && seen.add(p.text));
    const uniqShifts = [...new Map(open.concat(cash.flatMap(g => g.shifts)).map(x => [x.id, x])).values()];
    const days = dayBreakdown(uniqShifts);
    const mail = buildEmail(m, startD, endD, lines, days, cash);

    // passo 1: conferência
    const review = h('div', {class:'email', style:'margin-top:22px'},
      h('div', {class:'email-head'}, h('h3', null, '1. Confira quem vai receber'), h('span', {class:'sub'}, lines.length + (lines.length === 1 ? ' pagamento' : ' pagamentos') + ' · ' + money(mail.total))),
      h('div', {class:'email-body'}, h('table', {class:'rv'},
        h('thead', null, h('tr', null, ['Pessoa','Dias que trabalhou','Valor'].map(c => h('th', null, c)))),
        h('tbody', null,
          lines.map(L => h('tr', null,
            h('td', null, L.f.nome || 'Freela removido', L.dest.terceiro ? h('div', {class:'sub'}, 'recebe no nome de ' + (L.dest.nome || '—')) : null),
            h('td', null, L.shifts.map(s => DIA[parse(s.data).getDay()] + ' ' + fmtDM(parse(s.data)) + ' (' + (s.funcao || '—') + ')').join(', ')),
            h('td', {class:'num'}, money(L.valor), L.semValor ? h('div', {class:'sub'}, '+ dia sem valor') : null))),
          cash.map(g => h('tr', {style:'opacity:.75'},
            h('td', null, g.f.nome || 'Freela removido', h('div', {class:'sub'}, g.parcial ? '💵 parte paga no caixa' : '💵 pago no caixa — fora do e-mail')),
            h('td', null, g.shifts.map(s => DIA[parse(s.data).getDay()] + ' ' + fmtDM(parse(s.data)) + ' (' + (s.funcao || '—') + ')').join(', ')),
            h('td', {class:'num'}, money(g.valor)))),
          h('tr', null, h('td', {colspan:'2'}, h('b', null, 'Total a transferir')), h('td', {class:'num'}, h('b', null, money(mail.total)))),
          cash.length ? h('tr', null, h('td', {colspan:'2'}, 'Total geral (com caixa)'), h('td', {class:'num'}, money(mail.geral))) : null))));

    const tbl = h('table', null,
      h('thead', null, h('tr', null, ['Nome completo','CPF','Chave Pix','Diárias','Valor'].map(c => h('th', null, c)))),
      h('tbody', null,
        lines.map(L => h('tr', null, h('td', null, L.dest.nome || '—'), h('td', {style:'white-space:nowrap'}, L.dest.cpf ? cpfFmt(L.dest.cpf) : '—'), h('td', null, L.dest.chave || '—'), h('td', {class:'num'}, L.shifts.length), h('td', {class:'num'}, money(L.valor))))));
    const dmax = Math.max(1, ...days.map(x => x.v));
    const dayTbl = h('div', {style:'max-width:560px;margin-top:10px'},
      h('div', {class:'sub', style:'margin-bottom:4px'}, 'Investido por dia'),
      days.map(x => { const n = x.people.size, lab = DIA[parse(x.data).getDay()] + ' (' + fmtDM(parse(x.data)) + ')';
        return h('div', {class:'hbar', style:'grid-template-columns:120px 1fr auto', 'data-tip': lab + ': ' + money(x.v) + ' · ' + n + (n === 1 ? ' pessoa' : ' pessoas')},
          h('div', {class:'lab', style:'font-weight:400'}, lab),
          h('div', {class:'track'}, h('div', {class:'fill', style:'width:' + (x.v / dmax * 100) + '%'})),
          h('div', {class:'val'}, h('b', null, money(x.v)), ' ', h('small', null, '· ' + n + (n === 1 ? ' pessoa' : ' pessoas')))); }));

    const sendLabel = sent ? 'Enviar de novo' : 'Enviar e-mail para a Tati';
    const sendBtn = h('button', {type:'button', class:'btn primary', disabled: uniq.length > 0, onclick: () => sendEmail(mail, key, open, sendBtn, sendLabel)}, armedSend === key ? 'Confirmar envio (' + money(mail.total) + ')' : sendLabel);
    const copyBtn = h('button', {type:'button', class:'btn', disabled: uniq.length > 0, onclick: () => copyEmail(mail)}, 'Copiar e-mail');

    box.append(review, h('div', {class:'email', style:'margin-top:14px'},
      h('div', {class:'email-head'}, h('h3', null, '2. E-mail para a Tati'), h('span', {class:'sub'}, 'ao enviar, a semana é marcada como paga')),
      h('dl', {class:'email-meta'},
        h('dt', null, 'Para'), h('dd', null, EMAIL_TO.join(', ')),
        h('dt', null, 'Cc'), h('dd', null, EMAIL_CC.join(', ')),
        h('dt', null, 'Assunto'), h('dd', null, mail.subject)),
      h('div', {class:'email-body'},
        h('p', {style:'margin-top:0'}, 'Olá, Tati, tudo bem?'),
        h('p', null, 'Seguem os pagamentos de freelas da ' + companyName + ' referentes aos dias ' + fmtDM(startD) + ' a ' + fmtDM(endD) + ', para pagamento na segunda-feira, ' + fmtDM(m) + '.'),
        tbl,
        cash.length ? h('div', null,
          h('p', {style:'margin:20px 0 6px'}, h('b', null, 'Pagos em dinheiro (caixa)'), h('span', {class:'sub'}, ' — já pagos, não precisam de transferência')),
          h('table', {style:'min-width:0;width:auto'}, h('thead', null, h('tr', null, ['Nome','Diárias','Valor'].map(c => h('th', null, c)))),
            h('tbody', null, cash.map(g => h('tr', null, h('td', null, g.f.nome || 'Freela removido'), h('td', {class:'num'}, g.shifts.length), h('td', {class:'num'}, money(g.valor)))))),
          h('p', {style:'margin:10px 0 0'}, 'Transferências: ' + money(mail.total) + ' · Dinheiro (caixa): ' + money(mail.cashTotal) + ' · ', h('b', null, 'Total geral: ' + money(mail.geral)))) : null,
        h('p', {style:'margin-top:20px'}, h('b', null, 'Resumo da semana')),
        h('p', {style:'margin:4px 0'}, 'Total gasto com freelas: ', h('b', null, money(mail.geral)), ' · ' + mail.people + (mail.people === 1 ? ' pessoa' : ' pessoas') + ' · ' + mail.turnos + (mail.turnos === 1 ? ' turno' : ' turnos')),
        dayTbl,
        h('p', {style:'margin-top:20px'}, 'Obrigado!', h('br'), senderName),
        uniq.length ? h('div', {class:'alert', style:'margin:12px 0 0'}, 'Complete antes de enviar:',
          h('ul', null, uniq.map(p => h('li', null, h('a', {onclick: p.act}, p.text))))) : null,
        sent ? h('div', {class:'okbox'}, '✓ ' + sentTxt + 'Há pagamentos novos desde então — envie de novo se precisar.') : null
      ),
      h('div', {class:'email-actions'}, sendBtn, copyBtn)
    ));
  }
  let armedSend = null;
  async function sendEmail(mail, key, open, btn, label){
    if (armedSend !== key){
      armedSend = key; btn.textContent = 'Confirmar envio (' + money(mail.total) + ')';
      setTimeout(() => { if (armedSend === key){ armedSend = null; if (btn.isConnected){ btn.textContent = label; } } }, 5000);
      return;
    }
    armedSend = null;
    btn.disabled = true; btn.textContent = 'Enviando…';
    try {
      await sendMail('payment', mail);
    } catch(err){
      const code = err && err.code;
      if (code === 'server_not_connected' || code === 'not_connected') toast('Conecte o Gmail no Claude para enviar');
      else if (code === 'declined' || code === 'consent_declined') toast('Permissão para o Gmail não concedida');
      else toast('Não foi possível enviar — tente de novo');
      btn.disabled = false; btn.textContent = label; return;
    }
    const rec = { enviadoEm: new Date().toISOString(), total: mail.total, turnos: open.map(s => s.id), assunto: mail.subject };
    state.envios[key] = rec;
    try { if (db) await db.collection('envios').doc(key).set(rec); } catch(e){}
    // marca a semana como paga automaticamente
    try {
      for (const s of open){
        if (s.pago) continue;
        await db.collection('escalas').doc(s.id).update({ pago: true, pagoEm: rec.enviadoEm });
      }
      toast('E-mail enviado e semana marcada como paga');
    } catch(err){ toast('E-mail enviado, mas não consegui marcar como pago'); }
    renderPayments();
  }
  async function copyEmail(mail){
    try {
      if (window.ClipboardItem && navigator.clipboard.write){
        await navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([mail.html], {type:'text/html'}),
          'text/plain': new Blob([mail.text], {type:'text/plain'})
        })]);
      } else await navigator.clipboard.writeText(mail.text);
      toast('E-mail copiado — cole no Gmail');
    } catch(e){ copy(mail.text, 'E-mail copiado (texto simples)'); }
  }

  // ---------- modal do dia ----------
  let dayKey = null;
  function openDayModal(key){
    dayKey = key; const d = parse(key); const n = (byDateMap()[key] || []).length;
    $('dayTitle').textContent = DIA[d.getDay()] + ', ' + fmtDM(d);
    $('daySub').textContent = n ? n + (n > 1 ? ' freelas marcados' : ' freela marcado') : 'Nenhum freela marcado ainda';
    openModal('dayModal');
  }
  $('dayOne').onclick = () => { closeModal('dayModal'); openShift(null, dayKey); };
  $('dayMany').onclick = () => { closeModal('dayModal'); openBulk(dayKey); };

  // ---------- seleção múltipla ----------
  let selectMode = false; const selected = new Set();
  function setSelectMode(on){
    selectMode = on; if (!on) selected.clear();
    $('selBtn').textContent = on ? '✕ Sair da seleção' : '☑ Selecionar';
    $('selBtn').classList.toggle('primary', on);
    if (on && !$('selDate').value) $('selDate').value = ymd(today);
    updateSelBar(); renderCalendar();
    if (on) toast('Toque nos freelas para selecionar · toque no dia para selecionar todos');
  }
  function toggleSel(id){ if (selected.has(id)) selected.delete(id); else selected.add(id); updateSelBar(); renderCalendar(); }
  function selectDay(items){ const all = items.length && items.every(s => selected.has(s.id)); items.forEach(s => all ? selected.delete(s.id) : selected.add(s.id)); updateSelBar(); renderCalendar(); }
  function updateSelBar(){
    [...selected].forEach(id => { if (!state.escalas[id]) selected.delete(id); });
    $('selBar').classList.toggle('hidden', !selectMode);
    const n = selected.size;
    $('selCount').textContent = n + (n === 1 ? ' selecionado' : ' selecionados');
    $('selMove').disabled = !n; $('selDel').disabled = !n;
    const vis = visibleShifts();
    $('selAll').textContent = vis.length && vis.every(s => selected.has(s.id)) ? 'Limpar seleção'
      : 'Selecionar todos' + (vis.length ? ' (' + vis.length + ')' : '');
  }
  $('selBtn').onclick = () => setSelectMode(!selectMode);
  $('selCancel').onclick = () => setSelectMode(false);
  function blockedPaid(){ return [...selected].map(id => state.escalas[id]).filter(s => s && s.pago && !s.caixa); }
  $('selMove').onclick = async () => {
    if (!db) return toast('Sem conexão com os dados');
    const to = $('selDate').value; if (!to) return toast('Escolha o dia de destino');
    const paid = blockedPaid(); if (paid.length) return toast(paid.length + ' já foi pago por Pix — desmarque o pagamento antes de mover');
    const ids = [...selected]; let ok = 0;
    const moving = ids.filter(id => state.escalas[id] && state.escalas[id].data !== to);
    const over = weeksOverLimit(moving.map(id => ({ ...state.escalas[id], id, data: to, presenca: null })));
    let excesso = null;
    if (over.length){ excesso = await askExcess(over); if (!excesso) return; }
    $('selMove').disabled = true;
    try {
      for (const id of ids){
        const s = state.escalas[id]; if (!s || s.data === to) { ok++; continue; }
        await db.collection('escalas').doc(id).update({ data: to, presenca: null, presencaEm: null, atualizado: new Date().toISOString(), ...(excesso ? { excesso } : {}) });
        ok++;
      }
      if (excesso) alertOverLimit(moving);
      toast(ok + (ok === 1 ? ' freela movido' : ' freelas movidos') + ' para ' + DIA[parse(to).getDay()].toLowerCase() + ' ' + fmtDM(parse(to)));
      if (calMode === 'semana') viewWeek = mondayOf(parse(to)); else viewMonth = new Date(parse(to).getFullYear(), parse(to).getMonth(), 1);
      setSelectMode(false);
    } catch(err){ handleWriteError(err); $('selMove').disabled = false; }
  };
  let delArmSel = false;
  $('selDel').onclick = async () => {
    if (!db) return toast('Sem conexão com os dados');
    const paid = blockedPaid(); if (paid.length) return toast(paid.length + ' já foi pago por Pix — desmarque o pagamento antes de apagar');
    const n = selected.size;
    if (!delArmSel){ delArmSel = true; $('selDel').textContent = 'Confirmar: apagar ' + n; setTimeout(() => { delArmSel = false; $('selDel').textContent = 'Apagar'; }, 3500); return; }
    delArmSel = false; $('selDel').textContent = 'Apagar';
    const ids = [...selected]; $('selDel').disabled = true;
    try {
      // uma única operação por lote de 100, em vez de uma escala por vez
      for (let i = 0; i < ids.length; i += 100){
        const {error} = await supabase.from('tratto_documents').delete().eq('company_id', companyId).eq('collection', 'escalas').in('id', ids.slice(i, i + 100));
        if (error) throw error;
      }
      db.collection('escalas').refresh();
      toast(n + (n === 1 ? ' freela apagado' : ' freelas apagados')); setSelectMode(false);
    } catch(err){ handleWriteError(err); $('selDel').disabled = false; }
  };
  // Escalas do período na tela (semana ou mês).
  function visibleShifts(){
    const [a, b] = calMode === 'semana' ? [ymd(viewWeek), ymd(addDays(viewWeek, 6))]
      : [ymd(viewMonth), ymd(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 0))];
    return shiftsList().filter(s => s.data >= a && s.data <= b);
  }
  $('selAll').onclick = () => {
    const list = visibleShifts();
    const all = list.length && list.every(s => selected.has(s.id));
    list.forEach(s => all ? selected.delete(s.id) : selected.add(s.id));
    if (!list.length) toast(calMode === 'semana' ? 'Nenhum freela nesta semana' : 'Nenhum freela neste mês');
    updateSelBar(); renderCalendar();
  };

  // ---------- confirmação manual ----------
  // botão único do card: mostra o status e, ao passar o mouse (ou tocar), vira para Vem / Não vem
  function confFlip(s){
    const st = s.confirmacao === 'sim' ? 'yes' : s.confirmacao === 'nao' ? 'no' : '';
    const pick = v => e => { e.stopPropagation(); wrap.classList.remove('open'); wrap.classList.add('lock'); if (document.activeElement) document.activeElement.blur(); if (s.confirmacao !== v || !s.confirmacaoManual) setConfirm(s.id, v); };
    const wrap = h('div', {class:'flipw', 'data-s': st,
        onclick: e => { e.stopPropagation(); if (!e.target.closest('button') && matchMedia('(hover: none)').matches) wrap.classList.toggle('open'); },
        onmouseleave: () => wrap.classList.remove('lock')},
      h('div', {class:'flip'},
        h('div', {class:'face front', 'aria-hidden':'true'}, st === 'yes' ? '✓ Vem' : st === 'no' ? '✗ Não vem' : 'Confirmar?'),
        h('div', {class:'face back'},
          h('button', {type:'button', class:'y', title:'Marcar que vem', onclick: pick('sim')}, '✓ Vem'),
          h('button', {type:'button', class:'n', title:'Marcar que não vem', onclick: pick('nao')}, '✗ Não vem'))));
    return wrap;
  }
  function confStatus(s){
    const how = s.confirmacaoManual ? 'manualmente' : 'pelo link';
    if (s.confirmacao === 'sim') return 'confirmado ' + how;
    if (s.confirmacao === 'nao') return 'avisou ' + how;
    return isPast(s) ? 'sem resposta' : '⏳ aguardando resposta';
  }
  async function setConfirm(id, v){
    if (!db) return toast('Sem conexão com os dados');
    try {
      await db.collection('escalas').doc(id).update({ confirmacao: v, confirmacaoEm: new Date().toISOString(), confirmacaoManual: true });
      toast(v === 'sim' ? 'Confirmado manualmente' : v === 'nao' ? 'Marcado: não vai' : 'Voltou para aguardando');
    } catch(err){ handleWriteError(err); }
  }
  let modalConf = '';
  function paintConf(){ document.querySelectorAll('#sConf button').forEach(b => b.classList.toggle('on', b.dataset.v === modalConf)); }
  $('sConf').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (!b) return; modalConf = b.dataset.v; paintConf(); });

  // ---------- substituir quem disse que não vai ----------
  let repShift = null, repPick = null;
  function openShiftOrReplace(id){
    const s = state.escalas[id];
    if (s && s.confirmacao === 'nao' && !isPast(s)) openReplace(id); else openShift(id);
  }
  function openReplace(id){
    repShift = id; repPick = null; $('repSearch').value = '';
    const s = state.escalas[id];
    $('repInfo').textContent = '❌ ' + freelaName(s.freelaId) + ' avisou que não vai em ' + DIA[parse(s.data).getDay()].toLowerCase() + ', ' + fmtDM(parse(s.data)) + ' (' + (s.funcao || '—') + ', ' + timeRange(s) + ').';
    renderRepList(); openModal('repModal');
  }
  function renderRepList(){
    const s = state.escalas[repShift]; if (!s) return;
    const q = $('repSearch').value.trim().toLowerCase();
    const busy = new Set(shiftsList().filter(x => x.data === s.data).map(x => x.freelaId));
    const declinedBefore = new Set(Object.values(state.recusas).filter(r => r.data === s.data).map(r => r.freelaId));
    const list = $('repList'); list.textContent = '';
    const entries = Object.entries(state.freelas).filter(([id, f]) => isActive(f) && !busy.has(id) && !declinedBefore.has(id) && (!q || f.nome.toLowerCase().includes(q)))
      .sort((a, b) => ((b[1].funcaoPadrao === s.funcao) - (a[1].funcaoPadrao === s.funcao)) || a[1].nome.localeCompare(b[1].nome, 'pt-BR'));
    if (!entries.length) list.append(h('div', {class:'empty', style:'padding:14px'}, 'Ninguém disponível com esse nome.'));
    entries.forEach(([id, f]) => {
      const on = repPick === id;
      list.append(h('div', {class:'bulk-row' + (on ? ' on' : ''), style:'cursor:pointer', onclick: () => { repPick = id; renderRepList(); }},
        h('div', {class:'top'}, h('input', {type:'radio', name:'rep', checked: on}), h('span', {class:'nm'}, f.nome),
          f.funcaoPadrao ? h('span', {class:'sub'}, f.funcaoPadrao) : null)));
    });
    $('repSave').disabled = !repPick;
    $('repSave').textContent = repPick ? 'Substituir por ' + nameSurname(freelaName(repPick)) : 'Substituir';
  }
  $('repSearch').addEventListener('input', renderRepList);
  $('repEdit').onclick = () => { closeModal('repModal'); openShift(repShift); };
  $('repSave').onclick = async () => {
    if (!db || !repPick) return;
    const s = state.escalas[repShift]; if (!s) return;
    const nf = state.freelas[repPick] || {};
    const now = new Date().toISOString();
    $('repSave').disabled = true;
    try {
      await db.collection('recusas').add({ freelaId: s.freelaId, escalaId: repShift, data: s.data, funcao: s.funcao || '', inicio: s.inicio || '', fim: s.fim || '', respondidoEm: s.confirmacaoEm || '', em: now });
      await db.collection('escalas').doc(repShift).update({ freelaId: repPick, confirmacao: null, confirmacaoEm: null, trocadoEm: now, pagTerceiro: null, caixa: !!nf.sempreCaixa, caixaValor: null, pago: !!nf.sempreCaixa, pagoEm: nf.sempreCaixa ? now : null, presenca: null, atualizado: now });
      closeModal('repModal');
      toast(nameSurname(nf.nome) + ' marcado(a) no lugar · envie a confirmação para ela(e)');
    } catch(err){ handleWriteError(err); $('repSave').disabled = false; }
  };

  // ---------- marcar vários ----------
  let bulkSel = {}; // freelaId -> {funcao, inicio, fim, valor, caixa}
  function lastShiftOf(id){ return shiftsList().filter(s => s.freelaId === id).sort((a,b) => b.data.localeCompare(a.data))[0]; }
  function fillTimeSel(sel, v){ sel.textContent = ''; TIMES.forEach(t => sel.append(h('option', {value:t}, t))); sel.value = v; }
  function openBulk(dateStr){
    bulkSel = {};
    $('bDate').value = dateStr || ymd(calMode === 'semana' && (today < viewWeek || today > addDays(viewWeek, 6)) ? viewWeek : today);
    $('bSearch').value = '';
    fillTimeSel($('bAllIn'), DEFAULT_IN); fillTimeSel($('bAllOut'), DEFAULT_OUT);
    $('bAllVal').value = DEFAULT_VALUE; $('bAllRole').value = '';
    renderBulk(); openModal('bulkModal');
  }
  function renderBulk(){
    const date = $('bDate').value;
    const q = $('bSearch').value.trim().toLowerCase();
    const already = new Set(shiftsList().filter(s => s.data === date).map(s => s.freelaId));
    const list = $('bList'); list.textContent = '';
    const entries = Object.entries(state.freelas).filter(([,f]) => isActive(f)).sort((a,b) => a[1].nome.localeCompare(b[1].nome, 'pt-BR'));
    $('bInfo').textContent = date ? (DIA[parse(date).getDay()] + ', ' + fmtDM(parse(date)) + (already.size ? ' · ' + already.size + ' já marcado' + (already.size > 1 ? 's' : '') + ' nesse dia' : '')) : '';
    if (!entries.length) list.append(h('div', {class:'empty'}, 'Nenhum freela ativo cadastrado.'));
    entries.forEach(([id, f]) => {
      const sel = bulkSel[id];
      const shown = !q || f.nome.toLowerCase().includes(q) || (f.apelido || '').toLowerCase().includes(q) || !!sel;
      if (!shown) return;
      const isAlready = already.has(id);
      const cb = h('input', {type:'checkbox', checked: !!sel, disabled: isAlready});
      const toggle = () => {
        if (isAlready) return;
        if (bulkSel[id]) delete bulkSel[id];
        else { const prev = lastShiftOf(id);
          bulkSel[id] = { funcao: $('bAllRole').value || (ROLES.includes(f.funcaoPadrao) ? f.funcaoPadrao : '') || (prev && ROLES.includes(prev.funcao) ? prev.funcao : ''), inicio: $('bAllIn').value, fim: $('bAllOut').value,
            valor: $('bAllVal').value === '' ? DEFAULT_VALUE : Number($('bAllVal').value), caixa: !!f.sempreCaixa }; }
        renderBulk();
      };
      const row = h('div', {class:'bulk-row' + (sel ? ' on' : '') + (isAlready ? ' off' : '')},
        h('div', {class:'top', onclick: e => { if (e.target !== cb) toggle(); }}, cb,
          h('span', {class:'nm'}, f.nome), f.apelido ? h('span', {class:'sub'}, f.apelido) : null,
          isAlready ? h('span', {class:'pill', style:'background:var(--chip);color:var(--muted)'}, 'já marcado') : null,
          f.sempreCaixa ? h('span', {class:'sub'}, '💵') : null));
      cb.addEventListener('change', toggle);
      if (sel){
        const role = h('select', null, h('option', {value:''}, 'Função…'), ROLES.map(r => h('option', {value:r}, r)));
        role.value = sel.funcao; role.addEventListener('change', () => { sel.funcao = role.value; });
        const tin = h('select'); fillTimeSel(tin, sel.inicio); tin.addEventListener('change', () => { sel.inicio = tin.value; });
        const tout = h('select'); fillTimeSel(tout, sel.fim); tout.addEventListener('change', () => { sel.fim = tout.value; });
        const val = h('input', {type:'number', min:'0', step:'0.01', value: sel.valor == null ? '' : sel.valor, title:'Valor (R$)'}); val.addEventListener('input', () => { sel.valor = val.value === '' ? null : Number(val.value); });
        const cx = h('input', {type:'checkbox', checked: sel.caixa}); cx.addEventListener('change', () => { sel.caixa = cx.checked; });
        row.append(h('div', {class:'opts'}, role, tin, tout, val, h('label', null, cx, '💵 caixa')));
      }
      list.append(row);
    });
    const n = Object.keys(bulkSel).length;
    $('bSave').textContent = 'Marcar ' + n + (n === 1 ? ' freela' : ' freelas');
    $('bSave').disabled = !n;
  }
  $('bDate').addEventListener('change', () => { const already = new Set(shiftsList().filter(s => s.data === $('bDate').value).map(s => s.freelaId)); Object.keys(bulkSel).forEach(id => { if (already.has(id)) delete bulkSel[id]; }); renderBulk(); });
  $('bSearch').addEventListener('input', renderBulk);
  $('bApply').addEventListener('click', () => {
    const ids = Object.keys(bulkSel); if (!ids.length) return toast('Marque as pessoas primeiro');
    ids.forEach(id => { const x = bulkSel[id]; if ($('bAllRole').value) x.funcao = $('bAllRole').value; x.inicio = $('bAllIn').value; x.fim = $('bAllOut').value; if ($('bAllVal').value !== '') x.valor = Number($('bAllVal').value); });
    renderBulk(); toast('Aplicado a ' + ids.length + (ids.length === 1 ? ' freela' : ' freelas'));
  });
  $('bulkForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!db) return toast('Sem conexão com os dados');
    const date = $('bDate').value; if (!date) return toast('Escolha o dia');
    const ids = Object.keys(bulkSel); if (!ids.length) return;
    const missing = ids.filter(id => !bulkSel[id].funcao);
    if (missing.length) return toast('Escolha a função de: ' + missing.map(id => firstName(freelaName(id))).join(', '));
    const over = weeksOverLimit(ids.map(id => ({ data: date, valor: bulkSel[id].valor })));
    let excesso = null;
    if (over.length){ excesso = await askExcess(over); if (!excesso) return; }
    $('bSave').disabled = true; $('bSave').textContent = 'Salvando…';
    const now = new Date().toISOString(); let ok = 0; const created = [];
    try {
      for (const id of ids){
        const x = bulkSel[id];
        const ref = await db.collection('escalas').add({ freelaId: id, data: date, inicio: x.inicio, fim: x.fim, valor: x.valor, funcao: x.funcao, presenca: null, pagTerceiro: null,
          caixa: !!x.caixa, pago: !!x.caixa, pagoEm: x.caixa ? now : null, atualizado: now, ...(excesso ? { excesso } : {}) });
        created.push(ref.id); ok++; delete bulkSel[id];
      }
      if (excesso) alertOverLimit(created);
      closeModal('bulkModal'); toast(ok + (ok === 1 ? ' freela marcado' : ' freelas marcados') + ' em ' + fmtDM(parse(date)) + (excesso ? ' · gestores avisados do excesso' : ''));
    } catch(err){ handleWriteError(err); renderBulk(); if (ok) toast(ok + ' salvos; os outros não — tente de novo'); if (excesso && created.length) alertOverLimit(created); }
  });

  // ---------- escala para WhatsApp ----------
  const DIA_WA = ['DOMINGO','SEGUNDA-FEIRA','TERÇA-FEIRA','QUARTA-FEIRA','QUINTA-FEIRA','SEXTA-FEIRA','SÁBADO'];
  const waTime = t => { if (!t) return ''; const [hh, mm] = t.split(':'); return mm === '00' ? hh : hh + 'h' + mm; };
  const nickOf = f => ((f && (f.apelido || firstName(f.nome))) || '?').toLocaleUpperCase('pt-BR');
  function buildWhatsApp(weekStart){
    const byDate = byDateMap();
    const roleOrder = r => r === 'Salão' ? 0 : r === 'Cozinha' ? 1 : 2;
    const parts = ['A ESCALA DA SEMANA ✅❤️'];
    for (let i = 0; i < 7; i++){
      const d = addDays(weekStart, i);
      const items = (byDate[ymd(d)] || []).filter(s => !isMiss(s))
        .sort((a,b) => roleOrder(a.funcao) - roleOrder(b.funcao) || nickOf(state.freelas[a.freelaId]).localeCompare(nickOf(state.freelas[b.freelaId]), 'pt-BR'));
      if (d.getDay() === 1 && !items.length) continue; // segunda só aparece se tiver alguém
      const lines = ['*_' + DIA_WA[d.getDay()] + '_*'];
      items.forEach(s => lines.push(nickOf(state.freelas[s.freelaId]) + ' - ' + (s.funcao || '').toLocaleUpperCase('pt-BR') + ' *(' + waTime(s.inicio) + ' a ' + waTime(s.fim) + ')*'));
      parts.push(lines.join('\n'));
    }
    return parts.join('\n\n');
  }
  // confirmação individual por WhatsApp
  const waHora = t => { if (!t) return ''; const [hh, mm] = t.split(':'); return mm === '00' ? hh + 'h' : hh + 'h' + mm; };
  // código fixo por pessoa e semana para o link de confirmação
  function shortCode(key){
    let a = 0x811c9dc5, b = 0x01000193;
    for (let i = 0; i < key.length; i++){ const c = key.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822519); }
    return ((a >>> 0).toString(36) + (b >>> 0).toString(36)).slice(0, 10);
  }
  // o WhatsApp só transforma em link endereços com domínio (localhost fica como texto)
  const LINK_ORIGIN = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'https://freelas-tratto.vercel.app' : location.origin;
  // o link abre a página de confirmação própria (/confirmar/<código>); os /c/ antigos seguem indo para o Tally
  const shortUrl = code => LINK_ORIGIN + '/confirmar/' + code;
  async function saveShortLink(code, link){
    try { if (db) await db.collection('links').doc(code).set({ tipo: 'confirmar', freelaId: link.freelaId, semana: link.semana, criadoEm: new Date().toISOString() }); }
    catch(e){ toast('Não foi possível salvar o link curto. Tente de novo.'); }
  }
  // ---- respostas do Tally ----
  let tallyLast = null, tallyBusy = false;
  function extractTallyData(res){
    let p = res && (res.payload !== undefined ? res.payload : res);
    if (typeof p === 'string'){ const i = p.indexOf('{'); try { p = JSON.parse(p.slice(i)); } catch(e){ p = null; } }
    if (p && p.structuredContent) p = p.structuredContent;
    if (p && Array.isArray(p.content)){ for (const c of p.content){ if (c && typeof c.text === 'string' && c.text.indexOf('{') >= 0){ try { const j = JSON.parse(c.text.slice(c.text.indexOf('{'))); if (j && (j.data || j.submissions)) { p = j; break; } } catch(e){} } } }
    if (p && p.data) p = p.data;
    return p && Array.isArray(p.submissions) ? p : null;
  }
  function slotMap(questions){
    const m = {}; let order = 0;
    (questions || []).forEach(q => {
      if (q.type !== 'MULTIPLE_CHOICE' && q.type !== 'QUESTION') return;
      const labels = [q.label, q.title, ...(q.fields || []).map(f => f.title)].filter(Boolean).join(' ');
      const match = /d([1-7])\b/i.exec(labels);
      if (match || q.type === 'MULTIPLE_CHOICE'){
        order++;
        m[q.id] = match ? Number(match[1]) : order;
      }
    });
    return m;
  }
  function answerOf(a){ const t = Array.isArray(a) ? a.join(' ') : String(a == null ? '' : a); return /confirmo/i.test(t) ? 'sim' : /não vou|nao vou/i.test(t) ? 'nao' : null; }
  // várias respostas por envio: uma por dia (e1..e7)
  function parseSubmissionMulti(sub, slots){
    let hidden = {}; const out = [];
    (sub.responses || []).forEach(r => { const a = r.answer; if (a && typeof a === 'object' && !Array.isArray(a)) hidden = Object.assign(hidden, a); });
    if (sub.hiddenFields) hidden = Object.assign(hidden, sub.hiddenFields);
    (sub.responses || []).forEach(r => {
      const slot = slots[r.questionId]; if (!slot) return;
      const ans = answerOf(r.answer), esc = hidden['e' + slot];
      if (ans && esc) out.push({ escala: String(esc), ans, at: sub.submittedAt || '' });
    });
    if (!out.length){ const one = parseSubmission(sub); if (one) out.push(one); }
    return out;
  }
  function parseSubmission(sub){
    let escala = null, ans = null;
    (sub.responses || []).forEach(r => {
      const a = r.answer;
      if (a && typeof a === 'object' && !Array.isArray(a)){ if (a.escala) escala = String(a.escala); }
      else {
        const t = Array.isArray(a) ? a.join(' ') : String(a == null ? '' : a);
        if (/confirmo/i.test(t)) ans = 'sim'; else if (/não vou|nao vou/i.test(t)) ans = 'nao';
      }
    });
    if (!escala && sub.hiddenFields && sub.hiddenFields.escala) escala = String(sub.hiddenFields.escala);
    return escala && ans ? { escala, ans, at: sub.submittedAt || '' } : null;
  }
  async function syncTally(manual){
    if (tallyBusy || !db) return; tallyBusy = true;
    try {
      const start = ymd(addDays(today, -45));
      const latest = {}; let page = 1, more = true;
      while (more && page <= 5){
        const response = await fetch('/api/tally', {
          method: 'POST',
          headers: {'Content-Type':'application/json', 'Authorization':'Bearer ' + (await currentAccessToken())},
          body: JSON.stringify({companyId, startDate:start, page})
        });
        if (!response.ok) throw new Error('Tally request failed (' + response.status + ')');
        const d = extractTallyData(await response.json()); if (!d) break;
        const slots = slotMap(d.questions);
        d.submissions.forEach(sub => parseSubmissionMulti(sub, slots).forEach(x => { if (!latest[x.escala] || latest[x.escala].at < x.at) latest[x.escala] = x; }));
        more = !!d.hasMore; page++;
      }
      let changed = 0;
      for (const id in latest){
        const s = state.escalas[id]; if (!s) continue;
        const x = latest[id];
        if (s.trocadoEm && x.at && new Date(x.at) <= new Date(s.trocadoEm)) continue;
        if (s.confirmacaoManual && s.confirmacaoEm && x.at && new Date(x.at) <= new Date(s.confirmacaoEm)) continue;
        if (s.confirmacao === x.ans && s.confirmacaoEm === x.at) continue;
        await db.collection('escalas').doc(id).update({ confirmacao: x.ans, confirmacaoEm: x.at, confirmacaoManual: false });
        changed++;
      }
      tallyLast = new Date();
      if (manual) toast(changed ? changed + (changed === 1 ? ' resposta nova' : ' respostas novas') : 'Nenhuma resposta nova');
      if ($('waModal').classList.contains('open')) renderWaList();
    } catch(err){
      const message = 'Não foi possível atualizar as respostas do Tally. Verifique a integração e tente de novo.';
      if (manual) toast(message); else setStatus(message,true);
    }
    tallyBusy = false;
  }
  function confirmPill(s, short){
    const man = s.confirmacaoManual ? ' (marcado por você)' : ' (pelo link)';
    if (s.confirmacao === 'sim') return h('span', {class:'pill ok', title:'Confirmou' + man}, short ? 'confirmou' : '✅ confirmou');
    if (s.confirmacao === 'nao') return h('span', {class:'pill bad', title:'Não vai' + man}, short ? 'não vai' : '❌ não vai');
    return null;
  }
  function confirmMsg(f, shifts, link){
    const nomeCap = nameSurname(f.nome);
    const linhas = shifts.map(s => '• *' + DIA[parse(s.data).getDay()] + ' (' + fmtDM(parse(s.data)) + ')* – ' + (s.funcao || '') + ', das ' + waHora(s.inicio) + ' às ' + waHora(s.fim));
    return 'Oi' + (nomeCap ? ', ' + nomeCap : '') + '! Tudo bem? Aqui é a Equipe ' + companyName + ' 😊\n\n' +
      'Você está na escala ' + (shifts.length > 1 ? 'nestes dias' : 'neste dia') + ':\n' + linhas.join('\n') +
      '\n\nConfirme ' + (shifts.length > 1 ? 'cada dia ' : '') + 'aqui, leva 10 segundos 🙏\n👉 ' + link;
  }
  function waWeekStart(){ return calMode === 'semana' ? viewWeek : mondayOf(today.getMonth() === viewMonth.getMonth() && today.getFullYear() === viewMonth.getFullYear() ? today : viewMonth); }
  function renderWaList(){
    const ws = waWeekStart(), we = addDays(ws, 6), wk = ymd(ws);
    const a = ymd(ws), b = ymd(we);
    const by = {};
    shiftsList().filter(s => s.data >= a && s.data <= b && !isMiss(s)).sort((x,y) => x.data.localeCompare(y.data)).forEach(s => { (by[s.freelaId] = by[s.freelaId] || []).push(s); });
    const ids = Object.keys(by).sort((x,y) => freelaName(x).localeCompare(freelaName(y), 'pt-BR'));
    const sentN = ids.filter(id => state.confirmacoes[wk + '_' + id]).length;
    $('waTitle').textContent = 'Confirmações de ' + fmtDM(ws) + ' a ' + fmtDM(we);
    const allSh = ids.flatMap(id => by[id]);
    const nSim = allSh.filter(s => s.confirmacao === 'sim').length, nNao = allSh.filter(s => s.confirmacao === 'nao').length;
    $('waSub').textContent = ids.length ? ids.length + (ids.length > 1 ? ' pessoas escaladas' : ' pessoa escalada') + ' · ' + sentN + ' mensage' + (sentN === 1 ? 'm enviada' : 'ns enviadas') + ' · ' + nSim + ' dia(s) confirmado(s) · ' + nNao + ' recusado(s) · ' + (allSh.length - nSim - nNao) + ' sem resposta' + (tallyLast ? ' · atualizado ' + tallyLast.toLocaleTimeString('pt-BR', {hour:'2-digit', minute:'2-digit'}) : '') : 'Ninguém escalado nesta semana.';
    const list = $('waList'); list.textContent = '';
    ids.forEach(id => {
      const f = state.freelas[id] || { nome: 'Freela removido' };
      const sh = by[id];
      const phone = phoneDigits(f.telefone || (f.tipoChave === 'Telefone' ? f.chave : ''));
      const code = shortCode(companyId + '_' + wk + '_' + id), linkData = { freelaId: id, semana: wk };
      const msg = confirmMsg(f, sh, shortUrl(code));
      const sent = state.confirmacoes[wk + '_' + id];
      const act = h('div', {class:'act'});
      if (phone.length >= 10){
        const link = h('a', {class:'btn sm wa', href: 'https://api.whatsapp.com/send?phone=55' + phone + '&text=' + encodeURIComponent(msg), target:'_blank', rel:'noopener'}, sent ? 'Enviar de novo' : 'Enviar no WhatsApp');
        link.addEventListener('click', () => { saveShortLink(code, linkData); markConfirmSent(wk, id); });
        act.append(link);
      } else {
        act.append(h('button', {type:'button', class:'btn sm', onclick: () => { closeModal('waModal'); if (state.freelas[id]) openFreela(id); }}, 'Cadastrar telefone'));
      }
      act.append(h('button', {type:'button', class:'btn sm', onclick: () => { saveShortLink(code, linkData); copy(msg, 'Mensagem copiada'); }}, 'Copiar texto'));
      list.append(h('div', {class:'wa-row' + (sent ? ' sent' : '')},
        h('div', {class:'nm'}, f.nome, sent ? h('span', {class:'pill ok', style:'margin-left:8px'}, '✓ enviada ' + new Date(sent).toLocaleString('pt-BR', {day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'})) : null),
        h('div', {class:'ds'}, sh.map(s => [DIA[parse(s.data).getDay()] + ' ' + fmtDM(parse(s.data)) + ' (' + (s.funcao || '—') + ', ' + timeRange(s) + ') ', confirmPill(s) || h('span', {class:'pill pend'}, '⏳ aguardando'), '  ']).flat(), (phone.length >= 10 ? ' · ' + phoneFmt(phone) : ' · sem telefone')),
        act));
    });
  }
  async function markConfirmSent(wk, id){
    const k = wk + '_' + id, at = new Date().toISOString();
    state.confirmacoes[k] = at; setTimeout(renderWaList, 300);
    try { if (db) await db.collection('confirmacoes').doc(k).set({ semana: wk, freelaId: id, enviadoEm: at }); } catch(e){}
  }
  $('waBtn').onclick = () => { renderWaList(); openModal('waModal'); syncTally(false); };
  $('waRefresh').onclick = () => syncTally(true);
  // busca respostas ao abrir e a cada 2 minutos com a página visível
  setInterval(() => { if (document.visibilityState === 'visible') syncTally(false); }, 120000);

  // ---------- notificações push (confirmou / não vai / sem resposta) ----------
  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const swReady = pushSupported ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null) : Promise.resolve(null);
  async function pushApi(body){
    const response = await fetch('/api/push', {
      method:'POST', headers:{'Content-Type':'application/json', 'Authorization':'Bearer ' + await currentAccessToken()}, body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Não foi possível concluir. Tente de novo.');
    return result;
  }
  async function currentPushSub(){ const reg = await swReady; return reg ? reg.pushManager.getSubscription() : null; }
  function b64ToBytes(b64){ const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, c => c.charCodeAt(0)); }
  async function renderNotif(){
    const st = $('notifState'), toggle = $('notifToggle'), test = $('notifTest');
    const sub = await currentPushSub();
    const perm = pushSupported ? Notification.permission : 'unsupported';
    $('notifIos').classList.toggle('hidden', !(isIos && !isStandalone));
    $('notifDot').classList.toggle('hidden', !(pushSupported && !sub && perm !== 'denied'));
    test.classList.toggle('hidden', !sub);
    toggle.classList.toggle('hidden', !pushSupported || perm === 'denied');
    toggle.textContent = sub ? 'Desativar neste aparelho' : 'Ativar neste aparelho';
    toggle.className = 'btn ' + (sub ? '' : 'primary');
    let cls = '', text;
    if (!pushSupported) { cls = 'warn'; text = isIos && !isStandalone ? 'Para receber no iPhone, adicione o app à Tela de Início primeiro.' : 'Este navegador não aceita notificações.'; }
    else if (perm === 'denied') { cls = 'warn'; text = 'As notificações estão bloqueadas para este site. Libere nas configurações do navegador e volte aqui.'; }
    else if (sub) { cls = 'on'; text = '🔔 Ativas neste aparelho.'; }
    else text = 'Desativadas neste aparelho.';
    st.className = 'notif-state' + (cls ? ' ' + cls : ''); st.textContent = text;
  }
  $('notifBtn').onclick = () => { renderNotif(); openModal('notifModal'); };
  $('notifToggle').onclick = async () => {
    const btn = $('notifToggle'); btn.disabled = true;
    try {
      const sub = await currentPushSub();
      if (sub) {
        await pushApi({ action:'unsubscribe', endpoint: sub.endpoint }).catch(() => {});
        await sub.unsubscribe();
        toast('Notificações desativadas');
      } else {
        if (await Notification.requestPermission() !== 'granted') throw new Error('Permissão de notificação negada.');
        const reg = await swReady; if (!reg) throw new Error('Não foi possível preparar as notificações neste navegador.');
        const { publicKey } = await pushApi({ action:'key' });
        const created = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
        await pushApi({ action:'subscribe', subscription: created.toJSON() });
        toast('Notificações ativadas 🔔');
      }
    } catch (err) { toast(err.message || 'Não foi possível alterar as notificações.'); }
    btn.disabled = false; renderNotif();
  };
  $('notifTest').onclick = async () => {
    const sub = await currentPushSub(); if (!sub) return renderNotif();
    try { await pushApi({ action:'test', endpoint: sub.endpoint }); toast('Teste enviado'); }
    catch (err) { toast(err.message); renderNotif(); }
  };
  // Ao entrar, liga este aparelho à conta atual (caso outra pessoa tenha usado o mesmo navegador).
  async function refreshPushOwner(){
    const sub = await currentPushSub().catch(() => null);
    if (sub) pushApi({ action:'subscribe', subscription: sub.toJSON() }).catch(() => {});
    renderNotif();
  }
  // Toque na notificação: ?empresa=<id>&escala=<id> abre a empresa e o turno.
  const deepLink = (() => { const q = new URLSearchParams(location.search); return { empresa: q.get('empresa'), escala: q.get('escala') }; })();
  if (deepLink.empresa || deepLink.escala) history.replaceState(null, '', location.pathname + location.hash);
  function openDeepShift(){
    const id = deepLink.escala; if (!id) return; deepLink.escala = null;
    const s = state.escalas[id]; if (!s) return toast('Esse turno não existe mais.');
    calMode = 'semana'; viewWeek = mondayOf(parse(s.data)); renderCalendar(); showTab('calendario');
    openShiftOrReplace(id);
  }
  if (pushSupported) navigator.serviceWorker.addEventListener('message', e => {
    if (!e.data || e.data.type !== 'open-url') return;
    const q = new URL(e.data.url).searchParams;
    if (q.get('empresa') && q.get('empresa') !== companyId) { try { localStorage.setItem('tratto.company', q.get('empresa')); } catch(err){} location.href = e.data.url; return; }
    deepLink.escala = q.get('escala'); if (state.loadedE) openDeepShift();
  });
  $('waGroupBtn').onclick = () => {
    const ws = waWeekStart(), txt = buildWhatsApp(ws);
    $('wgTitle').textContent = 'Escala de ' + fmtDM(ws) + ' a ' + fmtDM(addDays(ws, 6));
    $('wgText').value = txt;
    $('wgOpen').href = 'https://api.whatsapp.com/send?text=' + encodeURIComponent(txt);
    openModal('waGroupModal');
  };
  $('wgCopy').onclick = async () => {
    try { await navigator.clipboard.writeText($('wgText').value); toast('Escala copiada — cole no grupo'); }
    catch(e){ $('wgText').focus(); $('wgText').select(); toast('Selecionei o texto — copie com Ctrl+C / Copiar'); }
  };

  // ---------- análises ----------
  let anFrom = new Date(today.getFullYear(), today.getMonth(), 1);
  let anTo = new Date(today.getFullYear(), today.getMonth()+1, 0);
  let anPreset = 'mes';
  function setPreset(p){
    anPreset = p;
    const y = today.getFullYear(), mo = today.getMonth();
    if (p === 'mes'){ anFrom = new Date(y, mo, 1); anTo = new Date(y, mo+1, 0); }
    else if (p === 'mesant'){ anFrom = new Date(y, mo-1, 1); anTo = new Date(y, mo, 0); }
    else if (p === '30'){ anFrom = addDays(today, -29); anTo = new Date(today); }
    else if (p === '90'){ anFrom = addDays(today, -89); anTo = new Date(today); }
    else if (p === 'ano'){ anFrom = new Date(y, 0, 1); anTo = new Date(y, 11, 31); }
    renderAnalises();
  }
  $('anPresets').addEventListener('click', e => { const b = e.target.closest('button[data-p]'); if (b) setPreset(b.dataset.p); });
  $('anFrom').addEventListener('change', () => { if ($('anFrom').value){ anFrom = parse($('anFrom').value); anPreset = null; renderAnalises(); } });
  $('anTo').addEventListener('change', () => { if ($('anTo').value){ anTo = parse($('anTo').value); anPreset = null; renderAnalises(); } });

  const tipEl = $('tip');
  document.addEventListener('mouseover', e => { const t = e.target.closest('[data-tip]'); if (!t){ tipEl.classList.remove('show'); return; } tipEl.textContent = t.getAttribute('data-tip'); tipEl.classList.add('show'); });
  document.addEventListener('mousemove', e => { if (!tipEl.classList.contains('show')) return;
    const w = tipEl.offsetWidth, hh = tipEl.offsetHeight; let x = e.clientX + 12, y = e.clientY - hh - 10;
    if (x + w > innerWidth - 8) x = e.clientX - w - 12; if (y < 8) y = e.clientY + 16; tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px'; });

  function hbars(rows){ // rows: {label, value, sub, tip}
    const max = Math.max(1, ...rows.map(r => r.value));
    return rows.map(r => h('div', {class:'hbar', 'data-tip': r.tip},
      h('div', {class:'lab'}, r.label),
      h('div', {class:'track'}, h('div', {class:'fill', style:'width:' + (r.value / max * 100) + '%' + (r.value ? '' : ';background:var(--line)')})),
      h('div', {class:'val'}, money(r.value), ' ', h('small', null, r.sub))));
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function sv(tag, attrs){ const el = document.createElementNS(SVGNS, tag); for (const k in attrs) el.setAttribute(k, attrs[k]); return el; }
  function roleColor(r){ return r === 'Cozinha' ? 'var(--c-coz)' : r === 'Salão' ? 'var(--c-sal)' : r === 'Bar' ? 'var(--c-bar)' : 'var(--c-out)'; }
  function pieChart(rows, total){
    const svg = sv('svg', {viewBox:'0 0 200 200', role:'img', 'aria-label':'Pizza do valor por função'});
    const data = rows.filter(r => r.value > 0);
    const cx = 100, cy = 100, R = 92;
    if (!total){ svg.append(sv('circle', {cx, cy, r:R, fill:'var(--line)'})); }
    else if (data.length === 1){ const c = sv('circle', {cx, cy, r:R, fill: roleColor(data[0].label)}); c.setAttribute('data-tip', data[0].tip); svg.append(c); }
    else {
      let a0 = -Math.PI / 2;
      data.forEach(r => {
        const a1 = a0 + r.value / total * Math.PI * 2;
        const x0 = cx + R*Math.cos(a0), y0 = cy + R*Math.sin(a0), x1 = cx + R*Math.cos(a1), y1 = cy + R*Math.sin(a1);
        const path = sv('path', {d: 'M'+cx+','+cy+' L'+x0+','+y0+' A'+R+','+R+' 0 '+((a1-a0) > Math.PI ? 1 : 0)+' 1 '+x1+','+y1+' Z', fill: roleColor(r.label)});
        path.setAttribute('data-tip', r.tip);
        svg.append(path); a0 = a1;
      });
    }
    const leg = h('div', {class:'pie-leg'}, rows.map(r => h('div', {class:'it'},
      h('i', {style:'background:' + roleColor(r.label)}),
      h('span', null, r.label + ' ', h('b', null, (total ? Math.round(r.value / total * 100) : 0) + '%')),
      h('small', null, money(r.value) + ' ' + r.sub))));
    return h('div', {class:'pie-wrap'}, svg, leg);
  }
  const AN_TO = ['fernando.zippy4@gmail.com', 'joao.zippy@gmail.com'];
  const AN_CC = ['pedrot.zippy@gmail.com'];
  let armedAn = null; const anSent = {};
  function buildAnalysisEmail(d){
    const per = fmtDM(parse(d.a)) + '/' + d.a.slice(0,4) + ' a ' + fmtDM(parse(d.b)) + '/' + d.b.slice(0,4);
    const th = 'style="border:1px solid #cfcfcf;padding:6px 10px;background:#f2f2f2;text-align:left;font-weight:bold"';
    const td = 'style="border:1px solid #cfcfcf;padding:6px 10px;text-align:left"';
    const tdr = 'style="border:1px solid #cfcfcf;padding:6px 10px;text-align:right;white-space:nowrap"';
    const h3 = t => '<p style="margin:24px 0 8px;font-size:15px"><b>' + esc(t) + '</b></p>';
    const bars = (rows, color, lab) => { const mx = Math.max(1, ...rows.map(r => r.value));
      return '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px"><tbody>' + rows.map(r =>
        '<tr><td style="padding:4px 12px 4px 0;white-space:nowrap">' + esc(lab ? lab(r) : r.label) + '</td>' +
        '<td style="padding:4px 0;width:270px"><div style="background:' + (r.color || color) + ';height:16px;width:' + Math.max(r.value ? 3 : 1, Math.round(r.value / mx * 260)) + 'px;border-radius:0 4px 4px 0"></div></td>' +
        '<td style="padding:4px 0 4px 10px;white-space:nowrap"><b>' + esc(money(r.value)) + '</b> <span style="color:#777">' + esc(r.sub || '') + '</span></td></tr>').join('') + '</tbody></table>'; };
    const kpi = (l, v) => '<td style="padding:10px 14px;border:1px solid #e2ddd5;border-radius:8px;background:#faf8f5"><div style="font-size:11px;color:#777;text-transform:uppercase">' + esc(l) + '</div><div style="font-size:18px;font-weight:bold;margin-top:2px">' + esc(v) + '</div></td>';
    const roleTot = d.roleRows.reduce((n,r) => n + r.value, 0);
    const roleRows = d.roleRows.map(r => Object.assign({}, r, { color: r.label === 'Cozinha' ? '#a0784a' : r.label === 'Salão' ? '#7b5cc9' : '#8a8178', sub: '· ' + (roleTot ? Math.round(r.value / roleTot * 100) : 0) + '% ' + r.sub }));
    const weekRows = d.wkKeys.map(k => ({ label: 'Seg ' + fmtDM(parse(k)), value: d.weeks[k] || 0, sub: '' }));
    const html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222">' +
      '<p>Olá, tudo bem?</p><p>Seguem as análises dos freelas da ' + esc(companyName) + ' de <b>' + esc(per) + '</b>.</p>' +
      '<table cellspacing="6" style="border-collapse:separate"><tr>' + kpi('Valor investido', money(d.total) + (d.cashTot ? ' (' + money(d.cashTot) + ' no caixa)' : '')) + kpi('Turnos', String(d.turnos)) + kpi('Custo médio/turno', d.media != null ? money(d.media) : '—') + '</tr><tr>' +
      kpi('Freelas diferentes', String(d.people)) + kpi('Taxa de presença', d.rate == null ? '—' : d.rate + '%') + kpi('Faltas', String(d.no)) + '</tr></table>' +
      (d.semValor || d.pend ? '<p style="color:#777;font-size:12px">' + esc([d.semValor ? d.semValor + ' turno(s) sem valor ficaram fora das somas' : '', d.pend ? d.pend + ' turno(s) sem confirmação de presença' : ''].filter(Boolean).join(' · ')) + '. Faltas não entram no valor investido.</p>' : '<p style="color:#777;font-size:12px">Faltas não entram no valor investido.</p>') +
      h3('Investido por dia da semana') + bars(d.dowRows, '#a8472f') +
      h3('Investido por função') + bars(roleRows, '#a8472f') +
      h3('Investido por semana (segunda de pagamento)') + bars(weekRows, '#a8472f') +
      h3('Presenças e faltas') + '<p style="margin:0 0 8px">' + d.yes + ' compareceram · ' + d.no + ' faltaram' + (d.pend ? ' · ' + d.pend + ' a confirmar' : '') + '</p>' +
      (d.fRows.length ? '<table style="border-collapse:collapse;font-size:13px"><thead><tr>' + ['Freela','Marcado','Veio','Faltou','Presença'].map(c => '<th ' + th + '>' + c + '</th>').join('') + '</tr></thead><tbody>' +
        d.fRows.map(x => '<tr><td ' + td + '>' + esc(freelaName(x.id)) + '</td><td ' + tdr + '>' + x.m + '</td><td ' + tdr + '>' + x.y + '</td><td ' + (x.n ? 'style="border:1px solid #cfcfcf;padding:6px 10px;text-align:right;color:#c0392b;font-weight:bold"' : tdr) + '>' + x.n + '</td><td ' + tdr + '>' + ((x.y + x.n) ? Math.round(x.y / (x.y + x.n) * 100) + '%' : '—') + '</td></tr>').join('') + '</tbody></table>' : '') +
      h3('Quem mais trabalhou') +
      (d.vRows.length ? '<table style="border-collapse:collapse;font-size:13px"><thead><tr>' + ['Freela','Turnos','Cozinha','Salão','Valor'].map(c => '<th ' + th + '>' + c + '</th>').join('') + '</tr></thead><tbody>' +
        d.vRows.map(x => '<tr><td ' + td + '>' + esc(freelaName(x.id)) + '</td><td ' + tdr + '>' + x.t + '</td><td ' + tdr + '>' + x.c + '</td><td ' + tdr + '>' + x.z + '</td><td ' + tdr + '>' + esc(money(x.v)) + '</td></tr>').join('') + '</tbody></table>' : '') +
      '<p style="margin-top:24px">Abraço,<br>' + esc(senderName) + '</p></div>';
    const text = 'Olá, tudo bem?\n\nSeguem as análises dos freelas da ' + companyName + ' de ' + per + '.\n\n' +
      'Valor investido: ' + money(d.total) + '\nTurnos: ' + d.turnos + '\nCusto médio por turno: ' + (d.media != null ? money(d.media) : '—') + '\nFreelas diferentes: ' + d.people + '\nTaxa de presença: ' + (d.rate == null ? '—' : d.rate + '%') + '\nFaltas: ' + d.no + '\n\n' +
      'Investido por dia da semana\n' + d.dowRows.map(r => r.label + ': ' + money(r.value) + ' ' + r.sub).join('\n') + '\n\n' +
      'Investido por função\n' + roleRows.map(r => r.label + ': ' + money(r.value) + ' ' + r.sub).join('\n') + '\n\n' +
      'Investido por semana\n' + weekRows.map(r => r.label + ': ' + money(r.value)).join('\n') + '\n\n' +
      'Presenças e faltas: ' + d.yes + ' compareceram, ' + d.no + ' faltaram\n' + d.fRows.map(x => freelaName(x.id) + ': ' + x.m + ' marcado(s), ' + x.y + ' veio, ' + x.n + ' faltou').join('\n') + '\n\n' +
      'Quem mais trabalhou\n' + d.vRows.map(x => freelaName(x.id) + ': ' + x.t + ' turno(s), ' + money(x.v)).join('\n') + '\n\nAbraço,\n' + senderName;
    return { subject: 'Análise de freelas ' + companyName + ' – ' + per, html, text };
  }
  async function sendAnalysis(mail, key, btn){
    if (armedAn !== key){
      armedAn = key; btn.textContent = 'Confirmar envio';
      setTimeout(() => { if (armedAn === key){ armedAn = null; if (btn.isConnected) btn.textContent = 'Enviar análises por e-mail'; } }, 5000);
      return;
    }
    armedAn = null; btn.disabled = true; btn.textContent = 'Enviando…';
    try {
      await sendMail('analysis', mail);
      anSent[key] = new Date().toLocaleTimeString('pt-BR', {hour:'2-digit', minute:'2-digit'});
      toast('Análises enviadas para o Fernando e o João'); renderAnalises();
    } catch(err){
      toast('Não foi possível enviar o e-mail. Verifique a integração e tente de novo.');
      btn.disabled = false; btn.textContent = 'Enviar análises por e-mail';
    }
  }
  function renderAnalises(){
    document.querySelectorAll('#anPresets button').forEach(b => b.classList.toggle('on', b.dataset.p === anPreset));
    $('anFrom').value = ymd(anFrom); $('anTo').value = ymd(anTo);
    const body = $('anBody'); body.textContent = '';
    const a = ymd(anFrom), b = ymd(anTo);
    const inRange = shiftsList().filter(s => s.data >= a && s.data <= b);
    if (!inRange.length){ body.append(h('div', {class:'empty'}, state.loadedE ? 'Nenhum freela marcado nesse período.' : '')); return; }
    const worked = inRange.filter(s => !isMiss(s));
    const withVal = worked.filter(s => s.valor != null);
    const total = withVal.reduce((n,s) => n + s.valor, 0);
    const yes = inRange.filter(s => s.presenca === 'compareceu').length;
    const no = inRange.filter(isMiss).length;
    const pend = inRange.filter(s => !s.presenca && isPast(s)).length;
    const fut = inRange.filter(s => !s.presenca && !isPast(s)).length;
    const people = new Set(worked.map(s => s.freelaId)).size;
    const rate = (yes + no) ? Math.round(yes / (yes + no) * 100) : null;
    const cashTot = withVal.reduce((n,s) => n + cashPart(s), 0);
    const semValor = worked.length - withVal.length;

    body.append(h('div', {class:'stats'},
      h('div', {class:'stat'}, h('div', {class:'l'}, 'Valor investido'), h('div', {class:'v'}, money(total)), cashTot ? h('div', {class:'sub'}, money(cashTot) + ' pagos no caixa') : null),
      h('div', {class:'stat'}, h('div', {class:'l'}, 'Turnos'), h('div', {class:'v'}, worked.length)),
      h('div', {class:'stat'}, h('div', {class:'l'}, 'Custo médio por turno'), h('div', {class:'v'}, withVal.length ? money(total / withVal.length) : '—')),
      h('div', {class:'stat'}, h('div', {class:'l'}, 'Freelas diferentes'), h('div', {class:'v'}, people)),
      h('div', {class:'stat'}, h('div', {class:'l'}, 'Taxa de presença'), h('div', {class:'v'}, rate == null ? '—' : rate + '%'))
    ));
    const notes = [];
    if (semValor) notes.push(semValor + ' turno' + (semValor>1?'s':'') + ' sem valor (fora das somas)');
    if (pend) notes.push(pend + ' turno' + (pend>1?'s':'') + ' sem confirmação de presença');
    if (fut) notes.push(fut + ' turno' + (fut>1?'s':'') + ' futuro' + (fut>1?'s':'') + ' já incluído' + (fut>1?'s':'') + ' no valor');
    if (notes.length) body.append(h('div', {class:'sub', style:'margin-top:-4px'}, notes.join(' · ') + '. Faltas não entram no valor investido.'));

    const grid = h('div', {class:'an-grid'}); body.append(grid);

    // por dia da semana
    const order = [1,2,3,4,5,6,0];
    const dowRows = order.map(d => {
      const ss = withVal.filter(s => parse(s.data).getDay() === d);
      const v = ss.reduce((n,s) => n + s.valor, 0);
      const days = new Set(ss.map(s => s.data)).size;
      const miss = inRange.filter(s => isMiss(s) && parse(s.data).getDay() === d).length;
      return { label: DIA[d], value: v, sub: '· ' + ss.length + ' turno' + (ss.length===1?'':'s'),
        tip: DIA[d] + ': ' + money(v) + ' em ' + ss.length + ' turno' + (ss.length===1?'':'s') + (days ? ' · média de ' + money(v/days) + ' por ' + DIA[d].toLowerCase() : '') + (miss ? ' · ' + miss + ' falta' + (miss>1?'s':'') : '') };
    });
    grid.append(h('div', {class:'an-card'}, h('h3', null, 'Investido por dia da semana'), h('div', {class:'cap'}, 'Soma dos valores dos turnos, sem as faltas'), hbars(dowRows)));

    // por função
    const roles = [...new Set(['Cozinha','Salão', ...worked.map(s => s.funcao).filter(Boolean)])];
    const roleRows = roles.map(r => {
      const ss = withVal.filter(s => s.funcao === r);
      const v = ss.reduce((n,s) => n + s.valor, 0);
      return { label: r, value: v, sub: '· ' + ss.length + ' turno' + (ss.length===1?'':'s'),
        tip: r + ': ' + money(v) + ' · ' + ss.length + ' turnos' + (ss.length ? ' · média ' + money(v/ss.length) + ' por turno' : '') + (total ? ' · ' + Math.round(v/total*100) + '% do total' : '') };
    });
    grid.append(h('div', {class:'an-card'}, h('h3', null, 'Investido por função'), h('div', {class:'cap'}, 'Divisão do valor entre Cozinha e Salão'), pieChart(roleRows, total)));

    // por semana de pagamento
    const weeks = {};
    withVal.forEach(s => { const k = ymd(payDayFor(s.data)); weeks[k] = (weeks[k]||0) + s.valor; });
    const wkKeys = []; for (let m = payDayFor(a); m <= payDayFor(b); m = addDays(m, 7)) wkKeys.push(ymd(m));
    const wmax = Math.max(1, ...wkKeys.map(k => weeks[k]||0));
    grid.append(h('div', {class:'an-card'}, h('h3', null, 'Investido por semana'), h('div', {class:'cap'}, 'Agrupado pela segunda-feira de pagamento'),
      h('div', {class:'vbars'}, wkKeys.map(k => h('div', {class:'col', 'data-tip': 'Pagamento seg ' + fmtDM(parse(k)) + ': ' + money(weeks[k]||0)},
        h('div', {class:'bar', style:'height:' + ((weeks[k]||0) / wmax * 100) + '%' + (weeks[k] ? '' : ';background:var(--line)')})))),
      h('div', {class:'vlabels'}, wkKeys.map(k => h('span', null, fmtDM(parse(k)))))));

    // presença
    const tot = yes + no + pend;
    const seg = (n, color, label) => n ? h('div', {style:'flex:' + n + ';background:' + color, 'data-tip': label + ': ' + n + ' (' + Math.round(n/tot*100) + '%)'}) : null;
    const byF = {};
    inRange.filter(s => s.presenca || isPast(s)).forEach(s => { const x = byF[s.freelaId] = byF[s.freelaId] || {id:s.freelaId, m:0, y:0, n:0, v:0}; x.m++; if (s.presenca === 'compareceu') x.y++; if (isMiss(s)) x.n++; if (!isMiss(s) && s.valor != null) x.v += s.valor; });
    const fRows = Object.values(byF).sort((p,q) => q.n - p.n || q.v - p.v);
    grid.append(h('div', {class:'an-card'}, h('h3', null, 'Presenças e faltas'), h('div', {class:'cap'}, 'Turnos que já aconteceram no período'),
      tot ? h('div', {class:'stack'}, seg(yes, 'var(--ok)', 'Compareceram'), seg(no, '#c0392b', 'Faltaram'), seg(pend, 'var(--warn)', 'A confirmar')) : h('div', {class:'sub'}, 'Nenhum turno passado no período.'),
      h('div', {class:'legend'}, h('span', null, h('i', {style:'background:var(--ok)'}), 'Compareceram ' + yes), h('span', null, h('i', {style:'background:#c0392b'}), 'Faltaram ' + no), pend ? h('span', null, h('i', {style:'background:var(--warn)'}), 'A confirmar ' + pend) : null),
      fRows.length ? h('div', {style:'overflow-x:auto;margin-top:8px'}, h('table', {class:'hist'},
        h('thead', null, h('tr', null, ['Freela','Marcado','Veio','Faltou','Presença'].map(c => h('th', null, c)))),
        h('tbody', null, fRows.map(x => h('tr', {class:'click', onclick: () => { showTab('freelas'); openDetail(x.id); }},
          h('td', null, freelaName(x.id)), h('td', null, x.m), h('td', null, x.y), h('td', null, x.n ? h('span', {class:'pill bad'}, x.n) : '0'),
          h('td', null, (x.y + x.n) ? Math.round(x.y / (x.y + x.n) * 100) + '%' : '—')))))) : null));

    // ranking por valor
    const byV = {};
    withVal.forEach(s => { const x = byV[s.freelaId] = byV[s.freelaId] || {id:s.freelaId, v:0, t:0, c:0, z:0}; x.v += s.valor; x.t++; if (s.funcao === 'Cozinha') x.c++; else if (s.funcao === 'Salão') x.z++; });
    const vRows = Object.values(byV).sort((p,q) => q.v - p.v).slice(0, 10);
    grid.append(h('div', {class:'an-card'}, h('h3', null, 'Quem mais trabalhou'), h('div', {class:'cap'}, 'Top 10 por valor recebido no período'),
      h('div', {style:'overflow-x:auto'}, h('table', {class:'hist'},
        h('thead', null, h('tr', null, ['Freela','Turnos','Cozinha','Salão','Valor'].map(c => h('th', null, c)))),
        h('tbody', null, vRows.map(x => h('tr', {class:'click', onclick: () => { showTab('freelas'); openDetail(x.id); }},
          h('td', null, freelaName(x.id)), h('td', null, x.t), h('td', null, x.c), h('td', null, x.z), h('td', {style:'white-space:nowrap'}, money(x.v)))))))));

    // e-mail com as análises
    const anMail = buildAnalysisEmail({ a, b, total, cashTot, turnos: worked.length, media: withVal.length ? total / withVal.length : null, people, rate, yes, no, pend, semValor, dowRows, roleRows, wkKeys, weeks, fRows, vRows });
    const anKey = 'an|' + a + '|' + b;
    const anBtn = h('button', {type:'button', class:'btn primary', onclick: () => sendAnalysis(anMail, anKey, anBtn)}, armedAn === anKey ? 'Confirmar envio' : 'Enviar análises por e-mail');
    body.append(h('div', {class:'email-actions', style:'border:1px solid var(--line);border-radius:12px;margin-top:16px'},
      anBtn, h('span', {class:'sub'}, 'Para ' + AN_TO.join(' e ') + ' · Cc ' + AN_CC.join(', ') + ' · período ' + fmtDM(anFrom) + '/' + anFrom.getFullYear() + ' a ' + fmtDM(anTo) + '/' + anTo.getFullYear()),
      anSent[anKey] ? h('span', {class:'pill ok'}, '✓ enviado às ' + anSent[anKey]) : null));
  }

  // ---------- modal helpers ----------
  function openModal(id){ $(id).classList.add('open'); }
  function closeModal(id){ $(id).classList.remove('open'); }
  document.querySelectorAll('.modal-bg').forEach(bg => {
    bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-close]')) closeModal(bg.id); });
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') document.querySelectorAll('.modal-bg.open').forEach(m => closeModal(m.id)); });

  function handleWriteError(err){
    const code = err && err.code;
    if (code === 'invalid_argument') toast('Você não tem permissão para editar');
    else if (code === 'quota_exceeded') toast('Limite de armazenamento atingido');
    else toast('Não foi possível salvar — tente de novo');
  }

  function renderAll(){ renderCalendar(); renderFreelas(); renderPayments(); renderAnalises(); renderStaff(); }

  // ---------- equipe fixa (team.js) ----------
  // Freelas marcados no Calendário também contam para o mínimo por setor.
  function freelasOn(date){
    return shiftsList().filter(s => s.data === date && !isMiss(s) && s.confirmacao !== 'nao' && s.funcao && /^\d\d:\d\d$/.test(s.inicio || '') && /^\d\d:\d\d$/.test(s.fim || '') && s.inicio !== s.fim)
      .map(s => ({ nome: freelaName(s.freelaId), setor: s.funcao, per: [{ini: s.inicio, fim: s.fim}], h: s.inicio + '–' + s.fim, freela: true }));
  }
  // Abre o Calendário já marcando um freela no dia e na função que está faltando.
  function callFreela(date, role){
    closeModal('dynModal');
    showTab('calendario');
    openShift(null, date);
    fillRoles(ROLES.includes(role) ? role : '');
  }
  const teamCtx = {
    h, $, appendAll, toast, copy, hhmm, phoneFmt, phoneDigits, firstName, state,
    openModal, closeModal, handleWriteError, showTab, freelasOn, callFreela,
    db: () => db, settings: () => companySettings(), who: () => senderName,
    isAdmin: () => isCompanyAdmin, saveSettings: saveCompanySettings, api: staffApi
  };
  // Grava só as chaves informadas em settings da empresa (só admin: o banco recusa os demais).
  async function saveCompanySettings(patch){
    const c = companies.find(x => x.id === companyId);
    if (!c) throw new Error('Empresa não encontrada');
    const settings = Object.assign({}, c.settings, patch);
    const {error} = await supabase.from('tratto_companies').update({settings}).eq('id', companyId);
    if (error) throw error;
    c.settings = settings;
    renderAll();
  }
  async function staffApi(path, body){
    const response = await fetch(path, {
      method:'POST',
      headers:{'Content-Type':'application/json', 'Authorization':'Bearer ' + await currentAccessToken()},
      body:JSON.stringify(Object.assign({companyId}, body))
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Não foi possível concluir. Tente de novo.');
    return result;
  }
  const team = createTeam(teamCtx);
  const ponto = createPonto(teamCtx, team);
  teamCtx.monthStats = id => ponto.monthStats(id);
  teamCtx.openPerson = id => ponto.openPerson(id);
  // "Hoje" mostra atrasos e quem está em pausa: atualiza a cada minuto enquanto está aberto
  setInterval(() => { if (db && !$('view-ponto').classList.contains('hidden') && !$('dynModal').classList.contains('open')) ponto.render(); }, 60000);
  function renderStaff(){
    team.renderFixos();
    ponto.render();
    const n = { fixos: team.counts().fixos, freelas: Object.values(state.freelas).filter(isActive).length };
    $('nFixos').textContent = n.fixos || ''; $('nFreelas').textContent = n.freelas || '';
    document.querySelectorAll('[data-count]').forEach(el => { el.textContent = n[el.dataset.count] || ''; });
  }

  // ---------- init ----------
  showTab(location.hash.slice(1));
  renderAll();

  async function currentAccessToken(){
    const {data:{session}, error} = await supabase.auth.getSession();
    if (error) throw error;
    if (!session) throw new Error('Sua sessão expirou. Entre novamente.');
    return session.access_token;
  }
  async function sendMail(kind, mail){
    const response = await fetch('/api/email', {
      method:'POST',
      headers:{'Content-Type':'application/json', 'Authorization':'Bearer ' + await currentAccessToken()},
      body:JSON.stringify({companyId, kind, subject:mail.subject, text:mail.text, html:mail.html})
    });
    if (!response.ok){
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || 'Não foi possível enviar o e-mail');
    }
    return response.json();
  }
  const COLLECTIONS = ['freelas','escalas','recusas','confirmacoes','envios','links','fixos','turnos','ponto'];
  // Every read and write is scoped to one company. The database (RLS) enforces the same
  // rule, so even a tampered browser cannot read or change another company's documents.
  function createDb(client, company){
    if (!company) throw new Error('Empresa não selecionada');
    // O Supabase não entrega avisos de exclusão em canais filtrados por empresa: depois de
    // apagar, quem escuta a coleção recarrega na hora (refresh). Ao voltar para a aba, todas recarregam.
    const reloaders = {};
    const reload = name => (reloaders[name] || new Set()).forEach(fn => fn());
    const onVisible = () => { if (document.visibilityState === 'visible') Object.keys(reloaders).forEach(reload); };
    document.addEventListener('visibilitychange', onVisible);
    return {
      close(){ document.removeEventListener('visibilitychange', onVisible); },
      collection(name){
        if (!COLLECTIONS.includes(name)) throw new Error('Coleção não permitida');
        async function snapshot(callback){
          const rows = [];
          for (let from = 0; ; from += 1000){
            const {data,error} = await client.from('tratto_documents').select('id,data')
              .eq('company_id',company).eq('collection',name).order('id').range(from, from + 999);
            if (error) throw error;
            rows.push(...data);
            if (data.length < 1000) break;
          }
          callback({docs:rows.map(row => ({id:row.id,data:() => row.data})),metadata:{fromCache:false}});
        }
        return {
          onSnapshot(callback,onError){
            let active = true;
            const channel = client.channel('tratto-' + name + '-' + Math.random().toString(36).slice(2))
              .on('postgres_changes',{event:'*',schema:'public',table:'tratto_documents',filter:'company_id=eq.' + company},payload => {
                const row = payload.new && payload.new.collection ? payload.new : payload.old;
                if (row && row.collection && row.collection !== name) return;
                snapshot(callback).catch(error => { if (active && onError) onError(error); });
              })
              .subscribe((status,error) => {
                if (status === 'CHANNEL_ERROR' && onError) onError(error || new Error('Realtime indisponível'));
              });
            const again = () => { if (active) snapshot(callback).catch(error => { if (active && onError) onError(error); }); };
            (reloaders[name] = reloaders[name] || new Set()).add(again);
            again();
            return () => { active = false; reloaders[name].delete(again); client.removeChannel(channel); };
          },
          refresh(){ reload(name); },
          doc(id){
            return {
              async set(value){
                const {error} = await client.from('tratto_documents').upsert({company_id:company,collection:name,id,data:value},{onConflict:'collection,id'});
                if (error) throw error;
              },
              async update(changes){
                const {error} = await client.rpc('merge_tratto_document',{target_company:company,target_collection:name,target_id:id,changes});
                if (error) throw error;
              },
              async delete(){
                const {error} = await client.from('tratto_documents').delete().eq('company_id',company).eq('collection',name).eq('id',id);
                if (error) throw error;
                reload(name);
              }
            };
          },
          async add(value){
            const id = crypto.randomUUID();
            const {error} = await client.from('tratto_documents').insert({company_id:company,collection:name,id,data:value});
            if (error) throw error;
            return {id};
          }
        };
      }
    };
  }
  const authScreen = $('authScreen'), appRoot = $('appRoot'), authMessage = $('authMessage');
  function showAuthMessage(message, isError, isOk){
    authMessage.textContent = message || '';
    authMessage.classList.toggle('err', !!isError);
    authMessage.classList.toggle('ok', !!isOk);
  }
  // Links from the invite / password-recovery e-mails land here with the session in the URL hash.
  const urlHash = new URLSearchParams(location.hash.slice(1));
  const linkType = urlHash.get('type');
  let needsPassword = linkType === 'invite' || linkType === 'recovery';
  const linkError = urlHash.get('error_code') || urlHash.get('error');
  let authMode = 'login';
  // modes: login | forgot | setpw | signup (public company sign-up) | newco (signed in, no company yet)
  function setAuthMode(mode){
    authMode = mode;
    const login = mode === 'login', forgot = mode === 'forgot', setpw = mode === 'setpw';
    const signup = mode === 'signup', newco = mode === 'newco';
    $('authCompanyField').classList.toggle('hidden', !signup && !newco);
    $('authNameField').classList.toggle('hidden', !signup);
    $('authEmailField').classList.toggle('hidden', setpw || newco);
    $('authPasswordField').classList.toggle('hidden', forgot || signup || newco);
    $('authConfirmField').classList.toggle('hidden', !setpw);
    $('authPasswordField').querySelector('label').textContent = setpw ? 'Nova senha' : 'Senha';
    $('authPassword').setAttribute('autocomplete', setpw ? 'new-password' : 'current-password');
    $('authSubmit').textContent = login ? 'Entrar' : forgot ? 'Enviar link' : signup ? 'Cadastrar empresa' : newco ? 'Criar empresa' : 'Salvar senha';
    $('authTitle').textContent = forgot ? 'Recuperar senha' : signup ? 'Cadastrar empresa' : newco ? 'Criar sua empresa'
      : linkType === 'invite' ? 'Criar sua senha' : 'Criar nova senha';
    $('authIntro').textContent = login ? 'Entre com seu e-mail e senha.'
      : forgot ? 'Informe seu e-mail para receber um link de nova senha.'
      : signup ? 'Cadastre sua empresa. Você vai receber um e-mail para criar a senha e será o administrador.'
      : newco ? 'Sua conta não participa de nenhuma empresa. Crie a sua ou peça um convite ao administrador de uma empresa.'
      : linkType === 'invite' ? 'Bem-vindo! Defina a senha que você vai usar para entrar no Turnô.'
      : 'Digite a nova senha duas vezes para confirmar.';
    $('authPassword').value = ''; $('authConfirm').value = '';
    showAuthMessage('');
    showAuthForm(true);
  }
  // Signed out: show the form. Signed in without access: hide it and offer "Sair".
  function showAuthForm(visible){
    $('authForm').classList.toggle('hidden', !visible);
    $('authIntro').classList.toggle('hidden', !visible);
    $('authForgot').classList.toggle('hidden', !visible || authMode !== 'login');
    $('authSignup').classList.toggle('hidden', !visible || authMode !== 'login');
    $('authBack').classList.toggle('hidden', !visible || !(authMode === 'forgot' || authMode === 'signup'));
    $('authTitle').classList.toggle('hidden', !visible || authMode === 'login');
    $('authLogout').classList.toggle('hidden', visible && authMode !== 'newco');
  }
  function showAuthScreen(){
    appRoot.classList.add('hidden');
    authScreen.classList.remove('hidden');
    closeModal('teamModal');
  }
  let activeUserId = null, subscriptionCleanups = [];
  let pendingUserId = null;
  function clearUserData(){
    state.freelas = {}; state.escalas = {}; state.envios = {};
    state.confirmacoes = {}; state.recusas = {};
    state.loadedF = false; state.loadedE = false;
  }
  function clearSubscriptions(){
    subscriptionCleanups.forEach(stop => stop());
    subscriptionCleanups = [];
    if (db && db.close) db.close();
  }
  async function startApp(session){
    if (!session){
      clearSubscriptions();
      activeUserId = null;
      pendingUserId = null;
      db = null;
      companyId = null; companyName = ''; companies = []; isCompanyAdmin = false;
      clearUserData();
      $('teamBtn').classList.add('hidden');
      $('companyBtn').classList.add('hidden');
      showAuthScreen();
      if (authMode === 'setpw' || authMode === 'newco') setAuthMode('login');
      showAuthForm(true);
      return;
    }
    if (needsPassword){
      clearSubscriptions();
      activeUserId = null;
      db = null;
      showAuthScreen();
      if (authMode !== 'setpw') setAuthMode('setpw');
      showAuthForm(true);
      return;
    }
    if (session.user.id === activeUserId && db) return;
    if (session.user.id === pendingUserId) return;
    clearSubscriptions();
    activeUserId = null;
    db = null;
    pendingUserId = session.user.id;
    // Companies this person belongs to (the database only returns their own memberships).
    const {data:memberships, error} = await supabase.from('tratto_members')
      .select('company_id, role, tratto_companies(id, name, settings)').eq('user_id', session.user.id);
    if (pendingUserId !== session.user.id) return;
    pendingUserId = null;
    if (error) throw error;
    companies = (memberships || []).filter(m => m.tratto_companies)
      .map(m => ({ id: m.company_id, role: m.role, name: m.tratto_companies.name, settings: m.tratto_companies.settings || {} }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    if (!companies.length){
      clearUserData();
      showAuthScreen();
      setAuthMode('newco');
      return;
    }
    let saved = null;
    try { saved = localStorage.getItem('tratto.company'); } catch(e){}
    if (deepLink.empresa && companies.some(c => c.id === deepLink.empresa)){
      saved = deepLink.empresa;
      try { localStorage.setItem('tratto.company', saved); } catch(e){}
    }
    const current = companies.find(c => c.id === saved) || companies[0];
    companyId = current.id; companyName = current.name; isCompanyAdmin = current.role === 'admin';
    renderCompanyPicker();
    activeUserId = session.user.id;
    senderName = session.user.user_metadata.name || session.user.user_metadata.full_name || session.user.email || senderName;
    $('teamBtn').classList.toggle('hidden', !isCompanyAdmin);
    $('companyBtn').classList.toggle('hidden', !isCompanyAdmin);
    authScreen.classList.add('hidden');
    appRoot.classList.remove('hidden');
    db = createDb(supabase, companyId);
    renderAll();
    refreshPushOwner();
    const timer = setTimeout(() => setStatus('Os dados estão demorando para carregar…', true), 10000);
    let gotF = false, gotE = false;
    const done = () => { if (gotF && gotE){ clearTimeout(timer); setStatus(''); } };
    subscriptionCleanups.push(db.collection('freelas').onSnapshot(snap => {
      const m = {}; snap.docs.forEach(d => { const x = d.data(); if (x && typeof x.nome === 'string') m[d.id] = x; });
      state.freelas = m; state.loadedF = true;
      if (!snap.metadata.fromCache){ gotF = true; done(); }
      renderAll();
    }, err => { clearTimeout(timer); setStatus('Erro ao carregar freelas.', true); }));
    subscriptionCleanups.push(db.collection('escalas').onSnapshot(snap => {
      const m = {}; snap.docs.forEach(d => { const x = d.data(); if (x && typeof x.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.data)) m[d.id] = x; });
      state.escalas = m; state.loadedE = true;
      if (!window.__tallySynced && !snap.metadata.fromCache){ window.__tallySynced = true; setTimeout(() => syncTally(false), 800); }
      if (!snap.metadata.fromCache){ gotE = true; done(); }
      renderAll();
      if (deepLink.escala) openDeepShift();
    }, err => { clearTimeout(timer); setStatus('Erro ao carregar escalas.', true); }));
    subscriptionCleanups.push(db.collection('recusas').onSnapshot(snap => {
      const m = {}; snap.docs.forEach(d => { const x = d.data(); if (x && x.freelaId) m[d.id] = x; });
      state.recusas = m; renderFreelas();
    }, err => setStatus('Erro ao carregar recusas.',true)));
    subscriptionCleanups.push(db.collection('confirmacoes').onSnapshot(snap => {
      const m = {}; snap.docs.forEach(d => { const x = d.data(); if (x && typeof x.enviadoEm === 'string') m[d.id] = x.enviadoEm; });
      state.confirmacoes = m; if ($('waModal').classList.contains('open')) renderWaList();
    }, err => setStatus('Erro ao carregar confirmações.',true)));
    const docMap = (snap, ok) => { const m = {}; snap.docs.forEach(d => { const x = d.data(); if (x && ok(x)) m[d.id] = x; }); return m; };
    subscriptionCleanups.push(db.collection('fixos').onSnapshot(snap => {
      state.fixos = docMap(snap, x => typeof x.nome === 'string'); renderStaff();
    }, err => setStatus('Erro ao carregar a equipe fixa.', true)));
    subscriptionCleanups.push(db.collection('turnos').onSnapshot(snap => {
      state.turnos = docMap(snap, x => typeof x.fixoId === 'string' && typeof x.data === 'string'); renderStaff();
    }, err => setStatus('Erro ao carregar a escala.', true)));
    subscriptionCleanups.push(db.collection('ponto').onSnapshot(snap => {
      state.ponto = docMap(snap, x => typeof x.fixoId === 'string' && typeof x.data === 'string'); renderStaff();
    }, err => setStatus('Erro ao carregar o ponto.', true)));
    subscriptionCleanups.push(db.collection('envios').onSnapshot(snap => {
      const m = {}; snap.docs.forEach(d => { const x = d.data(); if (x && typeof x.enviadoEm === 'string') m[d.id] = x; });
      state.envios = m; renderPayments();
    }, err => setStatus('Erro ao carregar registros de envio.',true)));
  }
  function authErrorMessage(error){
    const msg = (error && error.message) || '';
    if (/invalid login credentials/i.test(msg)) return 'E-mail ou senha incorretos.';
    if (/different from the old/i.test(msg)) return 'A nova senha precisa ser diferente da anterior.';
    if (/password/i.test(msg) && /(least|short|weak)/i.test(msg)) return 'A senha precisa ter pelo menos 8 caracteres.';
    if (/rate limit|too many|security purposes/i.test(msg)) return 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';
    return 'Não foi possível concluir. Tente novamente.';
  }
  $('authForgot').addEventListener('click', () => setAuthMode('forgot'));
  $('authSignup').addEventListener('click', () => setAuthMode('signup'));
  $('authBack').addEventListener('click', () => setAuthMode('login'));
  async function companiesCall(body, withAuth){
    const headers = {'Content-Type':'application/json'};
    if (withAuth) headers.Authorization = 'Bearer ' + await currentAccessToken();
    const response = await fetch('/api/companies', { method:'POST', headers, body:JSON.stringify(body) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Não foi possível concluir. Tente de novo.');
    return result;
  }
  // Switching company reloads the page, so nothing from the previous company stays in memory.
  function openCompany(id){
    try { localStorage.setItem('tratto.company', id); } catch(e){}
    history.replaceState(null, '', location.pathname + location.search);
    location.reload();
  }
  $('authForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!supabase) return showAuthMessage('O login ainda não está configurado.',true);
    const email = $('authEmail').value.trim().toLowerCase();
    const password = $('authPassword').value;
    const btn = $('authSubmit');
    if (authMode === 'signup' || authMode === 'newco'){
      const company = $('authCompany').value.trim(), name = $('authName').value.trim();
      if (company.length < 2) return showAuthMessage('Informe o nome da empresa.',true);
      if (authMode === 'signup' && name.length < 2) return showAuthMessage('Informe seu nome.',true);
      if (authMode === 'signup' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showAuthMessage('Informe um e-mail válido.',true);
      btn.disabled = true; showAuthMessage(authMode === 'signup' ? 'Cadastrando…' : 'Criando…');
      try {
        if (authMode === 'signup'){
          const result = await companiesCall({action:'signup', company, name, email, website:$('authWebsite').value});
          $('authCompany').value = ''; $('authName').value = '';
          showAuthMessage(result.message,false,true);
        } else {
          const result = await companiesCall({action:'create', company}, true);
          openCompany(result.company.id);
        }
      } catch(err){ showAuthMessage(err.message,true); }
      finally { btn.disabled = false; }
      return;
    }
    if (authMode !== 'setpw' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showAuthMessage('Informe um e-mail válido.',true);
    if (authMode !== 'forgot' && password.length < 8) return showAuthMessage('A senha precisa ter pelo menos 8 caracteres.',true);
    if (authMode === 'setpw' && password !== $('authConfirm').value) return showAuthMessage('As senhas não conferem.',true);
    btn.disabled = true;
    try {
      if (authMode === 'forgot'){
        showAuthMessage('Enviando…');
        const {error} = await supabase.auth.resetPasswordForEmail(email,{redirectTo:window.location.origin});
        if (error) throw error;
        showAuthMessage('Se este e-mail tiver acesso, você vai receber um link para criar uma nova senha.',false,true);
      } else if (authMode === 'setpw'){
        showAuthMessage('Salvando…');
        const {error} = await supabase.auth.updateUser({password});
        if (error) throw error;
        needsPassword = false;
        history.replaceState(null,'',location.pathname + location.search);
        setAuthMode('login');
        const {data:{session}} = await supabase.auth.getSession();
        await startApp(session);
      } else {
        showAuthMessage('Entrando…');
        const {error} = await supabase.auth.signInWithPassword({email,password});
        if (error) throw error;
        $('authPassword').value = '';
      }
    } catch(err){
      showAuthMessage(authErrorMessage(err),true);
    } finally {
      btn.disabled = false;
    }
  });
  async function signOut(){
    if (!supabase) return;
    needsPassword = false;
    const {error} = await supabase.auth.signOut();
    if (error) showAuthMessage('Não foi possível encerrar a sessão.',true);
  }
  $('authLogout').addEventListener('click',signOut);
  $('logoutBtn').addEventListener('click',signOut);

  // ---------- equipe (só admin) ----------
  function teamMessage(message, isError, isOk){
    const el = $('teamMessage');
    el.textContent = message || '';
    el.classList.toggle('err', !!isError); el.classList.toggle('ok', !!isOk);
  }
  let teamCompanies = [];   // companies where I'm admin (I can grant access to these)
  let openAccess = null;    // userId whose company checklist is open
  async function teamCall(body){
    const response = await fetch('/api/team', {
      method:'POST',
      headers:{'Content-Type':'application/json', 'Authorization':'Bearer ' + await currentAccessToken()},
      body:JSON.stringify({...body, companyId})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a ação.');
    if (result.members) renderTeam(result);
    return result;
  }
  function companyChecks(name, checkedIds, lockCurrent){
    return teamCompanies.map(c => {
      const current = c.id === companyId;
      const checked = checkedIds.includes(c.id) || (lockCurrent && current);
      return `<label class="co-check"><input type="checkbox" name="${name}" value="${esc(c.id)}"${checked ? ' checked' : ''}${lockCurrent && current ? ' disabled' : ''}> ${esc(c.name)}${current ? ' <small>(esta)</small>' : ''}</label>`;
    }).join('');
  }
  function renderTeam({members, companies}){
    teamCompanies = companies || [];
    const multi = teamCompanies.length > 1;
    // Invite form: also give access to my other companies right away.
    $('teamInviteCompanies').classList.toggle('hidden', !multi);
    if (multi) $('teamInviteCompanies').innerHTML = '<span class="sub">Acesso às empresas:</span>' + companyChecks('inviteCo', [], true);
    $('teamList').innerHTML = members.map(m => {
      const me = m.userId === activeUserId;
      const state = m.state === 'invited' ? '<span class="tag invited">Convite pendente</span>' : '';
      // Your own role is fixed (avoids leaving the company without an admin).
      const role = me ? '<span class="tag admin">Admin (você)</span>'
        : `<select class="role-pick" data-role="${esc(m.userId)}" aria-label="Permissão de ${esc(m.email)}">
            <option value="member"${m.role === 'admin' ? '' : ' selected'}>Membro</option>
            <option value="admin"${m.role === 'admin' ? ' selected' : ''}>Admin</option>
          </select>`;
      const actions = me ? '' :
        (multi ? `<button type="button" class="btn sm" data-access="${esc(m.userId)}" aria-expanded="${openAccess === m.userId}">Empresas (${m.companyIds.length})</button>` : '') +
        (m.state === 'invited' ? `<button type="button" class="btn sm" data-resend="${esc(m.userId)}">Reenviar</button>` : '') +
        (m.role === 'admin' ? '' : `<button type="button" class="btn sm danger" data-remove="${esc(m.userId)}" data-email="${esc(m.email)}">Remover</button>`);
      const panel = !me && multi && openAccess === m.userId
        ? `<div class="access-panel" data-panel="${esc(m.userId)}"><span class="sub">Empresas que ${esc(m.name || m.email)} acessa — liberado na hora, sem e-mail:</span>${companyChecks('accessCo', m.companyIds, false)}<div class="access-actions"><button type="button" class="btn sm" data-access-cancel>Cancelar</button><button type="button" class="btn sm primary" data-access-save="${esc(m.userId)}">Salvar</button></div></div>`
        : '';
      return `<div class="team-item"><div class="team-row"><div class="who"><b>${esc(m.name || m.email)} ${state}</b><span>${esc(m.email)}</span></div><div class="team-ctrl">${role}${actions}</div></div>${panel}</div>`;
    }).join('') || '<p class="sub">Ninguém na equipe ainda.</p>';
    renderTeam.last = {members, companies};
  }
  $('teamBtn').addEventListener('click', async () => {
    openModal('teamModal');
    openAccess = null;
    teamMessage('Carregando…');
    try { await teamCall({action:'list'}); teamMessage(''); }
    catch(err){ teamMessage(err.message,true); }
  });
  $('teamInviteForm').addEventListener('submit', async e => {
    e.preventDefault();
    const email = $('teamEmail').value.trim().toLowerCase();
    const name = $('teamName').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return teamMessage('Informe um e-mail válido.',true);
    const companyIds = [...document.querySelectorAll('input[name="inviteCo"]:checked:not(:disabled)')].map(i => i.value);
    const btn = $('teamInviteBtn'); btn.disabled = true;
    teamMessage('Enviando convite…');
    try {
      const result = await teamCall({action:'invite', email, name, role:$('teamRole').value, companyIds});
      $('teamEmail').value = ''; $('teamName').value = ''; $('teamRole').value = 'member';
      teamMessage(result.message,false,true);
    } catch(err){ teamMessage(err.message,true); }
    finally { btn.disabled = false; }
  });
  $('teamList').addEventListener('click', async e => {
    const access = e.target.closest('[data-access]');
    if (access) {
      openAccess = openAccess === access.dataset.access ? null : access.dataset.access;
      return renderTeam(renderTeam.last);
    }
    if (e.target.closest('[data-access-cancel]')) { openAccess = null; return renderTeam(renderTeam.last); }
    const save = e.target.closest('[data-access-save]');
    if (save) {
      const panel = save.closest('.access-panel');
      const companyIds = [...panel.querySelectorAll('input[name="accessCo"]:checked')].map(i => i.value);
      if (!companyIds.length) return teamMessage('Marque pelo menos uma empresa. Para tirar todo o acesso, use Remover.', true);
      if (!companyIds.includes(companyId)) {
        const who = (renderTeam.last.members.find(m => m.userId === save.dataset.accessSave) || {}).email || 'esta pessoa';
        if (!confirm(`Tirar o acesso de ${who} a ${companyName}? A pessoa sai da equipe desta empresa.`)) return;
      }
      save.disabled = true;
      teamMessage('Salvando acesso…');
      try {
        openAccess = null;
        const result = await teamCall({action:'access', userId:save.dataset.accessSave, companyIds});
        teamMessage(result.message,false,true);
      } catch(err){ openAccess = save.dataset.accessSave; teamMessage(err.message,true); save.disabled = false; }
      return;
    }
    const resend = e.target.closest('[data-resend]'), remove = e.target.closest('[data-remove]');
    if (!resend && !remove) return;
    if (remove && !confirm('Remover o acesso de ' + remove.dataset.email + ' a esta empresa?')) return;
    const btn = resend || remove; btn.disabled = true;
    teamMessage(resend ? 'Reenviando convite…' : 'Removendo…');
    try {
      const result = await teamCall(resend ? {action:'resend', userId:resend.dataset.resend} : {action:'remove', userId:remove.dataset.remove});
      teamMessage(result.message,false,true);
    } catch(err){ teamMessage(err.message,true); btn.disabled = false; }
  });
  $('teamList').addEventListener('change', async e => {
    const sel = e.target.closest('[data-role]');
    if (!sel) return;
    const previous = sel.value === 'admin' ? 'member' : 'admin';
    const email = sel.getAttribute('aria-label').replace('Permissão de ', '');
    const ask = sel.value === 'admin'
      ? `Tornar ${email} administrador? A pessoa poderá convidar, remover e mudar permissões da equipe e editar os dados da empresa.`
      : `Tirar a permissão de administrador de ${email}?`;
    if (!confirm(ask)) { sel.value = previous; return; }
    sel.disabled = true;
    teamMessage('Salvando permissão…');
    try {
      const result = await teamCall({action:'role', userId:sel.dataset.role, role:sel.value});
      teamMessage(result.message,false,true);
    } catch(err){ teamMessage(err.message,true); sel.value = previous; sel.disabled = false; }
  });

  // ---------- empresas ----------
  function renderCompanyPicker(){
    const sel = $('companySelect'); sel.textContent = '';
    companies.forEach(c => sel.append(h('option', {value:c.id}, c.name)));
    sel.append(h('option', {value:'__new'}, '＋ Nova empresa…'));
    sel.value = companyId;
    document.title = companyName + ' · Turnô';
  }
  $('companySelect').addEventListener('change', e => {
    const v = e.target.value;
    if (v === '__new'){
      e.target.value = companyId;
      $('ncName').value = ''; $('newCompanyMessage').textContent = '';
      openModal('newCompanyModal'); setTimeout(() => $('ncName').focus(), 50);
      return;
    }
    if (v && v !== companyId) openCompany(v);
  });
  function formMessage(id, message, isError, isOk){
    const el = $(id); el.textContent = message || '';
    el.classList.toggle('err', !!isError); el.classList.toggle('ok', !!isOk);
  }
  $('newCompanyForm').addEventListener('submit', async e => {
    e.preventDefault();
    const company = $('ncName').value.trim();
    if (company.length < 2) return formMessage('newCompanyMessage', 'Informe o nome da empresa.', true);
    const btn = $('ncCreate'); btn.disabled = true;
    formMessage('newCompanyMessage', 'Criando…');
    try { const result = await companiesCall({action:'create', company}, true); openCompany(result.company.id); }
    catch(err){ formMessage('newCompanyMessage', err.message, true); btn.disabled = false; }
  });
  const emailList = v => v.split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
  $('companyBtn').addEventListener('click', () => {
    const c = companies.find(x => x.id === companyId); if (!c) return;
    const s = c.settings || {}, join = a => (Array.isArray(a) ? a : []).join(', ');
    $('coName').value = c.name;
    $('coPayTo').value = join(s.paymentTo); $('coPayCc').value = join(s.paymentCc);
    $('coAnTo').value = join(s.analysisTo); $('coAnCc').value = join(s.analysisCc);
    $('coLimit').value = Number(s.weeklyLimit) > 0 ? fmtMoneyInput(s.weeklyLimit) : '';
    const active = Array.isArray(s.overLimitReasons) && s.overLimitReasons.length ? s.overLimitReasons : DEFAULT_REASONS;
    const box = $('coReasons'); box.textContent = '';
    // catálogo + algum motivo antigo salvo que não esteja no catálogo
    [...REASON_CATALOG.filter(r => !isOtherReason(r)), ...active.filter(r => !REASON_CATALOG.includes(r) && !isOtherReason(r)), 'Outro']
      .forEach(r => box.append(h('label', null, h('input', {type:'checkbox', name:'coReason', value:r, checked: active.includes(r) || (isOtherReason(r) && active.some(isOtherReason))}), r)));
    formMessage('companyMessage', '');
    openModal('companyModal');
  });
  $('coLimit').addEventListener('input', e => maskMoneyInput(e.target));
  $('companyForm').addEventListener('submit', async e => {
    e.preventDefault();
    const c = companies.find(x => x.id === companyId); if (!c) return;
    const name = $('coName').value.trim();
    if (name.length < 2) return formMessage('companyMessage', 'Informe o nome da empresa.', true);
    const fields = {paymentTo:'coPayTo', paymentCc:'coPayCc', analysisTo:'coAnTo', analysisCc:'coAnCc'};
    const settings = Object.assign({}, c.settings);
    for (const [key, id] of Object.entries(fields)){
      const list = emailList($(id).value);
      const bad = list.find(x => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
      if (bad) return formMessage('companyMessage', 'E-mail inválido: ' + bad, true);
      settings[key] = list;
    }
    const limit = moneyInputValue($('coLimit'));
    if (limit != null && !(limit > 0 && limit <= 10000000)) return formMessage('companyMessage', 'Limite semanal inválido. Deixe vazio para não ter limite.', true);
    const reasons = [...document.querySelectorAll('input[name="coReason"]:checked')].map(i => i.value);
    if (limit && !reasons.length) return formMessage('companyMessage', 'Marque pelo menos um motivo para passar do limite.', true);
    settings.weeklyLimit = limit;
    settings.overLimitReasons = reasons.length ? reasons : DEFAULT_REASONS;
    const btn = $('companySave'); btn.disabled = true;
    try {
      const {error} = await supabase.from('tratto_companies').update({name, settings}).eq('id', companyId);
      if (error) throw error;
      c.name = name; c.settings = settings; companyName = name;
      renderCompanyPicker(); renderAll();
      closeModal('companyModal'); toast('Empresa salva');
    } catch(err){ formMessage('companyMessage', 'Não foi possível salvar. Tente de novo.', true); }
    finally { btn.disabled = false; }
  });

  (async function connect(){
    setAuthMode(needsPassword ? 'setpw' : 'login');
    if (linkError){
      history.replaceState(null,'',location.pathname + location.search);
      showAuthMessage(/expired|invalid/i.test((urlHash.get('error_code') || '') + ' ' + (urlHash.get('error_description') || ''))
        ? 'Este link expirou ou já foi usado. Use "Esqueci minha senha" ou peça um novo convite.'
        : 'Não foi possível abrir o link. Tente de novo.', true);
    }
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY){
      showAuthMessage('O login ainda não está configurado. Defina as variáveis do Supabase no ambiente de publicação.',true);
      return;
    }
    supabase = createClient(SUPABASE_URL,SUPABASE_ANON_KEY);
    const {data:{session},error} = await supabase.auth.getSession();
    if (error){ showAuthMessage('Não foi possível validar a sessão. Atualize a página e tente novamente.',true); return; }
    try { await startApp(session); }
    catch(error){ showAuthMessage('Não foi possível validar seu acesso. Confira a configuração do Supabase.',true); console.error(error); }
    supabase.auth.onAuthStateChange((event,nextSession) => {
      if (event === 'PASSWORD_RECOVERY') needsPassword = true;
      setTimeout(() => startApp(nextSession).catch(error => { showAuthMessage('Não foi possível validar seu acesso.',true); console.error(error); }),0);
    });
  })();
})();