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
  try { return JSON.parse(localStorage.getItem(CHAVE) || '[]').map(migrar); } catch (e) { return []; }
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
/** DD/MM/AAAA e data que existe no calendário (ex.: 31/02 não). */
const dataValida = s => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s || '');
  if (!m) return false;
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return d.getUTCDate() === +m[1] && d.getUTCMonth() === +m[2] - 1 && +m[3] >= 2000 && +m[3] <= 2100;
};
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ───────────────────────── 3b. Idiomas (es-ES / pt-BR) ─────────────────────
   O idioma é escolhido pelo aparelho (navigator.languages): português → pt,
   qualquer outro → espanhol. A escolha manual no cabeçalho fica guardada.   */

const I18N = {
  es: {
    locale: 'es-ES',
    appTitle: 'Revisión de Albaranes',
    back: '‹ Volver', backAria: 'Volver', langAria: 'Idioma',
    newAlb: 'Nuevo albarán',
    pickHint: 'Elige el PDF que envió el proveedor.<br>Se lee en el móvil: no se envía nada fuera.',
    openPdf: 'Abrir PDF', reading: 'Leyendo…',
    savedTitle: 'Revisiones guardadas', noSaved: 'Todavía no hay revisiones guardadas.',
    pendN: n => `${n} por revisar`,
    incN: n => n === 1 ? '1 incidencia' : `${n} incidencias`,
    noInc: 'Sin incidencias',
    linesN: n => `${n} líneas`,
    errNoLines: 'No se ha reconocido ninguna línea de producto en este PDF. El formato puede ser de otro proveedor.',
    errRead: 'No se ha podido leer este PDF.',
    albaran: 'Albarán', report: 'Informe', warehouse: 'Almacén', supplier: 'Proveedor',
    ok: 'Conformes', okOne: 'Conforme', inc: 'Incidencias', incOne: 'Incidencia', INC: 'INCIDENCIA',
    pend: 'Por revisar', all: 'Todas', noExpShort: 'Sin caducidad',
    searchPh: 'Buscar producto, PLU o lote', searchAria: 'Buscar producto', clearAria: 'Borrar búsqueda',
    sortBy: 'Ordenar', sortAlb: 'Orden del albarán', sortName: 'Nombre (A–Z)', sortExp: 'Caducidad más próxima',
    nOfM: (a, b) => `${a} de ${b} productos`,
    notFound: (q, f) => `Ningún producto encontrado para “${q}”${f ? ' en este filtro' : ''}.`,
    emptyView: 'Nada en esta vista.',
    finish: 'Terminar y ver informe',
    expAlb: 'Caducidad en albarán', expiry: 'Caducidad', noExp: 'Producto sin caducidad',
    boxes: 'Cajas', units: 'Unidades', lot: 'Lote',
    registered: 'Registrado', realExp: 'caducidad real', unitsRecvN: n => `${n} ud. recibidas`,
    datePh: 'DD/MM/AAAA', calAria: 'Abrir calendario',
    dateInvalid: 'Fecha no válida. Usa el formato DD/MM/AAAA.',
    realExpLabel: 'Caducidad real (la que trae la caja)', boxesRecv: 'Cajas recibidas', unitsRecv: 'Unidades recibidas',
    note: 'Observación', optional: 'Opcional', saveInc: 'Guardar incidencia',
    motivos: { data: 'Fecha diferente', menos: 'Cantidad de menos', mais: 'Cantidad de más',
               naopedido: 'Producto no pedido', mauestado: 'Mal estado' },
    who: 'Revisado por', whoPh: 'Tu nombre',
    dlPdf: 'Descargar informe PDF', viewTxt: 'Ver / copiar en texto', allProducts: 'Todos los productos',
    reportTitle: 'Informe de revisión de mercancía', REPORT: 'INFORME DE REVISIÓN DE MERCANCÍA',
    albDate: 'Fecha del albarán', checkedAt: 'Revisado el', lines: 'Líneas', PRODUCTS: 'PRODUCTOS',
    dExp: (a, b, s) => `Caducidad: albarán ${a} ${s} real ${b}`,
    dBox: (a, b, s) => `Cajas: albarán ${a} ${s} recibidas ${b}`,
    dUn:  (a, b, s) => `Unidades: albarán ${a} ${s} recibidas ${b}`,
    noExpLower: 'sin caducidad', obs: 'Obs.',
    near: n => n < 0 ? (n === -1 ? 'Producto caducado hace 1 día' : `Producto caducado hace ${-n} días`)
      : n === 0 ? 'Caducidad próxima: caduca hoy'
      : `Caducidad próxima: ${n === 1 ? 'queda 1 día' : `quedan ${n} días`}`,
    nearN: n => `${n === 1 ? '1 producto' : `${n} productos`} con caducidad próxima (menos de ${DIAS_AVISO} días)`,
    NEAR: 'CADUCIDAD PRÓXIMA',
    cols: ['Nº', 'Producto', 'Caducidad', 'Cj', 'Ud', 'Estado'],
    signature: 'Firma', fileName: 'informe-albaran'
  },
  pt: {
    locale: 'pt-BR',
    appTitle: 'Conferência de Albaranes',
    back: '‹ Voltar', backAria: 'Voltar', langAria: 'Idioma',
    newAlb: 'Novo albarán',
    pickHint: 'Escolha o PDF que o fornecedor enviou.<br>Ele é lido no celular: nada é enviado para fora.',
    openPdf: 'Abrir PDF', reading: 'Lendo…',
    savedTitle: 'Conferências salvas', noSaved: 'Ainda não há conferências salvas.',
    pendN: n => `${n} por conferir`,
    incN: n => n === 1 ? '1 incidência' : `${n} incidências`,
    noInc: 'Sem incidências',
    linesN: n => `${n} linhas`,
    errNoLines: 'Nenhuma linha de produto foi reconhecida neste PDF. O formato pode ser de outro fornecedor.',
    errRead: 'Não foi possível ler este PDF.',
    albaran: 'Albarán', report: 'Relatório', warehouse: 'Armazém', supplier: 'Fornecedor',
    ok: 'Conformes', okOne: 'Conforme', inc: 'Incidências', incOne: 'Incidência', INC: 'INCIDÊNCIA',
    pend: 'Por conferir', all: 'Todas', noExpShort: 'Sem validade',
    searchPh: 'Pesquisar produto, PLU ou lote', searchAria: 'Pesquisar produto', clearAria: 'Limpar pesquisa',
    sortBy: 'Ordenar', sortAlb: 'Ordem do albarán', sortName: 'Nome (A–Z)', sortExp: 'Validade mais próxima',
    nOfM: (a, b) => `${a} de ${b} produtos`,
    notFound: (q, f) => `Nenhum produto encontrado para “${q}”${f ? ' neste filtro' : ''}.`,
    emptyView: 'Nada nesta visualização.',
    finish: 'Finalizar e ver relatório',
    expAlb: 'Validade no albarán', expiry: 'Validade', noExp: 'Produto sem validade',
    boxes: 'Caixas', units: 'Unidades', lot: 'Lote',
    registered: 'Registrado', realExp: 'validade real', unitsRecvN: n => `${n} un. recebidas`,
    datePh: 'DD/MM/AAAA', calAria: 'Abrir calendário',
    dateInvalid: 'Data inválida. Use o formato DD/MM/AAAA.',
    realExpLabel: 'Validade real (a que vem na caixa)', boxesRecv: 'Caixas recebidas', unitsRecv: 'Unidades recebidas',
    note: 'Observação', optional: 'Opcional', saveInc: 'Salvar incidência',
    motivos: { data: 'Data diferente', menos: 'Quantidade a menos', mais: 'Quantidade a mais',
               naopedido: 'Produto não pedido', mauestado: 'Mau estado' },
    who: 'Conferido por', whoPh: 'Seu nome',
    dlPdf: 'Baixar relatório PDF', viewTxt: 'Ver / copiar em texto', allProducts: 'Todos os produtos',
    reportTitle: 'Relatório de conferência de mercadoria', REPORT: 'RELATÓRIO DE CONFERÊNCIA DE MERCADORIA',
    albDate: 'Data do albarán', checkedAt: 'Conferido em', lines: 'Linhas', PRODUCTS: 'PRODUTOS',
    dExp: (a, b, s) => `Validade: albarán ${a} ${s} real ${b}`,
    dBox: (a, b, s) => `Caixas: albarán ${a} ${s} recebidas ${b}`,
    dUn:  (a, b, s) => `Unidades: albarán ${a} ${s} recebidas ${b}`,
    noExpLower: 'sem validade', obs: 'Obs.',
    near: n => n < 0 ? (n === -1 ? 'Produto vencido há 1 dia' : `Produto vencido há ${-n} dias`)
      : n === 0 ? 'Validade próxima: vence hoje'
      : `Validade próxima: ${n === 1 ? 'falta 1 dia' : `faltam ${n} dias`}`,
    nearN: n => `${n === 1 ? '1 produto' : `${n} produtos`} com validade próxima (menos de ${DIAS_AVISO} dias)`,
    NEAR: 'VALIDADE PRÓXIMA',
    cols: ['Nº', 'Produto', 'Validade', 'Cx', 'Un', 'Estado'],
    signature: 'Assinatura', fileName: 'relatorio-albaran'
  }
};

