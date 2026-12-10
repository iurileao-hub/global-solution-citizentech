/**
 * A malha de qualquer área montada no navegador a partir dos blocos do país: o espelho de
 * src/escola_em_pauta/blocos.py (decodificar, montar) e de grafo.construir_vias. Sai a mesma Malha que lerMalha
 * (rota.ts) devolve, pronta para pisos(). O contrato data/contrato_blocos/ (scripts/exportar_contrato_blocos.py)
 * confere que o grafo daqui é o do Python, nó por nó e aresta por aresta, na mesma ordem.
 *
 * Os ids do OSM passam de 2^32 (nós já passam de 13 bilhões): todo número é lido com aritmética de ponto
 * flutuante, exata até 2^53, e nunca com os operadores de bit do JavaScript, que cortam em 32 bits.
 */

import { type Malha, haversineKm } from "./rota";

export const TAMANHO = 0.25;
export const PISOS = ["pavimentada", "sem pavimento", "não marcada"] as const;
export type Piso = (typeof PISOS)[number];

export interface Via {
  id: number; ida: boolean; volta: boolean; piso: Piso; kmh: number;
  nos: number[]; lat: number[]; lon: number[];  // lat e lon em 1e-7 grau
}

export function blocoDe(lat: number, lon: number): [number, number] {
  return [Math.floor(lat / TAMANHO), Math.floor(lon / TAMANHO)];
}

export type Bbox = readonly [number, number, number, number];  // sul, oeste, norte, leste

export function blocosDaBbox([s, o, n, l]: Bbox): string[] {
  const [i0, j0] = blocoDe(s, o), [i1, j1] = blocoDe(n, l);
  const nomes: string[] = [];
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) nomes.push(`${i}_${j}`);
  return nomes;
}

export function decodificar(b: Uint8Array): Via[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 32 || String.fromCharCode(...b.subarray(0, 4)) !== "EPB1") throw new Error("não é um bloco EPB1");
  const nVias = dv.getUint32(4, true);
  const tams = [0, 1, 2, 3, 4].map((k) => dv.getUint32(12 + 4 * k, true));
  if (b.length !== 32 + tams.reduce((a, x) => a + x, 0)) throw new Error("bloco cortado ou com sobra");
  const pos: number[] = [32];
  for (const t of tams.slice(0, 4)) pos.push(pos[pos.length - 1] + t);
  const varint = (k: number) => {
    let x = 0, mult = 1, c: number;
    do { c = b[pos[k]++]; x += (c & 0x7f) * mult; mult *= 128; } while (c >= 0x80);
    return x;
  };
  const zz = (k: number) => { const x = varint(k); return x % 2 ? -(x + 1) / 2 : x / 2; };
  const dNo: number[] = [], dLat: number[] = [], dLon: number[] = [];
  const vias: Via[] = [];
  let via = 0, no = 0, la = 0, lo = 0;
  for (let v = 0; v < nVias; v++) {
    via += varint(0);
    const f = varint(0), kmh = varint(0), k = varint(0);
    const nos: number[] = [], lat: number[] = [], lon: number[] = [];
    for (let i = 0; i < k; i++) {
      const r = varint(1);
      if (r) {
        const q = dNo.length - r;
        nos.push(dNo[q]); lat.push(dLat[q]); lon.push(dLon[q]);
      } else {
        no += zz(2); la += zz(3); lo += zz(4);
        dNo.push(no); dLat.push(la); dLon.push(lo);
        nos.push(no); lat.push(la); lon.push(lo);
      }
    }
    vias.push({ id: via, ida: (f & 1) === 1, volta: (f & 2) === 2, piso: PISOS[(f >> 2) & 3], kmh, nos, lat, lon });
  }
  return vias;
}

interface Aresta { v: number; min: number; km: number; chao: boolean }

/** Como _maior_componente: busca em largura ignorando a mão; em empate de tamanho fica a que apareceu primeiro. */
function maiorComponente(adj: Map<number, Aresta[]>): Set<number> {
  const viz = new Map<number, Set<number>>();
  for (const n of adj.keys()) viz.set(n, new Set());
  for (const [a, es] of adj) for (const e of es) { viz.get(a)!.add(e.v); viz.get(e.v)!.add(a); }
  const vistos = new Set<number>();
  let maior = new Set<number>();
  for (const ini of viz.keys()) {
    if (vistos.has(ini)) continue;
    const comp = new Set([ini]), fila = [ini];
    for (let i = 0; i < fila.length; i++) {
      for (const v of viz.get(fila[i])!) if (!comp.has(v)) { comp.add(v); fila.push(v); }
    }
    for (const x of comp) vistos.add(x);
    if (comp.size > maior.size) maior = comp;
  }
  return maior;
}

/** O grafo da bbox, como blocos.montar + grafo.construir_vias, já no formato de lista compacta de rota.ts. */
export function montar(blocos: Via[][], bbox: Bbox): Malha {
  const [s, o, n, l] = bbox;
  const unicas = new Map<number, Via>();
  for (const bl of blocos) for (const v of bl) unicas.set(v.id, v);
  const coord = new Map<number, [number, number]>();
  const adj = new Map<number, Aresta[]>();
  for (const id of [...unicas.keys()].sort((a, b) => a - b)) {
    const v = unicas.get(id)!;
    const lat = v.lat.map((x) => x / 1e7), lon = v.lon.map((x) => x / 1e7);
    if (!lat.some((la, i) => s <= la && la <= n && o <= lon[i] && lon[i] <= l)) continue;
    v.nos.forEach((no, i) => coord.set(no, [lat[i], lon[i]]));
    const chao = v.piso === "sem pavimento";
    for (let i = 0; i + 1 < v.nos.length; i++) {
      const a = v.nos[i], b = v.nos[i + 1];
      const [la1, lo1] = coord.get(a)!, [la2, lo2] = coord.get(b)!;
      const km = haversineKm(la1, lo1, la2, lo2), min = km / v.kmh * 60;
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      if (v.ida) adj.get(a)!.push({ v: b, min, km, chao });
      if (v.volta) adj.get(b)!.push({ v: a, min, km, chao });
    }
  }
  const maior = maiorComponente(adj);
  const nosDict = [...adj.keys()].filter((x) => maior.has(x));  // a ordem do dict do Python
  const ids = [...nosDict].sort((a, b) => a - b);                 // a ordem dos índices: id do OSM
  const pos = new Map(ids.map((x, i) => [x, i]));
  const N = ids.length;
  const lat = new Float64Array(N), lon = new Float64Array(N), ordem = new Uint32Array(N), ini = new Uint32Array(N + 1);
  const arestas = ids.map((x) => adj.get(x)!.filter((e) => maior.has(e.v)));
  ids.forEach((x, i) => { [lat[i], lon[i]] = coord.get(x)!; ini[i + 1] = ini[i] + arestas[i].length; });
  nosDict.forEach((x, k) => { ordem[k] = pos.get(x)!; });
  const M = ini[N];
  const alvo = new Uint32Array(M), min = new Float64Array(M), km = new Float64Array(M), chao = new Uint8Array(M);
  arestas.forEach((es, i) => es.forEach((e, k) => {
    const q = ini[i] + k;
    alvo[q] = pos.get(e.v)!; min[q] = e.min; km[q] = e.km; chao[q] = e.chao ? 1 : 0;
  }));
  return { n: N, lat, lon, ordem, adj: { ini, alvo, min, km, chao } };
}
