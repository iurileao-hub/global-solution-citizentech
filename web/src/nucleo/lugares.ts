/**
 * Localizar a casa pelo endereço em texto, no navegador: o espelho de `achar` em src/escola_em_pauta/lugares.py,
 * sobre o mesmo índice publicado (malha/lugares/<código IBGE>.json.gz, nomes de lugar dos domicílios do CNEFE 2022).
 * O contrato (data/contrato_lugares, scripts/exportar_contrato_lugares.py) prende os dois: mesmos pontos, mesmo nível.
 *
 * Detalhes de paridade com o Python: maiúsculas ANTES de tirar o acento (como str.upper() e depois NFKD); na
 * repetição, "o primeiro que aparece" ganha (max/min do Python devolvem o primeiro empatado); a distância entre
 * núcleos é raiz da soma dos quadrados (o hypot de cada linguagem pode diferir no último bit).
 */

export type Nucleo = readonly [number, number, number]; // lat, lon, casas

export interface DocLugares {
  v: number;
  m: string;
  uf: string;
  nomes: string[];
  nuc: [number, number, number][][];
  lugar: number[];
  pares: [number, number, number, number, number][];
}

const ESCALA = 10_000;
const JUNTOS_KM = 3.0;
const PARECIDO = 0.6;

const ABREV: Record<string, string> = {
  POV: "POVOADO", POVO: "POVOADO", PV: "POVOADO", CORR: "CORREGO", COR: "CORREGO", CRG: "CORREGO",
  FAZ: "FAZENDA", FAZD: "FAZENDA", FZ: "FAZENDA", SIT: "SITIO", STA: "SANTA", STO: "SANTO",
  S: "SAO", N: "NOSSA", SRA: "SENHORA", ROD: "RODOVIA", EST: "ESTRADA", ESTR: "ESTRADA",
  AV: "AVENIDA", R: "RUA", TV: "TRAVESSA", COM: "COMUNIDADE", COMUN: "COMUNIDADE",
  ASSENT: "ASSENTAMENTO", ASS: "ASSENTAMENTO", LOC: "LOCALIDADE", VL: "VILA",
  LOT: "LOTEAMENTO", LT: "LOTE", GL: "GLEBA", RAM: "RAMAL", VIC: "VICINAL", TRAV: "TRAVESSAO",
};
const LIGACAO = new Set(["DE", "DO", "DA", "DOS", "DAS", "E"]);
const GENERICOS = new Set(["ZONA RURAL", "RURAL", "AREA RURAL", "ZONA URBANA", "SN", "S N", "SEM NUMERO", "CASA", "PREDIO",
  "PREDIO ESCOLAR", "ESCOLA", "CENTRO", "POVOADO", "INTERIOR", "", "NAO INFORMADO", "SEM DENOMINACAO",
  "PROJETADA", "RUA PROJETADA", "RUA SEM DENOMINACAO", "ZONA RURAL MUNICIPIO", "KM", "LOCALIDADE",
  "COMUNIDADE", "DISTRITO", "SEDE"]);
const TIPOS = new Set(["RUA", "AVENIDA", "TRAVESSA", "RODOVIA", "ESTRADA", "CORREGO", "FAZENDA", "SITIO", "POVOADO", "VILA",
  "COMUNIDADE", "ASSENTAMENTO", "RAMAL", "VICINAL", "TRAVESSAO", "LOCALIDADE", "GLEBA", "LOTEAMENTO", "RIO",
  "IGARAPE", "LINHA", "BR", "ALAMEDA", "PRACA", "CHACARA", "AREA", "ILHA", "LAGO", "SERRA", "BAIRRO",
  "DISTRITO", "REGIAO", "ALDEIA", "QUILOMBO", "ACAMPAMENTO", "LUGAR", "LUGAREJO",
  // adjetivos que vêm colados no tipo: "Comunidade Quilombola Nhuguara", "Aldeia Indígena X"
  "QUILOMBOLA", "INDIGENA", "RIBEIRINHA"]);
/** "Sítio no Sapatu", "Casa na Barra": o nome do lugar é o que vem depois da contração (só na consulta). */
const CONTRACAO = new Set(["NO", "NA", "NOS", "NAS"]);

export function norm(s: string): string {
  const t = s.toUpperCase().normalize("NFKD").replace(/[^\x00-\x7f]/g, "").replace(/[^A-Z0-9 ]/g, " ");
  return t.split(/\s+/).filter(Boolean).map((w) => ABREV[w] ?? w).filter((w) => !LIGACAO.has(w)).join(" ");
}

export function semTipo(s: string): string {
  const ws = s.split(" ").filter(Boolean);
  let i = 0;
  while (i < ws.length && TIPOS.has(ws[i])) i++;
  return ws.slice(i).join(" ");
}

export function depoisDaContracao(s: string): string {
  const ws = s.split(" ").filter(Boolean);
  for (let i = 0; i < ws.length - 1; i++) if (CONTRACAO.has(ws[i])) return ws.slice(i + 1).join(" ");
  return "";
}

