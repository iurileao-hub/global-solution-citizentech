/**
 * O CONTRATO do localizador: web/src/nucleo/lugares.ts tem de achar os mesmos pontos, com o mesmo nível, que
 * src/escola_em_pauta/lugares.py (data/contrato_lugares/, de scripts/exportar_contrato_lugares.py), sobre o mesmo
 * índice. Endereços de escolas (públicos) e montados com nomes de lugar do CNEFE; nenhum é de criança.
 * Se falhar depois de mudar lugares.py, regenere o contrato e porte a mudança.
 */
// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { achar, candidatos, IndiceLugares, norm, semTipo, umaLetra } from "../src/nucleo/lugares";

const PASTA = new URL("../../data/contrato_lugares/", import.meta.url);
const contrato = JSON.parse(readFileSync(new URL("casos.json", PASTA), "utf-8"));
const indices = new Map<number, IndiceLugares>();
const indice = (m: number) => {
  if (!indices.has(m)) indices.set(m, new IndiceLugares(JSON.parse(gunzipSync(readFileSync(new URL(`${m}.json.gz`, PASTA))).toString())));
  return indices.get(m)!;
};

describe("localizador por nome de lugar", () => {
  it("o contrato é do lugares.py atual", () => {
    const py = readFileSync(new URL("../../src/escola_em_pauta/lugares.py", import.meta.url));
    expect(createHash("sha256").update(py).digest("hex")).toBe(contrato.lugares_py_sha256);
  });

  it(`${contrato.casos.length} endereços: mesmos pontos e mesmo nível do Python`, () => {
    const erros: string[] = [];
    for (const c of contrato.casos) {
      const r = achar(indice(c.m), c.e);
      const ok = r.nivel === c.nivel && JSON.stringify(r.pontos) === JSON.stringify(c.pontos);
      if (!ok) erros.push(`${c.m} "${c.e}": TS ${r.nivel} ${JSON.stringify(r.pontos)} × Py ${c.nivel} ${JSON.stringify(c.pontos)}`);
    }
    expect(erros.slice(0, 10)).toEqual([]);
  });

  it("normalização e trechos", () => {
    expect(candidatos("Córrego do Palmital nº 12")).toEqual(["CORREGO PALMITAL", "PALMITAL"]);
    expect(candidatos("Rua Sete, No. 45, Centro")).toEqual(["RUA SETE", "SETE"]);
    expect(norm("Pov. São José")).toBe("POVOADO SAO JOSE");
    expect(candidatos("Sítio Boa Esperança - Córrego Alegre, S/N, 29380-000 Muniz Freire - ES", "Muniz Freire"))
      .toEqual(["SITIO BOA ESPERANCA", "CORREGO ALEGRE", "BOA ESPERANCA", "ALEGRE"]);
    expect(candidatos("Córrego Fundo, s / n")).toEqual(["CORREGO FUNDO", "FUNDO"]);
    expect(candidatos("Sítio no Sapatu")).toEqual(["SITIO NO SAPATU", "NO SAPATU", "SAPATU"]);
    expect(semTipo("COMUNIDADE QUILOMBOLA NHUGUARA")).toBe("NHUGUARA");
  });

  it("uma letra de diferença", () => {
    expect(umaLetra("NHUNGUARA", "NHUGUARA") && umaLetra("NHUGUARA", "NHUNGUARA")).toBe(true);
    expect(umaLetra("PALMITAL", "PLAMITAL")).toBe(true);
    expect(umaLetra("PALMITAL", "PALMITAS")).toBe(true);
    expect(umaLetra("PALMITAL", "PELMITOL")).toBe(false);
    expect(umaLetra("PALMITAL", "PALMITALES")).toBe(false);
  });
});
