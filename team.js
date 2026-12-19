// Equipe fixa: cadastro dos fixos (Equipes → Fixos). A área Ponto do gerente usa as mesmas peças.
// Recebe do app.js o que precisa (ctx) para não depender das variáveis internas dele.
import {
  SETORES, DIAS, DIAS_CURTOS, SEMANA, isDate, toMin, fmtMin, span, fmtDur, pausaSugerida,
  parseShift, shiftString, overlaps, brtDate, weekHours, escalaLabel, emFerias
} from './lib/escala.js';

export const SK = s => ({ Cozinha: 'coz', 'Salão': 'sal', Bar: 'bar' })[s] || '';
export const initials = n => {
  const p = String(n || '').trim().split(/\s+/).filter(Boolean);
  return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
};
const newToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const staffLink = token => location.origin + '/ponto.html?t=' + encodeURIComponent(token);
const DEFAULT_SHIFT = '10:00-18:20';

export function createTeam(ctx) {
  const { h, $, toast } = ctx;
  const st = ctx.state;
  let fxFilter = 'ativos';

  const fixosList = (all) => Object.entries(st.fixos)
    .filter(([, f]) => all || f.ativo !== false)
    .sort((a, b) => SETORES.indexOf(a[1].funcaoPadrao) - SETORES.indexOf(b[1].funcaoPadrao) || a[1].nome.localeCompare(b[1].nome, 'pt-BR'));

  // ---------- modal genérico (conteúdo montado na hora) ----------
  function openDyn(cls, ...kids) {
    const box = $('dynBox');
    box.className = 'modal ' + (cls || '');
    box.textContent = '';
    ctx.appendAll(box, ...kids);
    ctx.openModal('dynModal');
    return box;
  }
  const closeDyn = () => ctx.closeModal('dynModal');

  // ---------- editor de horários de um dia (um ou mais horários + pausa) ----------
  // s = { per:[{ini,fim}], interv, ivManual }. Chama onChange a cada mudança.
  function periodEditor(s, onChange) {
    const root = h('div', { class: 'pe' });
    const ord = ['1º horário', '2º horário', '3º horário'];
    const list = h('div', { class: 'pe-list' });
    const pa = h('input', { type: 'number', min: '0', step: '5', class: 'pe-pa' });
    const paHint = h('div', { class: 'hint' });
    const calc = h('div', { class: 'note' });
    function draw() {
      list.textContent = '';
      s.per.forEach((x, i) => {
        const ini = h('input', { type: 'time', value: x.ini }), fim = h('input', { type: 'time', value: x.fim });
        ini.addEventListener('input', () => { x.ini = ini.value; refresh(); });
        fim.addEventListener('input', () => { x.fim = fim.value; refresh(); });
        list.append(h('div', { class: 'perrow' },
          h('span', { class: 'pl' }, s.per.length > 1 ? ord[i] : 'Horário'),
          h('label', { class: 'f' }, 'Entrada', ini),
          h('label', { class: 'f' }, 'Saída', fim),
          i > 0 ? h('button', { type: 'button', class: 'btn sm', title: 'Remover este horário', onclick: () => { s.per.splice(i, 1); draw(); refresh(); } }, '✕') : h('span')));
        if (i < s.per.length - 1) list.append(h('div', { class: 'pe-gap', 'data-i': i }));
      });
      if (s.per.length < 3) list.append(h('button', {
        type: 'button', class: 'btn sm addper', onclick: () => {
          const last = s.per[s.per.length - 1];
          const ini = fmtMin(toMin(last.fim) + 180);
          s.per.push({ ini, fim: fmtMin(toMin(ini) + 300) });
          draw(); refresh();
        }
      }, s.per.length === 1 ? '+ Adicionar segundo horário (dobra)' : '+ Adicionar outro horário'));
    }
    function refresh() {
      const valid = s.per.every(x => x.ini && x.fim && x.ini !== x.fim);
      if (!s.ivManual && valid) s.interv = pausaSugerida(s.per);
      pa.value = s.interv;
      list.querySelectorAll('.pe-gap').forEach(g => {
        const i = +g.dataset.i, a = s.per[i], b = s.per[i + 1];
        g.textContent = a.fim && b.ini ? 'intervalo de ' + fmtDur(span(a.fim, b.ini)) + ' entre os horários' : '';
      });
      paHint.textContent = s.per.length > 1
        ? 'Na dobra, o intervalo entre os horários já é o descanso. Use a pausa só se houver outra dentro de um dos horários.'
        : 'Sugestão pela duração: até 4h sem pausa, até 6h 15 min, acima disso 1h.';
      calc.textContent = '';
      if (!valid) { calc.append('Preencha entrada e saída de cada horário.'); onChange && onChange(); return; }
      const bruto = s.per.reduce((a, x) => a + span(x.ini, x.fim), 0), liq = bruto - s.interv;
      calc.append(s.per.map(x => x.ini + '–' + x.fim + ' (' + fmtDur(span(x.ini, x.fim)) + ')').join(' + ')
        + (s.interv ? ' − ' + s.interv + ' min de pausa' : '') + ' = ', h('b', null, fmtDur(Math.max(0, liq))), ' de trabalho no dia');
      if (overlaps(s.per)) calc.append(h('br'), h('b', { class: 't-bad' }, 'Os horários estão se sobrepondo.'));
      else if (s.interv >= bruto) calc.append(h('br'), h('b', { class: 't-bad' }, 'A pausa é maior que o turno.'));
      else if (liq > 600) calc.append(h('br'), h('b', { class: 't-warn' }, 'Passa de 10h no dia (8h + 2h extras), o limite da CLT.'));
      else if (liq > 480) calc.append(h('br'), h('span', { class: 't-warn' }, fmtDur(liq - 480) + ' acima de 8h: entra como hora extra / banco.'));
      onChange && onChange();
    }
    pa.addEventListener('input', () => { s.interv = Math.max(0, Math.round(+pa.value || 0)); s.ivManual = true; refresh(); });
    root.append(list,
      h('div', { class: 'pe-parow' }, h('label', { class: 'f' }, 'Pausa dentro do turno', h('span', { class: 'row', style: 'gap:6px;flex-wrap:nowrap' }, pa, h('span', { class: 'sub' }, 'min'))), paHint),
      calc);
    draw(); refresh();
    return root;
  }
  const editorState = str => {
    const p = parseShift(str || DEFAULT_SHIFT);
    return { per: p.per.map(x => ({ ...x })), interv: p.interv, ivManual: p.ivSet };
  };
  /** Texto do turno a partir do editor, ou erro. */
  function editorValue(s) {
    if (!s.per.every(x => x.ini && x.fim && x.ini !== x.fim)) return { error: 'Preencha entrada e saída de cada horário.' };
    if (overlaps(s.per)) return { error: 'Os horários estão se sobrepondo.' };
    const val = shiftString(s.per, s.ivManual ? s.interv : null);
    if (!parseShift(val)) return { error: 'A pausa precisa ser menor que o turno.' };
    return { val };
  }

  // ---------- Equipes → Fixos ----------
  function weekStrip(f) {
    return h('div', { class: 'wk' }, SEMANA.map(w => {
      const p = parseShift((f.padrao || {})[w]);
      if (!p) return h('i', { class: 'off' }, h('b', null, DIAS_CURTOS[w]), 'folga');
      return h('i', { title: DIAS[w] + ': ' + p.label + ' · ' + fmtDur(p.prev) }, h('b', null, DIAS_CURTOS[w]),
        p.per.map((x, k) => [k ? h('br') : null, ctx.hhmm(x.ini) + '–' + ctx.hhmm(x.fim)]));
    }));
  }
  function fixoCard(id, f) {
    const hoje = brtDate();
    const ferias = emFerias(f, hoje);
    const stats = ctx.monthStats ? ctx.monthStats(id) : null;
    return h('div', { class: 'fx-card' + (f.ativo === false ? ' inactive' : '') },
      h('div', { class: 'top' },
        h('span', { class: 'avatar ' + SK(f.funcaoPadrao) }, initials(f.nome)),
        h('div', { style: 'min-width:0' }, h('div', { class: 'nm' }, f.nome),
          h('div', { class: 'sub' }, [f.cargo, f.admissao && isDate(f.admissao) ? 'desde ' + f.admissao.slice(0, 4) : ''].filter(Boolean).join(' · ') || '—')),
        h('span', { class: 'spacer' }),
        f.funcaoPadrao ? h('span', { class: 'tg ' + SK(f.funcaoPadrao) }, f.funcaoPadrao) : null,
        ferias ? h('span', { class: 'tg blue' }, 'férias') : null,
        f.ativo === false ? h('span', { class: 'tg' }, 'inativo') : null),
      h('div', null,
        h('div', { class: 'fx-k' }, 'Horário padrão · ' + escalaLabel(f) + ' · ' + fmtDur(weekHours(f)) + '/sem'),
        weekStrip(f)),
      h('div', { class: 'foot' },
        stats ? [
          h('span', { class: 'tg' }, stats.dias + ' dia' + (stats.dias === 1 ? '' : 's') + ' no mês'),
          stats.faltas ? h('span', { class: 'tg bad' }, stats.faltas + ' falta' + (stats.faltas > 1 ? 's' : '')) : h('span', { class: 'tg ok' }, 'sem faltas'),
          stats.atrasos ? h('span', { class: 'tg warn' }, stats.atrasos + ' atraso' + (stats.atrasos > 1 ? 's' : '')) : null,
          stats.sem ? h('span', { class: 'tg warn', title: 'Dias escalados sem nenhuma marcação nem falta lançada' }, stats.sem + ' sem registro') : null
        ] : null,
        f.token ? null : h('span', { class: 'tg warn' }, 'sem link do ponto'),
        h('span', { class: 'spacer' }),
        ctx.openPerson ? h('button', { type: 'button', class: 'btn sm', onclick: () => ctx.openPerson(id) }, 'Ver ponto') : null,
        h('button', { type: 'button', class: 'btn sm', onclick: () => openFixo(id) }, 'Editar')));
  }
  function renderFixos() {
    const list = $('fixoList'); if (!list) return;
    const q = $('fxSearch').value.trim().toLowerCase(), setor = $('fxSetor').value;
    const items = fixosList(true).filter(([, f]) =>
      (fxFilter === 'todos' || (fxFilter === 'ativos') === (f.ativo !== false))
      && (!setor || f.funcaoPadrao === setor) && (!q || f.nome.toLowerCase().includes(q)));
    list.textContent = '';
    if (!items.length) {
      list.append(h('div', { class: 'empty' }, Object.keys(st.fixos).length
        ? 'Ninguém encontrado com esse filtro.'
        : 'Cadastre a equipe fixa: o horário padrão de cada dia da semana, as férias e o link do ponto pelo celular.'));
      return;
    }
    items.forEach(([id, f]) => list.append(fixoCard(id, f)));
  }
  $('fxSearch').addEventListener('input', renderFixos);
  $('fxSetor').addEventListener('change', renderFixos);
  $('fxActive').addEventListener('click', e => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    fxFilter = b.dataset.f;
    $('fxActive').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    renderFixos();
  });
  $('addFixoBtn').addEventListener('click', () => openFixo(null));

  // ---------- cadastro do fixo ----------
  function openFixo(id) {
    const f = id ? st.fixos[id] : null;
    const padrao = {};
    if (f) Object.assign(padrao, f.padrao || {});
    else [1, 2, 3, 4, 5, 6].forEach(w => { padrao[w] = DEFAULT_SHIFT; });
    let ferias = (f && Array.isArray(f.ferias) ? f.ferias : []).map(x => ({ ...x }));
    let token = f && f.token ? f.token : null;
    let openDay = null;

    const nome = h('input', { type: 'text', autocomplete: 'off', maxlength: '120', value: f ? f.nome : '' });
    const setor = h('select', null, h('option', { value: '' }, 'Escolha…'), SETORES.map(s => h('option', { value: s }, s)));
    setor.value = f && SETORES.includes(f.funcaoPadrao) ? f.funcaoPadrao : '';
    const cargo = h('input', { type: 'text', autocomplete: 'off', maxlength: '60', placeholder: 'ex.: Cozinheiro, Garçom, Bartender', value: f ? f.cargo || '' : '' });
    const tel = h('input', { type: 'text', inputmode: 'tel', maxlength: '15', autocomplete: 'off', placeholder: '(19) 99999-9999', value: f ? ctx.phoneFmt(f.telefone || '') : '' });
    tel.addEventListener('input', () => { tel.value = ctx.phoneFmt(tel.value); });
    const adm = h('input', { type: 'date', value: f && f.admissao ? f.admissao : '' });
    const ativo = h('input', { type: 'checkbox', checked: !f || f.ativo !== false });

    // horário padrão
    const days = h('div', { class: 'wtable' });
    const weekTot = h('div', { class: 'hint' });
    const editors = {};
    function dayRow(w) {
      const on = !!parseShift(padrao[w]);
      const tgl = h('button', { type: 'button', class: 'tgl' + (on ? ' on' : ''), title: on ? 'Trabalha — clique para folga' : 'Folga — clique para trabalhar' }, DIAS_CURTOS[w]);
      const p = parseShift(padrao[w]);
      const sum = h('div', { class: 'wsum' + (on ? '' : ' off') }, on ? [p.label, h('span', { class: 'sub' }, ' · ' + fmtDur(p.prev) + (p.dobra ? ' · dobra' : '') + (p.interv ? ' · pausa ' + p.interv + ' min' : ''))] : 'Folga');
      const edit = on ? h('button', { type: 'button', class: 'btn sm' }, openDay === w ? 'Fechar' : 'Editar') : h('span');
      tgl.addEventListener('click', () => {
        if (on) { delete padrao[w]; if (openDay === w) openDay = null; }
        else {
          const ref = SEMANA.map(x => padrao[x]).find(x => parseShift(x));
          padrao[w] = ref || DEFAULT_SHIFT;
        }
        drawDays();
      });
      if (on) edit.addEventListener('click', () => { openDay = openDay === w ? null : w; drawDays(); });
      const row = h('div', { class: 'wr' }, tgl, sum, edit);
      if (openDay !== w || !on) return row;
      const s = editors[w] = editorState(padrao[w]);
      const err = h('div', { class: 'hint t-bad' });
      const ed = periodEditor(s, () => {
        const r = editorValue(s);
        err.textContent = r.error || '';
        if (r.val) { padrao[w] = r.val; const q = parseShift(r.val); sum.textContent = ''; sum.append(q.label, h('span', { class: 'sub' }, ' · ' + fmtDur(q.prev) + (q.dobra ? ' · dobra' : '') + (q.interv ? ' · pausa ' + q.interv + ' min' : ''))); paintTot(); }
      });
      const copyAll = h('button', {
        type: 'button', class: 'btn sm', onclick: () => {
          const r = editorValue(s); if (r.error) return toast(r.error);
          SEMANA.forEach(x => { if (parseShift(padrao[x])) padrao[x] = r.val; });
          openDay = null; drawDays(); toast('Copiado para os outros dias de trabalho');
        }
      }, 'Usar este horário nos outros dias de trabalho');
      return h('div', null, row, h('div', { class: 'wedit' }, ed, err, copyAll));
    }
    function paintTot() {
      const tmp = { padrao };
      const hrs = weekHours(tmp);
      weekTot.textContent = 'Escala ' + escalaLabel(tmp) + ' · ' + fmtDur(hrs) + ' por semana' + (hrs > 44 * 60 ? ' — acima das 44h semanais da CLT' : '');
      weekTot.classList.toggle('t-warn', hrs > 44 * 60);
    }
    function drawDays() { days.textContent = ''; SEMANA.forEach(w => days.append(dayRow(w))); paintTot(); }

    // férias
    const ferBox = h('div', { class: 'fer-list' });
    function drawFerias() {
      ferBox.textContent = '';
      ferias.forEach((x, i) => {
        const de = h('input', { type: 'date', value: x.de || '' }), ate = h('input', { type: 'date', value: x.ate || '' });
        de.addEventListener('input', () => { x.de = de.value; });
        ate.addEventListener('input', () => { x.ate = ate.value; });
        ferBox.append(h('div', { class: 'fer-row' }, h('span', { class: 'sub' }, 'de'), de, h('span', { class: 'sub' }, 'até'), ate,
          h('button', { type: 'button', class: 'btn sm', title: 'Remover', onclick: () => { ferias.splice(i, 1); drawFerias(); } }, '✕')));
      });
      ferBox.append(h('button', { type: 'button', class: 'btn sm addper', onclick: () => { ferias.push({ de: '', ate: '' }); drawFerias(); } }, '+ Adicionar férias'));
    }

    // link do ponto
    const linkBox = h('div', { class: 'link-box' });
    function drawLink() {
      linkBox.textContent = '';
      if (!id) { linkBox.append(h('div', { class: 'hint' }, 'O link do ponto é criado quando você salvar o cadastro.')); return; }
      if (!token) {
        linkBox.append(h('div', { class: 'hint' }, 'Esta pessoa ainda não tem link do ponto.'),
          h('button', { type: 'button', class: 'btn sm', onclick: () => setToken(newToken(), 'Link criado') }, 'Criar link do ponto'));
        return;
      }
      const url = staffLink(token);
      const digits = ctx.phoneDigits(tel.value);
      const msg = 'Olá, ' + ctx.firstName(nome.value) + '! Este é o seu link do ponto no Turnô:\n' + url
        + '\n\nAbra no celular, adicione à tela de início e ative as notificações para receber os lembretes do turno.';
      linkBox.append(
        h('code', { class: 'link-url' }, url),
        h('div', { class: 'row', style: 'gap:6px' },
          h('button', { type: 'button', class: 'btn sm', onclick: () => ctx.copy(url, 'Link copiado') }, 'Copiar link'),
          h('a', { class: 'btn sm wa', target: '_blank', rel: 'noopener', href: 'https://wa.me/' + (digits.length >= 10 ? '55' + digits : '') + '?text=' + encodeURIComponent(msg) }, 'Enviar no WhatsApp'),
          h('span', { class: 'spacer' }),
          h('button', {
            type: 'button', class: 'btn sm danger', onclick: () => {
              if (confirm('Gerar um link novo? O link antigo para de funcionar e a pessoa precisa abrir o novo.')) setToken(newToken(), 'Link novo gerado');
            }
          }, 'Gerar novo link')),
        h('div', { class: 'hint' }, 'Quem tem este link registra o ponto como esta pessoa. Se ele vazar, gere um novo.'));
    }
    async function setToken(t, msg) {
      try { await ctx.db().collection('fixos').doc(id).update({ token: t }); token = t; drawLink(); toast(msg); }
      catch (e) { ctx.handleWriteError(e); }
    }

    const err = h('p', { class: 'auth-message err', role: 'status' });
    const saveBtn = h('button', { type: 'submit', class: 'btn primary' }, 'Salvar');
    const form = h('form', { novalidate: true },
      h('h2', null, f ? 'Editar colaborador fixo' : 'Novo colaborador fixo'),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' }, h('label', null, 'Nome completo'), nome),
        h('div', { class: 'field' }, h('label', null, 'Setor'), setor),
        h('div', { class: 'field' }, h('label', null, 'Cargo'), cargo),
        h('div', { class: 'field' }, h('label', null, 'Telefone (WhatsApp)'), tel),
        h('div', { class: 'field' }, h('label', null, 'Data de admissão'), adm),
        h('div', { class: 'field', style: 'align-self:end' }, h('label', { class: 'checkline' }, ativo, ' Ativo'))),
      h('div', { class: 'fx-sec' }, h('h3', null, 'Horário padrão da semana'),
        h('div', { class: 'hint', style: 'margin:0 0 8px' }, 'A escala de cada semana já vem preenchida com este padrão. Trocas de um dia só são feitas em Ponto → Escala da semana.'),
        days, weekTot),
      h('div', { class: 'fx-sec' }, h('h3', null, 'Férias'), ferBox),
      h('div', { class: 'fx-sec' }, h('h3', null, 'Link do ponto'), linkBox),
      err,
      h('div', { class: 'actions' }, saveBtn, h('button', { type: 'button', class: 'btn', 'data-close': true }, 'Cancelar'),
        h('div', { class: 'spacer' }),
        f ? h('button', {
          type: 'button', class: 'btn danger', onclick: async () => {
            if (!confirm('Excluir ' + f.nome + '? O histórico de ponto fica guardado, mas some das telas. Para só tirar da escala, desmarque "Ativo".')) return;
            try { await ctx.db().collection('fixos').doc(id).delete(); closeDyn(); toast('Cadastro excluído'); }
            catch (e) { ctx.handleWriteError(e); }
          }
        }, 'Excluir') : null));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      err.textContent = '';
      const n = nome.value.trim().replace(/\s+/g, ' ');
      if (n.length < 2) { err.textContent = 'Informe o nome.'; return nome.focus(); }
      if (!setor.value) { err.textContent = 'Escolha o setor (conta para o mínimo por setor).'; return setor.focus(); }
      const digits = ctx.phoneDigits(tel.value);
      if (digits && digits.length < 10) { err.textContent = 'Telefone precisa ter DDD + número.'; return tel.focus(); }
      if (openDay != null) { const r = editorValue(editors[openDay]); if (r.error) { err.textContent = DIAS[openDay] + ': ' + r.error; return; } }
      const fer = ferias.filter(x => x.de || x.ate);
      if (fer.some(x => !isDate(x.de) || !isDate(x.ate) || x.ate < x.de)) { err.textContent = 'Confira as datas das férias (início e fim, fim depois do início).'; return; }
      const pad = {};
      SEMANA.forEach(w => { if (parseShift(padrao[w])) pad[w] = padrao[w]; });
      const body = {
        nome: n, funcaoPadrao: setor.value, cargo: cargo.value.trim(), telefone: digits,
        admissao: adm.value || null, ativo: ativo.checked, padrao: pad, ferias: fer.sort((a, b) => a.de.localeCompare(b.de))
      };
      saveBtn.disabled = true;
      try {
        if (id) await ctx.db().collection('fixos').doc(id).update(body);
        else await ctx.db().collection('fixos').add({ ...body, token: newToken(), criadoEm: new Date().toISOString() });
        closeDyn(); toast(id ? 'Cadastro salvo' : 'Colaborador cadastrado — envie o link do ponto para ele');
      } catch (e2) { ctx.handleWriteError(e2); }
      finally { saveBtn.disabled = false; }
    });
    drawDays(); drawFerias(); drawLink();
    openDyn('wide', form);
    if (!f) setTimeout(() => nome.focus(), 50);
  }

  function counts() {
    const all = Object.values(st.fixos);
    return { fixos: all.filter(f => f.ativo !== false).length };
  }

  return { renderFixos, openFixo, openDyn, closeDyn, periodEditor, editorState, editorValue, fixosList, counts };
}
