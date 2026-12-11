/**
 * Ler a planilha da Secretaria no navegador, sem biblioteca e sem servidor: CSV (qualquer separador, UTF-8 ou a
 * codificação antiga do Windows), XLSX (Excel) e ODS (LibreOffice, comum em prefeitura). O arquivo nunca sai do
 * computador: estes bytes chegam do <input type="file"> e viram uma tabela de textos.
 *
 * XLSX e ODS são pastas ZIP com XML dentro. O ZIP é lido aqui (diretório central + DecompressionStream "deflate-raw",
 * que todo navegador atual tem) e o XML por expressões regulares: o formato que os programas de escritório gravam é
 * regular o bastante, e o DOMParser não existe no Node, onde rodam os testes. XLS antigo (binário) não é lido: a tela
 * pede para salvar como XLSX ou CSV.
 */

export interface Aba {
  nome: string;
  linhas: string[][];
  /** O número de cada linha na planilha original, como o Excel mostra (as linhas vazias saem, o número fica). */
  numeros: number[];
}

export interface Planilha {
  formato: "csv" | "xlsx" | "ods";
  /** Só no CSV: a codificação que funcionou e o separador achado. */
  codificacao?: "utf-8" | "utf-16" | "windows-1252";
  separador?: string;
  abas: Aba[];
}

export class ErroPlanilha extends Error {}

// ---------- CSV ----------

/** UTF-8 se os bytes forem UTF-8 válido; senão, a codificação do Excel brasileiro no Windows. */
export function decodificarTexto(bytes: Uint8Array): { texto: string; codificacao: "utf-8" | "utf-16" | "windows-1252" } {
  // "Texto Unicode" do Excel: UTF-16 com a marca no começo (FF FE, ou FE FF)
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    return { texto: new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes).replace(/^\ufeff/, ""), codificacao: "utf-16" };
  }
  try {
    const texto = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { texto: texto.replace(/^﻿/, ""), codificacao: "utf-8" };
  } catch {
    return { texto: new TextDecoder("windows-1252").decode(bytes), codificacao: "windows-1252" };
  }
}

/** O separador FORA de aspas que aparece com a mesma contagem no maior número das 20 primeiras linhas com conteúdo
 * (relatório de sistema costuma ter um título antes do cabeçalho, às vezes com vírgula). */
export function acharSeparador(texto: string): string {
  const seps = [";", ",", "\t", "|"];
  const linhas: Record<string, number>[] = [];
  let atual: Record<string, number> = {};
  let aspas = false;
  let viu = false;
  for (const ch of texto) {
    if (ch === '"') aspas = !aspas;
    else if (!aspas && (ch === "\n" || ch === "\r")) {
      if (viu) {
        linhas.push(atual);
        if (linhas.length >= 20) break;
      }
      atual = {};
      viu = false;
      continue;
    } else if (!aspas && seps.includes(ch)) atual[ch] = (atual[ch] ?? 0) + 1;
    if (ch.trim()) viu = true;
  }
  if (viu && linhas.length < 20) linhas.push(atual);
  // o separador de verdade aparece o MESMO número de vezes em quase toda linha; a vírgula de um título ou de um
  // número decimal varia. Nota de cada um: quantas linhas têm a contagem mais comum dele (diferente de zero)
  const nota = (c: string): [number, number] => {
    const freq = new Map<number, number>();
    for (const l of linhas) if (l[c]) freq.set(l[c], (freq.get(l[c]) ?? 0) + 1);
    let [linhasModa, moda] = [0, 0];
    for (const [k, v] of freq) if (v > linhasModa || (v === linhasModa && k > moda)) [linhasModa, moda] = [v, k];
    return [linhasModa, moda];
  };
  const melhor = seps.reduce((a, b) => {
    const [na, ma] = nota(a);
    const [nb, mb] = nota(b);
    return nb > na || (nb === na && mb > ma) ? b : a;
  });
  return nota(melhor)[0] > 0 ? melhor : ",";
}

