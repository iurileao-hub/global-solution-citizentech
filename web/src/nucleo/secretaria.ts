/**
 * As contas do modo Secretaria que não dependem da tela: a área do mapa, a distância de cada criança (hoje e se a
 * escola fechar) e o resumo em faixas, com a regra do que pode ir para o papel.
 *
 * Distância = estrada mapeada, ida e volta, entre a casa e a escola (rota.pisos com a ESCOLA como origem: duas
 * buscas por escola, para todas as casas de uma vez). É piso: o ônibus de verdade faz desvio para buscar outras
 * crianças, então o caminho real é igual ou maior.
 */

import type { Bbox } from "./blocos";
import { haversineKm, type Rota } from "./rota";

export type Ponto = readonly [number, number];

/** Caixa que contém os pontos, com margem em km (a estrada pode sair da caixa dos pontos para contornar um morro). */
export function caixa(pontos: readonly Ponto[], margemKm: number): Bbox {
  const lats = pontos.map((p) => p[0]);
  const lons = pontos.map((p) => p[1]);
  const s = Math.min(...lats), n = Math.max(...lats);
  const dLat = margemKm / 111.2;
  const dLon = margemKm / (111.2 * Math.cos(((s + n) / 2) * Math.PI / 180));
  return [s - dLat, Math.min(...lons) - dLon, n + dLat, Math.max(...lons) + dLon];
}

export const dentroDa = (b: Bbox, p: Ponto): boolean => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];

/** A casa que está a mais disto da escola em linha reta pede conferência (endereço achado no lugar errado?). */
export const LONGE_DA_ESCOLA_KM = 25;
export const longeDaEscola = (casa: Ponto, escola: Ponto): boolean =>
  haversineKm(casa[0], casa[1], escola[0], escola[1]) > LONGE_DA_ESCOLA_KM;

/** As faixas de km por dia (ida e volta) são as do simulador, para os dois falarem a mesma língua. */
export const LIMITES_KM = [10, 30, 50, 100] as const;
export const ROTULO_FAIXA = ["menos de 10 km", "de 10 a 30 km", "de 30 a 50 km", "de 50 a 100 km", "100 km ou mais"] as const;

export function faixa(km: number): number {
  let i = 0;
  while (i < LIMITES_KM.length && km >= LIMITES_KM[i]) i++;
  return i;
}

/** Quantil com interpolação linear (o padrão do numpy), em valores já ordenados. */
export function quantil(ordenados: readonly number[], q: number): number {
  const pos = (ordenados.length - 1) * q;
  const a = Math.floor(pos);
  const b = Math.min(a + 1, ordenados.length - 1);
  return ordenados[a] + (ordenados[b] - ordenados[a]) * (pos - a);
}

export interface Resumo {
  /** Crianças com distância calculada. */
  n: number;
  /** Crianças sem rota (casa ou escola longe da estrada mapeada, ou sem ligação por estrada). */
  semRota: number;
  /** Quantas em cada faixa de ROTULO_FAIXA. */
  porFaixa: number[];
  mediana: number | null;
  /** Quartis: metade das crianças fica entre p25 e p75. */
  p25: number | null;
  p75: number | null;
}

export function resumir(valores: readonly (number | null)[]): Resumo {
  const ok = valores.filter((x): x is number => x !== null).sort((a, b) => a - b);
  const porFaixa = ROTULO_FAIXA.map(() => 0);
  for (const x of ok) porFaixa[faixa(x)] += 1;
  const tem = ok.length > 0;
  return { n: ok.length, semRota: valores.length - ok.length, porFaixa, mediana: tem ? quantil(ok, 0.5) : null,
    p25: tem ? quantil(ok, 0.25) : null, p75: tem ? quantil(ok, 0.75) : null };
}

