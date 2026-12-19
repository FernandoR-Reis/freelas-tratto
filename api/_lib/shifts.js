// Server-side helpers for shifts (collection "escalas") and Tally confirmation answers.
// The parsing mirrors app.js (syncTally), so the browser and the webhook agree.

const DIA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const pad = n => String(n).padStart(2, '0');
// Shifts are in Brazil time (UTC-3, no daylight saving since 2019).
const BRT_OFFSET = '-03:00';

export function answerOf(answer) {
  const text = Array.isArray(answer) ? answer.join(' ') : String(answer ?? '');
  return /confirmo/i.test(text) ? 'sim' : /não vou|nao vou/i.test(text) ? 'nao' : null;
}

/** Maps each multiple-choice question id to its day slot (1..7), from labels like "@d3". */
export function slotMap(questions) {
  const map = {};
  let order = 0;
  (questions || []).forEach(q => {
    if (q.type !== 'MULTIPLE_CHOICE' && q.type !== 'QUESTION') return;
    const labels = [q.label, q.title, ...(q.fields || []).map(f => f.title)].filter(Boolean).join(' ');
    const match = /d([1-7])\b/i.exec(labels);
    if (match || q.type === 'MULTIPLE_CHOICE') {
      order++;
      map[q.id] = match ? Number(match[1]) : order;
    }
  });
  return map;
}

/** One submission → [{ escala, ans: 'sim'|'nao', at }], one per answered day. */
export function answersOf(submission, slots) {
  let hidden = {};
  (submission.responses || []).forEach(r => {
    const a = r && r.answer;
    if (a && typeof a === 'object' && !Array.isArray(a)) hidden = { ...hidden, ...a };
  });
  if (submission.hiddenFields) hidden = { ...hidden, ...submission.hiddenFields };
  const out = [];
  (submission.responses || []).forEach(r => {
    const slot = slots[r.questionId];
    if (!slot) return;
    const ans = answerOf(r.answer), escala = hidden['e' + slot];
    if (ans && typeof escala === 'string' && escala) out.push({ escala, ans, at: submission.submittedAt || '' });
  });
  return out;
}

/** Shift start as a Date, or null when the shift has no valid date. */
export function shiftStart(shift) {
  if (!shift || !/^\d{4}-\d{2}-\d{2}$/.test(shift.data || '')) return null;
  const time = /^\d{2}:\d{2}$/.test(shift.inicio || '') ? shift.inicio : '00:00';
  const date = new Date(`${shift.data}T${time}:00${BRT_OFFSET}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

const hhmm = t => {
  if (!/^\d{2}:\d{2}$/.test(t || '')) return '';
  const [h, m] = t.split(':');
  return m === '00' ? `${+h}h` : `${+h}h${m}`;
};

/** "Sábado 12/12 · Salão · 18h–0h" */
export function describeShift(shift) {
  const [y, m, d] = shift.data.split('-').map(Number);
  const day = DIA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const time = shift.inicio ? `${hhmm(shift.inicio)}–${hhmm(shift.fim)}` : '';
  return [`${day} ${pad(d)}/${pad(m)}`, shift.funcao, time].filter(Boolean).join(' · ');
}

/** First name + first surname, as in the app ("Ana Beatriz Souza" → "Ana Beatriz"). */
export function shortName(full) {
  const cap = w => (w ? w.charAt(0).toLocaleUpperCase('pt-BR') + w.slice(1).toLocaleLowerCase('pt-BR') : '');
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Freela';
  const surname = parts.slice(1).find(w => !/^(da|de|do|dos|das|e|di|du)$/i.test(w));
  return cap(parts[0]) + (surname ? ' ' + cap(surname) : '');
}

/**
 * Should a Tally answer given at `at` count for this shift? Not when the person was
 * swapped out afterwards, nor when the manager set the status by hand later.
 */
export function answerApplies(shift, at) {
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime())) return true;
  if (shift.trocadoEm && when <= new Date(shift.trocadoEm)) return false;
  if (shift.confirmacaoManual && shift.confirmacaoEm && when <= new Date(shift.confirmacaoEm)) return false;
  return true;
}