/** CSV como na RFC 4180: aspas protegem separador e quebra de linha; "" dentro de aspas é uma aspa. */
export function lerCsvTexto(texto: string, sep: string): { linhas: string[][]; numeros: number[] } {
  const linhas: string[][] = [];
  let abriu = 0; // a linha em que a última aspa abriu (para dizer onde está o problema)
  let linha: string[] = [];
  let campo = "";
  let aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i];
    if (aspas) {
      if (ch === '"') {
        if (texto[i + 1] === '"') {
          campo += '"';
          i++;
        } else {
          aspas = false;
          // um campo entre aspas que atravessa linhas inteiras de dados: a aspa de abertura não fechou onde devia e
          // esta fechou a de outra linha, lá embaixo. Endereço com quebra de linha não traz uma linha cheia de separadores
          const cols = linhas[0]?.length ?? 0;
          if (cols >= 3 && campo.includes("\n") &&
            campo.split(/\r?\n/).slice(1).some((t) => t.split(sep).length - 1 >= cols - 2)) {
            throw new ErroPlanilha(`na linha ${abriu}, um campo abre aspas e parece não fechar (as linhas seguintes ` +
              "entraram nele). Corrija a linha ou salve de novo como .xlsx");
          }
        }
      } else campo += ch;
    } else if (ch === '"' && campo === "") {
      aspas = true;
      abriu = linhas.length + 1;
    }
    else if (ch === sep) {
      linha.push(campo);
      campo = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && texto[i + 1] === "\n") i++;
      linha.push(campo);
      linhas.push(linha);
      linha = [];
      campo = "";
    } else campo += ch;
  }
  // uma aspa que abre e nunca fecha engoliria o resto do arquivo dentro de um campo: melhor dizer
  if (aspas) throw new ErroPlanilha(`na linha ${abriu}, um campo abre aspas e não fecha. Corrija a linha ou salve de novo como .xlsx`);
  if (campo !== "" || linha.length) {
    linha.push(campo);
    linhas.push(linha);
  }
  return limpar(linhas, linhas.map((_, i) => i + 1));
}

/** Tira linhas vazias e espaços nas pontas; iguala o comprimento das linhas (a do cabeçalho manda, se for maior).
 * O número original de cada linha que fica vai junto: é por ele que a Secretaria acha a criança na planilha. */
function limpar(linhas: string[][], numeros: number[]): { linhas: string[][]; numeros: number[] } {
  const cheias: string[][] = [];
  const nums: number[] = [];
  linhas.forEach((l, i) => {
    const t = l.map((c) => (c ?? "").trim());
    if (t.some((c) => c !== "")) {
      cheias.push(t);
      nums.push(numeros[i]);
    }
  });
  let largura = 0;
  for (const l of cheias) {
    let k = l.length;
    while (k > 0 && l[k - 1] === "") k--;
    largura = Math.max(largura, k);
  }
  return { linhas: cheias.map((l) => Array.from({ length: largura }, (_, i) => l[i] ?? "")), numeros: nums };
}

// ---------- ZIP ----------

interface EntradaZip {
  metodo: number;
  tamanho: number;
  inicio: number;
}

function lerZip(b: Uint8Array): Map<string, EntradaZip> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // o fim do diretório central (assinatura 0x06054b50) fica nos últimos 22 bytes + comentário de até 64 KB
  let fim = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      fim = i;
      break;
    }
  }
  if (fim < 0) throw new ErroPlanilha("o arquivo não é uma planilha XLSX ou ODS válida (ou está cortado)");
  const n = dv.getUint16(fim + 10, true);
  let p = dv.getUint32(fim + 16, true);
  const saida = new Map<string, EntradaZip>();
  const utf8 = new TextDecoder();
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new ErroPlanilha("planilha corrompida (diretório do ZIP)");
    const metodo = dv.getUint16(p + 10, true);
    const tamanho = dv.getUint32(p + 20, true);
    const lnome = dv.getUint16(p + 28, true);
    const lextra = dv.getUint16(p + 30, true);
    const lcom = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const nome = utf8.decode(b.subarray(p + 46, p + 46 + lnome));
    // o cabeçalho local tem nome e extra com comprimentos próprios: o dado começa depois deles
    const inicio = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    saida.set(nome, { metodo, tamanho, inicio });
    p += 46 + lnome + lextra + lcom;
  }
  return saida;
}

async function extrair(b: Uint8Array, zip: Map<string, EntradaZip>, nome: string): Promise<string | null> {
  const e = zip.get(nome);
  if (!e) return null;
  const dado = b.subarray(e.inicio, e.inicio + e.tamanho);
  let bytes: Uint8Array;
  if (e.metodo === 0) bytes = dado;
  else if (e.metodo === 8) {
    const fluxo = new Blob([dado as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    bytes = new Uint8Array(await new Response(fluxo).arrayBuffer());
  } else throw new ErroPlanilha(`planilha com compressão que não sei ler (método ${e.metodo})`);
  return new TextDecoder().decode(bytes);
}

// ---------- XML ----------

export function desescapar(t: string): string {
  return t.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, c: string) => {
    if (c[0] === "#") return String.fromCodePoint(c[1] === "x" ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10));
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[c]!;
  });
}

