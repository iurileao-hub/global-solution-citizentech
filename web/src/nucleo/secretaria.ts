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
export const ROTULO_FAIXA = ["até 10 km", "de 10 a 30 km", "de 30 a 50 km", "de 50 a 100 km", "100 km ou mais"] as const;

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
 * O que vai para o papel segue a regra do que o site publica: faixas, nunca o máximo, e nada de faixa de grupo
 * pequeno. Abaixo de MIN_GRUPO crianças, o impresso não traz mediana nem quartis (com 4 crianças, a "mediana" já
 * aponta casas). Faixa com 1 a MIN_CELULA - 1 crianças sai como "menos de 5".
 */
export const MIN_GRUPO = 10;
export const MIN_CELULA = 5;

export function contagemImpressa(n: number): string {
  return n > 0 && n < MIN_CELULA ? `menos de ${MIN_CELULA}` : String(n);
}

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
