/**
 * A ficha da escola com o percurso do aluno (PL 3.091/2024, art. 4º, III): a Durval Máximo de verdade (registro do
 * índice nacional e linhas do arquivo de rendimento), no DOM de mentira dos testes do modo Secretaria.
 */
// @vitest-environment node
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { documento, El } from "./dom_falso";

const dados = (nome: string) => new URL(`../../data/${nome}`, import.meta.url);
const INDICE = JSON.parse(gunzipSync(readFileSync(dados("escolas_campo.json.gz"))).toString("utf-8"));
const REND = JSON.parse(gunzipSync(readFileSync(dados("rendimento.json.gz"))).toString("utf-8"));
const CAP = JSON.parse(gunzipSync(readFileSync(dados("capacidade.json.gz"))).toString("utf-8"));
const DURVAL = 32049501;
let modo: "ok" | "erro" | "sem" = "ok";

vi.mock("../src/dados", async () => {
  const { validar } = await import("../src/nucleo/base");
  const base = validar(JSON.parse(readFileSync(dados("base_orientacoes.json"), "utf-8")));
  return {
    base: async () => base,
    escola: async (c: number) => INDICE.escolas.find((e: { c: number }) => e.c === c) ?? null,
    versao: async () => ({ fonte: INDICE.fonte, data_verificacao: INDICE.data_verificacao }),
    tracados: async () => null,
    rendimento: async (cs: number[]) => {
      if (modo === "erro") throw new Error("sem sinal");
      if (modo === "sem") return null;
      return { anos: REND.anos, ano_ideb: REND.ano_ideb, fonte: REND.fonte,
        escolas: Object.fromEntries(cs.filter((c) => REND.escolas[c]).map((c) => [String(c), REND.escolas[c]])) };
    },
    capacidade: async (cs: number[]) => {
      if (modo === "erro") throw new Error("sem sinal");
      if (modo === "sem") return null;
      return { ano: CAP.ano, fonte: CAP.fonte,
        escolas: Object.fromEntries(cs.filter((c) => CAP.escolas[c]).map((c) => [String(c), CAP.escolas[c]])) };
    },
  };
});
vi.mock("../src/estado", () => ({ vivo: () => true, novaGeracao: () => 1 }));
vi.mock("../src/telas/prancha", async () => {
  const { El: E } = await import("./dom_falso");
  return { LETRAS: "ABCDEFGHIJ", prancha: () => new E("div") };
});

let telaFicha: (main: unknown, g: number, codigo: number, mais: string[]) => Promise<void>;
const main = new El("main");

beforeAll(async () => {
  documento.body.append(main);
  vi.stubGlobal("Node", El);
  vi.stubGlobal("document", { ...documento, title: "" });
  vi.stubGlobal("window", { addEventListener: () => {}, print: () => {} });
  ({ telaFicha } = await import("../src/telas/ficha") as never);
});

const secao = () => main.querySelector(".s-percurso");
const lei = () => main.querySelector(".s-lei")!.textContent;

describe("ficha: reprovação, abandono e IDEB", () => {
  it("a Durval Máximo: duas etapas, as receptoras que recebem cada uma, e o aviso sobre o IDEB que falta", async () => {
    modo = "ok";
    await telaFicha(main, 1, DURVAL, []);
    const s = secao()!;
    expect(s.textContent).toContain("Como as crianças avançam: aqui e nas escolas que receberiam");
    const tabelas = s.querySelectorAll("table");
    expect(tabelas.map((t) => t.querySelector("caption")!.textContent)).toEqual(["Anos iniciais", "Anos finais"]);
    // anos iniciais: a escola + Alto Monforte (A), Arquimimo (C), Paulo Fabio Sartore (D); a CEI (B) só tem pré-escola
    const linhasAi = tabelas[0].querySelectorAll("tr").slice(1).map((tr) => (tr.filhos[0] as El).textContent);
    expect(linhasAi[0]).toBe("Esta escola");
    expect(linhasAi.slice(1).map((x) => x.slice(0, 2))).toEqual(["A.", "C.", "D."]);
    expect(tabelas[0].textContent).toContain("6,9");          // IDEB da Arquimimo Mattos
    expect(tabelas[0].textContent).toContain("não divulgado"); // a Durval
    expect(s.textContent).toContain("Sem IDEB não quer dizer resultado ruim");
    expect(lei()).toContain("Percurso do aluno: reprovação e abandono: nesta ficha, do INEP, 2023 a 2025.");
    expect(lei()).toContain("Percurso do aluno: aprendizagem: o INEP não divulga o IDEB desta escola");
  });

  it("sem internet para o rendimento: a ficha abre e diz o que faltou", async () => {
    modo = "erro";
    await telaFicha(main, 1, DURVAL, []);
    expect(secao()!.textContent).toContain("Não foi possível baixar agora");
    expect(main.textContent).toContain("Para onde as crianças iriam");
    expect(lei()).toContain("não foi possível baixar os números agora");
  });

  it("dados sem o arquivo: nada de seção nem de item na lista da lei", async () => {
    modo = "sem";
    await telaFicha(main, 1, DURVAL, []);
    expect(secao()).toBeNull();
    expect(lei()).not.toContain("Percurso do aluno: reprovação");
  });
});

