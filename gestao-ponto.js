// Área Ponto do gerente: Hoje, Escala da semana, Mês e Por pessoa, mais os modais de
// troca de turno (um dia ou o padrão), ajuste do ponto e quem cobre o mínimo por setor.
import {
  SETORES, DIAS, DIAS_CURTOS, isTime, toMin, tl, fmtDur, parseShift, weekday, addDays, mondayOf,
  brtDate, brtTime, brtInstant, turnoId, pontoId, planFor, weekHours, escalaLabel,
  marksSummary, nextActions, daySituation, coverage, pontoRules
} from './lib/escala.js';
import { SK, initials } from './team.js';

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const dm = d => d.slice(8, 10) + '/' + d.slice(5, 7);
const dayName = d => DIAS_CURTOS[weekday(d)].toLowerCase() + ' ' + dm(d);
const dayLong = d => DIAS[weekday(d)] + ', ' + (+d.slice(8, 10)) + ' de ' + MESES[+d.slice(5, 7) - 1];
const monthDays = ym => {
  const [y, m] = ym.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => ym + '-' + String(i + 1).padStart(2, '0'));
};
const addMonths = (ym, k) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 7); };
const monthTitle = ym => cap(MESES[+ym.slice(5, 7) - 1]) + ' ' + ym.slice(0, 4);
const weekTitle = ws => {
  const we = addDays(ws, 6), m1 = +ws.slice(5, 7) - 1, m2 = +we.slice(5, 7) - 1;
  return (+ws.slice(8, 10)) + (m1 === m2 ? '' : ' de ' + MESES[m1]) + ' a ' + (+we.slice(8, 10)) + ' de ' + MESES[m2];
};
const ABBR = { Cozinha: 'Coz', 'Salão': 'Sal', Bar: 'Bar' };
const NO = { Cozinha: 'na Cozinha', 'Salão': 'no Salão', Bar: 'no Bar' };
const TIPO = { entrada: 'Entrada', pausa: 'Início da pausa', volta: 'Fim da pausa', saida: 'Saída' };
const JUST = ['Atestado médico', 'Declaração de comparecimento', 'Falecimento na família', 'Outro'];
const CELL = { P: 'P', A: 'A', F: 'F', J: 'J', L: '·', V: 'V', E: '', N: '?', S: '?', X: '' };
const ST_LABEL = { P: 'Presente', A: 'Atraso', F: 'Falta', J: 'Falta justificada', L: 'Folga', V: 'Férias', E: 'Escalado', N: 'Não chegou', S: 'Sem registro', X: 'Antes do cadastro' };

