/* Conferência de Albarans — lógica da aplicação
   Tudo corre no telemóvel. Nenhum dado sai do aparelho. */

/* ───────────────────────── 1. Parser de albarans ─────────────────────────
   O PDF da Fruites Montbui não tem linhas de grelha: as colunas são
   definidas pela posição horizontal (x) de cada palavra. Estes limites
   foram medidos no albarán 401305. Para acrescentar outro fornecedor,
   acrescente um objeto novo a PERFIS com os seus limites de coluna.        */

const PERFIS = [{
  nome: 'Fruites Montbui S.L.',
  deteta: t => /Fruites\s+Montbui/i.test(t),
  cols: [['plu',0,30],['cajas',30,58],['cantidad',58,98],['producto',98,312],
         ['lot',312,344],['caducidad',344,396],['precio',396,432],
         ['importe',432,470],['pvp',470,506],['importePvp',506,540],['margen',540,9999]]
}];

const num = s => {
  if (!s) return null;
  const v = parseFloat(String(s).replace(/\./g, '').replace(',', '.'));
  return isNaN(v) ? null : v;
};

/** Agrupa os itens de texto de uma página em linhas, por coordenada y. */
function agruparLinhas(items) {
  const linhas = new Map();
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const y = Math.round(it.transform[5]);
    if (!linhas.has(y)) linhas.set(y, []);
    linhas.get(y).push({ x: it.transform[4], w: it.width || 0, s: it.str });
  }
  return [...linhas.entries()]
    .sort((a, b) => b[0] - a[0])                    // de cima para baixo
    .map(([, row]) => row.sort((a, b) => a.x - b.x));
}

/** Distribui as palavras de uma linha pelas colunas do perfil. */
function celulas(row, cols) {
  const cell = {}, fim = {};
  for (const r of row) {
    const t = r.s.trim();
    if (!t) continue;
    const c = cols.find(c => r.x >= c[1] && r.x < c[2]);
    if (!c) continue;
    const k = c[0];
    // junta sem espaço quando o pedaço encosta no anterior (kerning do PDF)
    const sep = cell[k] === undefined ? '' : (r.x - fim[k] > 0.8 ? ' ' : '');
    cell[k] = (cell[k] || '') + sep + t;
    fim[k] = r.x + r.w;
  }
  return cell;
}

async function lerAlbaran(ficheiro) {
  const buf = await ficheiro.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
  const res = { lineas: [], proveedor: null, albaran: null, fecha: null, almacen: null };
  let perfil = null;

  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    const linhas = agruparLinhas(tc.items);
    const texto = linhas.map(r => r.map(x => x.s).join(' ')).join('\n');

    if (!perfil) {
      perfil = PERFIS.find(f => f.deteta(texto)) || PERFIS[0];
      res.proveedor = perfil.nome;
    }

    let dentro = false;
    const pendente = [];

    for (const row of linhas) {
      const raw = row.map(r => r.s).join(' ').replace(/\s+/g, ' ').trim();

      if (!res.albaran)  { const m = raw.match(/Albar[áa]n:\s*(\d+)/i);     if (m) res.albaran = m[1]; }
      if (!res.fecha)    { const m = raw.match(/^(\d{2}\/\d{2}\/\d{4})/);   if (m) res.fecha   = m[1]; }
      if (!res.almacen)  { const m = raw.match(/Almac[ée]n:\s*(\S+)/i);     if (m) res.almacen = m[1]; }

      if (!dentro) { if (/^PLU\b/.test(raw)) dentro = true; continue; }

      const c = celulas(row, perfil.cols);
      const plu = c.plu || '';

      // linha de continuação: só nome de produto, sem PLU
      if (!/^\d{3,6}$/.test(plu)) {
        if (c.producto && !/Total/i.test(c.producto)) pendente.push(c.producto);
        continue;
      }
      if (/Total/i.test(c.producto || '')) continue;   // subtotais

      const producto = [...pendente, c.producto || ''].join(' ').replace(/\s+/g, ' ').trim();
      pendente.length = 0;

      const cad = /^\d{2}\/\d{2}\/\d{4}$/.test(c.caducidad || '') ? c.caducidad : null;
      res.lineas.push({
        plu, producto,
        lote: c.lot || null,
        caducidad: cad,
        cajas: parseInt(c.cajas) || 0,
        cantidad: num(c.cantidad),
        precio: num(c.precio),
        pvp: num(c.pvp),
        estado: 'pendiente',
        motivos: [],
        realCaducidad: null,
        realCajas: null,
        realCantidad: null,
        nota: ''
      });
    }
  }
  return res;
}

