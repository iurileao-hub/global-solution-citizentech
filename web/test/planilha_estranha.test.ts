/**
 * Planilhas estranhas que uma Secretaria de verdade manda (revisão final de 10/12/2026, cenários do Codex): cada uma
 * já fez uma criança sumir, mudar de coluna ou ganhar o número de linha errado. Dados fictícios.
 */
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { extrair, reconhecer } from "../src/nucleo/importar";
import { acharSeparador, ErroPlanilha, lerPlanilha } from "../src/nucleo/planilha";

/** Um ZIP mínimo, sem compressão (método 0): o leitor não confere o CRC. */
function zip(arquivos: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const partes: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let pos = 0;
  for (const [nome, texto] of Object.entries(arquivos)) {
    const n = enc.encode(nome);
    const d = enc.encode(texto);
    const local = new Uint8Array(30 + n.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint32(18, d.length, true);
    lv.setUint32(22, d.length, true);
    lv.setUint16(26, n.length, true);
    local.set(n, 30);
    const c = new Uint8Array(46 + n.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(20, d.length, true);
    cv.setUint32(24, d.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, pos, true);
    c.set(n, 46);
    partes.push(local, d);
    central.push(c);
    pos += local.length + d.length;
  }
  const tamCentral = central.reduce((s, c) => s + c.length, 0);
  const fim = new Uint8Array(22);
  const fv = new DataView(fim.buffer);
  fv.setUint32(0, 0x06054b50, true);
  fv.setUint16(8, central.length, true);
  fv.setUint16(10, central.length, true);
  fv.setUint32(12, tamCentral, true);
  fv.setUint32(16, pos, true);
  const tudo = [...partes, ...central, fim];
  const out = new Uint8Array(tudo.reduce((s, x) => s + x.length, 0));
  let k = 0;
  for (const x of tudo) {
    out.set(x, k);
    k += x.length;
  }
  return out;
}

const criancas = async (bytes: Uint8Array, nome: string) => {
  const p = await lerPlanilha(bytes, nome);
  const aba = p.abas[0];
  return { p, cs: extrair(aba.linhas, reconhecer(aba.linhas).mapa, aba.numeros) };
};
const csv = (t: string) => new TextEncoder().encode(t);

describe("planilhas estranhas", () => {
  it("ODS: CPF e telefone vazios gravados como 'duas células vazias' não empurram o endereço de coluna", async () => {
    const cel = (t: string) => `<table:table-cell office:value-type="string"><text:p>${t}</text:p></table:table-cell>`;
    const xml = '<table:table table:name="Alunos"><table:table-row>' + ["Nome", "CPF", "Telefone", "Endereço", "Escola"].map(cel).join("") +
      "</table:table-row><table:table-row>" + cel("Fictícia") + '<table:table-cell table:number-columns-repeated="2"/>' +
      cel("Estrada Um") + cel("Escola Alfa") + '<table:table-cell table:number-columns-repeated="16379"/></table:table-row></table:table>';
    const { cs } = await criancas(zip({ "content.xml": xml }), "turma.ods");
    expect(cs).toHaveLength(1);
    expect(cs[0].endereco).toBe("Estrada Um");
    expect(cs[0].escola).toBe("Escola Alfa");
  });

  it("ODS: o número da linha conta as linhas vazias repetidas", async () => {
    const cel = (t: string) => `<table:table-cell office:value-type="string"><text:p>${t}</text:p></table:table-cell>`;
    const xml = '<table:table table:name="A"><table:table-row>' + cel("Endereço") + "</table:table-row>" +
      '<table:table-row table:number-rows-repeated="3"><table:table-cell/></table:table-row>' +
      "<table:table-row>" + cel("Estrada Um") + "</table:table-row></table:table>";
    const { cs } = await criancas(zip({ "content.xml": xml }), "a.ods");
    expect(cs.map((k) => k.linha)).toEqual([5]);
  });

  it("CSV: linha vazia no meio não troca o número da linha da criança seguinte", async () => {
    const { cs } = await criancas(csv("Matrícula;Endereço\n1;Estrada Um\n\n2;Estrada Dois\n"), "a.csv");
    expect(cs.map((k) => [k.id, k.linha])).toEqual([["1", 2], ["2", 4]]);
  });

  it("CSV: a criança sem endereço continua na lista (sem localização), não some", async () => {
    const { cs } = await criancas(csv("Escola;Nome;Endereço\nESCOLA ALFA;Fictícia A;Estrada Um\nESCOLA ALFA;Fictícia B;\n"), "a.csv");
    expect(cs).toHaveLength(2);
    expect(cs[1].endereco).toBe("");
  });

  it("CSV de relatório: título antes do cabeçalho não engana o separador", async () => {
    expect(acharSeparador("Relatório de alunos 2026\nMatrícula;Endereço\n1;Rua A\n")).toBe(";");
    const { cs } = await criancas(csv("Relatório de alunos 2026\nMatrícula;Endereço\n1;Rua A\n2;Rua B\n"), "a.csv");
    expect(cs.map((k) => k.endereco)).toEqual(["Rua A", "Rua B"]);
  });

  it("CSV em UTF-16 (\"Texto Unicode\" do Excel) é lido", async () => {
    const t = "﻿Matrícula;Endereço\n1;Córrego do Palmital\n";
    const b = new Uint8Array(t.length * 2);
    for (let i = 0; i < t.length; i++) new DataView(b.buffer).setUint16(i * 2, t.charCodeAt(i), true);
    const { p, cs } = await criancas(b, "a.csv");
    expect(p.codificacao).toBe("utf-16");
    expect(cs[0].endereco).toBe("Córrego do Palmital");
  });

  it("CSV com aspas que abrem e não fecham: erro, em vez de juntar as crianças seguintes numa só", async () => {
    await expect(lerPlanilha(csv('Matrícula;Endereço\n1;"Rua A\n2;Rua B\n3;Rua C\n'), "a.csv")).rejects.toThrow(ErroPlanilha);
  });

  it("cabeçalho 'Latitude Longitude' é a coluna conjunta, não a latitude sozinha", async () => {
    const { cs } = await criancas(csv('Latitude Longitude\n"-20.35, -41.51"\n'), "a.csv");
    expect(cs[0].coord).toEqual([-20.35, -41.51]);
  });

  it("XLSX: endereço em célula mesclada vale para as duas crianças; o número da linha vem do <row r>", async () => {
    const c = (ref: string, t: string) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`;
    const sheet = "<worksheet><sheetData>" +
      `<row r="1">${c("A1", "Nome")}${c("B1", "Endereço")}</row>` +
      `<row r="2">${c("A2", "Fictícia A")}${c("B2", "Zona rural")}</row>` +
      `<row r="3">${c("A3", "Fictícia B")}</row>` +
      `<row r="7">${c("A7", "Fictícia E")}${c("B7", "Córrego")}</row>` +
      '</sheetData><mergeCells count="1"><mergeCell ref="B2:B3"/></mergeCells></worksheet>';
    const b = zip({ "xl/workbook.xml": '<workbook><sheets><sheet name="Alunos" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml": sheet });
    const { cs } = await criancas(b, "a.xlsx");
    expect(cs.map((k) => [k.linha, k.endereco])).toEqual([[2, "Zona rural"], [3, "Zona rural"], [7, "Córrego"]]);
  });
});