const CHAVE_IDIOMA = 'conf-albarans-idioma';
const DIAS_AVISO = 10;           // aviso laranja quando faltam menos de 10 dias para a validade

function idiomaInicial() {
  try { const s = localStorage.getItem(CHAVE_IDIOMA); if (I18N[s]) return s; } catch (e) {}
  for (const l of navigator.languages || [navigator.language || '']) {
    const p = String(l).toLowerCase().slice(0, 2);
    if (p === 'pt') return 'pt';
    if (p === 'es') return 'es';
  }
  return 'es';
}

let idioma = idiomaInicial();
const T = () => I18N[idioma];

/* Motivos guardados como chaves; conferências antigas tinham o texto em português. */
const MOTIVOS = ['data', 'menos', 'mais', 'naopedido', 'mauestado'];
const MOTIVOS_ANTIGOS = { 'Data diferente': 'data', 'Quantidade a menos': 'menos', 'Quantidade a mais': 'mais',
                          'Produto não pedido': 'naopedido', 'Mau estado': 'mauestado' };
const nomeMotivo = k => T().motivos[k] || k;
const motivosTxt = l => l.motivos.map(nomeMotivo).join(', ');

function migrar(c) {
  if (c && c.lineas) c.lineas.forEach(l => {
    l.motivos = (l.motivos || []).map(m => MOTIVOS_ANTIGOS[m] || m).filter(m => m !== 'Sem data no albarán');
  });
  return c;
}

