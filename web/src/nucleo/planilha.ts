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
}

export interface Planilha {
  formato: "csv" | "xlsx" | "ods";
  /** Só no CSV: a codificação que funcionou e o separador achado. */
  codificacao?: "utf-8" | "windows-1252";
  separador?: string;
  abas: Aba[];
}

export class ErroPlanilha extends Error {}

// ---------- CSV ----------

/** UTF-8 se os bytes forem UTF-8 válido; senão, a codificação do Excel brasileiro no Windows. */
export function decodificarTexto(bytes: Uint8Array): { texto: string; codificacao: "utf-8" | "windows-1252" } {
  try {
    const texto = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { texto: texto.replace(/^﻿/, ""), codificacao: "utf-8" };
  } catch {
    return { texto: new TextDecoder("windows-1252").decode(bytes), codificacao: "windows-1252" };
  }
}

/** O separador mais frequente FORA de aspas na primeira linha com conteúdo (o cabeçalho). */
export function acharSeparador(texto: string): string {
  const conta: Record<string, number> = { ";": 0, ",": 0, "\t": 0, "|": 0 };
  let aspas = false;
  let viu = false;
  for (const ch of texto) {
    if (ch === '"') aspas = !aspas;
    else if (!aspas && (ch === "\n" || ch === "\r")) {
      if (viu) break;
    } else if (!aspas && ch in conta) conta[ch] += 1;
    if (ch.trim()) viu = true;
  }
  const [melhor, n] = Object.entries(conta).reduce((a, b) => (b[1] > a[1] ? b : a));
  return n > 0 ? melhor : ",";
}

/** CSV como na RFC 4180: aspas protegem separador e quebra de linha; "" dentro de aspas é uma aspa. */
export function lerCsvTexto(texto: string, sep: string): string[][] {
  const linhas: string[][] = [];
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
        } else aspas = false;
      } else campo += ch;
    } else if (ch === '"' && campo === "") aspas = true;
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
  if (campo !== "" || linha.length) {
    linha.push(campo);
    linhas.push(linha);
  }
  return limpar(linhas);
}

/** Tira linhas vazias e espaços nas pontas; iguala o comprimento das linhas (a do cabeçalho manda, se for maior). */
function limpar(linhas: string[][]): string[][] {
  const cheias = linhas.map((l) => l.map((c) => c.trim())).filter((l) => l.some((c) => c !== ""));
  let largura = 0;
  for (const l of cheias) {
    let k = l.length;
    while (k > 0 && l[k - 1] === "") k--;
    largura = Math.max(largura, k);
  }
  return cheias.map((l) => Array.from({ length: largura }, (_, i) => l[i] ?? ""));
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
    for (const r of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const linha: string[] = [];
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
    abas.push({ nome, linhas: limpar(linhas) });
  }
  return abas;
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
    for (const r of t[2].matchAll(/<table:table-row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const linha: string[] = [];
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
        // célula repetida (o LibreOffice grava "1.000 células vazias" assim): só repete de verdade se tiver conteúdo
        const rep = Math.min(Number(atributo(abre, "table:number-columns-repeated") ?? 1), valor ? 1000 : 1);
        for (let k = 0; k < rep; k++) linha.push(valor);
      }
      const repLinha = Number(atributo(`<x${r[1] ?? ""}>`, "table:number-rows-repeated") ?? 1);
      const cheia = linha.some((x) => x !== "");
      for (let k = 0; k < (cheia ? Math.min(repLinha, 1000) : 1); k++) linhas.push(linha);
    }
    abas.push({ nome, linhas: limpar(linhas) });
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
  return { formato: "csv", codificacao, separador, abas: [{ nome: nomeArquivo || "planilha", linhas: lerCsvTexto(texto, separador) }] };
}
