/**
 * O trabalho pesado do modo Secretaria fora da thread da página: baixar os blocos da malha, montar o grafo e calcular
 * as rotas. Na capital de São Paulo, montar leva ~9 s; na thread da página, a tela congelaria esse tempo todo.
 *
 * Mensagens (todas com um id, que volta na resposta):
 *   {tipo: "area", base, bbox}       baixa o que falta e monta o grafo da área -> {nos, blocos, kb, desenho}
 *   {tipo: "rotas", origem, destinos} rota.pisos na área montada -> {rotas}
 * Durante o download: {tipo: "progresso", feitos, total}.
 *
 * O worker não recebe planilha, nome nem endereço: só pontos (escola e casas) e a caixa da área.
 */

import { type Bbox, blocosDaBbox, decodificar, montar, type Via } from "./nucleo/blocos";
import { type Malha, pisos } from "./nucleo/rota";

const blocos = new Map<string, Via[]>();
let g: Malha | null = null;

async function baixar(url: string): Promise<{ vias: Via[]; kb: number }> {
  const r = await fetch(url);
  if (r.status === 404) return { vias: [], kb: 0 }; // bloco sem estrada (mar, fora do Brasil) não existe no site
  if (!r.ok) throw new Error(`falha ao baixar o mapa das estradas (${r.status})`);
  const gz = await r.arrayBuffer();
  const fluxo = new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"));
  return { vias: decodificar(new Uint8Array(await new Response(fluxo).arrayBuffer())), kb: gz.byteLength / 1024 };
}

/** O desenho das estradas para o mapa da tela: pontos e, por trecho, as duas pontas e se é de chão. */
function desenho(m: Malha) {
  const a: number[] = [];
  const b: number[] = [];
  const chao: number[] = [];
  for (let u = 0; u < m.n; u++) {
    for (let e = m.adj.ini[u]; e < m.adj.ini[u + 1]; e++) {
      const v = m.adj.alvo[e];
      // mão dupla aparece duas vezes na lista (u->v e v->u): desenha uma só
      if (v < u && temAresta(m, v, u)) continue;
      a.push(u);
      b.push(v);
      chao.push(m.adj.chao[e]);
    }
  }
  return { lat: m.lat, lon: m.lon, a: Uint32Array.from(a), b: Uint32Array.from(b), chao: Uint8Array.from(chao) };
}

function temAresta(m: Malha, u: number, v: number): boolean {
  for (let e = m.adj.ini[u]; e < m.adj.ini[u + 1]; e++) if (m.adj.alvo[e] === v) return true;
  return false;
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, tipo } = ev.data;
  try {
    if (tipo === "area") {
      const { base, bbox } = ev.data as { base: string; bbox: Bbox };
      const nomes = blocosDaBbox(bbox);
      const faltam = nomes.filter((n) => !blocos.has(n));
      let feitos = 0;
      let kb = 0;
      await Promise.all(faltam.map(async (n) => {
        const r = await baixar(`${base}${n}.epb.gz`);
        blocos.set(n, r.vias);
        kb += r.kb;
        feitos += 1;
        self.postMessage({ id, tipo: "progresso", feitos, total: faltam.length });
      }));
      g = montar(nomes.map((n) => blocos.get(n)!), bbox);
      self.postMessage({ id, ok: true, nos: g.n, blocos: nomes.length, kb: Math.round(kb), desenho: desenho(g) });
    } else if (tipo === "rotas") {
      if (!g) throw new Error("a área ainda não foi montada");
      const { origem, destinos } = ev.data as { origem: [number, number]; destinos: [number, number][] };
      self.postMessage({ id, ok: true, rotas: pisos(g, origem, destinos) });
    }
  } catch (e) {
    self.postMessage({ id, ok: false, erro: e instanceof Error ? e.message : String(e) });
  }
};