/** Diferem em no máximo uma letra: trocada, faltando, sobrando, ou duas vizinhas invertidas. */
export function umaLetra(a: string, b: string): boolean {
  const [la, lb] = [a.length, b.length];
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < Math.min(la, lb) && a[i] === b[i]) i++;
  if (la === lb) {
    return a.slice(i + 1) === b.slice(i + 1) ||
      (i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

function trigramas(s: string): Set<string> {
  const t = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}

export function kmPlano(a: number, b: number, c: number, d: number): number {
  const x = (a - c) * 111.2;
  const y = (b - d) * 111.2 * Math.cos(c * (Math.PI / 180));
  return Math.sqrt(x * x + y * y);
}

export class IndiceLugares {
  readonly pos = new Map<string, number>();
  readonly nuc: Nucleo[][];
  readonly lugar: Set<number>;
  readonly pares = new Map<number, Nucleo>();
  private tri: Set<string>[] | null = null; // só monta se algum endereço precisar de "nome parecido"
  readonly municipio: string;

  constructor(readonly doc: DocLugares) {
    doc.nomes.forEach((k, j) => this.pos.set(k, j));
    this.nuc = doc.nuc.map((v) => v.map(([a, b, n]) => [a / ESCALA, b / ESCALA, n] as const));
    this.lugar = new Set(doc.lugar);
    for (const [a, b, la, lo, n] of doc.pares) this.pares.set(a * doc.nomes.length + b, [la / ESCALA, lo / ESCALA, n]);
    this.municipio = norm(doc.m ?? "");
  }

  trigramas(): Set<string>[] {
    return (this.tri ??= this.doc.nomes.map(trigramas));
  }
}

/** Número solto (da casa, do lote, "KM 12") sai da consulta; o da RODOVIA fica: "ES 379" e "ES 181" são estradas
 * diferentes, e sem o número as duas viravam "RODOVIA ES" (revisão de 10/12). */
const TODO_NUMERO = /\b(SN|S N|KM \d+|N \d+|\d+)\b/g;
/** Nome de rodovia ("ES 181", "BR 364", "RODOVIA 262"): sem o número do endereço, o "nome parecido" não cai nele. */
const RODOVIA = /\b(?:AC|AL|AM|AP|BA|BR|CE|DF|ES|GO|MA|MG|MS|MT|PA|PB|PE|PI|PR|RJ|RN|RO|RR|RS|SC|SE|SP|TO|RODOVIA) \d+\b/;
const NUMERO_SOLTO = /\b(SN|S N|KM \d+|N \d+|(?<!\b(?:AC|AL|AM|AP|BA|BR|CE|DF|ES|GO|MA|MG|MS|MT|PA|PB|PE|PI|PR|RJ|RN|RO|RR|RS|SC|SE|SP|TO) )(?<!\bRODOVIA )\d+)\b/g;

/** Os números de um nome: no "nome parecido", ES 379 não pode virar ES 181 (quando os dois têm número). */
const digitos = (t: string) => (t.match(/\d+/g) ?? []).join(" ");

/** Os trechos do endereço que podem ser nome de lugar, sem número nenhum. Com `rodovia`, só os que mudam quando o
 * número da rodovia fica ("RODOVIA ES 379"): a reserva de achar(), como em lugares.py. */
export function candidatos(endereco: string, municipio = "", rodovia = false): string[] {
  // o número da casa sai ANTES de normalizar: senão "nº 12" vira "N 12" e o N vira "NOSSA" (de "N. Sra.")
  const s = endereco.replace(/[\r\n\u2028\u2029\u0085]/g, " ").replace(/\d{5}-?\d{3}.*$/, "").replace(/\b(?:N[º°]?|NO|NUM|NUMERO)\.?\s*\d+|\bS\s*\/\s*N\b/gi, " "); // e o "S/N"
  const brutos = s.split(/[,.;/()]|\s-\s/).map(norm);
  const m = norm(municipio);
  const sem = candidatosDe(brutos.map((t) => t.replace(TODO_NUMERO, " ").replace(/\s+/g, " ").trim()), m);
  if (!rodovia) return sem;
  const com = candidatosDe(brutos.map((t) => t.replace(NUMERO_SOLTO, " ").replace(/\s+/g, " ").trim()), m);
  return com.filter((t) => !sem.includes(t));
}

function candidatosDe(trechos: string[], m: string): string[] {
  const cand = trechos.filter((t) => t && !GENERICOS.has(t) && t !== m);
  const extra = cand.map(semTipo).filter((t) => t && !GENERICOS.has(t) && t !== m);
  const todos = [...cand, ...extra];
  const depois = todos.map(depoisDaContracao);
  const ok = (t: string) => t && !GENERICOS.has(t) && t !== m;
  return [...new Set([...todos, ...[...depois, ...depois.map(semTipo)].filter(ok)])];
}

export type Nivel = "rua + lugar" | "lugar" | "rua" | "desambiguado" | "ambíguo" | "não achado";

export interface Achado {
  pontos: Nucleo[];
  /** Nível, com " (nome parecido)" quando veio de um nome escrito diferente. */
  nivel: string;
  /** O nome do índice que deu os pontos (só a tela usa: o contrato compara pontos e nível). */
  nome?: string;
}

/** Duas passadas, como em lugares.py: primeiro os nomes sem número; se nada, a rodovia com o número ("ES 379"). A
 * rodovia vem por último porque é comprida: o centro do lugar fica mais perto da casa que um trecho da estrada. */
export function achar(ix: IndiceLugares, endereco: string): Achado {
  const r = acharEm(ix, candidatos(endereco, ix.municipio), false);
  if (r.nivel !== "não achado") return r;
  const extra = candidatos(endereco, ix.municipio, true);
  return extra.length ? acharEm(ix, extra, true) : r;
}

function acharEm(ix: IndiceLugares, cand: string[], rodovia: boolean): Achado {
  // o "nome parecido" respeita o número: sem número no endereço, não cai em rodovia; com número, só no mesmo
  const pode = (t: string, k: string) =>
    rodovia ? !(digitos(t) && digitos(k) && digitos(k) !== digitos(t)) : !RODOVIA.test(k);
  const n = ix.doc.nomes.length;
  for (const a of cand) {
    for (const b of cand) {
      const ia = ix.pos.get(a);
      const ib = ix.pos.get(b);
      if (a !== b && ia !== undefined && ib !== undefined) {
        const p = ix.pares.get(ia * n + ib);
        if (p) return { pontos: [p], nivel: "rua + lugar", nome: `${a}, ${b}` };
      }
    }
  }
  let achados = new Map<string, Nucleo[]>();
  for (const t of cand) {
    const j = ix.pos.get(t);
    if (j !== undefined) achados.set(t, ix.nuc[j]);
  }
  let sufixo = "";
  if (!achados.size) {
    let melhor = -1;
    let sim = 0;
    for (const t of cand) {
      if (t.length < 5) continue;
      const tt = trigramas(t);
      ix.trigramas().forEach((kt, j) => {
        if (!pode(t, ix.doc.nomes[j])) return;
        let comum = 0;
        for (const x of tt) if (kt.has(x)) comum += 1;
        const s = comum / (tt.size + kt.size - comum);
        if (s > sim) {
          melhor = j;
          sim = s;
        }
      });
    }
    if (!(melhor >= 0 && sim >= PARECIDO)) {
      // uma letra de diferença num nome de 6 ou mais ("Nhunguara" e "Nhuguara"): os trigramas punem demais
      // palavra curta; entre vários assim, o de mais trigramas em comum
      melhor = -1;
      sim = 0;
      const tri = ix.trigramas();
      for (const t of cand) {
        if (t.length < 6) continue;
        const tt = trigramas(t);
        ix.doc.nomes.forEach((k, j) => {
          if (!umaLetra(t, k) || !pode(t, k)) return;
          let comum = 0;
          for (const x of tt) if (tri[j].has(x)) comum += 1;
          const s = comum / (tt.size + tri[j].size - comum);
          if (s > sim) {
            melhor = j;
            sim = s;
          }
        });
      }
    }
    if (melhor >= 0) {
      achados = new Map([[ix.doc.nomes[melhor], ix.nuc[melhor]]]);
      sufixo = " (nome parecido)";
    }
  }
  if (!achados.size) return { pontos: [], nivel: "não achado" };
  const lugares = new Map([...achados].filter(([t]) => ix.lugar.has(ix.pos.get(t)!)));
  for (const [grupo, rotulo] of [[lugares, "lugar"], [achados, "rua"]] as const) {
    let t: string | null = null;
    for (const [k, v] of grupo) if (v.length === 1 && (t === null || v[0][2] > grupo.get(t)![0][2])) t = k;
    if (t !== null) return { pontos: [grupo.get(t)![0]], nivel: rotulo + sufixo, nome: t };
  }
  const nomes = [...achados.keys()];
  for (let i = 0; i < nomes.length; i++) {
    for (let k = i + 1; k < nomes.length; k++) {
      // "Comunidade São José" e "São José" são o mesmo nome: um não desempata o outro
      if (semTipo(nomes[i]) === nomes[k] || semTipo(nomes[k]) === nomes[i]) continue;
      let melhor: Nucleo | null = null;
      let dist = Infinity;
      for (const x of achados.get(nomes[i])!) {
        for (const y of achados.get(nomes[k])!) {
          const d = kmPlano(x[0], x[1], y[0], y[1]);
          if (d <= JUNTOS_KM && d < dist) {
            melhor = x;
            dist = d;
          }
        }
      }
      if (melhor) return { pontos: [melhor], nivel: "desambiguado" + sufixo, nome: nomes[i] };
    }
  }
  let t = nomes[0];
  const total = (k: string) => achados.get(k)!.reduce((s, x) => s + x[2], 0);
  for (const k of nomes) if (total(k) > total(t)) t = k;
  return { pontos: [...achados.get(t)!], nivel: "ambíguo" + sufixo, nome: t };
}