/* ───────────────────────── 2. Estado e armazenamento ───────────────────── */

const CHAVE = 'conf-albarans-v1';
let conf = null;                 // conferência aberta
let ecra = 'home';               // home | check | report
let filtro = 'todas';
let aberto = null;               // índice da linha com painel aberto

const guardar = () => {
  if (!conf) return;
  try {
    const todas = carregarTodas().filter(c => c.id !== conf.id);
    todas.unshift(conf);
    localStorage.setItem(CHAVE, JSON.stringify(todas.slice(0, 50)));
  } catch (e) { /* armazenamento indisponível — a app continua a funcionar */ }
};
const carregarTodas = () => {
  try { return JSON.parse(localStorage.getItem(CHAVE) || '[]'); } catch (e) { return []; }
};

/* ───────────────────────── 3. Utilitários de data ──────────────────────── */

const paraISO = d => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || '');
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};
const paraBR = d => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (d || '');
};
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const MOTIVOS = ['Data diferente', 'Quantidade a menos',
                 'Quantidade a mais', 'Produto não pedido', 'Mau estado'];

/* ───────────────────────── 4. Navegação ────────────────────────────────── */

const $ = id => document.getElementById(id);
const ecras = { home: $('home'), check: $('check'), report: $('report') };

function mostrar(nome) {
  ecra = nome;
  for (const k in ecras) ecras[k].classList.toggle('hide', k !== nome);
  $('back').classList.toggle('hide', nome === 'home');
  $('title').textContent = nome === 'home' ? 'Conferência de Albarans'
    : nome === 'check' ? `Albarán ${conf?.albaran || ''}`
    : 'Relatório';
  if (nome === 'home') desenharHistorico();
  if (nome === 'check') desenharLista();
  if (nome === 'report') desenharRelatorio();
  window.scrollTo(0, 0);
  medirCabecalho();
  snap();
}

$('back').onclick = () => mostrar(ecra === 'report' ? 'check' : 'home');

/* ───────────────────────── 5. Ecrã inicial ─────────────────────────────── */

function desenharHistorico() {
  const todas = carregarTodas();
  const el = $('hist');
  if (!todas.length) { el.innerHTML = '<div class="empty">Ainda não há conferências guardadas.</div>'; return; }
  el.innerHTML = todas.map(c => {
    const inc = c.lineas.filter(l => l.estado === 'incidencia').length;
    const pen = c.lineas.filter(l => l.estado === 'pendiente').length;
    const p = pen ? `<span class="pill pend">${pen} por conferir</span>`
      : inc ? `<span class="pill inc">${inc} incidência${inc > 1 ? 's' : ''}</span>`
      : '<span class="pill ok">Sem incidências</span>';
    return `<button class="rowitem" data-id="${esc(c.id)}">
      <span><b>Albarán ${esc(c.albaran || '—')}</b>
      <small>${esc(c.fecha || '')} · ${esc(c.proveedor || '')} · ${c.lineas.length} linhas</small></span>${p}</button>`;
  }).join('');
  el.querySelectorAll('[data-id]').forEach(b => b.onclick = () => {
    conf = carregarTodas().find(c => c.id === b.dataset.id);
    if (conf) { aberto = null; limparVista(); mostrar('check'); }
  });
}

$('pick').onclick = () => $('file').click();
$('file').onchange = e => { if (e.target.files[0]) abrir(e.target.files[0]); };

