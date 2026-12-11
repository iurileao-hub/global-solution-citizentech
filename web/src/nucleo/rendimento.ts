/**
 * Percurso do aluno (PL 3.091/2024, art. 4º, III): reprovação, abandono e IDEB da escola e das que receberiam.
 * Espelho de src/assistente/rendimento.py: as mesmas contas e o mesmo texto, presos por data/contrato_rendimento.
 *
 * Regras de texto (as do Python): conta crianças, com a porcentagem ao lado; a conta é aproximada e diz isso; taxa
 * acima de zero nunca vira "nenhuma"; compara só a MESMA etapa; não dá veredito (Iúri, 11/12/2026).
 */

/** [matrículas somadas, reprovações, abandonos, anos somados, IDEB ou null] */
export type LinhaRend = [number, number, number, number[], number | null];
export type RendEscola = Partial<Record<Etapa, LinhaRend>>;
export type Etapa = "anos_iniciais" | "anos_finais" | "medio";

export interface DocRendimento {
  anos: number[];
  ano_ideb: number;
  fonte: string;
  escolas: Record<string, RendEscola>;
}

export const ETAPAS_REND: Etapa[] = ["anos_iniciais", "anos_finais", "medio"];
export const ROTULO_REND: Record<Etapa, string> = { anos_iniciais: "Anos iniciais", anos_finais: "Anos finais", medio: "Ensino médio" };
export const AVISO_REND = "Sem IDEB não quer dizer resultado ruim: o INEP só divulga a nota quando há alunos suficientes na " +
  "prova do SAEB, o que quase nunca acontece em escola pequena. E a aprovação não mede o quanto as crianças aprendem.";

/** Separador de milhar sem depender do ICU do navegador (o mesmo resultado do Python). */
const mil = (x: number) => String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/** Crianças, da soma aproximada: arredonda ao inteiro mais perto, mas taxa acima de zero é pelo menos 1. */
export function contar(x: number): number {
  return x <= 0 ? 0 : Math.max(1, Math.floor(x + 0.5));
}

/** Porcentagem com uma casa, pela conta inteira (a mesma em Python e TypeScript, sem formatação de float). */
export function pct(x: number, n: number): string {
  const k = Math.floor((1000 * x) / n + 0.5);
  return k === 0 ? "menos de 0,1%" : `${Math.floor(k / 10)},${k % 10}%`;
}

/** [2023, 2024, 2025] -> "2023 a 2025"; [2023, 2025] -> "2023 e 2025". */
export function anosTexto(anos: number[]): string {
  if (anos.length >= 3 && anos[anos.length - 1] - anos[0] === anos.length - 1) return `${anos[0]} a ${anos[anos.length - 1]}`;
  return anos.length === 1 ? String(anos[0]) : anos.slice(0, -1).join(", ") + ` e ${anos[anos.length - 1]}`;
}

export function ideb(v: number | null | undefined): string | null {
  return v === null || v === undefined ? null : v.toFixed(1).replace(".", ",");
}

function conta(x: number, n: number, um: string, varios: string, nenhum: string): string {
  const q = contar(x);
  return q === 0 ? nenhum : `cerca de ${mil(q)} ${q === 1 ? um : varios} (${pct(x, n)})`;
}

/** As células de uma escola numa etapa, para a tabela da ficha e do impresso da Secretaria. */
export function celulas(linha: LinhaRend | undefined, todos: number[]): { matriculas: string; rep: string; ab: string; ideb: string } {
  const v = ideb(linha?.[4]) ?? "não divulgado";
  if (!linha || !linha[0]) return { matriculas: "sem taxa publicada", rep: "—", ab: "—", ideb: v };
  const [n, rep, ab, anos] = linha;
  const cel = (x: number) => (contar(x) === 0 ? "0" : `cerca de ${mil(contar(x))} (${pct(x, n)})`);
  return { matriculas: mil(n) + (sameAnos(anos, todos) ? "" : ` (só ${anosTexto(anos)})`), rep: cel(rep), ab: cel(ab), ideb: v };
}

const sameAnos = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** O que uma escola tem numa etapa: matrículas somadas, reprovações, abandonos e IDEB. */
export function frase(linha: LinhaRend | undefined, todos: number[]): string {
  let partes: string[];
  let v: string | null;
  if (!linha || !linha[0]) {
    partes = ["sem taxa publicada"];
    v = linha ? ideb(linha[4]) : null;
  } else {
    const [n, rep, ab, anos] = linha;
    v = ideb(linha[4]);
    const so = sameAnos(anos, todos) ? "" : ` (só ${anosTexto(anos)})`;
    partes = [`${mil(n)} matrículas${so}`, conta(rep, n, "reprovação", "reprovações", "nenhuma reprovação"),
      conta(ab, n, "abandono", "abandonos", "nenhum abandono")];
  }
  partes.push(v ? `IDEB ${v}` : "sem IDEB divulgado");
  return partes.join(", ");
}

export interface Comparada<R> {
  etapa: Etapa;
  /** A escola em discussão primeiro (escola: null), depois cada receptora que recebe a etapa. */
  linhas: { escola: R | null; c: number; n: string; linha: LinhaRend | undefined }[];
}

/** Uma entrada por etapa da escola com rendimento: a própria escola e cada receptora que recebe aquela etapa. */
export function comparacao<R extends { c: number; n: string; etapas?: string[] }>(
  e: { c: number; n: string; e: Record<string, number> }, receptoras: R[], rd: Record<string, RendEscola>): Comparada<R>[] {
  const saida: Comparada<R>[] = [];
  for (const etapa of ETAPAS_REND) {
    if (!e.e[etapa]) continue;
    const linhas: Comparada<R>["linhas"] = [{ escola: null, c: e.c, n: e.n, linha: rd[String(e.c)]?.[etapa] }];
    for (const r of receptoras) {
      if (r.etapas === undefined || r.etapas === null || r.etapas.includes(etapa)) {
        linhas.push({ escola: r, c: r.c, n: r.n, linha: rd[String(r.c)]?.[etapa] });
      }
    }
    saida.push({ etapa, linhas });
  }
  return saida;
}

/** O bloco do "copiar o texto da ficha" (o mesmo do terminal): cabeçalho, uma linha por etapa e o aviso. */
export function textoPercurso(e: { c: number; n: string; e: Record<string, number> },
  receptoras: { c: number; n: string; etapas?: string[] }[], rd: Record<string, RendEscola>, anos: number[], anoIdeb: number):
  string[] {
  const comp = comparacao(e, receptoras, rd);
  if (!comp.length) return [];
  const linhas = [`Percurso dos alunos, pelo INEP: reprovações e abandonos somados de ${anosTexto(anos)} (conta ` +
    `aproximada em alunos; o mesmo aluno conta uma vez por ano) e IDEB de ${anoIdeb}:`];
  for (const c of comp) {
    const partes = c.linhas.map((x, i) => (i === 0 ? "Esta escola" : x.n) + ": " + frase(x.linha, anos));
    linhas.push(`  - ${ROTULO_REND[c.etapa]}. ` + partes.join(". ") + ".");
  }
  linhas.push(AVISO_REND);
  return linhas;
}