describe("ficha: o tamanho das escolas que receberiam (PL 3.091/2024, art. 4º, I)", () => {
  const cap = () => main.querySelector(".s-capacidade");
  it("a Durval Máximo: ela e as 4 receptoras, cada uma com as crianças das etapas que oferece", async () => {
    modo = "ok";
    await telaFicha(main, 1, DURVAL, []);
    const s = cap()!;
    expect(s.textContent).toContain("Quanto cada escola mudaria com as crianças daqui");
    const linhas = s.querySelector("table")!.querySelectorAll("tr").slice(1).map((tr) => tr.filhos.map((x) => (x as El).textContent));
    expect(linhas[0]).toEqual(["Esta escola", "56 em 6", "6", "7", "—", "9,3", "—"]);
    // A. Alto Monforte recebe pré-escola e anos iniciais: 18 + 18 crianças, 42 alunos em 4 turmas
    expect(linhas[1][0].slice(0, 2)).toBe("A.");
    expect(linhas[1].slice(1)).toEqual(["42 em 4", "4", "8", "36", "10,5 → 19,5", "4"]);
    // C. Arquimimo Mattos: anos iniciais e finais (18 + 20), 644 alunos em 26 turmas
    expect(linhas[3].slice(1)).toEqual(["644 em 26", "13", "40", "38", "24,8 → 26,2", "2"]);
    expect(s.textContent).toContain("Vaga, turno e o limite de alunos por turma");
    expect(lei()).toContain("Capacidade de infraestrutura e de pessoal das escolas que receberiam: nesta ficha");
  });

  it("sem internet: a ficha abre e diz o que faltou", async () => {
    modo = "erro";
    await telaFicha(main, 1, DURVAL, []);
    expect(cap()!.textContent).toContain("Não foi possível baixar agora o número de turmas");
  });

  it("dados sem o arquivo: nada de seção nem de item na lista da lei", async () => {
    modo = "sem";
    await telaFicha(main, 1, DURVAL, []);
    expect(cap()).toBeNull();
    expect(lei()).not.toContain("Capacidade de infraestrutura");
  });
});

describe("verso: as perguntas da assembleia (PL 3.091/2024, art. 4º, II e IV)", () => {
  const verso = () => main.querySelector(".verso")!;
  it("a Durval Máximo: 4 grupos, 9 perguntas, e o material que cada escola declara ao Censo", async () => {
    modo = "ok";
    await telaFicha(main, 1, DURVAL, []);
    const titulos = verso().querySelectorAll(".verso-perguntas").length;
    expect(titulos).toBe(4);
    expect(verso().querySelectorAll(".verso-perguntas").flatMap((u) => u.querySelectorAll("li")).length).toBe(9);
    expect(verso().textContent).toContain("O que as crianças aprendem aqui, com a vida da comunidade,");
    expect(verso().textContent).toContain("pede que o diagnóstico considere: a aprendizagem e a identidade cultural");
    expect(verso().textContent).toContain("Esta escola: material pedagógico para a educação do campo, não. " +
      "EMEF Professor Paulo Fabio Sartore, que receberia as crianças: material pedagógico para a educação do campo, não.");
    expect(lei()).toContain("Aprendizagem e identidade cultural e territorial: na assembleia");
  });

  it("escola indígena: a pergunta fala da língua e dos saberes do povo, e a linha diz a língua do ensino", async () => {
    modo = "ok";
    await telaFicha(main, 1, 11033274, []);
    expect(verso().textContent).toContain("com a língua e os saberes do povo");
    expect(verso().textContent).toContain("Esta escola: material pedagógico indígena, não; ensino em língua indígena e em português.");
  });

  it("sem o arquivo de capacidade: as perguntas ficam, a linha do Censo some", async () => {
    modo = "sem";
    await telaFicha(main, 1, DURVAL, []);
    expect(verso().querySelectorAll(".verso-perguntas").flatMap((u) => u.querySelectorAll("li")).length).toBe(9);
    expect(verso().textContent).not.toContain("Declarado ao Censo");
  });
});
