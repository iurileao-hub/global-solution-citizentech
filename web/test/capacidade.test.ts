/**
 * O CONTRATO da capacidade (alunos, turmas, salas e docentes das receptoras): web/src/nucleo/capacidade.ts tem de
 * dar o que src/assistente/capacidade.py dá (data/contrato_capacidade/casos.json, gerado por
 * scripts/exportar_contrato_capacidade.py): as mesmas contas e o mesmo texto, palavra por palavra.
 *
 * Se falhar depois de mudar o Python, regenere o contrato e porte a mudança.
 */
// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { media, textoCapacidade, turmasAMais } from "../src/nucleo/capacidade";

const contrato = JSON.parse(readFileSync(new URL("../../data/contrato_capacidade/casos.json", import.meta.url), "utf-8"));

describe("contrato com assistente/capacidade.py", () => {
  it("foi gerado com o capacidade.py de hoje", () => {
    const hash = createHash("sha256").update(readFileSync(new URL("../../src/assistente/capacidade.py", import.meta.url))).digest("hex");
    expect(hash, "capacidade.py mudou: rode scripts/exportar_contrato_capacidade.py").toBe(contrato.capacidade_py_sha256);
  });

  it("faz a média e as turmas a mais como o Python", () => {
    for (const [m, t, s] of contrato.unidades.media) expect(media(m, t), `media(${m}, ${t})`).toBe(s);
    for (const [k, m, t, q] of contrato.unidades.turmas_a_mais) expect(turmasAMais(k, m, t), `turmasAMais(${k}, ${m}, ${t})`).toBe(q);
  });

  it(`escreve o mesmo bloco para ${contrato.escolas.length} escolas`, () => {
    const diferentes: number[] = [];
    for (const k of contrato.escolas) {
      const t = textoCapacidade(k.e, k.receptoras, k.cap, k.ano);
      if (JSON.stringify(t) !== JSON.stringify(k.texto)) diferentes.push(k.e.c);
    }
    expect(diferentes).toEqual([]);
    expect(contrato.escolas.filter((k: { texto: string[] }) => k.texto.length).length).toBeGreaterThan(120);
  });

  it("a Durval Máximo: a Arquimimo Mattos recebe 38 crianças e precisaria de 2 turmas a mais", () => {
    const k = contrato.escolas.find((x: { e: { c: number } }) => x.e.c === 32049501);
    const t: string[] = textoCapacidade(k.e, k.receptoras, k.cap, k.ano);
    expect(t[1]).toBe("  - Esta escola: 56 alunos em 6 turmas (média de 9,3 por turma), 6 salas de aula em uso, 7 docentes.");
    expect(t.find((x) => x.includes("ARQUIMIMO"))).toContain("com 38 crianças desta escola (anos iniciais e anos finais), " +
      "a média iria a 26,2 por turma; para manter a de hoje, seriam 2 turmas a mais");
  });
});
