/**
 * A rota no navegador: o espelho de src/escola_em_pauta/rota.py (pisos) sobre a malha binária EPM0 escrita por
 * src/escola_em_pauta/malha_web.py. Serve ao modo Secretaria, em que a conta é feita no computador de quem usa e
 * nenhum endereço sai dele. O contrato data/contrato_rota/ (scripts/exportar_contrato_rota.py) confere que o
 * Python e este arquivo dão os MESMOS números na mesma malha.
 *
 * O que precisa ser igual ao Python para o número ser igual, e não só parecido:
 * - o km de cada aresta: haversine com a mesma fórmula e o mesmo raio do geo.py; os minutos: km / kmh * 60;
 * - o desempate do heap: o Python compara (tempo, id do OSM); os nós vêm ordenados pelo id, então (tempo, índice);
 * - a ordem dos vizinhos de cada nó (km e chão vão "de carona": entre duas vias paralelas com o mesmo tempo, a
 *   primeira da lista fica);
 * - o nó mais próximo: o primeiro na ordem do dict do Python (`ordem`) em caso de empate, como o np.argmin.
 */

export const RAIO_TERRA_KM = 6371.0088;
export const KM_ACESSO_MAX = 1.0;
export const KMH_ACESSO = 10.0;
export const SEM_ROTA = "rota não encontrada na malha do OpenStreetMap";
export const ORIGEM_LONGE = "a escola de origem fica a";

const RAD = Math.PI / 180;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = lat1 * RAD, p2 = lat2 * RAD;
  const dp = p2 - p1, dl = (lon2 - lon1) * RAD;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * RAIO_TERRA_KM * Math.asin(Math.sqrt(a));
}

/** Lista de adjacência compacta (CSR): os vizinhos do nó i são alvo[ini[i] .. ini[i+1]). */
export interface Adj { ini: Uint32Array; alvo: Uint32Array; min: Float64Array; km: Float64Array; chao: Uint8Array }

export interface Malha { n: number; lat: Float64Array; lon: Float64Array; ordem: Uint32Array; adj: Adj; rev?: Adj }

export function lerMalha(buf: ArrayBuffer | Uint8Array): Malha {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length < 12 || String.fromCharCode(...u8.subarray(0, 4)) !== "EPM0") throw new Error("não é uma malha EPM0");
  const n = dv.getUint32(4, true), m = dv.getUint32(8, true);
  if (u8.length !== 12 + 16 * n + 4 + 6 * m) throw new Error("malha EPM0 com tamanho errado (arquivo cortado?)");
  let p = 12;
  const i32 = (k: number) => { const a = new Int32Array(k); for (let i = 0; i < k; i++, p += 4) a[i] = dv.getInt32(p, true); return a; };
  const u32 = (k: number) => { const a = new Uint32Array(k); for (let i = 0; i < k; i++, p += 4) a[i] = dv.getUint32(p, true); return a; };
  const lat = Float64Array.from(i32(n), (x) => x / 1e7);
  const lon = Float64Array.from(i32(n), (x) => x / 1e7);
  const ordem = u32(n), ini = u32(n + 1), alvo = u32(m);
  const kmh = u8.subarray(p, p + m); p += m;
  const chao = Uint8Array.from(u8.subarray(p, p + m));  // cópia; e nunca um Buffer do Node
  const km = new Float64Array(m), min = new Float64Array(m);
  for (let a = 0; a < n; a++) {
    for (let e = ini[a]; e < ini[a + 1]; e++) {
      const b = alvo[e];
      km[e] = haversineKm(lat[a], lon[a], lat[b], lon[b]);
      min[e] = km[e] / kmh[e] * 60;
    }
  }
  return { n, lat, lon, ordem, adj: { ini, alvo, min, km, chao } };
}

/**
 * Grafo reverso, como Grafo.reverso: cada aresta a->b vira b->a, anexada ao fim da lista de b. A ordem em que os
 * nós a são percorridos não muda nenhum número: ela só reordena vizinhos DIFERENTES na lista de b, e o heap decide
 * entre eles por (tempo, índice). O que importa, a ordem entre arestas paralelas do mesmo a, é preservada.
 */
export function reverso(g: Malha): Adj {
  if (g.rev) return g.rev;
  const { ini, alvo, min, km, chao } = g.adj, m = alvo.length;
  const cont = new Uint32Array(g.n + 1);
  for (let e = 0; e < m; e++) cont[alvo[e] + 1]++;
  for (let i = 0; i < g.n; i++) cont[i + 1] += cont[i];
  const pos = cont.slice(0, g.n);
  const ralvo = new Uint32Array(m), rmin = new Float64Array(m), rkm = new Float64Array(m), rchao = new Uint8Array(m);
  for (let a = 0; a < g.n; a++) {
    for (let e = ini[a]; e < ini[a + 1]; e++) {
      const k = pos[alvo[e]]++;
      ralvo[k] = a; rmin[k] = min[e]; rkm[k] = km[e]; rchao[k] = chao[e];
    }
  }
  g.rev = { ini: cont, alvo: ralvo, min: rmin, km: rkm, chao: rchao };
  return g.rev;
}

/** Nó mais perto de um ponto e a distância até ele em km (equirretangular para ordenar, haversine no vencedor). */
export function noMaisProximo(g: Malha, lat: number, lon: number): [number, number] {
  const c = Math.cos(lat * RAD);
  let melhor = -1, dmin = Infinity;
  for (const i of g.ordem) {
    const dy = g.lat[i] - lat, dx = (g.lon[i] - lon) * c;
    const d = dy * dy + dx * dx;
    if (d < dmin) { dmin = d; melhor = i; }  // estrito: no empate fica o primeiro, como o np.argmin
  }
  return [melhor, haversineKm(lat, lon, g.lat[melhor], g.lon[melhor])];
}

