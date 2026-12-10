/**
 * O FUNDO DA PRANCHA: relevo ou imagem de satélite por baixo das estradas, só nos mapas de dado público (a ficha e o
 * simulador, que mostram escolas e estradas). O mapa do modo Secretaria não usa fundo: cada pedaço de imagem pedido
 * a um servidor diz a ele onde a pessoa está olhando, e lá ela olha para a casa de cada criança (mapa-secretaria.ts).
 *
 * Relevo: altitude do Copernicus GLO-30 (30 m), em pedaços do Mapterhorn no formato "terrarium" (a altitude vem nas
 * cores do PNG/WebP). A página calcula o sombreamento com a luz vinda do noroeste, como nos atlas, e redesenha na
 * projeção da prancha. Só as encostas aparecem; o terreno plano fica com a cor do papel, então o relevo não pinta
 * o que não existe. Mas o GLO-30 é modelo de SUPERFÍCIE (radar: mede o topo da copa), e no plano agrícola as
 * faixas de mata entre lavouras viram degraus de 20 a 30 m; o crédito na legenda avisa.
 * Satélite: o mosaico sem nuvens do Sentinel-2 (EOX, 2024, 10 m por pixel). Mostra rio, mata, pasto e cidade; não
 * mostra casa nem estrada de terra estreita.
 *
 * Os pedaços vêm na projeção do Google Maps (Web Mercator); a prancha usa graus em linha reta. Dentro de um pedaço a
 * diferença é menor que um pixel; para o relevo, que vira uma imagem só, cada pixel é reamostrado na projeção certa.
 */

import { h, s } from "../dom";

export type Fundo = "relevo" | "satelite" | "nenhum";

export interface Limites {
  lat0: number; // sul
  lat1: number; // norte
  lon0: number; // oeste
  lon1: number; // leste
}

/** A parte da prancha que o fundo cobre: o retângulo interno da moldura, em unidades do SVG e em graus. */
export interface Area {
  lim: Limites;
  x: number;
  y: number;
  larg: number;
  alt: number;
}