/**
 * O impresso traz faixas com contagem exata e nunca o máximo (Iúri, 10/12: o documento é da Secretaria, no processo
 * dela; a antiga supressão "menos de 5" era desfazível por subtração do total). Abaixo de MIN_GRUPO crianças, não
 * traz mediana nem quartis: com tão poucas, uma criança a mais ou a menos muda a "metade".
 */
export const MIN_GRUPO = 10;

export interface Medidas {
  /** Hoje: da casa à escola atual. */
  hoje: Rota;
  /** Se fechar: da casa a cada escola que receberia, na ordem escolhida. */
  depois: Rota[];
}

/** Quanto a mais por dia, se as duas distâncias existem. */
export function aumento(m: Medidas, i: number): number | null {
  const a = m.hoje.km;
  const b = m.depois[i]?.km ?? null;
  return a === null || b === null ? null : b - a;
}

// ---------- outra escola de destino (a que a proposta de fechamento cita) ----------

/** As letras das etapas em malha/escolas/nomes-<UF>.json (scripts/exportar_escolas_web.py, LETRA_ETAPA). */
export const LETRA_ETAPA: Readonly<Record<string, string>> = {
  c: "creche", p: "pre_escola", i: "anos_iniciais", f: "anos_finais", m: "medio",
};

export interface DocNomes {
  municipios: string[];
  colunas: string[];
  escolas: [number, string, number, number, string][];
}

export interface EscolaDaUf {
  c: number;
  n: string;
  m: string;
  rural: boolean;
  etapas: string[];
  /** O nome normalizado, para a busca. */
  chave: string[];
}

/** Maiúsculas sem acento, sem pontuação e sem "de/da/e". Sem expandir abreviação: quem digita "s" ainda vai
 * escrever "santa" ou "sao", e a busca acompanha letra a letra. */
export function palavrasDoNome(s: string): string[] {
  return s.toUpperCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9]+/g, " ")
    .split(" ").filter((w) => w && !LIGACAO.has(w));
}
const LIGACAO = new Set(["DE", "DO", "DA", "DOS", "DAS", "E"]);

export function lerNomes(doc: DocNomes): EscolaDaUf[] {
  return doc.escolas.map(([c, n, m, rural, letras]) => ({
    c, n, m: doc.municipios[m] ?? "", rural: rural === 1,
    etapas: [...letras].map((l) => LETRA_ETAPA[l]).filter(Boolean), chave: palavrasDoNome(n),
  }));
}

export interface Achada {
  e: EscolaDaUf;
  /** Linha reta até a escola de hoje (null: sem coordenada). */
  km: number | null;
}

/**
 * Busca por nome ou código INEP. Pelo código: os dígitos digitados são o começo do código. Pelo nome: cada palavra
 * digitada tem de ser o começo de uma palavra do nome ("mun jose" acha "Escola Municipal José de Alencar").
 * Ordem: o mesmo município da escola de hoje primeiro (é onde a proposta quase sempre aponta), depois a mais perto.
 */
export function buscarEscolas(lista: readonly EscolaDaUf[], consulta: string, o: {
  municipio: string; excluir: ReadonlySet<number>; km: (c: number) => number | null; max?: number;
}): Achada[] {
  const digitos = consulta.replace(/\D/g, "");
  const porCodigo = digitos.length >= 4 && !/[a-zA-ZÀ-ÿ]/.test(consulta);
  const termos = palavrasDoNome(consulta);
  if (!porCodigo && !termos.length) return [];
  const casa = (e: EscolaDaUf) => porCodigo ? String(e.c).startsWith(digitos)
    : termos.every((t) => e.chave.some((w) => w.startsWith(t)));
  return lista.filter((e) => !o.excluir.has(e.c) && casa(e))
    .map((e) => ({ e, km: o.km(e.c) }))
    .sort((a, b) => Number(b.e.m === o.municipio) - Number(a.e.m === o.municipio) ||
      (a.km ?? Infinity) - (b.km ?? Infinity) || a.e.n.localeCompare(b.e.n))
    .slice(0, o.max ?? 8);
}
