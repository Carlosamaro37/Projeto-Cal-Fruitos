# Conferência de Albarans — PWA

Aplicação para conferir entregas de mercadoria a partir do albarán em PDF.
Lê o PDF, gera a lista de verificação, regista incidências de validade e
quantidade, e produz um relatório em PDF.

Tudo corre no telemóvel. O PDF nunca sai do aparelho e não há servidor de dados.

## Ficheiros

```
index.html                  interface + estilos
app.js                      parser do albarán, lógica e geração do relatório
sw.js                       service worker (funcionamento offline)
manifest.webmanifest        metadados da app instalável
icon-192.png icon-512.png   ícones
vendor/pdf.min.js           pdf.js 3.11.174 — leitura do PDF
vendor/pdf.worker.min.js    worker do pdf.js
vendor/jspdf.umd.min.js     jsPDF 2.5.2 — relatório em PDF
```

Não há passo de compilação. É um site estático: basta servir a pasta.

## Instalar

**Requer HTTPS.** Sem HTTPS o service worker não arranca e a app não fica
instalável nem funciona offline (`localhost` é a única exceção).

### Experimentar localmente

```bash
cd pwa
python3 -m http.server 8080
# abrir http://localhost:8080
```

### No VPS, com Traefik

```yaml
services:
  albarans:
    image: nginx:alpine
    volumes:
      - ./pwa:/usr/share/nginx/html:ro
    networks: [traefik]
    labels:
      - traefik.enable=true
      - traefik.http.routers.albarans.rule=Host(`albarans.oseudominio.com`)
      - traefik.http.routers.albarans.entrypoints=websecure
      - traefik.http.routers.albarans.tls.certresolver=letsencrypt
      - traefik.http.services.albarans.loadbalancer.server.port=80
networks:
  traefik:
    external: true
```

O `sw.js` não deve ficar em cache pelo navegador, ou as atualizações
demoram a chegar. Num nginx próprio:

```nginx
location = /sw.js {
    add_header Cache-Control "no-cache, no-store, must-revalidate";
}
```

### Instalar no telemóvel

- **Android / Chrome:** abrir o endereço → menu ⋮ → *Adicionar ao ecrã principal*
- **iPhone / Safari:** abrir o endereço → Partilhar → *Adicionar ao ecrã principal*

Depois de instalada, abre sem barra de endereço e funciona sem rede.

Ao publicar uma versão nova, suba o número em `const CACHE = 'albarans-v1'`
dentro de `sw.js`, senão os telemóveis continuam a servir a versão antiga.

## Acrescentar outro fornecedor

O albarán da Fruites Montbui não tem linhas de grelha: as colunas são
identificadas pela posição horizontal (coordenada `x`) de cada palavra no PDF.
Os limites estão no topo de `app.js`:

```js
const PERFIS = [{
  nome: 'Fruites Montbui S.L.',
  deteta: t => /Fruites\s+Montbui/i.test(t),
  cols: [['plu',0,30],['cajas',30,58],['cantidad',58,98],['producto',98,312],
         ['lot',312,344],['caducidad',344,396], /* … */]
}];
```

Para outro fornecedor, acrescente um objeto ao array com:

- `deteta` — expressão que reconhece o fornecedor no texto da página
- `cols` — pares `[nome, xMínimo, xMáximo]` de cada coluna

Para medir as colunas de um PDF novo:

```bash
npm install pdfjs-dist@3.11.174
node -e "
const {getDocument}=require('pdfjs-dist/legacy/build/pdf.js');
getDocument(new Uint8Array(require('fs').readFileSync('novo.pdf'))).promise
 .then(p=>p.getPage(1)).then(p=>p.getTextContent())
 .then(t=>t.items.filter(i=>i.str.trim())
   .forEach(i=>console.log(Math.round(i.transform[4]), JSON.stringify(i.str))));
"
```

A primeira coluna da saída é o `x` de cada pedaço de texto. Os nomes de campo
que o resto da app usa são `plu`, `cajas`, `cantidad`, `producto`, `lot` e
`caducidad`; os restantes são opcionais.

O parser já trata de três coisas que estes PDFs fazem:

- **nomes de produto que quebram em duas linhas** — a linha sem PLU é guardada
  e juntada à linha seguinte
- **linhas de subtotal** (`Total /`, `Total General`) — ignoradas
- **palavras partidas pelo kerning** (`T` + `orrada`) — juntadas quando os
  pedaços encostam um ao outro

## Dados guardados

As conferências ficam em `localStorage`, na chave `conf-albarans-v1`, no
telemóvel. As 50 mais recentes são mantidas. Limpar os dados do site apaga-as.

## Idiomas

A app está em **espanhol (Espanha)** e **português (Brasil)**. Ao abrir, usa o
idioma do aparelho: português → PT, qualquer outro → ES. O seletor ES/PT no
cabeçalho muda o idioma à mão, e a escolha fica guardada em `localStorage`
(chave `conf-albarans-idioma`).

Os textos estão no objeto `I18N` em `app.js`. Os textos fixos do HTML usam
atributos `data-i18n` (texto), `data-i18n-html`, `data-i18n-ph` (placeholder)
e `data-i18n-aria`. Os motivos de incidência são guardados como chaves
(`data`, `menos`, `mais`, `naopedido`, `mauestado`) e traduzidos ao mostrar,
por isso o relatório sai no idioma escolhido mesmo para conferências antigas.