const URL_RELEVO = (z: number, x: number, y: number) => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`;
const URL_SATELITE = (z: number, x: number, y: number) =>
  `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/${z}/${y}/${x}.jpg`;
const PEDACO_RELEVO = 512;
const PEDACO_SATELITE = 256;
const Z_MAX_RELEVO = 12; // no Brasil, o Mapterhorn só tem o GLO-30 (30 m): acima de 12 não há pedaço
const Z_MAX_SATELITE = 14; // 10 m por pixel: acima disso a imagem só aumentaria os mesmos pixels
const MAX_PEDACOS = 36;
const PIXELS_POR_UNIDADE = 2; // o fundo é desenhado com 2 pixels por unidade do SVG (nítido em tela de celular)
const CHAVE = "eep-fundo";

export const CREDITO: Record<Exclude<Fundo, "nenhum">, string> = {
  relevo: "Relevo: Copernicus GLO-30 (© DLR e Airbus, pela União Europeia e ESA), via Mapterhorn. O modelo mede o topo " +
    "da mata, então em terreno plano as bordas de mata e de lavoura também aparecem.",
  satelite: "Imagem: Sentinel-2 cloudless 2024, de EOX IT Services (s2maps.eu), com dados Copernicus Sentinel " +
    "modificados, licença CC BY-NC-SA 4.0.",
};

// ---------- conta pura (testada em test/fundo.test.ts) ----------

/** Coluna do pedaço (com fração) que contém a longitude, no zoom z. */
export const colunaDe = (lon: number, z: number): number => ((lon + 180) / 360) * 2 ** z;

/** Linha do pedaço (com fração) que contém a latitude, no zoom z (Web Mercator). */
export function linhaDe(lat: number, z: number): number {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z;
}

/** Latitude da borda de cima da linha y (com fração), no zoom z. */
export const latDaLinha = (y: number, z: number): number =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

/** Os pedaços que cobrem os limites, no zoom z: colunas x0..x1 e linhas y0..y1, inclusive. */
export function pedacos(lim: Limites, z: number): { x0: number; x1: number; y0: number; y1: number } {
  const n = 2 ** z - 1;
  const cl = (v: number) => Math.min(n, Math.max(0, Math.floor(v)));
  return { x0: cl(colunaDe(lim.lon0, z)), x1: cl(colunaDe(lim.lon1, z)), y0: cl(linhaDe(lim.lat1, z)), y1: cl(linhaDe(lim.lat0, z)) };
}

/** O menor zoom em que a imagem tem pelo menos `pixels` de largura para os limites, sem passar de zMax nem de
 * MAX_PEDACOS pedaços (aí desce o zoom: a imagem fica mais grossa, mas a prancha não pede 200 arquivos). */
export function zoomPara(lim: Limites, pixels: number, tamPedaco: number, zMax: number): number {
  const grausPorPixel = (lim.lon1 - lim.lon0) / pixels;
  let z = Math.ceil(Math.log2(360 / (tamPedaco * grausPorPixel)));
  z = Math.min(zMax, Math.max(1, z));
  for (;;) {
    const p = pedacos(lim, z);
    if (z <= 1 || (p.x1 - p.x0 + 1) * (p.y1 - p.y0 + 1) <= MAX_PEDACOS) return z;
    z--;
  }
}

/** Altitude em metros de um pixel "terrarium". */
export const terrarium = (r: number, g: number, b: number): number => r * 256 + g + b / 256 - 32768;

/**
 * Sombreamento (hillshade) de uma grade de altitudes: 1 é encosta virada para a luz, 0 é sombra, e o plano dá
 * sen(45°) ≈ 0,71. Luz do noroeste (azimute 315°) a 45° de altura, a convenção dos atlas. `metros` é o lado de um
 * pixel no chão; `exagero` multiplica a altura (no zoom baixo o pixel é largo e as encostas somem sem ele).
 */
export function sombrear(alt: Float32Array, larg: number, altura: number, metros: number, exagero = 1): Float32Array {
  const saida = new Float32Array(larg * altura);
  const az = (315 * Math.PI) / 180;
  const el = (45 * Math.PI) / 180;
  const [sinEl, cosEl] = [Math.sin(el), Math.cos(el)];
  // vetor da luz: x para leste, y para o norte
  const [lx, ly] = [Math.sin(az) * cosEl, Math.cos(az) * cosEl];
  const k = exagero / (2 * metros);
  const em = (i: number, j: number) =>
    alt[Math.min(altura - 1, Math.max(0, j)) * larg + Math.min(larg - 1, Math.max(0, i))];
  for (let j = 0; j < altura; j++) {
    for (let i = 0; i < larg; i++) {
      const dzdx = (em(i + 1, j) - em(i - 1, j)) * k; // subida para leste
      const dzdy = (em(i, j - 1) - em(i, j + 1)) * k; // subida para o norte (a linha 0 é a de cima)
      // normal da superfície (-dzdx, -dzdy, 1), normalizada, contra a luz
      const n = Math.hypot(dzdx, dzdy, 1);
      const v = (-dzdx * lx - dzdy * ly + sinEl) / n;
      saida[j * larg + i] = v < 0 ? 0 : v;
    }
  }
  return saida;
}

/** A escolha da pessoa, lembrada entre visitas (sem nada que identifique: só a palavra). */
export function fundoEscolhido(): Fundo {
  try {
    const v = localStorage.getItem(CHAVE);
    if (v === "relevo" || v === "satelite" || v === "nenhum") return v;
  } catch {
    /* navegador sem localStorage: fica o padrão */
  }
  return "relevo";
}

function guardar(f: Fundo): void {
  try {
    localStorage.setItem(CHAVE, f);
  } catch {
    /* idem */
  }
}

// ---------- relevo ----------

const memoria = new Map<string, Promise<Float32Array | null>>();

/** Altitudes de um pedaço do Mapterhorn; pedaço que não existe (mar) é altitude zero. */
function altitudes(z: number, x: number, y: number): Promise<Float32Array | null> {
  const chave = `${z}/${x}/${y}`;
  let p = memoria.get(chave);
  if (!p) {
    p = (async () => {
      const r = await fetch(URL_RELEVO(z, x, y));
      if (r.status === 404) return new Float32Array(PEDACO_RELEVO * PEDACO_RELEVO);
      if (!r.ok) throw new Error(`relevo ${r.status}`);
      // sem conversão de cor nem alfa pré-multiplicado: os números das cores SÃO a altitude
      const img = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const c = document.createElement("canvas");
      [c.width, c.height] = [img.width, img.height];
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      const a = new Float32Array(img.width * img.height);
      for (let i = 0; i < a.length; i++) a[i] = terrarium(d[4 * i], d[4 * i + 1], d[4 * i + 2]);
      return a;
    })().catch(() => {
      memoria.delete(chave); // falhou (sem sinal): tenta de novo na próxima prancha
      return null;
    });
    memoria.set(chave, p);
    if (memoria.size > 24) memoria.delete(memoria.keys().next().value!); // ~1 MB por pedaço: guarda só os últimos
  }
  return p;
}

/** Uma imagem (data URL) do relevo sombreado, já na projeção da prancha, ou null se não deu para baixar. */
async function imagemRelevo(a: Area, tema: "claro" | "escuro"): Promise<string | null> {
  const W = Math.round(a.larg * PIXELS_POR_UNIDADE);
  const H = Math.round(a.alt * PIXELS_POR_UNIDADE);
  const z = zoomPara(a.lim, W, PEDACO_RELEVO, Z_MAX_RELEVO);
  const p = pedacos(a.lim, z);
  const nx = p.x1 - p.x0 + 1;
  const ny = p.y1 - p.y0 + 1;
  const T = PEDACO_RELEVO;
  const lista = await Promise.all(
    Array.from({ length: nx * ny }, (_, i) => altitudes(z, p.x0 + (i % nx), p.y0 + Math.floor(i / nx))));
  if (lista.some((x) => x === null)) return null;
  // mosaico das altitudes
  const MW = nx * T;
  const MH = ny * T;
  const mosaico = new Float32Array(MW * MH);
  lista.forEach((pd, i) => {
    const [ox, oy] = [(i % nx) * T, Math.floor(i / nx) * T];
    for (let j = 0; j < T; j++) mosaico.set(pd!.subarray(j * T, (j + 1) * T), (oy + j) * MW + ox);
  });
  const latMeio = (a.lim.lat0 + a.lim.lat1) / 2;
  const metros = (40075016.686 * Math.cos((latMeio * Math.PI) / 180)) / (T * 2 ** z);
  const exagero = Math.max(1, Math.sqrt(metros / 20)); // pixel largo achata a encosta; devolve um pouco
  const hs = sombrear(mosaico, MW, MH, metros, exagero);

  // reamostra na projeção da prancha (lon e lat em linha reta) e pinta só a diferença para o plano
  const plano = Math.SQRT1_2;
  const c = document.createElement("canvas");
  [c.width, c.height] = [W, H];
  const ctx = c.getContext("2d")!;
  const out = ctx.createImageData(W, H);
  const o = out.data;
  const sombra = tema === "claro" ? [30, 43, 47] : [0, 0, 0];
  const luz = tema === "claro" ? [255, 255, 250] : [228, 233, 226];
  const [forcaSombra, forcaLuz] = tema === "claro" ? [340, 300] : [520, 150];
  const colunas = new Float32Array(W);
  for (let i = 0; i < W; i++) {
    const lon = a.lim.lon0 + ((i + 0.5) / W) * (a.lim.lon1 - a.lim.lon0);
    colunas[i] = (colunaDe(lon, z) - p.x0) * T - 0.5;
  }
  for (let j = 0; j < H; j++) {
    const lat = a.lim.lat1 - ((j + 0.5) / H) * (a.lim.lat1 - a.lim.lat0);
    const my = Math.min(MH - 1.001, Math.max(0, (linhaDe(lat, z) - p.y0) * T - 0.5));
    const y0 = Math.floor(my);
    const fy = my - y0;
    for (let i = 0; i < W; i++) {
      const mx = Math.min(MW - 1.001, Math.max(0, colunas[i]));
      const x0 = Math.floor(mx);
      const fx = mx - x0;
      const b = y0 * MW + x0;
      const v = (hs[b] * (1 - fx) + hs[b + 1] * fx) * (1 - fy) + (hs[b + MW] * (1 - fx) + hs[b + MW + 1] * fx) * fy;
      const d = v - plano;
      const q = 4 * (j * W + i);
      const cor = d < 0 ? sombra : luz;
      o[q] = cor[0];
      o[q + 1] = cor[1];
      o[q + 2] = cor[2];
      o[q + 3] = Math.min(255, Math.abs(d) * (d < 0 ? forcaSombra : forcaLuz));
    }
  }
  ctx.putImageData(out, 0, 0);
  return c.toDataURL("image/png");
}

// ---------- desenho na prancha ----------

let seq = 0;

function temaAtual(): "claro" | "escuro" {
  const forcado = document.documentElement.dataset.theme;
  if (forcado === "dark") return "escuro";
  if (forcado === "light") return "claro";
  return matchMedia("(prefers-color-scheme: dark)").matches ? "escuro" : "claro";
}

/** Põe (ou troca) o fundo na camada `g`, que fica logo acima do papel da prancha. Resolve quando terminou. */
export async function pintarFundo(g: SVGGElement, a: Area, f: Fundo): Promise<void> {
  const vez = String(++seq);
  g.dataset.vez = vez;
  g.replaceChildren();
  g.closest("svg")?.setAttribute("data-fundo", f);
  if (f === "nenhum") return;
  if (f === "satelite") {
    const W = a.larg * PIXELS_POR_UNIDADE;
    const z = zoomPara(a.lim, W, PEDACO_SATELITE, Z_MAX_SATELITE);
    const p = pedacos(a.lim, z);
    // unidades do SVG por grau, para pôr cada pedaço pelos cantos
    const ux = a.larg / (a.lim.lon1 - a.lim.lon0);
    const uy = a.alt / (a.lim.lat1 - a.lim.lat0);
    const sat = s("g", { class: "p-sat" });
    for (let ty = p.y0; ty <= p.y1; ty++) {
      const [n, sul] = [latDaLinha(ty, z), latDaLinha(ty + 1, z)];
      for (let tx = p.x0; tx <= p.x1; tx++) {
        const [o, l] = [(tx / 2 ** z) * 360 - 180, ((tx + 1) / 2 ** z) * 360 - 180];
        const x = a.x + (o - a.lim.lon0) * ux;
        const y = a.y + (a.lim.lat1 - n) * uy;
        // meia unidade a mais de cada lado: sem fresta branca entre os pedaços
        sat.append(s("image", { href: URL_SATELITE(z, tx, ty), x: x - 0.25, y: y - 0.25, width: (l - o) * ux + 0.5,
          height: (n - sul) * uy + 0.5, preserveAspectRatio: "none" }));
      }
    }
    g.append(sat, s("rect", { class: "p-sat-veu", x: a.x, y: a.y, width: a.larg, height: a.alt }));
    return;
  }
  const url = await imagemRelevo(a, temaAtual()).catch(() => null);
  if (g.dataset.vez !== vez || !url) return; // trocaram o fundo no meio, ou sem sinal: fica o papel
  g.append(s("image", { class: "p-relevo", href: url, x: a.x, y: a.y, width: a.larg, height: a.alt, preserveAspectRatio: "none" }));
}

/**
 * Prepara o fundo de uma prancha: a camada no SVG (logo depois do retângulo do papel), o seletor "Relevo,
 * Satélite, Sem fundo" e a linha de crédito, que muda com a escolha. Devolve os elementos e a promessa do
 * primeiro desenho (o botão de imprimir do simulador espera por ela).
 */
export function fundoDaPrancha(papel: SVGElement, a: Area):
  { seletor: HTMLElement; credito: HTMLElement; pronto: Promise<void> } {
  const id = `fundo-${++seq}`;
  const clip = s("clipPath", { id: `${id}-c` }, s("rect", { x: a.x, y: a.y, width: a.larg, height: a.alt }));
  const g = s("g", { class: "p-fundo-img", "clip-path": `url(#${id}-c)` }) as SVGGElement;
  papel.after(clip, g);
  const credito = h("span", { class: "p-credito" });
  let atual = fundoEscolhido();
  const escrever = () => (credito.textContent = atual === "nenhum" ? "" : " " + CREDITO[atual]);
  const opcoes: [Fundo, string][] = [["relevo", "Relevo"], ["satelite", "Satélite"], ["nenhum", "Sem fundo"]];
  const seletor = h("fieldset", { class: "p-seletor" },
    h("legend", null, "Fundo do mapa"),
    ...opcoes.map(([v, rot]) => h("label", null,
      h("input", { type: "radio", name: id, value: v, checked: v === atual || undefined,
        onchange: () => {
          atual = v;
          guardar(v);
          escrever();
          void pintarFundo(g, a, v);
        } }),
      rot)));
  escrever();
  return { seletor, credito, pronto: pintarFundo(g, a, atual) };
}
