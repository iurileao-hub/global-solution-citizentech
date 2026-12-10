/** As contas do modo Secretaria que não dependem da tela: faixas, quartis, a regra do impresso e a área do mapa. */
// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  aumento, buscarEscolas, caixa, dentroDa, type DocNomes, faixa, lerNomes, longeDaEscola, quantil, resumir, ROTULO_FAIXA,
} from "../src/nucleo/secretaria";
import type { Rota } from "../src/nucleo/rota";

const rota = (km: number | null): Rota => ({ km, min: null, chao: null, reta: 0, acesso: 0, aviso: km === null ? "x" : null });

describe("modo Secretaria", () => {
  it("faixas iguais às do simulador, com o limite na faixa de cima", () => {
    expect(ROTULO_FAIXA).toHaveLength(5);
    expect([0, 9.99, 10, 29.9, 30, 50, 99.9, 100, 400].map(faixa)).toEqual([0, 0, 1, 1, 2, 3, 3, 4, 4]);
  });

  it("quantil como o numpy (interpolação linear)", () => {
    expect([0.25, 0.5, 0.75].map((q) => quantil([1, 2, 3, 4, 10], q))).toEqual([2, 3, 4]);
    expect(quantil([3.5], 0.5)).toBe(3.5);
    expect(quantil([1, 2], 0.5)).toBe(1.5);
  });

  it("resumo conta quem ficou sem rota à parte", () => {
    const r = resumir([12, null, 3, 45, 101, null]);
    expect(r).toEqual({ n: 4, semRota: 2, porFaixa: [1, 1, 1, 0, 1], mediana: 28.5, p25: 9.75, p75: 59, });
    expect(resumir([null])).toMatchObject({ n: 0, semRota: 1, mediana: null });
  });


  it("aumento só quando as duas distâncias existem", () => {
    expect(aumento({ hoje: rota(4), depois: [rota(30), rota(null)] }, 0)).toBe(26);
    expect(aumento({ hoje: rota(4), depois: [rota(30), rota(null)] }, 1)).toBeNull();
    expect(aumento({ hoje: rota(null), depois: [rota(30)] }, 0)).toBeNull();
  });

  it("caixa com margem em km e casa longe da escola", () => {
    const b = caixa([[-5.5, -40.6], [-5.4, -40.7]], 11.12);
    expect(b[0]).toBeCloseTo(-5.6, 6);
    expect(b[2]).toBeCloseTo(-5.3, 6);
    expect(b[1]).toBeLessThan(-40.8);
    expect(dentroDa(b, [-5.45, -40.65])).toBe(true);
    expect(dentroDa(b, [-5.0, -40.65])).toBe(false);
    expect(longeDaEscola([-5.5, -40.6], [-5.5, -40.6])).toBe(false);
    expect(longeDaEscola([-5.8, -40.6], [-5.5, -40.6])).toBe(true); // ~33 km
  });
});

describe("outra escola de destino", () => {
  const doc: DocNomes = {
    municipios: ["Crateús", "Novo Oriente"], colunas: ["c", "n", "m", "rural", "etapas"],
    escolas: [
      [23000001, "EEF JOSÉ DE ALENCAR", 1, 0, "pif"],
      [23000002, "ESCOLA MUNICIPAL JOSE BONIFACIO", 0, 0, "if"],
      [23000003, "EMEIEF SÃO JOSÉ", 1, 1, "cpi"],
      [23099999, "E E M LICEU", 1, 0, "m"],
    ],
  };
  const lista = lerNomes(doc);
  const km: Record<number, number> = { 23000001: 12, 23000002: 3, 23000003: 30 };
  const o = { municipio: "Novo Oriente", excluir: new Set<number>(), km: (c: number) => km[c] ?? null };

  it("lê município, zona e etapas", () => {
    expect(lista[2]).toMatchObject({ m: "Novo Oriente", rural: true, etapas: ["creche", "pre_escola", "anos_iniciais"] });
    expect(lista[0].chave).toEqual(["EEF", "JOSE", "ALENCAR"]); // sem acento e sem "de"
  });

  it("acha pelo começo das palavras, sem acento, e põe o mesmo município primeiro", () => {
    expect(buscarEscolas(lista, "josé", o).map((a) => a.e.c)).toEqual([23000001, 23000003, 23000002]);
    expect(buscarEscolas(lista, "mun jos", o).map((a) => a.e.c)).toEqual([23000002]);
    expect(buscarEscolas(lista, "s", o).map((a) => a.e.c)).toEqual([23000003]); // "s" não vira "são": acompanha a digitação
  });

  it("acha pelo código e respeita quem já está na lista", () => {
    expect(buscarEscolas(lista, "2309", o).map((a) => a.e.c)).toEqual([23099999]);
    expect(buscarEscolas(lista, "josé", { ...o, excluir: new Set([23000001]) }).map((a) => a.e.c)).toEqual([23000003, 23000002]);
    expect(buscarEscolas(lista, "de", o)).toEqual([]); // só palavra de ligação: nada a procurar
  });
});