const drop = $('drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) abrir(f); });

async function abrir(ficheiro) {
  const err = $('err');
  err.classList.add('hide');
  $('pick').disabled = true;
  $('pick').textContent = 'A ler…';
  try {
    const r = await lerAlbaran(ficheiro);
    if (!r.lineas.length) throw new Error('Não foi reconhecida nenhuma linha de produto neste PDF. O formato pode ser de outro fornecedor.');
    conf = Object.assign(r, { id: 'c' + Date.now(), criado: new Date().toISOString(), ficheiro: ficheiro.name });
    // linhas sem data no albarán = produto sem validade (ex.: vinho); não são incidência
    aberto = null; limparVista();
    guardar();
    mostrar('check');
  } catch (e) {
    err.textContent = e.message || 'Não foi possível ler este PDF.';
    err.classList.remove('hide');
  } finally {
    $('pick').disabled = false;
    $('pick').textContent = 'Abrir PDF';
    $('file').value = '';
  }
}

/* ───────────────────────── 6. Ecrã de conferência ──────────────────────── */

/* ── pesquisa, filtro e ordenação ── */

let busca = '';                  // texto da barra de pesquisa
let ordem = 'albaran';           // albaran | nome | validade

/** Minúsculas e sem acentos, carácter a carácter (para alinhar o realce). */
const normCar = c => c.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const norm = s => [...String(s ?? '')].map(normCar).join('');
const termos = () => norm(busca).split(/\s+/).filter(Boolean);

const FILTROS = {
  todas:       () => true,
  pendentes:   l => l.estado === 'pendiente',
  conformes:   l => l.estado === 'ok',
  incidencias: l => l.estado === 'incidencia',
  semdata:     l => !l.caducidad
};

/** Linhas que correspondem à pesquisa (todas as palavras têm de aparecer). */
function porPesquisa() {
  const t = termos();
  return conf.lineas.map((l, i) => ({ l, i })).filter(({ l }) => {
    if (!t.length) return true;
    const alvo = norm(`${l.producto} ${l.plu} ${l.lote || ''}`);
    return t.every(x => alvo.includes(x));
  });
}

function visiveis() {
  const itens = porPesquisa().filter(({ l }) => FILTROS[filtro](l));
  if (ordem === 'nome') itens.sort((a, b) => a.l.producto.localeCompare(b.l.producto, 'es'));
  if (ordem === 'validade') {
    const k = l => paraISO(l.realCaducidad || l.caducidad) || '9999';   // sem validade no fim
    itens.sort((a, b) => k(a.l).localeCompare(k(b.l)) || a.i - b.i);
  }
  return itens;
}

/** Escapa o texto e marca as partes que correspondem à pesquisa. */
function realce(s) {
  const cs = [...String(s ?? '')], t = termos();
  if (!t.length) return esc(cs.join(''));
  const ns = cs.map(normCar);
  if (ns.some(c => c.length !== 1)) return esc(cs.join(''));
  const n = ns.join(''), m = new Array(cs.length).fill(false);
  for (const x of t) for (let p = n.indexOf(x); p >= 0; p = n.indexOf(x, p + 1))
    for (let k = p; k < p + x.length; k++) m[k] = true;
  let out = '';
  cs.forEach((c, k) => {
    if (m[k] && !m[k - 1]) out += '<mark>';
    out += esc(c);
    if (m[k] && !m[k + 1]) out += '</mark>';
  });
  return out;
}

function sincronizarFerramentas() {
  $('q').value = busca;
  $('qx').classList.toggle('hide', !busca);
  $('ordem').value = ordem;
  document.querySelectorAll('.filters button')
    .forEach(x => x.setAttribute('aria-pressed', String(x.dataset.f === filtro)));
}

function limparVista() { filtro = 'todas'; busca = ''; ordem = 'albaran'; sincronizarFerramentas(); }

document.querySelectorAll('.filters button').forEach(b => b.onclick = () => {
  filtro = b.dataset.f;
  sincronizarFerramentas();
  desenharLista();
});

$('q').oninput = () => { busca = $('q').value; $('qx').classList.toggle('hide', !busca); desenharLista(); };
$('q').onkeydown = e => { if (e.key === 'Enter') $('q').blur(); };        // fecha o teclado
$('qx').onclick = () => { busca = ''; sincronizarFerramentas(); desenharLista(); $('q').focus(); };
$('ordem').onchange = () => { ordem = $('ordem').value; desenharLista(); };

// a barra de ferramentas fica colada por baixo do cabeçalho
const medirCabecalho = () => document.documentElement.style.setProperty('--barh', $('bar').offsetHeight + 'px');
addEventListener('resize', medirCabecalho);

const contagens = () => ({
  ok: conf.lineas.filter(l => l.estado === 'ok').length,
  inc: conf.lineas.filter(l => l.estado === 'incidencia').length,
  pen: conf.lineas.filter(l => l.estado === 'pendiente').length
});

function desenharLista() {
  if (!conf) return mostrar('home');
  $('cAlb').textContent = `Albarán ${conf.albaran || '—'}`;
  $('cMeta').textContent = [conf.proveedor, conf.fecha, conf.almacen && 'Armazém ' + conf.almacen,
                            conf.lineas.length + ' linhas'].filter(Boolean).join(' · ');
  const c = contagens();
  $('nOk').textContent = c.ok; $('nIn').textContent = c.inc; $('nPe').textContent = c.pen;
  $('cBar').style.width = Math.round((c.ok + c.inc) / conf.lineas.length * 100) + '%';

  // contagem em cada filtro (respeita a pesquisa)
  const achados = porPesquisa();
  document.querySelectorAll('.filters button').forEach(b => {
    b.querySelector('.n').textContent = achados.filter(({ l }) => FILTROS[b.dataset.f](l)).length;
  });

  const itens = visiveis();
  $('qinfo').textContent = busca.trim()
    ? `${itens.length} de ${conf.lineas.length} produtos` : '';
  $('list').innerHTML = itens.length
    ? itens.map(({ l, i }) => cartao(l, i)).join('')
    : busca.trim()
      ? `<div class="empty">Nenhum produto encontrado para “${esc(busca.trim())}”${filtro !== 'todas' ? ' neste filtro' : ''}.</div>`
      : '<div class="empty">Nada nesta vista.</div>';
  ligarCartoes();
}

function cartao(l, i) {
  const cls = l.estado === 'ok' ? 'ok' : l.estado === 'incidencia' ? 'inc' : '';
  const dataFacto = l.caducidad
    ? `<div class="fact"><span>Validade no albarán</span><b>${esc(l.caducidad)}</b></div>`
    : `<div class="fact"><span>Validade</span><b>Produto sem validade</b></div>`;
  const real = l.estado === 'incidencia' ? `<div class="note">
      Registado: ${esc(l.motivos.join(', ') || 'incidência')}${l.realCaducidad ? ' · validade real ' + esc(l.realCaducidad) : ''}${l.realCantidad != null ? ' · ' + esc(l.realCantidad) + ' un. recebidas' : ''}${l.nota ? ' · ' + esc(l.nota) : ''}
    </div>` : '';

  return `<article class="card ${cls}" data-i="${i}">
    <h3>${realce(l.producto)}</h3>
    <div class="meta">PLU ${realce(l.plu)}${l.lote ? ' · Lote ' + realce(l.lote) : ''}</div>
    <div class="facts">
      <div class="fact"><span>Caixas</span><b>${l.cajas}</b></div>
      <div class="fact"><span>Unidades</span><b>${l.cantidad ?? '—'}</b></div>
      ${dataFacto}
    </div>
    <div class="acts">
      <button class="a-ok" aria-pressed="${l.estado === 'ok'}">✓ Conforme</button>
      <button class="a-in" aria-pressed="${l.estado === 'incidencia'}">⚠ Incidência</button>
    </div>
    ${real}
    ${aberto === i ? painel(l, i) : ''}
  </article>`;
}

function painel(l, i) {
  return `<div class="panel">
    <div class="chips">${MOTIVOS.map(m =>
      `<button data-m="${esc(m)}" aria-pressed="${l.motivos.includes(m)}">${esc(m)}</button>`).join('')}</div>
    <div class="fields">
      <div class="f3">
        <label for="d${i}">Validade real (a que vem na caixa)</label>
        <input type="date" id="d${i}" class="i-date" value="${paraISO(l.realCaducidad || l.caducidad)}">
      </div>
      <div>
        <label for="cx${i}">Caixas recebidas</label>
        <input type="number" inputmode="numeric" id="cx${i}" class="i-cx" value="${l.realCajas ?? l.cajas}" min="0">
      </div>
      <div>
        <label for="q${i}">Unidades recebidas</label>
        <input type="number" inputmode="decimal" id="q${i}" class="i-q" value="${l.realCantidad ?? l.cantidad ?? ''}" min="0">
      </div>
      <div class="f3">
        <label for="n${i}">Observação</label>
        <textarea id="n${i}" class="i-n" placeholder="Opcional">${esc(l.nota)}</textarea>
      </div>
    </div>
    <button class="btn full" style="margin-top:12px" data-save="${i}">Guardar incidência</button>
  </div>`;
}

function ligarCartoes() {
  $('list').querySelectorAll('.card').forEach(card => {
    const i = +card.dataset.i, l = conf.lineas[i];

    card.querySelector('.a-ok').onclick = () => {
      l.estado = l.estado === 'ok' ? 'pendiente' : 'ok';
      if (l.estado === 'ok') { l.motivos = []; l.realCaducidad = null; l.realCajas = null; l.realCantidad = null; l.nota = ''; aberto = null; }
      guardar(); desenharLista();
    };

    card.querySelector('.a-in').onclick = () => { aberto = aberto === i ? null : i; desenharLista(); };

    card.querySelectorAll('[data-m]').forEach(b => b.onclick = () => {
      const m = b.dataset.m;
      l.motivos = l.motivos.includes(m) ? l.motivos.filter(x => x !== m) : [...l.motivos, m];
      b.setAttribute('aria-pressed', String(l.motivos.includes(m)));
      snap();
    });

    const sv = card.querySelector('[data-save]');
    if (sv) sv.onclick = () => {
      const g = s => card.querySelector(s);
      l.realCaducidad = paraBR(g('.i-date').value) || null;
      l.realCajas     = g('.i-cx').value === '' ? null : +g('.i-cx').value;
      l.realCantidad  = g('.i-q').value  === '' ? null : +g('.i-q').value;
      l.nota          = g('.i-n').value.trim();

      // sem motivo escolhido, deduz-se do que foi corrigido
      if (!l.motivos.length) {
        if (l.caducidad && l.realCaducidad && l.realCaducidad !== l.caducidad) l.motivos.push('Data diferente');
        if (l.realCantidad != null && l.cantidad != null && l.realCantidad < l.cantidad) l.motivos.push('Quantidade a menos');
        if (l.realCantidad != null && l.cantidad != null && l.realCantidad > l.cantidad) l.motivos.push('Quantidade a mais');
      }

      if (l.realCajas != null && l.realCajas !== l.cajas && !l.motivos.length)
        l.motivos.push(l.realCajas < l.cajas ? 'Quantidade a menos' : 'Quantidade a mais');
      l.estado = 'incidencia';

      aberto = null; guardar(); desenharLista();
    };
  });
  snap();
}

$('finish').onclick = () => mostrar('report');

/* ───────────────────────── 7. Relatório ────────────────────────────────── */

function incidencias() { return conf.lineas.filter(l => l.estado === 'incidencia'); }

// validade atualizada: a real (corrigida na conferência) ou a do albarán
const validadeFinal = l => l.realCaducidad || l.caducidad || 'Sem validade';
const caixasFinal   = l => l.realCajas ?? l.cajas;
const unidadesFinal = l => l.realCantidad ?? l.cantidad;
const fmtN = v => v == null ? '—' : String(v).replace('.', ',');
const ESTADO = { ok: 'Conforme', incidencia: 'INCIDÊNCIA', pendiente: 'Por conferir' };

/** Linhas de detalhe de uma incidência (o que mudou em relação ao albarán). */
function diferencas(l, seta) {
  const d = [];
  if (l.realCaducidad && l.realCaducidad !== l.caducidad)
    d.push(`Validade: albarán ${l.caducidad || 'sem validade'} ${seta} real ${l.realCaducidad}`);
  if (l.realCajas != null && l.realCajas !== l.cajas)
    d.push(`Caixas: albarán ${fmtN(l.cajas)} ${seta} recebidas ${fmtN(l.realCajas)}`);
  if (l.realCantidad != null && l.realCantidad !== l.cantidad)
    d.push(`Unidades: albarán ${fmtN(l.cantidad)} ${seta} recebidas ${fmtN(l.realCantidad)}`);
  if (l.nota) d.push(`Obs.: ${l.nota}`);
  return d;
}

function desenharRelatorio() {
  const c = contagens();
  $('rOk').textContent = c.ok; $('rIn').textContent = c.inc; $('rPe').textContent = c.pen;
  $('rList').innerHTML = conf.lineas.map(l => {
    const cls = l.estado === 'ok' ? 'ok' : l.estado === 'incidencia' ? 'inc' : 'pend';
    const valMudou = l.realCaducidad && l.realCaducidad !== l.caducidad;
    const inc = l.estado === 'incidencia' ? `
      <div class="mot">⚠ ${esc(l.motivos.join(', ') || 'Incidência')}</div>
      ${diferencas(l, '→').map(d => `<div class="d">${esc(d)}</div>`).join('')}` : '';
    return `<div class="it ${cls}">
      <div class="top"><h4>${esc(l.producto)}</h4><span class="pill ${cls}">${ESTADO[l.estado]}</span></div>
      <div class="d">PLU ${esc(l.plu)}${l.lote ? ' · Lote ' + esc(l.lote) : ''}</div>
      <div class="vals">
        <span>Validade <b${valMudou ? ' class="chg"' : ''}>${esc(validadeFinal(l))}</b></span>
        <span>Caixas <b>${esc(fmtN(caixasFinal(l)))}</b></span>
        <span>Unidades <b>${esc(fmtN(unidadesFinal(l)))}</b></span>
      </div>${inc}
    </div>`;
  }).join('');
}

function textoRelatorio() {
  const c = contagens();
  const L = [];
  L.push('RELATÓRIO DE CONFERÊNCIA DE MERCADORIA');
  L.push('');
  L.push(`Albarán: ${conf.albaran || '—'}`);
  L.push(`Fornecedor: ${conf.proveedor || '—'}`);
  L.push(`Data do albarán: ${conf.fecha || '—'}`);
  if (conf.almacen) L.push(`Armazém: ${conf.almacen}`);
  L.push(`Conferido por: ${$('who').value.trim() || '—'}`);
  L.push(`Conferido em: ${new Date().toLocaleString('pt-PT')}`);
  L.push('');
  L.push(`Linhas: ${conf.lineas.length}  |  Conformes: ${c.ok}  |  Incidências: ${c.inc}  |  Por conferir: ${c.pen}`);
  L.push('');
  L.push('PRODUTOS');
  L.push('');
  conf.lineas.forEach((l, n) => {
    const inc = l.estado === 'incidencia';
    L.push(`${n + 1}. ${inc ? '⚠ ' : ''}${l.producto}  [${ESTADO[l.estado]}]`);
    L.push(`   PLU ${l.plu}${l.lote ? ' · Lote ' + l.lote : ''}`);
    L.push(`   Validade: ${validadeFinal(l)}  |  Caixas: ${fmtN(caixasFinal(l))}  |  Unidades: ${fmtN(unidadesFinal(l))}`);
    if (inc) {
      L.push(`   >>> INCIDÊNCIA: ${l.motivos.join(', ') || 'incidência'}`);
      diferencas(l, '→').forEach(d => L.push(`   >>> ${d}`));
    }
    L.push('');
  });
  return L.join('\n');
}

$('gentxt').onclick = () => {
  const o = $('out');
  o.textContent = textoRelatorio();
  o.classList.remove('hide');
  navigator.clipboard?.writeText(o.textContent).catch(() => {});
};

$('genpdf').onclick = () => {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const M = 14, W = 210 - M * 2, FUNDO = 284;
  let y = M;

  const cor = c => Array.isArray(c) ? doc.setTextColor(c[0], c[1], c[2]) : doc.setTextColor(c == null ? 40 : c);
  const fonte = (size, bold) => { doc.setFontSize(size); doc.setFont('helvetica', bold ? 'bold' : 'normal'); };
  const linha = () => { doc.setDrawColor(210); doc.line(M, y, M + W, y); y += 6; };
  const txt = (s, size, bold, color) => {
    fonte(size, bold); cor(color);
    for (const l of doc.splitTextToSize(s, W)) {
      if (y > 278) { doc.addPage(); y = M; }
      doc.text(l, M, y); y += size * 0.52;
    }
  };

  const VERM = [185, 28, 28], VERDE = [21, 128, 61], LARANJA = [180, 83, 9];

  txt('Relatório de conferência de mercadoria', 16, true); y += 2;
  linha();
  txt(`Albarán: ${conf.albaran || '—'}`, 10.5);
  txt(`Fornecedor: ${conf.proveedor || '—'}`, 10.5);
  txt(`Data do albarán: ${conf.fecha || '—'}${conf.almacen ? '   ·   Armazém: ' + conf.almacen : ''}`, 10.5);
  txt(`Conferido por: ${$('who').value.trim() || '—'}`, 10.5);
  txt(`Conferido em: ${new Date().toLocaleString('pt-PT')}`, 10.5);
  y += 3; linha();

  const c = contagens();
  fonte(11, true); cor(40);
  doc.text(`Linhas: ${conf.lineas.length}`, M, y);
  cor(VERDE); doc.text(`Conformes: ${c.ok}`, M + 32, y);
  cor(VERM);  doc.text(`Incidências: ${c.inc}`, M + 72, y);
  cor(c.pen ? LARANJA : 40); doc.text(`Por conferir: ${c.pen}`, M + 116, y);
  y += 9;

  // ── tabela com todos os produtos ──
  // colunas: [título, largura, alinhamento]
  const COLS = [['Nº', 8], ['Produto', 84], ['Validade', 24], ['Cx', 12, 'right'], ['Un', 16, 'right'], ['Estado', 34]];
  const X = []; COLS.reduce((x, col) => (X.push(x), x + col[1]), M);

  const cabecalho = () => {
    doc.setFillColor(15, 118, 110); doc.rect(M, y - 4.5, W, 7, 'F');
    fonte(9, true); doc.setTextColor(255);
    COLS.forEach(([t, w, al], k) =>
      al === 'right' ? doc.text(t, X[k] + w - 2, y, { align: 'right' }) : doc.text(t, X[k] + 1.5, y));
    y += 7;
  };
  cabecalho();

  conf.lineas.forEach((l, n) => {
    const inc = l.estado === 'incidencia';
    fonte(9.5, inc);
    const nome = doc.splitTextToSize(l.producto, COLS[1][1] - 3);
    fonte(8.5, false);
    const det = inc ? doc.splitTextToSize(
      [`INCIDÊNCIA: ${l.motivos.join(', ') || 'incidência'}`, ...diferencas(l, '->')].join('   |   '),
      W - COLS[0][1] - 3) : [];
    const h = nome.length * 4 + 3.6 + det.length * 3.8 + 2.5;

    if (y + h > FUNDO) { doc.addPage(); y = M + 4; cabecalho(); }
    const top = y - 4;

    if (inc) {                                       // destaque: fundo e barra vermelhos
      doc.setFillColor(253, 234, 234); doc.rect(M, top, W, h, 'F');
      doc.setFillColor(...VERM); doc.rect(M, top, 1.4, h, 'F');
    } else if (n % 2) {
      doc.setFillColor(246, 247, 249); doc.rect(M, top, W, h, 'F');
    }

    fonte(9, false); cor(110); doc.text(String(n + 1), X[0] + 2, y);

    fonte(9.5, inc); cor(inc ? VERM : 30);
    nome.forEach((s, k) => doc.text(s, X[1] + 1.5, y + k * 4));
    fonte(7.5, false); cor(120);
    doc.text(`PLU ${l.plu}${l.lote ? '  ·  Lote ' + l.lote : ''}`, X[1] + 1.5, y + nome.length * 4 - 0.6);

    const valMudou = l.realCaducidad && l.realCaducidad !== l.caducidad;
    fonte(9, valMudou); cor(valMudou ? VERM : l.realCaducidad || l.caducidad ? 30 : 120);
    doc.text(validadeFinal(l), X[2] + 1.5, y);

    const cxMudou = l.realCajas != null && l.realCajas !== l.cajas;
    fonte(9, cxMudou); cor(cxMudou ? VERM : 30);
    doc.text(fmtN(caixasFinal(l)), X[3] + COLS[3][1] - 2, y, { align: 'right' });

    const unMudou = l.realCantidad != null && l.realCantidad !== l.cantidad;
    fonte(9, unMudou); cor(unMudou ? VERM : 30);
    doc.text(fmtN(unidadesFinal(l)), X[4] + COLS[4][1] - 2, y, { align: 'right' });

    fonte(9, true); cor(inc ? VERM : l.estado === 'ok' ? VERDE : LARANJA);
    doc.text(ESTADO[l.estado], X[5] + 1.5, y);

    if (det.length) {
      fonte(8.5, false); cor(VERM);
      det.forEach((s, k) => doc.text(s, X[1] + 1.5, y + nome.length * 4 + 3.4 + k * 3.8));
    }

    y = top + h + 4;
    doc.setDrawColor(225); doc.line(M, top + h, M + W, top + h);
  });

  if (y > 262) { doc.addPage(); y = M; }
  y += 8;
  txt('Assinatura: ______________________________', 10, false, 120);

  const nomeFich = `conferencia-albaran-${conf.albaran || 'sn'}.pdf`;
  try {
    doc.save(nomeFich);
  } catch (e) {
    $('gentxt').click();
  }
  // Dentro de uma pré-visualização em iframe o download é bloqueado pelo
  // navegador; mostramos o texto para que nada se perca.
  if (window.self !== window.top) $('gentxt').click();
};

/* ───────────────────────── 8. Integrações do ambiente ──────────────────── */

// exportação em Markdown (claude.ai) — entrega sempre a lista completa
addEventListener('claude:export', e => {
  if (!conf) return;
  e.detail.setRows('#list', conf.lineas.map(l => ({
    PLU: l.plu, Produto: l.producto, Lote: l.lote || '',
    Caixas: l.cajas, Unidades: l.cantidad,
    'Validade albarán': l.caducidad || 'Produto sem validade',
    'Validade real': l.realCaducidad || '',
    Estado: l.estado === 'ok' ? 'Conforme' : l.estado === 'incidencia' ? 'Incidência' : 'Por conferir',
    Motivo: l.motivos.join(', '), Observação: l.nota
  })));
});

// preserva o estado quando a página é recarregada
const hot = self.claude?.hot;
function snap() { hot?.snapshot(() => ({ conf, ecra, filtro, busca, ordem, aberto, who: $('who')?.value || '' })); }

function arrancar(d) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  medirCabecalho();
  if (d && d.conf) {
    conf = d.conf; aberto = d.aberto ?? null;
    filtro = FILTROS[d.filtro] ? d.filtro : 'todas';
    busca = d.busca || ''; ordem = d.ordem || 'albaran';
    if (d.who) $('who').value = d.who;
    sincronizarFerramentas();
    mostrar(d.ecra || 'check');
  } else {
    mostrar('home');
  }
  if ('serviceWorker' in navigator && location.protocol !== 'blob:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

hot?.ready ? hot.ready(arrancar) : arrancar(null);
