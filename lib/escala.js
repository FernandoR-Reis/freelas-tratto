// Regras da escala e do ponto da equipe fixa. Usado pelo app (navegador) e pelo
// servidor (api/), para os dois calcularem igual. Sem dependências: só funções puras.
//
// Turno de um dia, em texto: "10:00-15:00,18:00-23:00|30"
//   - um ou mais horários separados por vírgula (mais de um = dobra)
//   - "|30" opcional: pausa dentro do turno, em minutos. Sem ele, vale a pausa sugerida.
// Horários antes das 06:00 contam como madrugada do mesmo expediente (ex.: 18:00-01:00).

export const SETORES = ['Cozinha', 'Salão', 'Bar'];
export const DIAS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
export const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const SEMANA = [1, 2, 3, 4, 5, 6, 0]; // segunda a domingo

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isTime = t => typeof t === 'string' && TIME.test(t);
export const isDate = d => typeof d === 'string' && DATE.test(d);

export const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const fmtMin = m => { m = ((Math.round(m) % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
/** Minutos de a até b; se b não for depois de a, atravessa a meia-noite. */
export const span = (a, b) => { let d = toMin(b) - toMin(a); if (d <= 0) d += 1440; return d; };
/** Minuto no expediente: antes das 06:00 é madrugada do mesmo expediente. */
export const tl = t => { const m = toMin(t); return m < 360 ? m + 1440 : m; };
/** "8h", "7h20", "−1h05" */
export const fmtDur = (m, sign = false) => {
  const s = m < 0 ? '−' : sign ? '+' : '';
  const a = Math.abs(Math.round(m));
  return s + Math.floor(a / 60) + 'h' + (a % 60 ? String(a % 60).padStart(2, '0') : (sign ? '00' : ''));
};

/** Pausa sugerida pela duração: até 4h nenhuma, até 6h 15 min, acima disso 1h. Na dobra, o intervalo entre os horários já é o descanso. */
export function pausaSugerida(per) {
  if (per.length > 1) return 0;
  const b = span(per[0].ini, per[0].fim);
  return b > 360 ? 60 : b > 240 ? 15 : 0;
}

/** Lê o texto do turno. Devolve null se for inválido. */
export function parseShift(s) {
  if (typeof s !== 'string' || !s || s.length > 120) return null;
  const [ps, iv, extra] = s.split('|');
  if (extra !== undefined) return null;
  const per = [];
  for (const part of ps.split(',')) {
    const [ini, fim, more] = part.split('-');
    if (more !== undefined || !isTime(ini) || !isTime(fim) || ini === fim) return null;
    per.push({ ini, fim });
  }
  if (!per.length || per.length > 3) return null;
  let interv;
  if (iv !== undefined) {
    if (!/^\d{1,3}$/.test(iv)) return null;
    interv = Number(iv);
  } else interv = pausaSugerida(per);
  const bruto = per.reduce((a, x) => a + span(x.ini, x.fim), 0);
  if (interv >= bruto) return null;
  return {
    per, bruto, interv, ivSet: iv !== undefined, prev: bruto - interv,
    ini: per[0].ini, fim: per[per.length - 1].fim, dobra: per.length > 1,
    label: per.map(x => x.ini + '–' + x.fim).join(' + ')
  };
}

/** Monta o texto do turno. A pausa só é gravada quando difere da sugerida. */
export function shiftString(per, interv) {
  const base = per.map(x => x.ini + '-' + x.fim).join(',');
  return interv == null || interv === pausaSugerida(per) ? base : base + '|' + interv;
}

/** Horários que se sobrepõem (na linha do expediente). */
export function overlaps(per) {
  const segs = per.map(x => { const s = tl(x.ini); let e = tl(x.fim); if (e <= s) e += 1440; return [s, e]; }).sort((a, b) => a[0] - b[0]);
  return segs.some((x, i) => i > 0 && x[0] < segs[i - 1][1]);
}

/** Dia da semana (0 = domingo) de "AAAA-MM-DD", sem depender do fuso do aparelho. */
export function weekday(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** Segunda-feira da semana de "AAAA-MM-DD". */
export const mondayOf = date => addDays(date, -((weekday(date) + 6) % 7));

/** Horário de Brasília (UTC−3, sem horário de verão desde 2019). */
export const BRT_OFFSET_MS = 3 * 3600_000;
export const brtDate = (now = new Date()) => new Date(now.getTime() - BRT_OFFSET_MS).toISOString().slice(0, 10);
export const brtTime = (now = new Date()) => new Date(now.getTime() - BRT_OFFSET_MS).toISOString().slice(11, 16);
/** Data e hora "AAAA-MM-DD" + "HH:MM" (Brasília) → instante. */
export const brtInstant = (date, time) => new Date(`${date}T${time}:00-03:00`);

export const turnoId = (fixoId, date) => fixoId + '_' + date;
export const pontoId = (fixoId, date) => fixoId + '_' + date;

export function emFerias(fixo, date) {
  return Array.isArray(fixo && fixo.ferias) && fixo.ferias.some(f => f && isDate(f.de) && isDate(f.ate) && date >= f.de && date <= f.ate);
}

/**
 * Escala de um colaborador num dia: férias, folga ou o turno (padrão do dia da semana,
 * ou a troca pontual gravada em `turnos`). `turnos` é um mapa id → documento.
 */
export function planFor(fixo, fixoId, date, turnos = {}) {
  if (emFerias(fixo, date)) return { vac: true };
  const t = turnos[turnoId(fixoId, date)];
  const chg = !!t && t.turno !== undefined;
  const s = chg ? t.turno : (fixo.padrao || {})[weekday(date)];
  if (!s) return { off: true, chg };
  const p = parseShift(s);
  return p ? { ...p, chg } : { off: true, chg };
}

/** Horas por semana do horário padrão. */
export function weekHours(fixo) {
  return Object.values(fixo.padrao || {}).reduce((a, s) => { const p = parseShift(s); return a + (p ? p.prev : 0); }, 0);
}
/** "6x1", "5x2"… */
export function escalaLabel(fixo) {
  const n = Object.values(fixo.padrao || {}).filter(s => parseShift(s)).length;
  return n + 'x' + (7 - n);
}

// ---------- marcações do ponto ----------
export const TIPOS = ['entrada', 'pausa', 'volta', 'saida'];

/** Estado do dia a partir das marcações: fora | trabalhando | pausa | saiu. */
export function marksState(marks = []) {
  let st = 'fora';
  for (const m of marks) {
    if (m.tipo === 'entrada') st = 'trabalhando';
    else if (m.tipo === 'pausa' && st === 'trabalhando') st = 'pausa';
    else if (m.tipo === 'volta' && st === 'pausa') st = 'trabalhando';
    else if (m.tipo === 'saida') st = 'saiu';
  }
  return st;
}

/** Próximas ações possíveis para o colaborador. */
export function nextActions(marks = []) {
  const st = marksState(marks);
  if (st === 'fora' || st === 'saiu') return ['entrada'];
  if (st === 'trabalhando') return ['pausa', 'saida'];
  return ['volta', 'saida'];
}

/**
 * Resumo das marcações: primeira entrada, última saída, minutos trabalhados (só trechos
 * fechados, a menos que `ate` seja informado), minutos de pausa.
 */
export function marksSummary(marks = [], ate = null) {
  const sorted = marks.filter(m => m && TIPOS.includes(m.tipo) && m.em).slice().sort((a, b) => a.em.localeCompare(b.em));
  let worked = 0, pausa = 0, workStart = null, pauseStart = null;
  for (const m of sorted) {
    const t = new Date(m.em).getTime();
    if (m.tipo === 'entrada') { workStart = t; pauseStart = null; }
    else if (m.tipo === 'pausa' && workStart != null) { worked += t - workStart; workStart = null; pauseStart = t; }
    else if (m.tipo === 'volta' && pauseStart != null) { pausa += t - pauseStart; pauseStart = null; workStart = t; }
    else if (m.tipo === 'saida') {
      if (workStart != null) worked += t - workStart;
      if (pauseStart != null) pausa += t - pauseStart;
      workStart = null; pauseStart = null;
    }
  }
  const open = workStart != null || pauseStart != null;
  if (ate && workStart != null) worked += ate.getTime() - workStart;
  const first = sorted.find(m => m.tipo === 'entrada');
  const last = [...sorted].reverse().find(m => m.tipo === 'saida');
  return {
    marks: sorted, open, state: marksState(sorted),
    worked: Math.round(worked / 60000), pausa: Math.round(pausa / 60000),
    ent: first ? brtTime(new Date(first.em)) : null, entAt: first ? first.em : null,
    sai: last && !open ? brtTime(new Date(last.em)) : null,
    pendente: sorted.some(m => m.pendente)
  };
}

/**
 * Situação de um dia de um colaborador.
 *   P presente · A atraso · F falta · J falta justificada · L folga · V férias
 *   E escalado (ainda vai acontecer) · N não chegou (hoje, passou da hora) · S sem registro (dia passado)
 * `saldo` = trabalhado − previsto (null enquanto o dia não fecha).
 */
export function daySituation(plan, rec, { date, today, now = new Date(), tol = 10 }) {
  const marks = (rec && rec.marcas) || [];
  const sum = marksSummary(marks);
  const prev = plan && plan.prev ? plan.prev : 0;
  if (rec && rec.status === 'F') return { st: 'F', sum, prev, worked: 0, late: 0, saldo: -prev };
  if (rec && rec.status === 'J') return { st: 'J', sum, prev, worked: 0, late: 0, saldo: 0 };
  if (sum.entAt) {
    const late = plan && plan.ini ? Math.round((new Date(sum.entAt).getTime() - brtInstant(date, plan.ini).getTime()) / 60000) : 0;
    const st = late > tol ? 'A' : 'P';
    return { st, sum, prev, late, worked: sum.worked, saldo: sum.open ? null : sum.worked - prev };
  }
  if (plan && plan.vac) return { st: 'V', sum, prev: 0, worked: 0, late: 0, saldo: 0 };
  if (!plan || plan.off) return { st: 'L', sum, prev: 0, worked: 0, late: 0, saldo: 0 };
  if (date > today) return { st: 'E', sum, prev, worked: 0, late: 0, saldo: null };
  if (date === today) {
    const started = now.getTime() > brtInstant(date, plan.ini).getTime() + tol * 60000;
    return { st: started ? 'N' : 'E', sum, prev, worked: 0, late: 0, saldo: null };
  }
  return { st: 'S', sum, prev, worked: 0, late: 0, saldo: null };
}

// ---------- mínimo de pessoas por setor ----------
/**
 * Cobre a regra quem está escalado durante todo o horário dela; quem pega só uma parte
 * aparece separado. `people` = [{ nome, setor, per: [{ini, fim}], freela? }].
 */
export function coversWindow(per, ini, fim) {
  const ws = tl(ini); let we = tl(fim); if (we <= ws) we += 1440;
  let res = null;
  for (const x of per) {
    const s = tl(x.ini); let e = tl(x.fim); if (e <= s) e += 1440;
    if (s <= ws && e >= we) return 'full';
    if (s < we && e > ws) res = 'part';
  }
  return res;
}

export function coverage(rules, date, people) {
  const wd = weekday(date);
  return (rules || []).filter(r => r && Array.isArray(r.dias) && r.dias.includes(wd) && isTime(r.ini) && isTime(r.fim)).map(r => {
    const set = {};
    SETORES.forEach(s => { set[s] = { min: Math.max(0, Number((r.min || {})[s]) || 0), full: [], part: [] }; });
    people.forEach(p => {
      if (!set[p.setor]) return;
      const c = coversWindow(p.per, r.ini, r.fim);
      if (c) set[p.setor][c].push(p);
    });
    const faltas = SETORES.filter(s => set[s].full.length < set[s].min).map(s => ({ setor: s, falta: set[s].min - set[s].full.length }));
    return { rule: r, set, faltas };
  });
}

/** Distância em metros entre dois pontos (lat/lng em graus). */
export function distanceMeters(a, b) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

/** Regras do ponto da empresa, com os padrões. */
export function pontoRules(settings) {
  const p = (settings && settings.ponto) || {};
  const num = (v, def, min, max) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
  const local = p.local && Number.isFinite(Number(p.local.lat)) && Number.isFinite(Number(p.local.lng))
    ? { lat: Number(p.local.lat), lng: Number(p.local.lng), endereco: String(p.local.endereco || '') } : null;
  return {
    local,
    raio: num(p.raio, 150, 30, 2000),
    tol: num(p.tolerancia, 10, 0, 60),
    lembreteAntes: num(p.lembreteAntes, 10, 0, 120),
    lembreteSaida: num(p.lembreteSaida, 5, 0, 120),
    foraRaio: p.foraRaio === 'bloquear' ? 'bloquear' : 'aprovar',
    ips: Array.isArray(p.ips) ? p.ips.filter(x => typeof x === 'string').slice(0, 10) : []
  };
}