/** Traduz os textos fixos do HTML (atributos data-i18n*). */
function aplicarIdioma() {
  const t = T();
  document.documentElement.lang = t.locale;
  document.title = t.appTitle;
  document.querySelectorAll('[data-i18n]').forEach(e => { e.textContent = t[e.dataset.i18n]; });
  document.querySelectorAll('[data-i18n-html]').forEach(e => { e.innerHTML = t[e.dataset.i18nHtml]; });
  document.querySelectorAll('[data-i18n-ph]').forEach(e => { e.placeholder = t[e.dataset.i18nPh]; });
  document.querySelectorAll('[data-i18n-aria]').forEach(e => { e.setAttribute('aria-label', t[e.dataset.i18nAria]); });
  $('lang').value = idioma;
}

/* ───────────────────────── 4. Navegação ────────────────────────────────── */

const $ = id => document.getElementById(id);
const ecras = { home: $('home'), check: $('check'), report: $('report') };

function titulo() {
  $('title').textContent = ecra === 'home' ? T().appTitle
    : ecra === 'check' ? `${T().albaran} ${conf?.albaran || ''}`
    : T().report;
}

function desenharEcra() {
  titulo();
  if (ecra === 'home') desenharHistorico();
  if (ecra === 'check') desenharLista();
  if (ecra === 'report') desenharRelatorio();
}

function mostrar(nome) {
  ecra = nome;
  for (const k in ecras) ecras[k].classList.toggle('hide', k !== nome);
  $('back').classList.toggle('hide', nome === 'home');
  desenharEcra();
  window.scrollTo(0, 0);
  medirCabecalho();
  snap();
}

$('back').onclick = () => mostrar(ecra === 'report' ? 'check' : 'home');

$('lang').onchange = () => {
  idioma = I18N[$('lang').value] ? $('lang').value : 'es';
  try { localStorage.setItem(CHAVE_IDIOMA, idioma); } catch (e) {}
  aplicarIdioma();
  $('out').classList.add('hide');
  desenharEcra();
  medirCabecalho();
};

/* ───────────────────────── 5. Ecrã inicial ─────────────────────────────── */