export function createPonto(ctx, team) {
  const { h, $, toast } = ctx;
  const st = ctx.state;
  let tab = 'hoje';
  try { const t = localStorage.getItem('turno.pontoTab'); if (['hoje', 'escala', 'mes', 'pessoa'].includes(t)) tab = t; } catch (e) { /* sem localStorage */ }
  let weekStart = mondayOf(brtDate()), month = brtDate().slice(0, 7), personId = null, mesSetor = '', escSetor = '', gapsOpen = false;
  try { const x = localStorage.getItem('turno.escSetor'); if (SETORES.includes(x)) escSetor = x; } catch (e) { /* sem localStorage */ }

  const today = () => brtDate();
  const rules = () => pontoRules(ctx.settings());
  const cobRules = () => { const c = ctx.settings().cobertura; return Array.isArray(c) ? c.filter(r => r && r.id) : []; };
  const plan = (id, date, sim) => planFor(((sim && sim.fixos) || st.fixos)[id], id, date, (sim && sim.turnos) || st.turnos);
  const rec = (id, date) => st.ponto[pontoId(id, date)];
  /** Primeiro dia que conta para o ponto: cadastro ou admissão, o que vier depois. */
  const startOf = f => [String(f.criadoEm || '').slice(0, 10), f.admissao || ''].filter(Boolean).sort().pop() || '';
  function sit(id, date) {
    const f = st.fixos[id], r = rec(id, date);
    if (!r && date < startOf(f)) return { st: 'X', sum: marksSummary([]), prev: 0, worked: 0, late: 0, saldo: null };
    return daySituation(plan(id, date), r, { date, today: today(), now: new Date(), tol: rules().tol });
  }
  function monthStats(id, ym = today().slice(0, 7)) {
    const t = today(), r = { dias: 0, faltas: 0, just: 0, atrasos: 0, sem: 0, worked: 0, saldo: 0 };
    for (const d of monthDays(ym)) {
      if (d > t) break;
      const s = sit(id, d);
      if (s.st === 'P' || s.st === 'A') { r.dias++; r.worked += s.worked; if (s.st === 'A') r.atrasos++; }
      else if (s.st === 'F') r.faltas++;
      else if (s.st === 'J') r.just++;
      else if (s.st === 'S') r.sem++;
      if (s.saldo != null) r.saldo += s.saldo;
    }
    return r;
  }

  // ---------- mínimo por setor ----------
  function peopleOn(date, sim) {
    const fx = (sim && sim.fixos) || st.fixos, out = [];
    for (const [id, f] of Object.entries(fx)) {
      if (f.ativo === false) continue;
      const p = plan(id, date, sim);
      if (p.per) out.push({ id, nome: f.nome, setor: f.funcaoPadrao, per: p.per, h: p.label });
    }
    return out.concat(ctx.freelasOn(date));
  }
  const covOn = (date, sim) => coverage(cobRules(), date, peopleOn(date, sim));
  const gapMap = (dates, sim) => {
    const m = {};
    dates.forEach(d => covOn(d, sim).forEach(c => c.faltas.forEach(g => { m[d + '|' + c.rule.id + '|' + g.setor] = { date: d, c, ...g }; })));
    return m;
  };
  const covChips = (c, only) => SETORES.filter(s => c.set[s].min > 0 && (!only || s === only)).map(s =>
    h('span', { class: 'cv ' + (c.set[s].full.length >= c.set[s].min ? 'ok' : 'bad') }, ABBR[s] + ' ' + c.set[s].full.length + '/' + c.set[s].min));
  const gapTxt = (c, only) => c.faltas.filter(g => !only || g.setor === only).map(g => 'falta' + (g.falta > 1 ? 'm ' : ' ') + g.falta + ' ' + NO[g.setor]).join(' e ');

  function cobModal(date, ruleId) {
    const c = covOn(date).find(x => x.rule.id === ruleId); if (!c) return;
    const secs = SETORES.filter(s => c.set[s].min > 0 || c.set[s].full.length || c.set[s].part.length).map(s => {
      const x = c.set[s], ok = x.full.length >= x.min;
      return h('div', { class: 'covsec' + (ok ? '' : ' bad') },
        h('div', { class: 'row' }, h('span', { class: 'tg ' + SK(s) }, s), h('b', null, x.full.length + ' de ' + x.min),
          h('span', { class: 'spacer' }),
          ok ? h('span', { class: 'tg ok' }, 'ok') : [
            h('span', { class: 'tg bad' }, 'falta' + (x.min - x.full.length > 1 ? 'm ' : ' ') + (x.min - x.full.length)),
            h('button', { type: 'button', class: 'btn sm', onclick: () => { team.closeDyn(); ctx.callFreela(date, s); } }, 'Chamar freela')]),
        h('div', { class: 'covppl' },
          x.full.length ? x.full.map(p => h('div', null, p.nome, p.freela ? h('span', { class: 'tg' }, 'freela') : null, h('span', { class: 'spacer' }), h('span', { class: 'sub' }, p.h)))
            : h('div', { class: 'sub' }, 'ninguém escalado o horário todo'),
          x.part.map(p => h('div', { class: 'part' }, p.nome, h('span', { class: 'tg warn' }, 'cobre só parte'), h('span', { class: 'spacer' }), h('span', { class: 'sub' }, p.h)))));
    });
    team.openDyn('', h('h2', null, dayLong(date) + ' · ' + c.rule.nome),
      h('div', { class: 'sub', style: 'margin:-6px 0 12px' }, 'Conta quem está escalado durante todo o horário da regra: ' + c.rule.ini + '–' + c.rule.fim),
      h('div', { class: 'covsecs' }, secs),
      h('div', { class: 'actions' }, h('div', { class: 'spacer' }), h('button', { type: 'button', class: 'btn', 'data-close': true }, 'Fechar')));
  }

  // ---------- pendências ----------
  function endOf(id, date) {
    const p = plan(id, date);
    if (!p.per) return null;
    const next = tl(p.fim) >= 1440 || toMin(p.fim) <= toMin(p.ini);
    return brtInstant(next ? addDays(date, 1) : date, p.fim);
  }
  function pendencias() {
    const t = today(), from = addDays(t, -14), now = Date.now(), out = [];
    for (const r of Object.values(st.ponto)) {
      const f = st.fixos[r.fixoId];
      if (!f || r.data < from || r.data > t || r.status === 'F' || r.status === 'J') continue;
      const marks = Array.isArray(r.marcas) ? r.marcas : [];
      const far = marks.filter(m => m.pendente);
      if (far.length) out.push({ kind: 'far', id: r.fixoId, date: r.data, marks: far });
      if (marksSummary(marks).open) {
        const end = endOf(r.fixoId, r.data);
        if (end ? now > end.getTime() + 2 * 3600_000 : r.data < addDays(t, -1)) out.push({ kind: 'open', id: r.fixoId, date: r.data });
      }
    }
    // dias sem nenhum registro: um aviso por pessoa, com os dias juntos
    for (const [id, f] of team.fixosList()) {
      const dates = [];
      for (let k = 1; k <= 7; k++) { const d = addDays(t, -k); if (d >= startOf(f) && sit(id, d).st === 'S') dates.push(d); }
      if (dates.length) out.push({ kind: 'none', id, date: dates[0], dates });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }
  async function approve(id, date) {
    const r = rec(id, date); if (!r) return;
    const marcas = (r.marcas || []).map(m => { const x = { ...m }; delete x.pendente; return x; });
    try { await ctx.db().collection('ponto').doc(pontoId(id, date)).update({ marcas, atualizado: new Date().toISOString() }); toast('Registro aprovado'); }
    catch (e) { ctx.handleWriteError(e); }
  }
  async function markAbsent(id, date) {
    const r = rec(id, date) || { fixoId: id, data: date, marcas: [] };
    const ajustes = [...(r.ajustes || []), { em: new Date().toISOString(), por: ctx.who(), motivo: 'Marcado como falta' }];
    try { await ctx.db().collection('ponto').doc(pontoId(id, date)).set({ ...r, fixoId: id, data: date, status: 'F', ajustes, atualizado: new Date().toISOString() }); toast('Falta registrada'); }
    catch (e) { ctx.handleWriteError(e); }
  }
  const markTxt = m => brtTime(new Date(m.em)) + ' (' + (m.dist != null ? m.dist + ' m' : 'sem localização') + ')';
  function pendAlert(p) {
    const f = st.fixos[p.id], nm = h('b', null, f.nome);
    if (p.kind === 'far') return h('div', { class: 'pal' }, h('span', { class: 'ai' }, '📍'),
      h('div', null, nm, ' registrou ', p.marks.map((m, i) => [i ? ', ' : '', (TIPO[m.tipo] || m.tipo).toLowerCase() + ' às ' + markTxt(m)]),
        ' fora do raio de ' + rules().raio + ' m · ' + dayName(p.date) + '.'),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn sm ok', onclick: () => approve(p.id, p.date) }, 'Aprovar'),
      h('button', { type: 'button', class: 'btn sm', onclick: () => pontoModal(p.id, p.date) }, 'Ajustar'));
    if (p.kind === 'open') return h('div', { class: 'pal' }, h('span', { class: 'ai' }, '⏱'),
      h('div', null, nm, ' não registrou a saída de ', h('b', null, dayName(p.date)), '.'),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn sm', onclick: () => pontoModal(p.id, p.date) }, 'Informar saída'));
    if (p.dates.length > 1) return h('div', { class: 'pal' }, h('span', { class: 'ai' }, '❓'),
      h('div', null, nm, ' não tem registro de ponto em ', h('b', null, p.dates.length + ' dias'), ' desta semana: ', p.dates.slice().reverse().map(dayName).join(', ') + '.'),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn sm', onclick: () => openPerson(p.id) }, 'Ver os dias'));
    const pl = plan(p.id, p.date);
    return h('div', { class: 'pal' }, h('span', { class: 'ai' }, '❓'),
      h('div', null, nm, ' não tem registro de ponto em ', h('b', null, dayName(p.date)), pl.label ? ' (escala ' + pl.label + ').' : '.'),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn sm bad', onclick: () => markAbsent(p.id, p.date) }, 'Marcar falta'),
      h('button', { type: 'button', class: 'btn sm', onclick: () => pontoModal(p.id, p.date) }, 'Ajustar'));
  }

  // ---------- Hoje ----------
  function srcTxt(m) {
    if (!m) return null;
    if (m.fonte === 'gerente') return h('span', { class: 'src' }, '✍ ajustado pelo gerente');
    if (m.fonte === 'wifi') return h('span', { class: 'src' }, '📶 Wi-Fi do restaurante');
    if (m.pendente) return h('span', { class: 'src far' }, '📍 a ' + (m.dist != null ? m.dist + ' m' : '? m') + ' · aguardando aprovação');
    return h('span', { class: 'src' }, '📍 celular' + (m.dist != null ? ' · ' + m.dist + ' m' : ''));
  }
  function statusPill(s, p, date) {
    if (s.st === 'F') return h('span', { class: 'tg bad' }, 'Faltou');
    if (s.st === 'J') return h('span', { class: 'tg bad' }, 'Justificada');
    if (s.st === 'N') return h('span', { class: 'tg bad' }, 'Não chegou');
    if (s.st === 'E') {
      const diff = Math.round((brtInstant(date, p.ini).getTime() - Date.now()) / 60000);
      return h('span', { class: 'tg' }, diff > 0 ? 'Começa em ' + (diff < 60 ? diff + ' min' : fmtDur(diff)) : 'Escalado');
    }
    const state = s.sum.state;
    if (state === 'saiu') return h('span', { class: 'tg' }, 'Saiu');
    if (state === 'pausa') {
      const last = s.sum.marks[s.sum.marks.length - 1];
      return h('span', { class: 'tg warn' }, 'Em pausa · ' + Math.max(0, Math.round((Date.now() - new Date(last.em).getTime()) / 60000)) + ' min');
    }
    return h('span', { class: 'tg ok' }, 'Trabalhando');
  }
  function renderHoje(root) {
    const t = today(), R = rules();
    const ids = team.fixosList().map(([id]) => id);
    const working = ids.filter(id => plan(id, t).per).sort((a, b) => tl(plan(a, t).ini) - tl(plan(b, t).ini));
    const fora = ids.filter(id => !plan(id, t).per);
    const S = {}; working.forEach(id => { S[id] = sit(id, t); });
    const pres = working.filter(id => S[id].sum.entAt).length;
    const atr = working.filter(id => S[id].st === 'A').length;
    const falt = working.filter(id => ['F', 'J', 'N'].includes(S[id].st)).length;
    const nowTxt = brtTime();
    root.append(h('div', { class: 'kpis' },
      kpi('Escalados hoje', working.length, null, dayLong(t) + ' · agora ' + nowTxt),
      kpi('Já chegaram', pres, 'var(--ok)', 'registrado pelo celular'),
      kpi('Atrasos', atr, 'var(--warn)', 'tolerância de ' + R.tol + ' min'),
      kpi('Faltas', falt, 'var(--red)', Math.max(0, working.length - pres - falt) + ' ainda vão chegar')));
    const alerts = [];
    if (!ids.length) alerts.push(h('div', { class: 'pal' }, h('span', { class: 'ai' }, '👥'),
      h('div', null, 'Cadastre a equipe fixa em ', h('b', null, 'Equipes → Fixos'), ' para começar a usar o ponto.'),
      h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'btn sm', onclick: () => ctx.showTab('fixos') }, 'Ir para Fixos')));
    else if (!R.local) alerts.push(h('div', { class: 'pal' }, h('span', { class: 'ai' }, '📍'),
      h('div', null, 'Defina o ', h('b', null, 'local do restaurante'), ' nas regras do ponto. Sem isso, toda marcação vai para aprovação.'),
      h('span', { class: 'spacer' }), ctx.openRules ? h('button', { type: 'button', class: 'btn sm', onclick: ctx.openRules }, '⚙ Regras') : null));
    const pend = pendencias();
    pend.slice(0, 10).forEach(p => alerts.push(pendAlert(p)));
    if (pend.length > 10) alerts.push(h('div', { class: 'sub' }, 'e mais ' + (pend.length - 10) + ' pendência' + (pend.length - 10 > 1 ? 's' : '') + ' — veja em Mês.'));
    if (alerts.length) root.append(h('div', { class: 'pals' }, alerts));
    const cov = covOn(t);
    if (cov.length) root.append(h('div', { class: 'panel', style: 'margin-bottom:16px' }, h('div', { class: 'row' }, h('h3', null, 'Mínimo por setor hoje'), h('span', { class: 'spacer' }),
      cov.map(c => h('button', { type: 'button', class: 'covcell inline' + (c.faltas.length ? ' bad' : ''), onclick: () => cobModal(t, c.rule.id) },
        h('b', null, c.rule.nome), h('span', { class: 'sub' }, c.rule.ini + '–' + c.rule.fim), covChips(c))))));
    const list = h('div', { class: 'panel' },
      h('div', { class: 'row', style: 'margin-bottom:10px' }, h('h3', null, 'Quem trabalha hoje'), h('span', { class: 'spacer' }),
        h('span', { class: 'sub' }, 'De folga/férias: ' + (fora.map(id => ctx.firstName(st.fixos[id].nome) + (plan(id, t).vac ? ' (férias)' : '')).join(', ') || '—'))));
    if (!working.length) list.append(h('div', { class: 'empty' }, ids.length ? 'Ninguém escalado hoje.' : 'Nenhum colaborador fixo cadastrado.'));
    else {
      list.append(h('div', { class: 'td-row hd' }, h('div'), h('div', null, 'Colaborador'), h('div', null, 'Escala hoje'), h('div', null, 'Entrada'), h('div', null, 'Pausa'), h('div', null, 'Saída'), h('div', null, 'Status'), h('div')));
      working.forEach(id => {
        const f = st.fixos[id], p = plan(id, t), s = S[id], marks = s.sum.marks;
        const ent = marks.find(m => m.tipo === 'entrada'), pa = marks.find(m => m.tipo === 'pausa'), vo = marks.find(m => m.tipo === 'volta');
        list.append(h('div', { class: 'td-row' },
          h('span', { class: 'avatar ' + SK(f.funcaoPadrao) }, initials(f.nome)),
          h('div', null, h('div', { class: 'nm' }, f.nome), h('div', { class: 'sub' }, f.cargo || f.funcaoPadrao || '')),
          h('div', { class: 'tv' }, p.per.map((x, i) => [i ? h('br') : null, x.ini + '–' + x.fim]), p.dobra ? h('span', { class: 'tg', style: 'margin-left:4px' }, 'dobra') : null, p.chg && !p.dobra ? h('span', { class: 'tg', style: 'margin-left:4px', title: 'Diferente do padrão' }, 'trocado') : null),
          h('div', null, h('span', { class: 'tv' }, s.sum.ent || '—'),
            s.late > rules().tol ? h('span', { class: 'lt' }, s.late + ' min de atraso') : s.sum.ent && s.late < -5 ? h('span', { class: 'src' }, (-s.late) + ' min antes') : null,
            srcTxt(ent)),
          h('div', { class: 'tv' }, pa ? brtTime(new Date(pa.em)) + '–' + (vo ? brtTime(new Date(vo.em)) : '…') : '—'),
          h('div', { class: 'tv' }, s.sum.sai || '—'),
          h('div', null, statusPill(s, p, t)),
          h('div', { class: 'acts' }, h('button', { type: 'button', class: 'btn sm', onclick: () => pontoModal(id, t) }, 'Ajustar'))));
      });
    }
    root.append(list,
      h('p', { class: 'note', style: 'margin-top:12px' }, 'Cada colaborador registra entrada, pausa e saída no próprio celular, pelo link do ponto (em Equipes → Fixos → Editar). Você só precisa resolver as pendências acima.'));
  }
  const kpi = (l, v, color, d) => h('div', { class: 'kpi' }, h('div', { class: 'l' }, l), h('div', { class: 'v', style: color ? 'color:' + color : null }, String(v)), h('div', { class: 'd' }, d));

  // ---------- Escala da semana ----------
  function renderEscala(root) {
    const t = today(), days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const only = escSetor;
    const all = team.fixosList();
    const fx = all.filter(([, f]) => !only || f.funcaoPadrao === only);
    // buracos da semana (só do setor escolhido, se houver filtro)
    const gaps = [];
    days.forEach(d => covOn(d).forEach(c => { if (c.faltas.some(g => !only || g.setor === only)) gaps.push({ d, c }); }));
    const gapDays = {};
    gaps.forEach(g => { gapDays[g.d] = (gapDays[g.d] || 0) + g.c.faltas.filter(x => !only || x.setor === only).reduce((a, x) => a + x.falta, 0); });
    const count = s => all.filter(([, f]) => f.funcaoPadrao === s).length;
    const setorSeg = h('div', { class: 'seg' },
      [['', 'Todos', all.length], ...SETORES.map(s => [s, s, count(s)])].map(([k, l, n]) => h('button', {
        type: 'button', class: escSetor === k ? 'on' : null,
        onclick: () => { escSetor = k; try { localStorage.setItem('turno.escSetor', k); } catch (e) { /* ignore */ } render(); }
      }, l, n ? h('span', { class: 'n' }, String(n)) : null)));
    root.append(h('div', { class: 'row', style: 'margin-bottom:12px' },
      h('button', { type: 'button', class: 'btn icon', 'aria-label': 'Semana anterior', onclick: () => { weekStart = addDays(weekStart, -7); render(); } }, '‹'),
      h('h2', { class: 'pg-h2' }, weekTitle(weekStart)),
      h('button', { type: 'button', class: 'btn icon', 'aria-label': 'Próxima semana', onclick: () => { weekStart = addDays(weekStart, 7); render(); } }, '›'),
      weekStart !== mondayOf(t) ? h('button', { type: 'button', class: 'btn sm', onclick: () => { weekStart = mondayOf(t); render(); } }, 'Esta semana') : null,
      h('span', { class: 'spacer' }),
      setorSeg,
      ctx.publishWeek ? h('button', { type: 'button', class: 'btn sm primary', onclick: () => ctx.publishWeek(weekStart, gaps) }, 'Enviar escala para a equipe') : null));
    const shownGaps = gapsOpen || gaps.length <= 3 ? gaps : gaps.slice(0, 3);
    const moreGaps = gaps.length > 3 ? h('button', { type: 'button', class: 'btn sm', style: 'align-self:flex-start', onclick: () => { gapsOpen = !gapsOpen; render(); } },
      gapsOpen ? 'Mostrar menos' : 'Ver os outros ' + (gaps.length - 3) + ' dias com falta de gente') : null;
    if (cobRules().length) root.append(h('div', { class: 'pals' }, gaps.length
      ? [shownGaps.map(g => {
        const first = g.c.faltas.find(x => !only || x.setor === only);
        return h('div', { class: 'pal bad' }, h('span', { class: 'ai' }, '👥'),
          h('div', null, h('b', null, dayName(g.d)), ' · ' + g.c.rule.nome + ' (' + g.c.rule.ini + '–' + g.c.rule.fim + '): ' + gapTxt(g.c, only)),
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'btn sm', onclick: () => cobModal(g.d, g.c.rule.id) }, 'Ver quem está'),
          h('button', { type: 'button', class: 'btn sm', onclick: () => ctx.callFreela(g.d, first.setor) }, 'Chamar freela'));
      }), moreGaps]
      : h('div', { class: 'pal okk' }, h('span', { class: 'ai' }, '✓'), h('div', null, only ? 'Os mínimos de ' + only + ' estão atendidos nesta semana.' : 'Todos os mínimos por setor estão atendidos nesta semana.'))));

    const cols = h('colgroup', null, h('col', { class: 'c-who' }), days.map(() => h('col')), h('col', { class: 'c-tot' }));
    const head = h('tr', null, h('th', { style: 'text-align:left;padding-left:12px' }, 'Colaborador'),
      days.map(d => h('th', { class: d === t ? 'today' : null }, DIAS_CURTOS[weekday(d)], h('b', null, String(+d.slice(8, 10))),
        gapDays[d] ? h('span', { class: 'gapb', title: 'Faltam pessoas para o mínimo' }, '⚠ ' + gapDays[d]) : null)),
      h('th', { style: 'text-align:right;padding-right:12px' }, 'Horas'));
    const personRow = ([id, f]) => {
      let tot = 0;
      return h('tr', null, h('td', { class: 'who' }, h('div', { class: 'nm' }, f.nome), h('div', { class: 'sub' }, f.cargo || f.funcaoPadrao || '')),
        days.map(d => {
          const p = plan(id, d), open = () => escModal(id, d);
          if (p.vac) return h('td', null, h('button', { type: 'button', class: 'shift vac', onclick: open }, 'Férias'));
          if (!p.per) return h('td', null, h('button', { type: 'button', class: 'shift off' + (p.chg ? ' chg' : ''), onclick: open, title: p.chg ? 'Folga trocada só neste dia' : 'Folga' }, 'Folga'));
          tot += p.prev;
          return h('td', null, h('button', { type: 'button', class: 'shift ' + SK(f.funcaoPadrao) + (p.chg ? ' chg' : ''), onclick: open, title: p.chg ? 'Alterado só neste dia' : 'Horário padrão' },
            p.per.map((x, i) => [i ? h('br') : null, x.ini + '–' + x.fim]), h('small', null, fmtDur(p.prev) + (p.dobra ? ' · dobra' : ''))));
        }),
        h('td', { class: 'tot', style: tot > 44 * 60 ? 'color:var(--warn)' : null }, fmtDur(tot)));
    };
    // um bloco por setor: cabeçalho com quantos trabalham em cada dia, depois as pessoas
    const groups = [...SETORES, ''].map(s => [s, fx.filter(([, f]) => (SETORES.includes(f.funcaoPadrao) ? f.funcaoPadrao : '') === s)]).filter(([, list]) => list.length);
    const body = [];
    groups.forEach(([s, list]) => {
      body.push(h('tr', { class: 'grp ' + SK(s) },
        h('td', { class: 'who' }, s ? h('span', { class: 'tg ' + SK(s) }, s) : h('span', { class: 'tg' }, 'Sem setor'), h('span', { class: 'sub' }, ' ' + list.length + ' pessoa' + (list.length > 1 ? 's' : ''))),
        days.map(d => {
          const n = list.filter(([id]) => plan(id, d).per).length;
          const fr = s ? ctx.freelasOn(d).filter(x => x.setor === s).length : 0;
          return h('td', { title: n + ' fixo' + (n === 1 ? '' : 's') + (fr ? ' + ' + fr + ' freela' + (fr > 1 ? 's' : '') : '') + ' trabalhando' },
            h('span', { class: 'gcount' }, String(n), fr ? h('small', null, ' +' + fr + 'F') : null));
        }),
        h('td')));
      list.forEach(e => body.push(personRow(e)));
    });
    const frRow = h('tr', { class: 'frrow' }, h('td', { class: 'who' }, h('div', { class: 'nm' }, 'Freelas escalados'), h('div', { class: 'sub' }, 'vêm do Calendário')),
      days.map(d => {
        const fr = ctx.freelasOn(d).filter(x => !only || x.setor === only);
        return h('td', null, fr.length ? fr.map(x => h('span', { class: 'tg ' + SK(x.setor), title: x.nome + ' · ' + x.h }, ctx.firstName(x.nome))) : h('span', { class: 'sub' }, '—'));
      }),
      h('td'));
    const rulesShown = cobRules().filter(r => !only || (Number((r.min || {})[only]) || 0) > 0);
    const covRows = rulesShown.map((r, i) => h('tr', { class: 'covrow' + (i === 0 ? ' first' : '') },
      h('td', { class: 'who' }, h('div', { class: 'nm' }, 'Mínimo · ' + r.nome), h('div', { class: 'sub' }, r.ini + '–' + r.fim)),
      days.map(d => {
        const c = covOn(d).find(x => x.rule.id === r.id);
        const bad = c && c.faltas.some(g => !only || g.setor === only);
        return h('td', null, c ? h('button', { type: 'button', class: 'covcell' + (bad ? ' bad' : ''), onclick: () => cobModal(d, r.id) }, covChips(c, only)) : h('span', { class: 'sub', style: 'display:block;text-align:center' }, '—'));
      }), h('td')));
    root.append(h('div', { class: 'panel', style: 'padding:6px 4px;overflow:auto' },
      fx.length ? h('table', { class: 'egrid' }, cols, h('thead', null, head), h('tbody', null, body, frRow, covRows))
        : h('div', { class: 'empty' }, all.length ? 'Ninguém neste setor.' : 'Nenhum colaborador fixo cadastrado.')),
      h('div', { class: 'p-legend' }, h('span', null, h('i', { class: 'dot' }), 'Alterado só neste dia'), h('span', null, 'Sem marca = horário padrão da pessoa'), h('span', { style: 'margin-left:auto' }, 'Clique em qualquer turno para mudar')));
  }

  // ---------- Mês ----------
  function monthNav(extra) {
    return h('div', { class: 'row', style: 'margin-bottom:12px' },
      h('button', { type: 'button', class: 'btn icon', 'aria-label': 'Mês anterior', onclick: () => { month = addMonths(month, -1); render(); } }, '‹'),
      h('h2', { class: 'pg-h2' }, monthTitle(month)),
      h('button', { type: 'button', class: 'btn icon', 'aria-label': 'Próximo mês', onclick: () => { month = addMonths(month, 1); render(); } }, '›'),
      month !== today().slice(0, 7) ? h('button', { type: 'button', class: 'btn sm', onclick: () => { month = today().slice(0, 7); render(); } }, 'Este mês') : null,
      h('span', { class: 'spacer' }), extra);
  }
  const openDay = (id, d) => (d > today() ? escModal(id, d) : pontoModal(id, d));
  function cellTitle(id, d, s) {
    const f = st.fixos[id], p = plan(id, d);
    return f.nome + ' · ' + dm(d) + ' · ' + ST_LABEL[s.st] + (p.label ? '\nPrevisto ' + p.label : '') + (s.sum.ent ? '\nReal ' + s.sum.ent + '–' + (s.sum.sai || '…') : '');
  }
  function renderMes(root) {
    const t = today(), days = monthDays(month);
    const setorSel = h('select', { class: 'auto', 'aria-label': 'Setor', onchange: e => { mesSetor = e.target.value; render(); } },
      h('option', { value: '' }, 'Todos os setores'), SETORES.map(s => h('option', { value: s }, s)));
    setorSel.value = mesSetor;
    root.append(monthNav(setorSel));
    const fx = team.fixosList().filter(([, f]) => !mesSetor || f.funcaoPadrao === mesSetor);
    if (!fx.length) { root.append(h('div', { class: 'panel empty' }, 'Ninguém para mostrar.')); return; }
    const head = h('tr', null, h('th', { class: 'who' }, 'Colaborador'),
      days.map(d => h('th', { class: d === t ? 'today' : null }, h('span', { class: 'dw' }, DIAS_CURTOS[weekday(d)].slice(0, 1)), String(+d.slice(8, 10)))),
      ['Dias', 'Faltas', 'Atrasos', 'Banco'].map(x => h('th', { class: 'tot' }, x)));
    const rows = fx.map(([id, f]) => {
      const s = monthStats(id, month);
      return h('tr', null, h('td', { class: 'who' }, h('div', { class: 'nm' }, f.nome), h('div', { class: 'sub' }, (f.cargo || f.funcaoPadrao || '') + ' · ' + escalaLabel(f))),
        days.map(d => { const x = sit(id, d); return h('td', null, h('button', { type: 'button', class: 'cell c-' + x.st + (d === t ? ' c-T' : ''), title: cellTitle(id, d, x), onclick: () => openDay(id, d) }, CELL[x.st])); }),
        h('td', { class: 'tot' }, String(s.dias)),
        h('td', { class: 'tot', style: s.faltas ? 'color:var(--red)' : null }, String(s.faltas), s.just ? h('span', { class: 'sub' }, ' +' + s.just + 'J') : null, s.sem ? h('span', { class: 'sub', title: 'Dias sem registro' }, ' +' + s.sem + '?') : null),
        h('td', { class: 'tot', style: s.atrasos ? 'color:var(--warn)' : null }, String(s.atrasos)),
        h('td', { class: 'tot', style: 'color:' + (s.saldo < 0 ? 'var(--red)' : 'var(--ok)') }, fmtDur(s.saldo, true)));
    });
    root.append(h('div', { class: 'mgrid-wrap' }, h('table', { class: 'mgrid' }, h('thead', null, head), h('tbody', null, rows))),
      h('div', { class: 'p-legend' }, [['P', 'Presente'], ['A', 'Atraso'], ['F', 'Falta'], ['J', 'Falta justificada'], ['S', 'Sem registro'], ['L', 'Folga'], ['V', 'Férias'], ['E', 'Escalado (futuro)']]
        .map(([k, l]) => h('span', null, h('i', { class: 'cell c-' + k }, CELL[k]), l)),
        h('span', { style: 'margin-left:auto' }, 'Passe o mouse para ver previsto × real')));
  }

  // ---------- Por pessoa ----------
  function renderPessoa(root) {
    const fx = team.fixosList();
    if (!fx.length) { root.append(h('div', { class: 'panel empty' }, 'Nenhum colaborador fixo cadastrado.')); return; }
    if (!personId || !st.fixos[personId] || st.fixos[personId].ativo === false) personId = fx[0][0];
    const id = personId, f = st.fixos[id], s = monthStats(id, month), t = today(), R = rules();
    const list = h('div', { class: 'plist' }, fx.map(([x, g]) => h('button', { type: 'button', class: x === id ? 'on' : null, onclick: () => { personId = x; render(); } },
      h('span', { class: 'avatar ' + SK(g.funcaoPadrao) }, initials(g.nome)), h('span', null, h('div', { class: 'nm' }, g.nome), h('div', { class: 'sub' }, g.cargo || g.funcaoPadrao || '')))));
    const cal = h('div', { class: 'pcal' }, [1, 2, 3, 4, 5, 6, 0].map(w => h('div', { class: 'dh' }, DIAS_CURTOS[w])));
    const days = monthDays(month);
    for (let i = 0; i < (weekday(days[0]) + 6) % 7; i++) cal.append(h('div', { class: 'day out' }));
    days.forEach(d => {
      const x = sit(id, d), p = plan(id, d);
      const prev = p.per ? h('span', { class: 'tm' }, 'prev. ' + p.per.map(q => q.ini + '–' + q.fim).join(' + ')) : null;
      let body;
      if (x.st === 'P' || x.st === 'A') body = [prev, h('span', { class: 'tm real' }, 'real ' + x.sum.ent + '–', x.sum.sai || h('span', { class: 't-bad' }, '?'))];
      else if (x.st === 'F') body = [prev, h('b', { class: 't-bad' }, 'Falta')];
      else if (x.st === 'J') body = [h('b', { class: 't-bad' }, 'Justificada'), h('span', { class: 'tm' }, (rec(id, d) || {}).justificativa || '')];
      else if (x.st === 'S' || x.st === 'N') body = [prev, h('b', { class: 't-bad' }, x.st === 'S' ? 'Sem registro' : 'Não chegou')];
      else if (x.st === 'L') body = h('span', { class: 'tm' }, 'Folga');
      else if (x.st === 'V') body = h('b', { style: 'color:var(--blue)' }, 'Férias');
      else body = prev;
      const tag = x.st === 'A' ? h('span', { class: 'tg warn' }, 'atraso') : p.chg ? h('span', { class: 'tg' }, 'trocado') : null;
      cal.append(h('button', { type: 'button', class: 'day st-' + x.st + (d === t ? ' today' : ''), onclick: () => openDay(id, d) }, h('div', { class: 'dn' }, String(+d.slice(8, 10)), tag), body));
    });
    root.append(h('div', { class: 'person-grid' },
      h('div', { class: 'panel', style: 'padding:8px' }, list),
      h('div', { class: 'pcol' },
        h('div', { class: 'panel' }, h('div', { class: 'row' },
          h('span', { class: 'avatar ' + SK(f.funcaoPadrao), style: 'width:44px;height:44px' }, initials(f.nome)),
          h('div', null, h('h2', { class: 'pg-h2' }, f.nome), h('div', { class: 'sub' }, [f.cargo || f.funcaoPadrao, escalaLabel(f), fmtDur(weekHours(f)) + ' por semana'].filter(Boolean).join(' · '))),
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'btn icon', 'aria-label': 'Mês anterior', onclick: () => { month = addMonths(month, -1); render(); } }, '‹'),
          h('b', null, monthTitle(month)),
          h('button', { type: 'button', class: 'btn icon', 'aria-label': 'Próximo mês', onclick: () => { month = addMonths(month, 1); render(); } }, '›'))),
        h('div', { class: 'kpis', style: 'margin:0' },
          kpi('Dias trabalhados', s.dias, null, fmtDur(s.worked) + ' no total'),
          kpi('Faltas', s.faltas, 'var(--red)', s.just + ' justificada' + (s.just === 1 ? '' : 's') + (s.sem ? ' · ' + s.sem + ' sem registro' : '')),
          kpi('Atrasos', s.atrasos, 'var(--warn)', 'acima de ' + R.tol + ' min'),
          kpi('Banco de horas', fmtDur(s.saldo, true), s.saldo < 0 ? 'var(--red)' : 'var(--ok)', 'real × escala do dia')),
        h('div', { class: 'panel' }, cal))));
  }

  // ---------- troca de turno ----------
  function escModal(id, date) {
    const f = st.fixos[id]; if (!f) return;
    const wd = weekday(date), p = plan(id, date), baseStr = (f.padrao || {})[wd] || null, base = parseShift(baseStr);
    const head = [h('h2', null, f.nome), h('div', { class: 'sub', style: 'margin:-6px 0 12px' }, dayLong(date) + ' · padrão de ' + DIAS[wd].toLowerCase() + ': ' + (base ? base.label : 'folga'))];
    if (p.vac) {
      team.openDyn('', ...head, h('div', { class: 'note' }, 'Está de férias neste dia. Para mudar, edite as férias no cadastro.'),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: () => team.openFixo(id) }, 'Editar cadastro'), h('button', { type: 'button', class: 'btn', 'data-close': true }, 'Fechar')));
      return;
    }
    let trab = !!p.per, confirmed = false;
    const s = p.per ? { per: p.per.map(x => ({ ...x })), interv: p.interv, ivManual: p.ivSet } : team.editorState(baseStr);
    const warn = h('div'), err = h('p', { class: 'auth-message err' });
    const saveBtn = h('button', { type: 'button', class: 'btn primary' }, 'Salvar');
    const resetWarn = () => { confirmed = false; warn.textContent = ''; saveBtn.textContent = 'Salvar'; err.textContent = ''; };
    const editor = team.periodEditor(s, resetWarn);
    const chips = h('div', { class: 'stchips' });
    const drawChips = () => {
      chips.textContent = '';
      [[true, 'Trabalha'], [false, 'Folga']].forEach(([v, l]) => chips.append(h('button', { type: 'button', class: trab === v ? 'on' : null, onclick: () => { trab = v; drawChips(); editor.classList.toggle('hidden', !trab); resetWarn(); } }, l)));
    };
    drawChips(); editor.classList.toggle('hidden', !trab);
    const scope = h('select', { onchange: resetWarn },
      h('option', { value: 'dia' }, 'Só ' + dayName(date) + ' (troca pontual)'),
      h('option', { value: 'padrao' }, 'Todas as ' + DIAS[wd].toLowerCase() + 's daqui para frente (muda o padrão)'));
    saveBtn.addEventListener('click', async () => {
      let val = null;
      if (trab) { const r = team.editorValue(s); if (r.error) { err.textContent = r.error; return; } val = r.val; }
      const padrao = scope.value === 'padrao', tid = turnoId(id, date);
      const fixos2 = { ...st.fixos }, turnos2 = { ...st.turnos };
      if (padrao) { const pd = { ...(f.padrao || {}) }; if (val) pd[wd] = val; else delete pd[wd]; fixos2[id] = { ...f, padrao: pd }; delete turnos2[tid]; }
      else turnos2[tid] = { fixoId: id, data: date, turno: val };
      const dates = padrao ? [0, 1, 2, 3].map(k => addDays(date, 7 * k)).filter((d, k) => k === 0 || !st.turnos[turnoId(id, d)]) : [date];
      if (!confirmed && cobRules().length) {
        const before = gapMap(dates), after = gapMap(dates, { fixos: fixos2, turnos: turnos2 });
        const novos = Object.entries(after).filter(([k, g]) => g.falta > ((before[k] || {}).falta || 0)).map(([, g]) => g);
        if (novos.length) {
          confirmed = true; saveBtn.textContent = 'Salvar mesmo assim';
          warn.textContent = '';
          warn.append(h('div', { class: 'pal bad', style: 'align-items:flex-start' }, h('span', { class: 'ai' }, '👥'),
            h('div', null, 'Com essa mudança, a escala fica abaixo do mínimo que você definiu:',
              h('ul', null, novos.map(n => h('li', null, h('b', null, dayName(n.date)), ' · ' + n.c.rule.nome + ' (' + n.c.rule.ini + '–' + n.c.rule.fim + '): ' + n.setor + ' fica com ',
                h('b', null, n.c.set[n.setor].full.length + ' de ' + n.c.set[n.setor].min)))))));
          return;
        }
      }
      saveBtn.disabled = true;
      try {
        if (padrao) {
          await ctx.db().collection('fixos').doc(id).update({ padrao: fixos2[id].padrao });
          if (st.turnos[tid]) await ctx.db().collection('turnos').doc(tid).delete();
        } else if (val === baseStr) {
          if (st.turnos[tid]) await ctx.db().collection('turnos').doc(tid).delete();
        } else await ctx.db().collection('turnos').doc(tid).set({ fixoId: id, data: date, turno: val });
        team.closeDyn(); toast(padrao ? 'Horário padrão atualizado' : 'Escala do dia atualizada');
      } catch (e) { ctx.handleWriteError(e); }
      finally { saveBtn.disabled = false; }
    });
    const back = p.chg ? h('button', {
      type: 'button', class: 'btn', onclick: async () => {
        try { await ctx.db().collection('turnos').doc(turnoId(id, date)).delete(); team.closeDyn(); toast('Voltou ao horário padrão'); }
        catch (e) { ctx.handleWriteError(e); }
      }
    }, 'Voltar ao padrão') : null;
    team.openDyn('', ...head, chips, editor,
      h('div', { class: 'field', style: 'margin-top:12px' }, h('label', null, 'Aplicar a'), scope),
      warn, err,
      h('div', { class: 'actions' }, saveBtn, h('button', { type: 'button', class: 'btn', 'data-close': true }, 'Cancelar'), h('div', { class: 'spacer' }), back));
  }

  // ---------- ajuste do ponto ----------
  function pontoModal(id, date) {
    const f = st.fixos[id]; if (!f) return;
    const p = plan(id, date), r = rec(id, date) || null;
    const orig = marksSummary((r && r.marcas) || []).marks;
    let status = r && (r.status === 'F' || r.status === 'J') ? r.status : '';
    let rows = orig.map(m => ({ tipo: m.tipo, t: brtTime(new Date(m.em)), orig: m }));
    const hist = orig.length ? h('div', { class: 'pcard' }, h('div', { class: 'sub', style: 'font-weight:700;margin-bottom:6px' }, 'Registros do dia'),
      h('div', { class: 'timeline' }, orig.map(m => h('div', null, h('b', null, brtTime(new Date(m.em))), TIPO[m.tipo] || m.tipo, h('span', { class: 'spacer' }), srcTxt(m))))) : null;
    const chips = h('div', { class: 'stchips' });
    const timesBox = h('div', { class: 'mk-box' });
    const just = h('select', null, JUST.map(j => h('option', { value: j }, j)));
    just.value = r && r.justificativa && JUST.includes(r.justificativa) ? r.justificativa : JUST[0];
    const justField = h('div', { class: 'field' }, h('label', null, 'Motivo / documento'), just);
    const motivo = h('textarea', { rows: '2', maxlength: '300', placeholder: 'Ex.: esqueceu de marcar a saída, confirmou comigo que saiu 17:30' });
    const calc = h('div', { class: 'note' });
    const err = h('p', { class: 'auth-message err' });

    function build() {
      let day = date, prev = null;
      const out = [];
      for (const row of rows) {
        if (!isTime(row.t)) return { error: 'Preencha o horário de cada marcação.' };
        if (prev == null) { if (toMin(row.t) < 360 && p.per && toMin(p.ini) >= 360) day = addDays(date, 1); }
        else if (toMin(row.t) < prev) day = addDays(day, 1);
        prev = toMin(row.t);
        if (!nextActions(out).includes(row.tipo)) return { error: 'A ordem não fecha: "' + TIPO[row.tipo] + '" às ' + row.t + ' não pode vir aí.' };
        const same = row.orig && row.orig.tipo === row.tipo && brtTime(new Date(row.orig.em)) === row.t;
        const m = same ? { ...row.orig } : { tipo: row.tipo, em: brtInstant(day, row.t).toISOString(), fonte: 'gerente' };
        delete m.pendente;
        out.push(m);
      }
      return { marcas: out };
    }
    function paintCalc() {
      calc.textContent = ''; err.textContent = '';
      if (status === 'F') calc.append(p.prev ? 'Desconta ' + fmtDur(p.prev) + ' do banco de horas e conta como falta no mês.' : 'Conta como falta no mês.');
      else if (status === 'J') calc.append('Falta justificada: não desconta do banco de horas.');
      else {
        const b = build();
        if (b.error) { calc.append(b.error); return; }
        if (!b.marcas.length) { calc.append(p.per ? 'Sem marcações. Use "Preencher com a escala" ou adicione as marcações.' : 'Dia de folga sem marcações.'); return; }
        const s = daySituation(p, { marcas: b.marcas }, { date, today: today(), now: new Date(), tol: rules().tol });
        calc.append('Trabalhou ', h('b', null, fmtDur(s.sum.worked)), p.prev ? ' (escala do dia: ' + fmtDur(p.prev) + ')' : '',
          s.saldo != null ? [' · saldo ', h('b', { style: 'color:' + (s.saldo < 0 ? 'var(--red)' : 'var(--ok)') }, fmtDur(s.saldo, true))] : ' · ainda sem saída',
          s.late > rules().tol ? [' · ', h('b', { class: 't-warn' }, s.late + ' min de atraso')] : '');
      }
    }
    function drawRows() {
      timesBox.textContent = '';
      rows.forEach((row, i) => {
        const tipo = h('select', null, Object.entries(TIPO).map(([k, l]) => h('option', { value: k }, l)));
        tipo.value = row.tipo;
        tipo.addEventListener('change', () => { row.tipo = tipo.value; paintCalc(); });
        const t = h('input', { type: 'time', value: row.t });
        t.addEventListener('input', () => { row.t = t.value; paintCalc(); });
        timesBox.append(h('div', { class: 'mk-row' }, tipo, t,
          row.orig && row.orig.fonte !== 'gerente' ? h('span', { class: 'src' }, row.orig.fonte === 'wifi' ? '📶' : '📍') : h('span'),
          h('button', { type: 'button', class: 'btn sm', title: 'Remover', onclick: () => { rows.splice(i, 1); drawRows(); paintCalc(); } }, '✕')));
      });
      const next = (build().marcas && nextActions(build().marcas)) || ['entrada'];
      timesBox.append(h('div', { class: 'row', style: 'gap:6px' },
        h('button', { type: 'button', class: 'btn sm addper', onclick: () => { rows.push({ tipo: next.includes('saida') ? 'saida' : next[0], t: '' }); drawRows(); paintCalc(); } }, '+ Marcação'),
        !rows.length && p.per ? h('button', {
          type: 'button', class: 'btn sm', onclick: () => {
            rows = []; p.per.forEach(x => { rows.push({ tipo: 'entrada', t: x.ini }, { tipo: 'saida', t: x.fim }); });
            drawRows(); paintCalc();
          }
        }, 'Preencher com a escala') : null));
    }
    function drawChips() {
      chips.textContent = '';
      [['', 'Pelas marcações'], ['F', 'Falta'], ['J', 'Falta justificada']].forEach(([k, l]) => chips.append(h('button', {
        type: 'button', class: status === k ? 'on' : null, onclick: () => { status = k; drawChips(); paintCalc(); }
      }, l)));
      timesBox.classList.toggle('hidden', !!status);
      justField.classList.toggle('hidden', status !== 'J');
    }
    const saveBtn = h('button', { type: 'button', class: 'btn primary' }, 'Salvar');
    saveBtn.addEventListener('click', async () => {
      let marcas = (r && r.marcas) || [];
      if (!status) { const b = build(); if (b.error) { err.textContent = b.error; return; } marcas = b.marcas; }
      const doc = { ...(r || {}), fixoId: id, data: date, marcas, atualizado: new Date().toISOString() };
      delete doc.status; delete doc.justificativa;
      if (status) doc.status = status;
      if (status === 'J') doc.justificativa = just.value;
      doc.ajustes = [...((r && r.ajustes) || []), { em: new Date().toISOString(), por: ctx.who(), motivo: motivo.value.trim() || null }];
      saveBtn.disabled = true;
      try { await ctx.db().collection('ponto').doc(pontoId(id, date)).set(doc); team.closeDyn(); toast('Ajuste salvo'); }
      catch (e) { ctx.handleWriteError(e); }
      finally { saveBtn.disabled = false; }
    });
    const ajustes = r && Array.isArray(r.ajustes) && r.ajustes.length ? h('div', { class: 'hint' }, 'Último ajuste: ' + (r.ajustes[r.ajustes.length - 1].por || 'gerente') + ' em ' + new Date(r.ajustes[r.ajustes.length - 1].em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })) : null;
    drawRows(); drawChips(); paintCalc();
    team.openDyn('', h('h2', null, f.nome),
      h('div', { class: 'sub', style: 'margin:-6px 0 12px' }, dayLong(date) + ' · ' + (p.per ? 'escala ' + p.label + (p.dobra ? ' (dobra)' : '') + (p.chg ? ' (trocado)' : '') : p.vac ? 'férias' : 'folga')),
      hist, chips, timesBox, justField,
      h('div', { class: 'field' }, h('label', null, 'Motivo do ajuste'), motivo),
      calc, err, ajustes,
      h('div', { class: 'actions' }, saveBtn, h('button', { type: 'button', class: 'btn', 'data-close': true }, 'Cancelar'),
        h('div', { class: 'spacer' }), h('span', { class: 'sub' }, 'Ajustes ficam registrados no histórico.')));
  }

  // ---------- regras do ponto (admin) ----------
  const options = (pairs, value) => { const s = h('select', null, pairs.map(([v, l]) => h('option', { value: String(v) }, l))); s.value = String(value); if (s.value !== String(value)) { s.append(h('option', { value: String(value) }, String(value))); s.value = String(value); } return s; };
  const readOnlyNote = () => ctx.isAdmin() ? null : h('div', { class: 'pal' }, h('span', { class: 'ai' }, '🔒'), h('div', null, 'Só administradores da empresa podem mudar estas regras.'));
  function rulesModal() {
    const R = rules(), admin = ctx.isAdmin();
    let local = R.local ? { ...R.local } : null;
    let ips = R.ips.slice(), useWifi = ips.length > 0;
    const end = h('input', { type: 'text', maxlength: '120', placeholder: 'ex.: Rua Exemplo, 123', value: local ? local.endereco : '' });
    const coords = h('input', { type: 'text', inputmode: 'decimal', placeholder: '-22.90556, -47.06083', value: local ? local.lat + ', ' + local.lng : '' });
    const geoMsg = h('div', { class: 'hint' });
    const mapLink = h('a', { target: '_blank', rel: 'noopener', class: 'hint' });
    const paintMap = () => {
      const m = coords.value.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
      local = m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180 ? { lat: +m[1], lng: +m[2], endereco: end.value.trim() } : null;
      mapLink.textContent = local ? 'Conferir no mapa ↗' : '';
      if (local) mapLink.href = 'https://www.google.com/maps?q=' + local.lat + ',' + local.lng;
    };
    coords.addEventListener('input', paintMap);
    const geoBtn = h('button', {
      type: 'button', class: 'btn sm', onclick: () => {
        if (!navigator.geolocation) { geoMsg.textContent = 'Este navegador não informa a localização.'; return; }
        geoMsg.textContent = 'Buscando a localização…';
        navigator.geolocation.getCurrentPosition(pos => {
          const { latitude, longitude, accuracy } = pos.coords;
          coords.value = latitude.toFixed(6) + ', ' + longitude.toFixed(6); paintMap();
          geoMsg.textContent = 'Precisão de ' + Math.round(accuracy) + ' m.' + (accuracy > 100 ? ' Está imprecisa: faça isto pelo celular, dentro do restaurante, ou cole as coordenadas do Google Maps.' : '');
          geoMsg.classList.toggle('t-warn', accuracy > 100);
        }, e => { geoMsg.textContent = e.code === 1 ? 'Permissão de localização negada no navegador.' : 'Não foi possível obter a localização. Tente de novo ou cole as coordenadas.'; },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
      }
    }, '📍 Usar minha localização atual');
    const raio = options([[50, '50 m'], [100, '100 m'], [150, '150 m'], [200, '200 m'], [300, '300 m'], [500, '500 m']], R.raio);
    const tol = options([[0, 'Sem tolerância'], [5, '5 min'], [10, '10 min'], [15, '15 min'], [20, '20 min'], [30, '30 min']], R.tol);
    const antes = options([[0, 'Na hora do turno'], [5, '5 min antes'], [10, '10 min antes'], [15, '15 min antes'], [30, '30 min antes']], R.lembreteAntes);
    const saida = options([[5, '5 min após o fim'], [15, '15 min após o fim'], [30, '30 min após o fim'], [60, '1h após o fim']], R.lembreteSaida);
    const fora = options([['aprovar', 'Registra e manda para aprovação'], ['bloquear', 'Não deixa registrar']], R.foraRaio);
    const wifi = h('input', { type: 'checkbox', checked: useWifi });
    const ipBox = h('div', { class: 'ip-box' });
    const drawIps = () => {
      ipBox.textContent = '';
      ipBox.classList.toggle('hidden', !wifi.checked);
      ips.forEach((ip, i) => ipBox.append(h('div', { class: 'ip-row' }, h('code', null, ip), h('button', { type: 'button', class: 'btn sm', title: 'Remover', onclick: () => { ips.splice(i, 1); drawIps(); } }, '✕'))));
      if (ips.length < 10) ipBox.append(h('button', {
        type: 'button', class: 'btn sm addper', onclick: async e => {
          const b = e.currentTarget; b.disabled = true;
          try {
            const r = await ctx.api('/api/staff', { action: 'myip' });
            if (!r.ip) throw new Error('Não foi possível descobrir a rede.');
            if (!ips.includes(r.ip)) ips.push(r.ip);
            drawIps(); toast('Rede adicionada: ' + r.ip);
          } catch (err2) { toast(err2.message); b.disabled = false; }
        }
      }, '+ Adicionar a rede em que estou agora'));
      ipBox.append(h('div', { class: 'hint' }, 'Faça isso conectado ao Wi-Fi do restaurante. Se a operadora trocar o endereço da internet, adicione de novo.'));
    };
    wifi.addEventListener('change', drawIps);
    const err = h('p', { class: 'auth-message err' });
    const save = h('button', { type: 'button', class: 'btn primary', disabled: !admin }, 'Salvar');
    save.addEventListener('click', async () => {
      paintMap();
      if (coords.value.trim() && !local) { err.textContent = 'Coordenadas inválidas. Use o formato "-22.90556, -47.06083".'; return; }
      const ponto = {
        local, raio: +raio.value, tolerancia: +tol.value, lembreteAntes: +antes.value, lembreteSaida: +saida.value,
        foraRaio: fora.value, ips: wifi.checked ? ips : []
      };
      save.disabled = true;
      try { await ctx.saveSettings({ ponto }); team.closeDyn(); toast('Regras do ponto salvas'); }
      catch (e) { err.textContent = 'Não foi possível salvar. Tente de novo.'; save.disabled = false; }
    });
    const fld = (label, el, hint) => h('div', { class: 'field' }, h('label', null, label), el, hint ? h('div', { class: 'hint' }, hint) : null);
    drawIps(); paintMap();
    const box = team.openDyn('wide', h('h2', null, 'Regras do ponto'), readOnlyNote(),
      h('h3', { class: 'fx-h3' }, 'Local do restaurante'),
      h('div', { class: 'form-grid' },
        fld('Endereço (só para identificar)', end),
        fld('Coordenadas', coords, h('span', null, mapLink))),
      h('div', { class: 'row', style: 'gap:8px;margin:-2px 0 4px' }, geoBtn), geoMsg,
      h('div', { class: 'hint' }, 'Faça isso pelo celular, dentro do restaurante, para a localização sair precisa. Ou copie as coordenadas no Google Maps (toque e segure no local).'),
      h('div', { class: 'fx-sec' }, h('div', { class: 'form-grid' },
        fld('Raio aceito para bater ponto', raio, 'O GPS do celular erra uns metros; o sistema já dá uma folga pela precisão.'),
        fld('Se estiver fora do raio', fora),
        fld('Tolerância de atraso', tol),
        fld('Lembrete antes do turno', antes),
        fld('Lembrete de saída esquecida', saida))),
      h('div', { class: 'fx-sec' }, h('label', { class: 'checkline' }, wifi, ' Também aceitar quem estiver no Wi-Fi do restaurante'),
        h('div', { class: 'hint', style: 'margin:2px 0 8px' }, 'Útil quando o GPS falha dentro do salão ou da cozinha.'), ipBox),
      err,
      h('div', { class: 'actions' }, save, h('button', { type: 'button', class: 'btn', 'data-close': true }, admin ? 'Cancelar' : 'Fechar')));
    if (!admin) box.querySelectorAll('input,select,.addper,#dynBox .btn.sm').forEach(x => { if (!x.hasAttribute('data-close')) x.disabled = true; });
  }

  // ---------- mínimo de pessoas por setor (admin) ----------
  function cobRulesModal() {
    const admin = ctx.isAdmin();
    let list = cobRules().map(r => ({ ...r, dias: [...r.dias], min: { ...r.min } }));
    const box = h('div', { class: 'rules' });
    const newId = () => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    function draw() {
      box.textContent = '';
      if (!list.length) box.append(h('div', { class: 'empty', style: 'padding:14px' }, 'Nenhuma regra ainda. Ex.: "Jantar de sexta e sábado, 19h às 23h: 2 na cozinha, 3 no salão, 1 no bar".'));
      list.forEach((r, i) => {
        const nome = h('input', { type: 'text', maxlength: '40', value: r.nome, class: 'rule-name' });
        nome.addEventListener('input', () => { r.nome = nome.value; });
        const ini = h('input', { type: 'time', value: r.ini }), fim = h('input', { type: 'time', value: r.fim });
        ini.addEventListener('input', () => { r.ini = ini.value; });
        fim.addEventListener('input', () => { r.fim = fim.value; });
        box.append(h('div', { class: 'rule' },
          h('div', { class: 'row' }, nome, h('button', { type: 'button', class: 'btn sm', title: 'Excluir regra', onclick: () => { list.splice(i, 1); draw(); } }, '✕')),
          h('div', { class: 'row' },
            h('div', { class: 'daypick' }, [1, 2, 3, 4, 5, 6, 0].map(w => h('button', {
              type: 'button', class: r.dias.includes(w) ? 'on' : null, title: DIAS[w],
              onclick: () => { r.dias = r.dias.includes(w) ? r.dias.filter(x => x !== w) : [...r.dias, w]; draw(); }
            }, DIAS_CURTOS[w]))),
            h('span', { class: 'sub' }, 'das'), ini, h('span', { class: 'sub' }, 'às'), fim),
          h('div', { class: 'row' }, SETORES.map(s => {
            const n = h('input', { type: 'number', min: '0', max: '50', value: String(r.min[s] || 0) });
            n.addEventListener('input', () => { r.min[s] = Math.max(0, Math.min(50, Math.round(+n.value || 0))); });
            return h('label', { class: 'minset' }, h('span', { class: 'tg ' + SK(s) }, s), n);
          }))));
      });
    }
    const err = h('p', { class: 'auth-message err' });
    const save = h('button', { type: 'button', class: 'btn primary', disabled: !admin }, 'Salvar');
    save.addEventListener('click', async () => {
      err.textContent = '';
      for (const r of list) {
        r.nome = String(r.nome || '').trim();
        const nm = r.nome || 'Regra sem nome';
        if (!r.nome) { err.textContent = 'Dê um nome para cada regra (ex.: Almoço, Jantar).'; return; }
        if (!r.dias.length) { err.textContent = nm + ': escolha pelo menos um dia da semana.'; return; }
        if (!isTime(r.ini) || !isTime(r.fim) || r.ini === r.fim) { err.textContent = nm + ': confira o horário.'; return; }
        if (!SETORES.some(s => r.min[s] > 0)) { err.textContent = nm + ': defina o mínimo de pelo menos um setor.'; return; }
      }
      save.disabled = true;
      try {
        await ctx.saveSettings({ cobertura: list.map(r => ({ id: r.id, nome: r.nome, dias: r.dias.slice().sort(), ini: r.ini, fim: r.fim, min: Object.fromEntries(SETORES.map(s => [s, r.min[s] || 0])) })) });
        team.closeDyn(); toast('Mínimos salvos');
      } catch (e) { err.textContent = 'Não foi possível salvar. Tente de novo.'; save.disabled = false; }
    });
    draw();
    const dlg = team.openDyn('wide', h('h2', null, 'Mínimo de pessoas por setor'),
      h('div', { class: 'sub', style: 'margin:-6px 0 12px' }, 'A escala avisa quando algum dia ficar abaixo disso'), readOnlyNote(),
      box,
      h('button', { type: 'button', class: 'btn sm addper', style: 'margin-top:10px', disabled: !admin, onclick: () => { list.push({ id: newId(), nome: 'Jantar', dias: [5, 6], ini: '19:00', fim: '23:00', min: { Cozinha: 1, 'Salão': 1, Bar: 0 } }); draw(); } }, '+ Nova regra'),
      h('p', { class: 'note', style: 'margin:12px 0 0' }, 'Conta como presente quem está escalado durante todo o horário da regra, seja fixo ou freela do Calendário. Quem cobre só uma parte aparece no detalhe, mas não fecha o mínimo.'),
      err,
      h('div', { class: 'actions' }, save, h('button', { type: 'button', class: 'btn', 'data-close': true }, admin ? 'Cancelar' : 'Fechar')));
    if (!admin) dlg.querySelectorAll('.rules input,.rules button').forEach(x => { x.disabled = true; });
  }

  // ---------- enviar a escala da semana ----------
  async function sendWeek(ws) {
    try {
      const r = await ctx.api('/api/staff', { action: 'publish', weekStart: ws });
      if (!r.people) toast('Ninguém da equipe ativou as notificações do ponto ainda');
      else toast('Escala enviada para ' + r.people + ' pessoa' + (r.people > 1 ? 's' : ''));
    } catch (e) { toast(e.message || 'Não foi possível enviar a escala agora'); }
  }
  function publishWeek(ws, gaps) {
    const intro = h('div', { class: 'sub', style: 'margin:-6px 0 12px' }, 'Cada pessoa recebe no celular a própria escala da semana de ' + weekTitle(ws) + '. Só chega para quem abriu o link do ponto e ativou as notificações.');
    const go = h('button', { type: 'button', class: 'btn primary', onclick: async () => { go.disabled = true; await sendWeek(ws); team.closeDyn(); } }, gaps.length ? 'Enviar mesmo assim' : 'Enviar');
    team.openDyn('', h('h2', null, gaps.length ? 'A escala ainda tem buracos' : 'Enviar escala para a equipe'), intro,
      gaps.length ? h('div', { class: 'pals' }, h('div', { class: 'sub' }, 'Pelos mínimos que você definiu, ainda falta gente em:'),
        gaps.map(g => h('div', { class: 'pal bad' }, h('span', { class: 'ai' }, '👥'), h('div', null, h('b', null, dayName(g.d)), ' · ' + g.c.rule.nome + ' (' + g.c.rule.ini + '–' + g.c.rule.fim + '): ' + gapTxt(g.c))))) : null,
      h('div', { class: 'actions' }, go, h('button', { type: 'button', class: 'btn', 'data-close': true }, gaps.length ? 'Voltar e ajustar' : 'Cancelar')));
  }
  ctx.openRules = rulesModal;
  ctx.publishWeek = publishWeek;
  const acts = $('pontoActions');
  if (acts) acts.append(
    h('button', { type: 'button', class: 'btn', title: 'Mínimo de pessoas por setor', onclick: cobRulesModal }, '👥 Mínimo por setor'),
    h('button', { type: 'button', class: 'btn', title: 'Regras do ponto', onclick: rulesModal }, '⚙ Regras'));

  // ---------- render ----------
  function render() {
    const root = $('pontoBody'); if (!root) return;
    $('pontoTabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === tab));
    root.textContent = '';
    ({ hoje: renderHoje, escala: renderEscala, mes: renderMes, pessoa: renderPessoa })[tab](root);
    const n = pendencias().length;
    const badge = $('pontoBadge'); badge.textContent = n > 9 ? '9+' : String(n); badge.classList.toggle('hidden', !n);
  }
  function setTab(k) { tab = k; try { localStorage.setItem('turno.pontoTab', k); } catch (e) { /* ignore */ } render(); }
  $('pontoTabs').addEventListener('click', e => { const b = e.target.closest('button[data-k]'); if (b) setTab(b.dataset.k); });
  function openPerson(id) { personId = id; month = today().slice(0, 7); setTab('pessoa'); ctx.showTab('ponto'); }

  return { render, monthStats, openPerson, escModal, pontoModal, covOn, cobRules };
}
