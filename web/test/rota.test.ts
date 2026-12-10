/**
 * O CONTRATO da rota: o Dijkstra em TypeScript tem de dar os números do Python (data/contrato_rota/casos.json,
 * gerado por scripts/exportar_contrato_rota.py) na mesma malha: km, minutos, km de chão, linha reta, distância até
 * a estrada e aviso, para escolas do campo de 8 UFs, crianças fictícias e malhas inventadas (empate, mão única).
 *
 * Se falhar depois de mudar src/escola_em_pauta/rota.py ou grafo.py, regenere o contrato e porte a mudança.
 */
// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { haversineKm, lerMalha, pisos, umaCasa } from "../src/nucleo/rota";

const PASTA = new URL("../../data/contrato_rota/", import.meta.url);
const contrato = JSON.parse(readFileSync(new URL("casos.json", PASTA), "utf-8"));
const malha = (nome: string) => lerMalha(gunzipSync(readFileSync(new URL(nome, PASTA))));

// O km das arestas da malha bate bit a bit. O que pode diferir na última casa binária (1 ulp) é a haversine de um
// ponto solto (linha reta, escola até a estrada): o Math.sin do V8 e o seno da libm do Python nem sempre arredondam
// igual. O minuto herda essa casa pelo trecho de acesso. A tolerância (1e-12 relativo) é um milésimo de milímetro
// por km: qualquer erro de verdade (aresta trocada, desempate errado) muda o número na terceira casa, não na décima quinta.
const quase = (a: number | null, b: number | null) =>
  a === b || (a !== null && b !== null && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(b)));

describe("contrato com rota.pisos do Python", () => {
  it("foi gerado com o rota.py de hoje", () => {
    const hash = createHash("sha256").update(readFileSync(new URL("../../src/escola_em_pauta/rota.py", import.meta.url))).digest("hex");
    expect(hash, "rota.py mudou: rode scripts/exportar_contrato_rota.py").toBe(contrato.rota_py_sha256);
  });

  for (const c of contrato.casos) {
    it(c.nome, () => {
      const r = pisos(malha(c.malha), c.origem, c.destinos);
      expect(r).toHaveLength(c.esperado.length);
      r.forEach((x, i) => {
        const e = c.esperado[i];
        const acesso = Number.isFinite(x.acesso) ? x.acesso : null;  // o JSON não tem infinito: o Python grava null
        const msg = `${c.nome}, destino ${i}`;
        expect(x.aviso, msg).toBe(e.aviso);
        for (const [a, b] of [[x.km, e.km], [x.min, e.min], [x.chao, e.chao], [x.reta, e.reta], [acesso, e.acesso]]) {
          expect(quase(a, b), `${msg}: ${a} × ${b}`).toBe(true);
        }
      });
    });
  }
});

describe("peças da rota", () => {
  it("uma casa decimal como o Python: empate exato vai para o par", () => {
    expect([umaCasa(1.25), umaCasa(1.35), umaCasa(1.75), umaCasa(2.04), umaCasa(1.26)]).toEqual(["1.2", "1.4", "1.8", "2.0", "1.3"]);
  });
  it("haversine é simétrica bit a bit (a aresta de volta tem o km da de ida)", () => {
    expect(haversineKm(-20.3, -41.5, -20.31, -41.52)).toBe(haversineKm(-20.31, -41.52, -20.3, -41.5));
  });
  it("recusa arquivo que não é malha ou que veio cortado", () => {
    expect(() => lerMalha(new Uint8Array(16))).toThrow(/EPM0/);
    const boa = gunzipSync(readFileSync(new URL("sintetica_empate.epm.gz", PASTA)));
    expect(() => lerMalha(boa.subarray(0, boa.length - 1))).toThrow(/cortado/);
  });
});