function desenharHistorico() {
  const t = T(), todas = carregarTodas();
  const el = $('hist');
  if (!todas.length) { el.innerHTML = `<div class="empty">${esc(t.noSaved)}</div>`; return; }
  el.innerHTML = todas.map(c => {
    const inc = c.lineas.filter(l => l.estado === 'incidencia').length;
    const pen = c.lineas.filter(l => l.estado === 'pendiente').length;
    const p = pen ? `<span class="pill pend">${esc(t.pendN(pen))}</span>`
      : inc ? `<span class="pill inc">${esc(t.incN(inc))}</span>`
      : `<span class="pill ok">${esc(t.noInc)}</span>`;
    return `<button class="rowitem" data-id="${esc(c.id)}">
      <span><b>${esc(t.albaran)} ${esc(c.albaran || '—')}</b>
      <small>${esc(c.fecha || '')} · ${esc(c.proveedor || '')} · ${esc(t.linesN(c.lineas.length))}</small></span>${p}</button>`;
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
  $('pick').textContent = T().reading;
  try {
    const r = await lerAlbaran(ficheiro);
    if (!r.lineas.length) throw new Error(T().errNoLines);
    conf = Object.assign(r, { id: 'c' + Date.now(), criado: new Date().toISOString(), ficheiro: ficheiro.name });
    // linhas sem data no albarán = produto sem validade (ex.: vinho); não são incidência
    aberto = null; limparVista();
    guardar();
    mostrar('check');
  } catch (e) {
    err.textContent = e.message || T().errRead;
    err.classList.remove('hide');
  } finally {
    $('pick').disabled = false;
    $('pick').textContent = T().openPdf;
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
  const t = T();
  $('cAlb').textContent = `${t.albaran} ${conf.albaran || '—'}`;
  $('cMeta').textContent = [conf.proveedor, conf.fecha, conf.almacen && `${t.warehouse} ${conf.almacen}`,
                            t.linesN(conf.lineas.length)].filter(Boolean).join(' · ');
  const c = contagens();
  $('nOk').textContent = c.ok; $('nIn').textContent = c.inc; $('nPe').textContent = c.pen;
  $('cBar').style.width = Math.round((c.ok + c.inc) / conf.lineas.length * 100) + '%';

  // contagem em cada filtro (respeita a pesquisa)
  const achados = porPesquisa();
  document.querySelectorAll('.filters button').forEach(b => {
    b.querySelector('.n').textContent = achados.filter(({ l }) => FILTROS[b.dataset.f](l)).length;
  });

  const itens = visiveis();
  $('qinfo').textContent = busca.trim() ? t.nOfM(itens.length, conf.lineas.length) : '';
  $('list').innerHTML = itens.length
    ? itens.map(({ l, i }) => cartao(l, i)).join('')
    : `<div class="empty">${esc(busca.trim() ? t.notFound(busca.trim(), filtro !== 'todas') : t.emptyView)}</div>`;
  ligarCartoes();
}

function cartao(l, i) {
  const t = T();
  const cls = l.estado === 'ok' ? 'ok' : l.estado === 'incidencia' ? 'inc' : '';
  const dataFacto = l.caducidad
    ? `<div class="fact"><span>${esc(t.expAlb)}</span><b>${esc(l.caducidad)}</b></div>`
    : `<div class="fact"><span>${esc(t.expiry)}</span><b>${esc(t.noExp)}</b></div>`;
  const real = l.estado === 'incidencia' ? `<div class="note">
      ${esc(t.registered)}: ${esc(motivosTxt(l) || t.incOne)}${l.realCaducidad ? ' · ' + esc(t.realExp) + ' ' + esc(l.realCaducidad) : ''}${l.realCantidad != null ? ' · ' + esc(t.unitsRecvN(fmtN(l.realCantidad))) : ''}${l.nota ? ' · ' + esc(l.nota) : ''}
    </div>` : '';

  return `<article class="card ${cls}" data-i="${i}">
    <h3>${realce(l.producto)}</h3>
    <div class="meta">PLU ${realce(l.plu)}${l.lote ? ` · ${esc(t.lot)} ` + realce(l.lote) : ''}</div>
    <div class="facts">
      <div class="fact"><span>${esc(t.boxes)}</span><b>${l.cajas}</b></div>
      <div class="fact"><span>${esc(t.units)}</span><b>${esc(fmtN(l.cantidad))}</b></div>
      ${dataFacto}
    </div>
    <div class="acts">
      <button class="a-ok" aria-pressed="${l.estado === 'ok'}">✓ ${esc(t.okOne)}</button>
      <button class="a-in" aria-pressed="${l.estado === 'incidencia'}">⚠ ${esc(t.incOne)}</button>
    </div>
    ${real}
    ${aberto === i ? painel(l, i) : ''}
  </article>`;
}

function painel(l, i) {
  const t = T();
  return `<div class="panel">
    <div class="chips">${MOTIVOS.map(m =>
      `<button data-m="${esc(m)}" aria-pressed="${l.motivos.includes(m)}">${esc(nomeMotivo(m))}</button>`).join('')}</div>
    <div class="fields">
      <div class="f3">
        <label for="d${i}">${esc(t.realExpLabel)}</label>
        <div class="datebox">
          <input type="text" id="d${i}" class="i-date" inputmode="numeric" autocomplete="off" maxlength="10"
                 placeholder="${esc(t.datePh)}" value="${esc(l.realCaducidad || l.caducidad || '')}">
          <span class="cal" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg></span>
          <input type="date" class="i-pick" tabindex="-1" aria-label="${esc(t.calAria)}" value="${paraISO(l.realCaducidad || l.caducidad)}">
        </div>
        <div class="dateerr hide">${esc(t.dateInvalid)}</div>
      </div>
      <div>
        <label for="cx${i}">${esc(t.boxesRecv)}</label>
        <input type="number" inputmode="numeric" id="cx${i}" class="i-cx" value="${l.realCajas ?? l.cajas}" min="0">
      </div>
      <div>
        <label for="q${i}">${esc(t.unitsRecv)}</label>
        <input type="number" inputmode="decimal" id="q${i}" class="i-q" value="${l.realCantidad ?? l.cantidad ?? ''}" min="0">
      </div>
      <div class="f3">
        <label for="n${i}">${esc(t.note)}</label>
        <textarea id="n${i}" class="i-n" placeholder="${esc(t.optional)}">${esc(l.nota)}</textarea>
      </div>
    </div>
    <button class="btn full" style="margin-top:12px" data-save="${i}">${esc(t.saveInc)}</button>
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

    // campo de data DD/MM/AAAA: as barras entram sozinhas; o calendário preenche-o
    const dt = card.querySelector('.i-date'), pk = card.querySelector('.i-pick');
    if (dt) {
      dt.oninput = () => {
        const n = dt.value.replace(/\D/g, '').slice(0, 8);
        dt.value = n.length > 4 ? `${n.slice(0, 2)}/${n.slice(2, 4)}/${n.slice(4)}`
                 : n.length > 2 ? `${n.slice(0, 2)}/${n.slice(2)}` : n;
        dt.classList.remove('bad'); card.querySelector('.dateerr').classList.add('hide');
        pk.value = paraISO(dt.value);
      };
      pk.onchange = () => { if (pk.value) { dt.value = paraBR(pk.value); dt.oninput(); } };
      pk.onclick = () => { try { pk.showPicker(); } catch (e) {} };
    }

    const sv = card.querySelector('[data-save]');
    if (sv) sv.onclick = () => {
      const g = s => card.querySelector(s);
      const dv = g('.i-date').value.trim();
      if (dv && !dataValida(dv)) {
        g('.i-date').classList.add('bad'); g('.dateerr').classList.remove('hide'); g('.i-date').focus();
        return;
      }
      l.realCaducidad = dv || null;
      l.realCajas     = g('.i-cx').value === '' ? null : +g('.i-cx').value;
      l.realCantidad  = g('.i-q').value  === '' ? null : +g('.i-q').value;
      l.nota          = g('.i-n').value.trim();

      // sem motivo escolhido, deduz-se do que foi corrigido
      if (!l.motivos.length) {
        if (l.caducidad && l.realCaducidad && l.realCaducidad !== l.caducidad) l.motivos.push('data');
        if (l.realCantidad != null && l.cantidad != null && l.realCantidad < l.cantidad) l.motivos.push('menos');
        if (l.realCantidad != null && l.cantidad != null && l.realCantidad > l.cantidad) l.motivos.push('mais');
      }

      if (l.realCajas != null && l.realCajas !== l.cajas && !l.motivos.length)
        l.motivos.push(l.realCajas < l.cajas ? 'menos' : 'mais');
      l.estado = 'incidencia';

      aberto = null; guardar(); desenharLista();
    };
  });
  snap();
}

$('finish').onclick = () => mostrar('report');

/* ───────────────────────── 7. Relatório ────────────────────────────────── */

// validade atualizada: a real (corrigida na conferência) ou a do albarán
const validadeFinal = l => l.realCaducidad || l.caducidad || T().noExpShort;
const caixasFinal   = l => l.realCajas ?? l.cajas;
const unidadesFinal = l => l.realCantidad ?? l.cantidad;
const fmtN = v => v == null ? '—' : String(v).replace('.', ',');

/** Dias entre hoje e a validade atualizada (negativo = já passou); null se não tem data. */
function diasParaCaducar(l) {
  const iso = paraISO(l.realCaducidad || l.caducidad);
  if (!iso) return null;
  const [a, m, d] = iso.split('-').map(Number), h = new Date();
  return Math.round((Date.UTC(a, m - 1, d) - Date.UTC(h.getFullYear(), h.getMonth(), h.getDate())) / 864e5);
}
/** Validade próxima: menos de DIAS_AVISO dias para a venda (inclui já caducados). */
const proxima = l => { const n = diasParaCaducar(l); return n != null && n < DIAS_AVISO; };
const avisoProxima = l => proxima(l) ? T().near(diasParaCaducar(l)) : '';
const nomeEstado = e => ({ ok: T().okOne, incidencia: T().INC, pendiente: T().pend })[e];
const quem = () => $('who').value.trim() || '—';
const agora = () => new Date().toLocaleString(T().locale);

/** Linhas de detalhe de uma incidência (o que mudou em relação ao albarán). */
function diferencas(l, seta) {
  const t = T(), d = [];
  if (l.realCaducidad && l.realCaducidad !== l.caducidad)
    d.push(t.dExp(l.caducidad || t.noExpLower, l.realCaducidad, seta));
  if (l.realCajas != null && l.realCajas !== l.cajas)
    d.push(t.dBox(fmtN(l.cajas), fmtN(l.realCajas), seta));
  if (l.realCantidad != null && l.realCantidad !== l.cantidad)
    d.push(t.dUn(fmtN(l.cantidad), fmtN(l.realCantidad), seta));
  if (l.nota) d.push(`${t.obs}: ${l.nota}`);
  return d;
}

function desenharRelatorio() {
  const t = T(), c = contagens();
  $('rOk').textContent = c.ok; $('rIn').textContent = c.inc; $('rPe').textContent = c.pen;
  const nNear = conf.lineas.filter(proxima).length;
  $('rNear').textContent = nNear ? '⏰ ' + t.nearN(nNear) : '';
  $('rNear').classList.toggle('hide', !nNear);
  $('rList').innerHTML = conf.lineas.map(l => {
    const cls = l.estado === 'ok' ? 'ok' : l.estado === 'incidencia' ? 'inc' : 'pend';
    const valMudou = l.realCaducidad && l.realCaducidad !== l.caducidad;
    const near = proxima(l);
    const inc = l.estado === 'incidencia' ? `
      <div class="mot">⚠ ${esc(motivosTxt(l) || t.incOne)}</div>
      ${diferencas(l, '→').map(d => `<div class="d">${esc(d)}</div>`).join('')}` : '';
    return `<div class="it ${cls}">
      <div class="top"><h4>${esc(l.producto)}</h4><span class="pill ${cls}">${esc(nomeEstado(l.estado))}</span></div>
      <div class="d">PLU ${esc(l.plu)}${l.lote ? ` · ${esc(t.lot)} ` + esc(l.lote) : ''}</div>
      <div class="vals">
        <span>${esc(t.expiry)} <b class="${valMudou ? 'chg' : near ? 'warn' : ''}">${esc(validadeFinal(l))}</b></span>
        <span>${esc(t.boxes)} <b>${esc(fmtN(caixasFinal(l)))}</b></span>
        <span>${esc(t.units)} <b>${esc(fmtN(unidadesFinal(l)))}</b></span>
      </div>${near ? `<div class="near">⏰ ${esc(avisoProxima(l))}</div>` : ''}${inc}
    </div>`;
  }).join('');
}

function textoRelatorio() {
  const t = T(), c = contagens();
  const L = [];
  L.push(t.REPORT);
  L.push('');
  L.push(`${t.albaran}: ${conf.albaran || '—'}`);
  L.push(`${t.supplier}: ${conf.proveedor || '—'}`);
  L.push(`${t.albDate}: ${conf.fecha || '—'}`);
  if (conf.almacen) L.push(`${t.warehouse}: ${conf.almacen}`);
  L.push(`${t.who}: ${quem()}`);
  L.push(`${t.checkedAt}: ${agora()}`);
  L.push('');
  L.push(`${t.lines}: ${conf.lineas.length}  |  ${t.ok}: ${c.ok}  |  ${t.inc}: ${c.inc}  |  ${t.pend}: ${c.pen}`);
  const nNear = conf.lineas.filter(proxima).length;
  if (nNear) L.push(`⏰ ${t.nearN(nNear)}`);
  L.push('');
  L.push(t.PRODUCTS);
  L.push('');
  conf.lineas.forEach((l, n) => {
    const inc = l.estado === 'incidencia';
    L.push(`${n + 1}. ${inc ? '⚠ ' : ''}${l.producto}  [${nomeEstado(l.estado)}]`);
    L.push(`   PLU ${l.plu}${l.lote ? ` · ${t.lot} ` + l.lote : ''}`);
    L.push(`   ${t.expiry}: ${validadeFinal(l)}  |  ${t.boxes}: ${fmtN(caixasFinal(l))}  |  ${t.units}: ${fmtN(unidadesFinal(l))}`);
    if (proxima(l)) L.push(`   ⏰ ${avisoProxima(l)}`);
    if (inc) {
      L.push(`   >>> ${t.INC}: ${motivosTxt(l) || t.incOne}`);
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
  const t = T();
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

  txt(t.reportTitle, 16, true); y += 2;
  linha();
  txt(`${t.albaran}: ${conf.albaran || '—'}`, 10.5);
  txt(`${t.supplier}: ${conf.proveedor || '—'}`, 10.5);
  txt(`${t.albDate}: ${conf.fecha || '—'}${conf.almacen ? `   ·   ${t.warehouse}: ` + conf.almacen : ''}`, 10.5);
  txt(`${t.who}: ${quem()}`, 10.5);
  txt(`${t.checkedAt}: ${agora()}`, 10.5);
  y += 3; linha();

  const c = contagens();
  fonte(11, true); cor(40);
  doc.text(`${t.lines}: ${conf.lineas.length}`, M, y);
  cor(VERDE); doc.text(`${t.ok}: ${c.ok}`, M + 32, y);
  cor(VERM);  doc.text(`${t.inc}: ${c.inc}`, M + 72, y);
  cor(c.pen ? LARANJA : 40); doc.text(`${t.pend}: ${c.pen}`, M + 116, y);
  y += 9;

  const nNear = conf.lineas.filter(proxima).length;
  if (nNear) {                                       // faixa laranja de resumo
    doc.setFillColor(255, 243, 224); doc.setDrawColor(...LARANJA);
    doc.rect(M, y - 5, W, 8, 'FD');
    fonte(10, true); cor(LARANJA);
    doc.text(`! ${t.nearN(nNear)}`, M + 3, y);
    y += 10;
  }

  // ── tabela com todos os produtos ──
  // colunas: [título, largura, alinhamento]
  const LARG = [8, 84, 24, 12, 16, 34], ALIN = [, , , 'right', 'right'];
  const COLS = t.cols.map((h, k) => [h, LARG[k], ALIN[k]]);
  const X = []; COLS.reduce((x, col) => (X.push(x), x + col[1]), M);

  const cabecalho = () => {
    doc.setFillColor(15, 118, 110); doc.rect(M, y - 4.5, W, 7, 'F');
    fonte(9, true); doc.setTextColor(255);
    COLS.forEach(([h, w, al], k) =>
      al === 'right' ? doc.text(h, X[k] + w - 2, y, { align: 'right' }) : doc.text(h, X[k] + 1.5, y));
    y += 7;
  };
  cabecalho();

  conf.lineas.forEach((l, n) => {
    const inc = l.estado === 'incidencia';
    fonte(9.5, inc);
    const nome = doc.splitTextToSize(l.producto, COLS[1][1] - 3);
    fonte(8.5, false);
    const det = inc ? doc.splitTextToSize(
      [`${t.INC}: ${motivosTxt(l) || t.incOne}`, ...diferencas(l, '->')].join('   |   '),
      W - COLS[0][1] - 3) : [];
    const near = proxima(l), lNear = near ? 3.8 : 0;   // linha extra do aviso laranja
    const h = nome.length * 4 + 3.6 + lNear + det.length * 3.8 + 2.5;

    if (y + h > FUNDO) { doc.addPage(); y = M + 4; cabecalho(); }
    const top = y - 4;

    if (inc) {                                       // destaque: fundo e barra vermelhos
      doc.setFillColor(253, 234, 234); doc.rect(M, top, W, h, 'F');
      doc.setFillColor(...VERM); doc.rect(M, top, 1.4, h, 'F');
    } else if (near) {                               // validade próxima: fundo e barra laranja
      doc.setFillColor(255, 243, 224); doc.rect(M, top, W, h, 'F');
      doc.setFillColor(...LARANJA); doc.rect(M, top, 1.4, h, 'F');
    } else if (n % 2) {
      doc.setFillColor(246, 247, 249); doc.rect(M, top, W, h, 'F');
    }

    fonte(9, false); cor(110); doc.text(String(n + 1), X[0] + 2, y);

    fonte(9.5, inc); cor(inc ? VERM : 30);
    nome.forEach((s, k) => doc.text(s, X[1] + 1.5, y + k * 4));
    fonte(7.5, false); cor(120);
    doc.text(`PLU ${l.plu}${l.lote ? `  ·  ${t.lot} ` + l.lote : ''}`, X[1] + 1.5, y + nome.length * 4 - 0.6);

    const valMudou = l.realCaducidad && l.realCaducidad !== l.caducidad;
    fonte(9, valMudou || near); cor(valMudou ? VERM : near ? LARANJA : l.realCaducidad || l.caducidad ? 30 : 120);
    doc.text(validadeFinal(l), X[2] + 1.5, y);

    if (near) {
      fonte(8.5, true); cor(LARANJA);
      doc.text(`! ${avisoProxima(l)}`, X[1] + 1.5, y + nome.length * 4 + 3.4);
    }

    const cxMudou = l.realCajas != null && l.realCajas !== l.cajas;
    fonte(9, cxMudou); cor(cxMudou ? VERM : 30);
    doc.text(fmtN(caixasFinal(l)), X[3] + COLS[3][1] - 2, y, { align: 'right' });

    const unMudou = l.realCantidad != null && l.realCantidad !== l.cantidad;
    fonte(9, unMudou); cor(unMudou ? VERM : 30);
    doc.text(fmtN(unidadesFinal(l)), X[4] + COLS[4][1] - 2, y, { align: 'right' });

    fonte(9, true); cor(inc ? VERM : l.estado === 'ok' ? VERDE : LARANJA);
    doc.text(nomeEstado(l.estado), X[5] + 1.5, y);

    if (det.length) {
      fonte(8.5, false); cor(VERM);
      det.forEach((s, k) => doc.text(s, X[1] + 1.5, y + nome.length * 4 + 3.4 + lNear + k * 3.8));
    }

    y = top + h + 4;
    doc.setDrawColor(225); doc.line(M, top + h, M + W, top + h);
  });

  if (y > 262) { doc.addPage(); y = M; }
  y += 8;
  txt(`${t.signature}: ______________________________`, 10, false, 120);

  const nomeFich = `${t.fileName}-${conf.albaran || 'sn'}.pdf`;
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
  const t = T();
  e.detail.setRows('#list', conf.lineas.map(l => ({
    PLU: l.plu, [t.cols[1]]: l.producto, [t.lot]: l.lote || '',
    [t.boxes]: l.cajas, [t.units]: l.cantidad,
    [t.expAlb]: l.caducidad || t.noExp,
    [t.realExp]: l.realCaducidad || '',
    Estado: nomeEstado(l.estado),
    [t.inc]: motivosTxt(l), [t.note]: l.nota
  })));
});

// preserva o estado quando a página é recarregada
const hot = self.claude?.hot;
function snap() { hot?.snapshot(() => ({ conf, ecra, filtro, busca, ordem, aberto, who: $('who')?.value || '' })); }

function arrancar(d) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  aplicarIdioma();
  medirCabecalho();
  if (d && d.conf) {
    conf = migrar(d.conf); aberto = d.aberto ?? null;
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