function atributo(tag: string, nome: string): string | null {
  const m = tag.match(new RegExp(`\\s${nome}="([^"]*)"`));
  return m ? desescapar(m[1]) : null;
}

/** "B12" -> 1 (coluna B, contando do zero). */
function coluna(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

/** Texto de um <si> ou <is>: junta todos os <t>, ignorando a leitura fonética (<rPh>) do Excel japonês. */
function textoRico(xml: string): string {
  return [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)]
    .map((m) => desescapar(m[1] ?? "")).join("");
}

// ---------- XLSX ----------

async function lerXlsx(b: Uint8Array): Promise<Aba[]> {
  const zip = lerZip(b);
  const livro = await extrair(b, zip, "xl/workbook.xml");
  if (!livro) throw new ErroPlanilha("o arquivo não parece uma planilha do Excel (falta xl/workbook.xml)");
  const rels = (await extrair(b, zip, "xl/_rels/workbook.xml.rels")) ?? "";
  const alvo = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = atributo(m[0], "Id");
    const t = atributo(m[0], "Target");
    if (id && t) alvo.set(id, t.startsWith("/") ? t.slice(1) : `xl/${t}`);
  }
  const compartilhados = [...((await extrair(b, zip, "xl/sharedStrings.xml")) ?? "")
    .matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => textoRico(m[1] ?? ""));
  const abas: Aba[] = [];
  for (const m of livro.matchAll(/<sheet\b[^>]*>/g)) {
    const nome = atributo(m[0], "name") ?? `Aba ${abas.length + 1}`;
    const id = atributo(m[0], "r:id");
    const caminho = id ? alvo.get(id) : undefined;
    const xml = caminho ? await extrair(b, zip, caminho) : null;
    if (xml === null) continue;
    const linhas: string[][] = [];
    const numeros: number[] = [];
    for (const r of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const linha: string[] = [];
      const rn = Number(atributo(r[0].slice(0, r[0].indexOf(">") + 1), "r"));
      numeros.push(Number.isInteger(rn) && rn > 0 ? rn : (numeros.at(-1) ?? 0) + 1);
      let proxima = 0;
      for (const c of (r[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = atributo(c[0], "r");
        const k = ref ? coluna(ref) : proxima;
        proxima = k + 1;
        const tipo = atributo(c[0], "t");
        const corpo = c[2] ?? "";
        const v = corpo.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let valor = "";
        if (tipo === "s") valor = v !== undefined ? compartilhados[Number(v)] ?? "" : "";
        else if (tipo === "inlineStr") valor = textoRico(corpo.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? "");
        else if (tipo === "b") valor = v === "1" ? "VERDADEIRO" : "FALSO";
        else valor = v !== undefined ? desescapar(v) : "";
        linha[k] = valor;
      }
      linhas.push(Array.from(linha, (x) => x ?? ""));
    }
    mesclar(xml, linhas, numeros);
    abas.push({ nome, ...limpar(linhas, numeros) });
  }
  return abas;
}

/** Célula mesclada na vertical: o Excel guarda o valor só na primeira e mostra o mesmo em todas ("B2:B3", o endereço
 * de dois irmãos). Aqui ele vai para as outras linhas com aluno, como a pessoa vê na tela. */
function mesclar(xml: string, linhas: string[][], numeros: number[]): void {
  const posicao = new Map(numeros.map((n, i) => [n, i]));
  for (const m of xml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    const [c0, r0, c1, r1] = [coluna(m[1]), Number(m[2]), coluna(m[3]), Number(m[4])];
    // só a mescla VERTICAL de uma coluna (a escola ou o endereço de irmãos, um embaixo do outro). A horizontal é título
    // de grupo de colunas ("Endereço" sobre Rua, Nº e Bairro) ou rua e bairro juntos: copiar repetiria o texto
    if (c0 !== c1 || r1 <= r0 || r1 - r0 > 5000) continue;
    const i0 = posicao.get(r0);
    const v = i0 === undefined ? "" : linhas[i0][c0] ?? "";
    if (!v) continue;
    for (let r = r0 + 1; r <= r1; r++) {
      const i = posicao.get(r);
      // só nas linhas que têm mais alguma coisa: a sobra da mescla abaixo do último aluno não vira criança
      if (i === undefined || linhas[i][c0] || !linhas[i].some((x, c) => c !== c0 && (x ?? "").trim())) continue;
      linhas[i][c0] = v;
    }
  }
}

// ---------- ODS ----------

async function lerOds(b: Uint8Array): Promise<Aba[]> {
  const zip = lerZip(b);
  const xml = await extrair(b, zip, "content.xml");
  if (!xml) throw new ErroPlanilha("o arquivo não parece uma planilha do LibreOffice (falta content.xml)");
  const abas: Aba[] = [];
  for (const t of xml.matchAll(/<table:table(\s[^>]*)?>([\s\S]*?)<\/table:table>/g)) {
    const nome = atributo(t[0].slice(0, t[0].indexOf(">") + 1), "table:name") ?? `Aba ${abas.length + 1}`;
    const linhas: string[][] = [];
    const numeros: number[] = [];
    let proxima = 1;
    for (const r of t[2].matchAll(/<table:table-row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const linha: string[] = [];
      let vazias = 0; // células vazias pendentes: só entram se vier conteúdo depois (a cauda de 16 mil fica de fora)
      for (const c of (r[2] ?? "").matchAll(/<table:(?:covered-)?table-cell(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g)) {
        const abre = `<x${c[1] ?? ""}>`;
        // o valor numérico guardado (office:value) é exato; o texto (<text:p>) é como aparece formatado na tela
        const tipo = atributo(abre, "office:value-type");
        let valor = tipo === "float" || tipo === "percentage" || tipo === "currency" ? atributo(abre, "office:value") ?? "" : "";
        if (!valor) {
          valor = [...(c[2] ?? "").matchAll(/<text:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/text:p>)/g)]
            .map((p) => desescapar((p[1] ?? "").replace(/<text:s\b[^>]*?(?:text:c="(\d+)")?[^>]*\/>/g, (_, n) => " ".repeat(Number(n ?? 1)))
              .replace(/<text:tab\b[^>]*\/>/g, "\t").replace(/<text:line-break\b[^>]*\/>/g, "\n").replace(/<[^>]+>/g, "")))
            .join("\n");
        }
        // célula repetida: o LibreOffice grava "duas células vazias" (CPF e telefone em branco) e "16 mil vazias
        // até o fim da linha" do mesmo jeito. As vazias contam como colunas, senão o endereço muda de coluna
        const rep = Math.max(1, Number(atributo(abre, "table:number-columns-repeated") ?? 1) || 1);
        if (!valor) {
          vazias += rep;
          continue;
        }
        for (let k = 0; k < Math.min(vazias, 1024); k++) linha.push("");
        vazias = 0;
        for (let k = 0; k < Math.min(rep, 1024); k++) linha.push(valor);
      }
      const repLinha = Math.max(1, Number(atributo(`<x${r[1] ?? ""}>`, "table:number-rows-repeated") ?? 1) || 1);
      const cheia = linha.some((x) => x !== "");
      // linha cheia repetida (alunos iguais em sequência) é rara; as vazias repetidas só avançam a contagem
      for (let k = 0; k < (cheia ? Math.min(repLinha, 100_000) : 1); k++) {
        linhas.push(linha);
        numeros.push(proxima + k);
      }
      proxima += repLinha;
    }
    abas.push({ nome, ...limpar(linhas, numeros) });
  }
  return abas;
}

// ---------- entrada ----------

/** Lê o arquivo pelos BYTES (o nome só desempata): XLSX e ODS começam com "PK" (ZIP); XLS antigo, com D0 CF 11 E0. */
export async function lerPlanilha(bytes: Uint8Array, nomeArquivo = ""): Promise<Planilha> {
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new ErroPlanilha("este é o formato antigo do Excel (.xls). Abra no Excel ou no LibreOffice e salve como .xlsx ou .csv");
  }
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const zip = lerZip(bytes);
    if (zip.has("xl/workbook.xml")) return { formato: "xlsx", abas: await lerXlsx(bytes) };
    if (zip.has("content.xml")) return { formato: "ods", abas: await lerOds(bytes) };
    throw new ErroPlanilha("o arquivo é compactado, mas não é planilha (XLSX ou ODS)");
  }
  if (/\.(pdf|docx?|odt)$/i.test(nomeArquivo)) throw new ErroPlanilha("o arquivo é um documento, não uma planilha");
  const { texto, codificacao } = decodificarTexto(bytes);
  if (/[\u0000-\u0008\u000e-\u001f]/.test(texto.slice(0, 2000))) {
    throw new ErroPlanilha("o arquivo não é texto nem planilha que eu saiba ler. Salve como .xlsx ou .csv");
  }
  const separador = acharSeparador(texto);
  return { formato: "csv", codificacao, separador, abas: [{ nome: nomeArquivo || "planilha", ...lerCsvTexto(texto, separador) }] };
}
