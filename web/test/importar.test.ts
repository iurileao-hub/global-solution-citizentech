/**
 * Leitura das planilhas da Secretaria (web/test/planilhas/, de scripts/gerar_planilhas_teste.py: crianças
 * FICTÍCIAS, arquivos gravados pelo LibreOffice e pelo openpyxl) e o importador que fica só com o necessário.
 */
// @vitest-environment node
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { lerPlanilha, lerCsvTexto, acharSeparador, ErroPlanilha } from "../src/nucleo/planilha";
import {
  coordenada, coordenadaJunta, daEscola, escolasDaPlanilha, extrair, ignoradas, numero, parecenca, reconhecer,
} from "../src/nucleo/importar";

const PASTA = new URL("./planilhas/", import.meta.url);
const abrir = (nome: string) => lerPlanilha(new Uint8Array(readFileSync(new URL(nome, PASTA))), nome);

describe("leitura da planilha", () => {
  it("CSV do i-Educar: vírgula, UTF-8, aspas com vírgula, aspas e quebra de linha dentro", async () => {
    const p = await abrir("ieducar.csv");
    expect([p.formato, p.codificacao, p.separador]).toEqual(["csv", "utf-8", ","]);
    const l = p.abas[0].linhas;
    expect(l).toHaveLength(5);
    expect(l[2][8]).toBe('perto da igreja, "casa azul"');
    expect(l[4][8]).toBe("linha 1\nlinha 2");
    expect(l[0][0]).toBe("Código do aluno");
  });

  it("CSV do Excel brasileiro: ponto e vírgula, Windows-1252, linha vazia no fim some", async () => {
    const p = await abrir("excel_br.csv");
    expect([p.codificacao, p.separador]).toEqual(["windows-1252", ";"]);
    expect(p.abas[0].linhas).toHaveLength(4);
    expect(p.abas[0].linhas[1][2]).toBe("Córrego do Palmital, s/n, zona rural");
  });

  it("XLSX do LibreOffice e do openpyxl, ODS do LibreOffice: mesmas células do CSV de origem", async () => {
    const csv = (await abrir("ieducar.csv")).abas[0].linhas;
    const xlsx = (await abrir("ieducar.xlsx")).abas[0].linhas;
    // a data de nascimento vira número de série no XLSX (o importador nem lê essa coluna); o resto é igual
    expect(xlsx.map((l) => l.filter((_, i) => i !== 3))).toEqual(csv.map((l) => l.filter((_, i) => i !== 3)));
    const ods = (await abrir("excel_br.ods")).abas[0].linhas;
    expect(ods[1].slice(0, 4)).toEqual((await abrir("excel_br.csv")).abas[0].linhas[1].slice(0, 4));
    expect(ods[1].slice(4)).toEqual(["-20.3512", "-41.5123"]); // o LibreOffice guardou como número
    const coord = (await abrir("coordenadas.xlsx")).abas[0];
    expect(coord.nome).toBe("Crianças");
    expect(coord.linhas[1]).toEqual(["2001", "Fictício A", "-20.35123", "-41.51234", "Córrego do Palmital"]);
    expect(coord.linhas[3]).toEqual(["2003", "Fictício C", "", "", "Córrego do Palmital"]);
  });

  it("XLSX feito à mão: abas na ordem do livro, texto inline e rico, células puladas, entidades", async () => {
    const p = await abrir("feita_a_mao.xlsx");
    expect(p.abas.map((a) => a.nome)).toEqual(["Leia-me", "Alunos & casas"]);
    expect(p.abas[1].linhas).toEqual([
      ["Endereço", "", "Localidade", "Latitude"],
      ['Fazenda "Velha" & Cia é', "VERDADEIRO", "", "-20.35"],
      ["", "", "Povoado <Norte>", ""],
    ]);
  });

  it("recusa com mensagem o XLS antigo, documento e binário", async () => {
    await expect(lerPlanilha(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).rejects.toThrow(/\.xls/);
    await expect(lerPlanilha(new TextEncoder().encode("oi"), "lista.pdf")).rejects.toThrow(ErroPlanilha);
    await expect(lerPlanilha(new Uint8Array([1, 2, 3, 0, 5, 6]), "x.bin")).rejects.toThrow(/não é texto/);
    // ZIP que não é planilha
    const zip = new Uint8Array([0x50, 0x4b, 5, 6, ...new Array(18).fill(0)]);
    await expect(lerPlanilha(zip)).rejects.toThrow(/não é planilha/);
  });

  it("separador e aspas", () => {
    expect(acharSeparador('"a;b",c,d\n"1;2",3,4')).toBe(","); // o ; dentro de aspas não conta
    expect(acharSeparador("a\tb\tc")).toBe("\t");
    expect(lerCsvTexto('a;"b;""c"""\r\n1;2\r\n', ";").linhas).toEqual([["a", 'b;"c"'], ["1", "2"]]);
    expect(lerCsvTexto("a,b\n1", ",").linhas).toEqual([["a", "b"], ["1", ""]]);
  });

  it("deflate do navegador lê o que o zlib comprime (o mesmo formato do ZIP)", async () => {
    const dado = new TextEncoder().encode("Córrego ".repeat(50));
    const fluxo = new Blob([deflateRawSync(dado)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    expect(new Uint8Array(await new Response(fluxo).arrayBuffer())).toEqual(dado);
  });
});

describe("importador", () => {
  it("i-Educar: reconhece o perfil, fica com endereço, cidade, UF, coordenada, escola, INEP e código", async () => {
    const linhas = (await abrir("ieducar.csv")).abas[0].linhas;
    const r = reconhecer(linhas);
    expect(r.perfil).toBe("i-Educar");
    const cab = linhas[0];
    const nomes = (ks: number[]) => ks.map((k) => cab[k]);
    expect(nomes(r.mapa.endereco)).toEqual(["Logradouro", "Número", "Complemento", "Bairro"]);
    expect(nomes([r.mapa.cidade!, r.mapa.uf!, r.mapa.lat!, r.mapa.lon!, r.mapa.escola!, r.mapa.inep!, r.mapa.id!]))
      .toEqual(["Cidade", "Sigla do Estado", "Latitude", "Longitude", "Escola", "Código INEP da escola", "Código do aluno"]);
    expect(nomes(r.nomes)).toEqual(["Nome"]);
    expect(ignoradas(cab, r.mapa)).toEqual(["Nome", "CPF", "Data de nascimento", "CEP", "Estado", "País",
      "Localização Diferenciada de Residência", "Transporte escolar público"]);
    const cs = extrair(linhas, r.mapa);
    expect(cs.map((c) => c.linha)).toEqual([2, 3, 4, 5]);
    expect(cs[0]).toEqual({ linha: 2, id: "1001", endereco: "CÓRREGO DO PALMITAL, S/N, ZONA RURAL", cidade: "Muniz Freire",
      uf: "ES", coord: null, notaCoord: null, escola: "EMEF CÓRREGO DO PALMITAL", inep: 32036731 });
    expect(cs[1].endereco).toBe('Estrada Vicinal, km 4, perto da igreja, "casa azul", Povoado São José');
    expect(cs[2].coord).toEqual([-20.4641, -41.4122]);
    expect(cs[3].endereco).toBe("Sítio Boa Esperança, linha 1 linha 2, Córrego Alegre");
    // nada de nome nem CPF em lugar nenhum do que foi extraído
    expect(JSON.stringify(cs)).not.toMatch(/FICT|000\.000/);
  });

  it("Excel brasileiro: 'Nº' na primeira coluna é a ordem, não o número da casa; vírgula decimal", async () => {
    const linhas = (await abrir("excel_br.csv")).abas[0].linhas;
    const r = reconhecer(linhas);
    expect(r.perfil).toBe("planilha");
    expect(r.mapa.endereco).toEqual([2]);
    expect(r.mapa.id).toBeNull();
    expect(r.nomes).toEqual([1]);
    const cs = extrair(linhas, r.mapa);
    expect(cs[0].coord).toEqual([-20.3512, -41.5123]);
    expect(cs.map((c) => c.escola)).toEqual(["Córrego do Palmital", "Córrego do Palmital", "Córrego do Palmital"]);
  });

  it("acha o cabeçalho abaixo de um título", () => {
    const linhas = [["Secretaria Municipal de Educação"], ["Lista 2026"], ["Matrícula", "Endereço", "Bairro", "Escola"],
      ["7", "Rua A", "Centro", "EMEF X"]];
    const r = reconhecer(linhas);
    expect(r.mapa.cabecalho).toBe(2);
    expect(extrair(linhas, r.mapa)).toEqual([{ linha: 4, id: "7", endereco: "Rua A, Centro", cidade: null, uf: null,
      coord: null, notaCoord: null, escola: "EMEF X", inep: null }]);
  });

  it("coordenadas: vírgula, trocada, sem decimal, sem sinal, junta numa coluna", () => {
    expect(numero(" -20,35 ")).toBe(-20.35);
    expect(numero("1.234,5")).toBeNull();
    expect(numero("abc")).toBeNull();
    expect(coordenada("-41.5", "-20.3")).toEqual({ coord: [-20.3, -41.5], nota: "latitude e longitude estavam trocadas na planilha" });
    expect(coordenada("-204641", "-414122").coord).toBeNull();
    expect(coordenada("-204641", "-414122").nota).toMatch(/vírgula decimal/);
    expect(coordenada("20.3", "41.5").nota).toMatch(/sinal de menos/);
    expect(coordenada("0", "0")).toEqual({ coord: null, nota: null });
    expect(coordenada("", "")).toEqual({ coord: null, nota: null });
    expect(coordenada("-20.3", "").nota).toMatch(/incompleta/);
    expect(coordenadaJunta("(-20.35,-41.51)").coord).toEqual([-20.35, -41.51]);
    expect(coordenadaJunta("-20,35; -41,51").coord).toEqual([-20.35, -41.51]);
    expect(coordenadaJunta("-20,35,-41,51").coord).toEqual([-20.35, -41.51]);
    expect(coordenadaJunta("perto do rio").nota).toMatch(/dois números/);
  });

  it("escola da criança: INEP manda; o nome casa sem as palavras de todo nome de escola", () => {
    expect(parecenca("EMEF Córrego do Palmital", "ESCOLA MUNICIPAL DE ENSINO FUNDAMENTAL CORREGO DO PALMITAL")).toBe(1);
    expect(parecenca("EMEF SEDE", "EMEF CORREGO DO PALMITAL")).toBe(0);
    const k = (escola: string | null, inep: number | null) => ({ linha: 0, id: null, endereco: "x", cidade: null, uf: null,
      coord: null, notaCoord: null, escola, inep });
    const cs = [k("EMEF A", 32036731), k("EMEF A", 32036731), k("EMEF B", 32036740), k("Córrego do Palmital", null), k(null, null)];
    const es = escolasDaPlanilha(cs, { c: 32036731, n: "EMEF CORREGO DO PALMITAL" });
    expect(es).toEqual([
      { valor: "32036731", n: 2, sugerida: true },
      { valor: "32036740", n: 1, sugerida: false },
      { valor: "Córrego do Palmital", n: 1, sugerida: true },
    ]);
    expect(daEscola(cs, new Set(["32036731", "Córrego do Palmital"]))).toHaveLength(4);
  });
});
