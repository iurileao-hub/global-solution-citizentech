// @vitest-environment node
/** Planilhas da leitura cruzada do Fable (revisão de 10/12/2026), já com o comportamento certo. Dados fictícios. */
import { describe, expect, it } from "vitest";
import { extrair, reconhecer } from "../src/nucleo/importar";
import { acharSeparador, lerCsvTexto, lerPlanilha } from "../src/nucleo/planilha";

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

const csv = (t: string) => new TextEncoder().encode(t);
const xlsx = (sheet: string) => zip({ "xl/workbook.xml": '<workbook><sheets><sheet name="Alunos" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml": sheet });
const c = (ref: string, t: string) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`;

describe("P1: cabeçalho em dois andares com célula mesclada (XLSX)", () => {
  // linha 1: "Dados do aluno" (A1:B1) | "Endereço" (C1:E1)   linha 2: Nome | Turma | Rua | Nº | Bairro
  const folha = (mescla: boolean) => "<worksheet><sheetData>" +
    `<row r="1">${c("A1", "Dados do aluno")}${c("C1", "Endereço")}</row>` +
    `<row r="2">${c("A2", "Nome")}${c("B2", "Turma")}${c("C2", "Rua")}${c("D2", "Nº")}${c("E2", "Bairro")}</row>` +
    `<row r="3">${c("A3", "Fictícia A")}${c("B3", "3A")}${c("C3", "Estrada Um")}${c("D3", "12")}${c("E3", "Sapatu")}</row>` +
    `<row r="4">${c("A4", "Fictícia B")}${c("B4", "3A")}${c("C4", "Estrada Dois")}${c("D4", "s/n")}${c("E4", "Nhunguara")}</row>` +
    "</sheetData>" + (mescla ? '<mergeCells count="2"><mergeCell ref="A1:B1"/><mergeCell ref="C1:E1"/></mergeCells>' : "") + "</worksheet>";
  it("sem a informação de mescla (como era antes do commit): cabeçalho = linha 2, 2 crianças", async () => {
    const aba = (await lerPlanilha(xlsx(folha(false)), "a.xlsx")).abas[0];
    const rec = reconhecer(aba.linhas);
    expect(aba.numeros[rec.mapa.cabecalho]).toBe(2);
    expect(extrair(aba.linhas, rec.mapa, aba.numeros).map((k) => k.linha)).toEqual([3, 4]);
  });
  it("com a mescla horizontal no título: o cabeçalho continua sendo a linha 2", async () => {
    const aba = (await lerPlanilha(xlsx(folha(true)), "a.xlsx")).abas[0];
    const rec = reconhecer(aba.linhas);
    const cs = extrair(aba.linhas, rec.mapa, aba.numeros);
    expect(aba.numeros[rec.mapa.cabecalho]).toBe(2);
    expect(cs.map((k) => [k.linha, k.endereco])).toEqual([[3, "Estrada Um, 12, Sapatu"], [4, "Estrada Dois, s/n, Nhunguara"]]);
    expect(rec.nomes.length).toBeGreaterThan(0); // a coluna "Nome" continua oferecida para reconhecer a criança
  });
});

describe("P2: linha de turma ou de total não é criança", () => {
  it("TURMA e Total ficam de fora; a criança só com nome continua", async () => {
    const t = "Nome;Endereço;Bairro\nTURMA 3º ANO A;;\nFictícia A;Estrada Um;Sapatu\nFictícia B;Estrada Dois;Sapatu\nTURMA 4º ANO B;;\nFictícia C;Estrada Três;Sapatu\nTotal: 3 alunos;;\n";
    const aba = (await lerPlanilha(csv(t), "a.csv")).abas[0];
    const cs = extrair(aba.linhas, reconhecer(aba.linhas).mapa, aba.numeros);
    expect(cs.map((k) => k.linha)).toEqual([3, 4, 6]);
    const sem = extrair([["Nome", "Endereço"], ["Fictícia D", ""]], reconhecer([["Nome", "Endereço"], ["Fictícia D", ""]]).mapa);
    expect(sem).toHaveLength(1);
  });
});

describe("P3: separador com título que tem vírgula", () => {
  it("título com vírgula + ponto e vírgula + vírgula decimal em toda linha: escolhe o ponto e vírgula", async () => {
    const linhas = Array.from({ length: 25 }, (_, i) => `M${i + 1};Estrada ${i + 1};-24,5${i % 10};-48,1${i % 10}`).join("\n");
    const t = "Prefeitura de Eldorado, Secretaria de Educação\nMatrícula;Endereço;Latitude;Longitude\n" + linhas + "\n";
    expect(acharSeparador(t)).toBe(";");
    const aba = (await lerPlanilha(csv(t), "a.csv")).abas[0];
    const rec = reconhecer(aba.linhas);
    const cs = extrair(aba.linhas, rec.mapa, aba.numeros);
    expect(cs.filter((k) => k.endereco && k.coord)).toHaveLength(25);
  });
  it("o mesmo arquivo com título sem vírgula funciona (o caso que o commit corrigiu)", () => {
    const linhas = Array.from({ length: 25 }, (_, i) => `M${i + 1};Estrada ${i + 1};-24,5${i % 10};-48,1${i % 10}`).join("\n");
    expect(acharSeparador("Prefeitura de Eldorado\nMatrícula;Endereço;Latitude;Longitude\n" + linhas + "\n")).toBe(";");
  });
  it("endereço com vírgula em toda linha, sem coordenada, também", () => {
    const linhas = Array.from({ length: 25 }, (_, i) => `M${i + 1};Estrada ${i + 1}, s/n;Sapatu`).join("\n");
    expect(acharSeparador("Relação de alunos, 2026\nMatrícula;Endereço;Bairro\n" + linhas + "\n")).toBe(";");
  });
});

describe("P4: aspas que abrem e não fecham", () => {
  it("mesmo com OUTRA aspa mais abaixo no arquivo: erro, em vez de as crianças do meio sumirem dentro de um campo", async () => {
    const t = 'Matrícula;Endereço;Bairro\n1;"Estrada Um;Sapatu\n2;Estrada Dois;Sapatu\n3;Estrada Três;Sapatu\n4;"Estrada Quatro; fundos";Sapatu\n5;Estrada Cinco;Sapatu\n';
    expect(() => lerCsvTexto(t, ";")).toThrow(/linha 2/);
    // endereço com quebra de linha de verdade, entre aspas, continua valendo
    const ok = lerCsvTexto('Matrícula;Endereço;Bairro\n1;"Estrada Um\nperto da ponte";Sapatu\n2;Estrada Dois;Sapatu\n', ";");
    expect(ok.linhas.map((l) => l[0])).toEqual(["Matrícula", "1", "2"]);
  });
});

describe("P5: célula mesclada na horizontal, numa linha de dados", () => {
  it("rua e bairro mesclados (C2:D2): o texto entra uma vez só", async () => {
    const sheet = "<worksheet><sheetData>" +
      `<row r="1">${c("A1", "Matrícula")}${c("B1", "Nome")}${c("C1", "Rua")}${c("D1", "Bairro")}</row>` +
      `<row r="2">${c("A2", "M1")}${c("B2", "Fictícia A")}${c("C2", "Córrego do Palmital")}</row>` +
      '</sheetData><mergeCells count="1"><mergeCell ref="C2:D2"/></mergeCells></worksheet>';
    const aba = (await lerPlanilha(xlsx(sheet), "a.xlsx")).abas[0];
    const cs = extrair(aba.linhas, reconhecer(aba.linhas).mapa, aba.numeros);
    expect(cs[0].endereco).toBe("Córrego do Palmital");
  });
});

describe("P6: coluna 'Escola' mesclada além da última criança", () => {
  it("a sobra da mescla abaixo do último aluno não vira criança; a escola vale para os dois alunos", async () => {
    const sheet = "<worksheet><sheetData>" +
      `<row r="1">${c("A1", "Escola")}${c("B1", "Matrícula")}${c("C1", "Endereço")}</row>` +
      `<row r="2">${c("A2", "ESCOLA DO SITIO")}${c("B2", "M1")}${c("C2", "Estrada Um")}</row>` +
      `<row r="3"><c r="A3" s="3"/>${c("B3", "M2")}${c("C3", "Estrada Dois")}</row>` +
      '<row r="4"><c r="A4" s="3"/></row><row r="5"><c r="A5" s="3"/></row>' +   // sobra da mescla: só a borda, sem aluno
      '</sheetData><mergeCells count="1"><mergeCell ref="A2:A5"/></mergeCells></worksheet>';
    const aba = (await lerPlanilha(xlsx(sheet), "a.xlsx")).abas[0];
    const cs = extrair(aba.linhas, reconhecer(aba.linhas).mapa, aba.numeros);
    expect(cs.map((k) => [k.linha, k.escola])).toEqual([[2, "ESCOLA DO SITIO"], [3, "ESCOLA DO SITIO"]]);
  });
});
