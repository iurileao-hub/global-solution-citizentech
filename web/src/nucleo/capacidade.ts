/**
 * Capacidade das escolas que receberiam (PL 3.091/2024, art. 4º, I): alunos, turmas, salas em uso e docentes.
 * Espelho de src/assistente/capacidade.py: as mesmas contas e o mesmo texto, presos por data/contrato_capacidade.
 *
 * Regras (as do Python; Iúri, 11/12/2026): a escola inteira, não cada etapa (a turma multisseriada junta etapas);
 * a média por turma hoje e com as crianças desta escola, e as turmas a mais que manteriam a média de hoje; sem
 * veredito, porque vaga, turno e o limite de alunos por turma não são públicos. Só contas inteiras.
 */

/** [matrículas regulares, turmas regulares, salas de aula em uso, docentes, específico declarado] (o específico em
 * letras, ver scripts/preparar_capacidade.py: "c" campo, "i" indígena, "q" quilombola, "e" + língua: escola indígena) */
export type LinhaCap = [number, number, number, number, string?];

export interface DocCapacidade {
  ano: number;
  fonte: string;
  escolas: Record<string, LinhaCap>;
}

const ETAPAS = ["creche", "pre_escola", "anos_iniciais", "anos_finais", "medio"] as const;
const NOME_ETAPA: Record<string, string> = {
  creche: "creche", pre_escola: "pré-escola", anos_iniciais: "anos iniciais", anos_finais: "anos finais", medio: "ensino médio",
};
export const AVISO_CAP = "Vaga, turno e o limite de alunos por turma de cada rede não são públicos: a conta mostra o " +
  "tamanho da mudança, não se a escola comporta. Cada turma a mais precisa de sala livre em algum turno e de professor.";

const mil = (x: number) => String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const div = (a: number, b: number) => Math.floor(a / b); // inteiros positivos: a divisão inteira do Python

/** Alunos por turma com uma casa, arredondada pela conta inteira: 56 em 6 -> "9,3". */
export function media(alunos: number, turmas: number): string {
  const k = div(20 * alunos + turmas, 2 * turmas);
  return `${div(k, 10)},${k % 10}`;
}

/** Quantas turmas a mais manteriam a média de hoje: o teto de chegam / (alunos / turmas). */
export function turmasAMais(chegam: number, alunos: number, turmas: number): number {
  return div(chegam * turmas + alunos - 1, alunos);
}

export function lista(itens: string[]): string {
  return itens.length === 1 ? itens[0] : itens.slice(0, -1).join(", ") + ` e ${itens[itens.length - 1]}`;
}

type Origem = { c: number; n: string; e: Record<string, number> };
type Rec = { c: number; n: string; etapas?: string[] | null };

/** As crianças desta escola que a receptora receberia: as das etapas que ela oferece (todas, sem a lista). */
export function chegam(e: Origem, r: Rec): [number, string[]] {
  const etapas = ETAPAS.filter((x) => e.e[x] && (r.etapas === undefined || r.etapas === null || r.etapas.includes(x)));
  return [etapas.reduce((s, x) => s + e.e[x], 0), etapas];
}

export interface LinhaQuadro<R> {
  /** null na primeira linha, a da própria escola */
  escola: R | null;
  c: number;
  n: string;
  cap: LinhaCap | undefined;
  chegam: number;
  etapas: string[];
}

/** A própria escola e cada receptora: os números de hoje (ou undefined, sem dado) e quanto ela mudaria. */
export function quadro<R extends Rec>(e: Origem, receptoras: R[], cap: Record<string, LinhaCap>): LinhaQuadro<R>[] {
  return [{ escola: null, c: e.c, n: e.n, cap: cap[String(e.c)], chegam: 0, etapas: [] },
    ...receptoras.map((r) => {
      const [n, etapas] = chegam(e, r);
      return { escola: r, c: r.c, n: r.n, cap: cap[String(r.c)], chegam: n, etapas };
    })];
}

const pl = (k: number, um: string, varios: string) => (k === 1 ? um : varios);

export function hoje([m, t, s, d]: LinhaCap): string {
  return `${mil(m)} ${pl(m, "aluno", "alunos")} em ${t} ${pl(t, "turma", "turmas")} (média de ${media(m, t)} por turma), ` +
    `${s} ${pl(s, "sala", "salas")} de aula em uso, ${d} ${pl(d, "docente", "docentes")}`;
}

/** O que muda na receptora com as crianças desta escola; null se ela não recebe nenhuma ou não tem dado. */
export function mudanca(x: LinhaQuadro<unknown>): string | null {
  if (!x.cap || !x.chegam) return null;
  const [m, t] = x.cap;
  const k = x.chegam;
  const mais = turmasAMais(k, m, t);
  return `com ${k} ${pl(k, "criança", "crianças")} desta escola (${lista(x.etapas.map((y) => NOME_ETAPA[y]))}), ` +
    `a média iria a ${media(m + k, t)} por turma; para manter a de hoje, ` +
    `${mais === 1 ? "seria 1 turma" : `seriam ${mais} turmas`} a mais`;
}

/** O bloco do "copiar o texto da ficha" (o mesmo do terminal). Vazio sem receptora. */
export function textoCapacidade(e: Origem, receptoras: Rec[], cap: Record<string, LinhaCap>, ano: number): string[] {
  if (!receptoras.length) return [];
  const linhas = [`Tamanho das escolas que receberiam, pelo Censo Escolar ${ano} (alunos e turmas da creche ao ensino ` +
    "médio, salas de aula em uso e docentes):"];
  quadro(e, receptoras, cap).forEach((x, i) => {
    const nome = i === 0 ? "Esta escola" : x.n;
    if (!x.cap) {
      linhas.push(`  - ${nome}: sem turmas no Censo ${ano}.`);
      return;
    }
    const mud = mudanca(x);
    linhas.push(`  - ${nome}: ${hoje(x.cap)}` + (mud ? `; ${mud}` : "") + ".");
  });
  linhas.push(AVISO_CAP);
  return linhas;
}
