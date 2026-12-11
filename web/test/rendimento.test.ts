/**
 * O CONTRATO do percurso (reprovação, abandono, IDEB): web/src/nucleo/rendimento.ts tem de dar o que
 * src/assistente/rendimento.py dá (data/contrato_rendimento/casos.json, gerado por
 * scripts/exportar_contrato_rendimento.py): as mesmas contas e o mesmo texto, palavra por palavra.
 *
 * Se falhar depois de mudar o Python, regenere o contrato e porte a mudança.
 */
// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { anosTexto, celulas, contar, pct, textoPercurso } from "../src/nucleo/rendimento";

const contrato = JSON.parse(readFileSync(new URL("../../data/contrato_rendimento/casos.json", import.meta.url), "utf-8"));

describe("contrato com assistente/rendimento.py", () => {
  it("foi gerado com o rendimento.py de hoje", () => {
    const hash = createHash("sha256").update(readFileSync(new URL("../../src/assistente/rendimento.py", import.meta.url))).digest("hex");
    expect(hash, "rendimento.py mudou: rode scripts/exportar_contrato_rendimento.py").toBe(contrato.rendimento_py_sha256);
  });

  it("conta crianças, porcentagem e anos como o Python", () => {
    for (const [x, q] of contrato.unidades.contar) expect(contar(x), `contar(${x})`).toBe(q);
    for (const [x, n, t] of contrato.unidades.pct) expect(pct(x, n), `pct(${x}, ${n})`).toBe(t);
    for (const [a, t] of contrato.unidades.anos) expect(anosTexto(a)).toBe(t);
  });

  it(`escreve o mesmo bloco para ${contrato.escolas.length} escolas`, () => {
    const diferentes: number[] = [];
    for (const k of contrato.escolas) {
      const t = textoPercurso(k.e, k.receptoras, k.rd, k.anos, k.ano_ideb);
      if (JSON.stringify(t) !== JSON.stringify(k.texto)) diferentes.push(k.e.c);
    }
    expect(diferentes).toEqual([]);
    expect(contrato.escolas.filter((k: { texto: string[] }) => k.texto.length).length).toBeGreaterThan(150);
  });

  it("a Durval Máximo: nenhuma reprovação, nenhum abandono, sem IDEB; a Arquimimo com IDEB", () => {
    const k = contrato.escolas.find((x: { e: { c: number } }) => x.e.c === 32049501);
    const t: string[] = textoPercurso(k.e, k.receptoras, k.rd, k.anos, k.ano_ideb);
    expect(t[1]).toContain("Esta escola: 54 matrículas, nenhuma reprovação, nenhum abandono, sem IDEB divulgado");
    expect(t[1]).toContain("EEEFM ARQUIMIMO MATTOS: 799 matrículas, nenhuma reprovação, nenhum abandono, IDEB 6,9");
  });
});

describe("células da tabela", () => {
  const todos = [2023, 2024, 2025];
  it("zero, taxa minúscula e anos faltando", () => {
    expect(celulas([54, 0, 0, todos, null], todos)).toEqual({ matriculas: "54", rep: "0", ab: "0", ideb: "não divulgado" });
    expect(celulas([2400, 0.4, 12, todos, 6.1], todos)).toEqual(
      { matriculas: "2.400", rep: "cerca de 1 (menos de 0,1%)", ab: "cerca de 12 (0,5%)", ideb: "6,1" });
    expect(celulas([36, 1, 0, [2024, 2025], null], todos).matriculas).toBe("36 (só 2024 e 2025)");
    expect(celulas(undefined, todos)).toEqual({ matriculas: "sem taxa publicada", rep: "—", ab: "—", ideb: "não divulgado" });
    expect(celulas([0, 0, 0, [], 4.8], todos).ideb).toBe("4,8");
  });
});