/** Heap binário mínimo de (tempo, nó), com a ordem das tuplas do heapq do Python. */
class Heap {
  private t: number[] = [];
  private u: number[] = [];
  get tamanho() { return this.t.length; }
  private menor(i: number, j: number) { return this.t[i] < this.t[j] || (this.t[i] === this.t[j] && this.u[i] < this.u[j]); }
  private troca(i: number, j: number) {
    [this.t[i], this.t[j]] = [this.t[j], this.t[i]];
    [this.u[i], this.u[j]] = [this.u[j], this.u[i]];
  }
  push(t: number, u: number) {
    this.t.push(t); this.u.push(u);
    let i = this.t.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (!this.menor(i, p)) break; this.troca(i, p); i = p; }
  }
  pop(): [number, number] {
    const t = this.t[0], u = this.u[0];
    const tl = this.t.pop()!, ul = this.u.pop()!;
    if (this.t.length) {
      this.t[0] = tl; this.u[0] = ul;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.t.length && this.menor(l, m)) m = l;
        if (r < this.t.length && this.menor(r, m)) m = r;
        if (m === i) break;
        this.troca(i, m); i = m;
      }
    }
    return [t, u];
  }
}

/** Como dijkstra_muitos: um Dijkstra só, da origem até todos os alvos. Devolve alvo -> [minutos, km, km de chão]. */
export function dijkstraMuitos(n: number, adj: Adj, origem: number, alvos: Set<number>): Map<number, [number, number, number]> {
  const t = new Float64Array(n).fill(Infinity), km = new Float64Array(n), ch = new Float64Array(n);
  const fechado = new Uint8Array(n);
  t[origem] = 0;
  const faltam = new Set(alvos);
  const heap = new Heap();
  heap.push(0, origem);
  while (heap.tamanho && faltam.size) {
    const [tu, u] = heap.pop();
    if (fechado[u]) continue;  // remoção preguiçosa: cópia velha de um nó já fechado
    fechado[u] = 1;
    faltam.delete(u);
    const kmU = km[u], chU = ch[u];
    for (let e = adj.ini[u]; e < adj.ini[u + 1]; e++) {
      const v = adj.alvo[e], novo = tu + adj.min[e];
      if (novo < t[v]) {
        t[v] = novo; km[v] = kmU + adj.km[e]; ch[v] = chU + (adj.chao[e] ? adj.km[e] : 0.0);
        heap.push(novo, v);
      }
    }
  }
  const saida = new Map<number, [number, number, number]>();
  for (const a of alvos) if (fechado[a]) saida.set(a, [t[a], km[a], ch[a]]);
  return saida;
}

/** Ida e volta, como piso. km, min e chao são null quando não há rota (o aviso diz por quê). */
export interface Rota { km: number | null; min: number | null; chao: number | null; reta: number; acesso: number; aviso: string | null }

/** Uma casa decimal como o f"{x:.1f}" do Python: no empate exato (1,25) vai para o par, e não para cima como o toFixed. */
export function umaCasa(x: number): string {
  const t = Math.round(x * 20);
  if (t % 2 !== 0 && t / 20 === x) {  // x está exatamente no meio de dois décimos
    const baixo = (t - 1) / 2, cima = (t + 1) / 2;
    return ((baixo % 2 === 0 ? baixo : cima) / 10).toFixed(1);
  }
  return x.toFixed(1);
}

function avisoAcesso(ao: number, ad: number): string {
  const texto = ao > KM_ACESSO_MAX ? `${ORIGEM_LONGE} ${umaCasa(ao)} km da rede de estradas que liga as escolas`
    : `receptora a ${umaCasa(ad)} km da rede de estradas que liga as escolas`;
  return texto.replace(".", ",");  // só a primeira, como replace(".", ",", 1)
}

/** Como rota.pisos: de uma origem a vários destinos com 2 Dijkstras (ida no grafo, volta no reverso). */
export function pisos(g: Malha, origem: readonly [number, number], destinos: ReadonlyArray<readonly [number, number]>): Rota[] {
  const reta = (d: readonly [number, number]) => 2 * haversineKm(origem[0], origem[1], d[0], d[1]);
  if (!g.n) return destinos.map((d) => ({ km: null, min: null, chao: null, reta: reta(d), acesso: Infinity, aviso: SEM_ROTA }));
  const [noO, ao] = noMaisProximo(g, origem[0], origem[1]);
  const pontas = destinos.map((d) => noMaisProximo(g, d[0], d[1]));
  const alvos = new Set(pontas.filter(([, a]) => a <= KM_ACESSO_MAX).map(([x]) => x));
  const vazio = new Map<number, [number, number, number]>();
  const ida = ao <= KM_ACESSO_MAX ? dijkstraMuitos(g.n, g.adj, noO, alvos) : vazio;
  const volta = ao <= KM_ACESSO_MAX ? dijkstraMuitos(g.n, reverso(g), noO, alvos) : vazio;
  return destinos.map((d, i) => {
    const [noD, ad] = pontas[i];
    const acesso = Math.max(ao, ad);
    if (acesso > KM_ACESSO_MAX) return { km: null, min: null, chao: null, reta: reta(d), acesso, aviso: avisoAcesso(ao, ad) };
    const a = ida.get(noD), b = volta.get(noD);
    if (!a || !b) return { km: null, min: null, chao: null, reta: reta(d), acesso, aviso: SEM_ROTA };
    const ac = 2 * (ao + ad);
    return { km: a[1] + b[1] + ac, min: a[0] + b[0] + ac / KMH_ACESSO * 60, chao: a[2] + b[2], reta: reta(d), acesso, aviso: null };
  });
}
