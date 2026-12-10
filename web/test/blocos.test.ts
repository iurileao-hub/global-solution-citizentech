/**
 * O CONTRATO dos blocos: a malha que o navegador monta a partir dos blocos do país tem de ser o grafo do Python
 * (data/contrato_blocos/, gerado por scripts/exportar_contrato_blocos.py): os mesmos nós na mesma ordem, as mesmas
 * arestas na mesma ordem, com o mesmo km e os mesmos minutos até o último bit. Com isso e o contrato da rota, o
 * número calculado no computador da Secretaria é o que o Python calcularia na mesma área.
 *
 * Se falhar depois de mudar blocos.py ou grafo.py, regenere o contrato e porte a mudança.
 */
// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { blocosDaBbox, decodificar, montar } from "../src/nucleo/blocos";
import { lerMalha } from "../src/nucleo/rota";

const PASTA = new URL("../../data/contrato_blocos/", import.meta.url);
const contrato = JSON.parse(readFileSync(new URL("casos.json", PASTA), "utf-8"));
const ler = (nome: string) => gunzipSync(readFileSync(new URL(nome, PASTA)));

describe("contrato com blocos.montar do Python", () => {
  it("foi gerado com o blocos.py e o grafo.py de hoje", () => {
    for (const [arq, hash] of Object.entries(contrato.fontes_sha256 as Record<string, string>)) {
      const atual = createHash("sha256").update(readFileSync(new URL(`../../${arq}`, import.meta.url))).digest("hex");
      expect(atual, `${arq} mudou: rode scripts/exportar_contrato_blocos.py`).toBe(hash);
    }
  });

  it("decodifica o bloco inventado (ids acima de 2^32, nó compartilhado) como o Python", () => {
    expect(decodificar(ler("sintetico.epb.gz"))).toEqual(contrato.sintetico_vias);
  });

  for (const c of contrato.casos) {
    it(`${c.nome}: o mesmo grafo, na mesma ordem`, () => {
      const m = montar(c.blocos.map((b: string) => decodificar(ler(b))), c.bbox);
      const e = lerMalha(ler(c.esperado));
      expect(m.n).toBe(c.nos);
      // lerMalha recalcula km e minutos a partir das coordenadas; montar os calcula ao montar: têm de coincidir
      for (const k of ["lat", "lon", "ordem"] as const) expect(m[k], k).toEqual(e[k]);
      for (const k of ["ini", "alvo", "min", "km", "chao"] as const) expect(m.adj[k], k).toEqual(e.adj[k]);
    });
  }
});

describe("peças dos blocos", () => {
  it("os blocos que uma área toca", () => {
    expect(blocosDaBbox([-15.1, -47.45, -14.9, -47.3])).toEqual(["-61_-190", "-60_-190"]);
    expect(blocosDaBbox([0, 0, 0.1, 0.1])).toEqual(["0_0"]);
  });
  it("recusa bloco cortado", () => {
    const b = ler("sintetico.epb.gz");
    expect(() => decodificar(b.subarray(0, b.length - 1))).toThrow(/cortado/);
  });
});
