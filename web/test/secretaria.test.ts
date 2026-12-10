/** As contas do modo Secretaria que não dependem da tela: faixas, quartis, a regra do impresso e a área do mapa. */
// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  aumento, caixa, contagemImpressa, dentroDa, faixa, longeDaEscola, quantil, resumir, ROTULO_FAIXA,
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

  it("no impresso, de 1 a 4 crianças numa faixa vira 'menos de 5'; zero continua zero", () => {
    expect([0, 1, 4, 5, 30].map(contagemImpressa)).toEqual(["0", "menos de 5", "menos de 5", "5", "30"]);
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
