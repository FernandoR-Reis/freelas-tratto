import { adminClient, requirePost } from './_lib/auth.js';
import { notifyCompany, shiftUrl } from './_lib/push.js';
import { describeShift, shiftStart, shortName } from './_lib/shifts.js';
import { companyOf } from './_lib/staff.js';

// Página de confirmação do freela (confirmar.html, endereço /confirmar/<código>).
// O freela não tem conta: o código vem da mensagem de WhatsApp e aponta para um
// documento em "links" com { tipo: 'confirmar', freelaId, semana }.
//   ver:       nome, empresa e os turnos da pessoa naquela semana
//   responder: { escalaId, resposta: 'sim' | 'nao' } grava a resposta no turno e avisa os gerentes

export const isCode = v => typeof v === 'string' && /^[a-z0-9]{6,16}$/.test(v);
const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

function addDaysStr(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Pode responder até o início do turno (depois disso a resposta não muda mais nada). */
export function canAnswer(shift, now = new Date()) {
  const start = shiftStart(shift);
  return !!start && now < start;
}

export async function linkOf(admin, code) {
  const { data, error } = await admin.from('tratto_documents').select('company_id, data')
    .eq('collection', 'links').eq('id', code).limit(1);
  if (error) throw error;
  const row = data && data[0];
  const d = row && row.data;
  if (!d || d.tipo !== 'confirmar' || typeof d.freelaId !== 'string' || !isDate(d.semana)) return null;
  return { companyId: row.company_id, freelaId: d.freelaId, semana: d.semana };
}

async function shiftsOf(admin, link) {
  const { data, error } = await admin.from('tratto_documents').select('id, data')
    .eq('company_id', link.companyId).eq('collection', 'escalas')
    .eq('data->>freelaId', link.freelaId)
    .gte('data->>data', link.semana).lte('data->>data', addDaysStr(link.semana, 6)).limit(50);
  if (error) throw error;
  return (data || []).filter(r => r.data && r.data.presenca !== 'faltou')
    .sort((a, b) => (a.data.data + (a.data.inicio || '')).localeCompare(b.data.data + (b.data.inicio || '')));
}

const view = (row, now) => {
  const s = row.data;
  return { id: row.id, data: s.data, funcao: s.funcao || '', inicio: s.inicio || '', fim: s.fim || '',
    valor: typeof s.valor === 'number' ? s.valor : null, resposta: s.confirmacao === 'sim' || s.confirmacao === 'nao' ? s.confirmacao : null,
    aberto: canAnswer(s, now) };
};

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  res.setHeader('Cache-Control', 'no-store');
  const admin = adminClient();
  if (!admin) return res.status(503).json({ error: 'O servidor não está configurado.' });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!isCode(body.code)) return res.status(404).json({ error: 'Este link de confirmação não existe ou expirou.' });

  try {
    const link = await linkOf(admin, body.code);
    if (!link) return res.status(404).json({ error: 'Este link de confirmação não existe ou expirou.' });
    const now = new Date();

    if (body.action === 'ver') {
      const [company, freela, rows] = await Promise.all([
        companyOf(admin, link.companyId),
        admin.from('tratto_documents').select('data').eq('company_id', link.companyId)
          .eq('collection', 'freelas').eq('id', link.freelaId).limit(1),
        shiftsOf(admin, link)
      ]);
      if (freela.error) throw freela.error;
      const f = freela.data && freela.data[0] && freela.data[0].data;
      return res.status(200).json({
        nome: f ? shortName(f.nome) : '',
        empresa: company ? company.name : '',
        turnos: rows.map(r => view(r, now))
      });
    }

    if (body.action === 'responder') {
      const ans = body.resposta;
      if (ans !== 'sim' && ans !== 'nao') return res.status(400).json({ error: 'Resposta inválida.' });
      if (typeof body.escalaId !== 'string') return res.status(400).json({ error: 'Turno inválido.' });
      const rows = await shiftsOf(admin, link);
      const row = rows.find(r => r.id === body.escalaId);
      if (!row) return res.status(404).json({ error: 'Esse turno não está mais na sua escala. Fale com a equipe.' });
      if (!canAnswer(row.data, now)) return res.status(409).json({ error: 'Esse turno já começou. Fale com a equipe.' });

      const at = now.toISOString();
      const changed = row.data.confirmacao !== ans || row.data.confirmacaoManual;
      const { error } = await admin.rpc('merge_tratto_document_service', {
        target_company: link.companyId, target_collection: 'escalas', target_id: row.id,
        changes: { confirmacao: ans, confirmacaoEm: at, confirmacaoManual: false, confirmacaoVia: 'link' }
      });
      if (error) throw error;

      if (changed) {
        try {
          const { data: fr } = await admin.from('tratto_documents').select('data').eq('company_id', link.companyId)
            .eq('collection', 'freelas').eq('id', link.freelaId).limit(1);
          const name = fr && fr[0] && fr[0].data ? shortName(fr[0].data.nome) : 'Freela';
          await notifyCompany(admin, {
            key: `link:${row.id}:${ans}:${at}`,
            companyId: link.companyId,
            kind: ans === 'sim' ? 'confirmed' : 'declined',
            escalaIds: [row.id],
            title: `${ans === 'sim' ? '✅' : '❌'} ${name} ${ans === 'sim' ? 'confirmou' : 'avisou que não vai'}`,
            body: describeShift(row.data) + (ans === 'nao' ? '\nToque para marcar outra pessoa no lugar.' : ''),
            url: shiftUrl(link.companyId, row.id)
          });
        } catch (e) { console.error('Confirm push failed:', e && (e.message || e.code)); }
      }
      return res.status(200).json({ ok: true, turno: view({ id: row.id, data: { ...row.data, confirmacao: ans } }, now) });
    }

    return res.status(400).json({ error: 'Ação inválida.' });
  } catch (error) {
    console.error('Confirmar failed:', error && (error.message || error.code));
    return res.status(500).json({ error: 'Não foi possível carregar agora. Tente de novo em instantes.' });
  }
}
