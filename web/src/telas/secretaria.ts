/**
 * MODO SECRETARIA: a distância de cada criança da escola em discussão, com a lista de alunos da própria Secretaria.
 *
 *   #/secretaria            escolher a escola
 *   #/secretaria/<código>   os cinco passos: a escola, a lista, onde as crianças moram, para qual escola iriam, o
 *                           resultado (faixas para o processo; a lista por criança, só na tela e num arquivo dela)
 *
 * Desenho: docs/spikes/2026-12-10-secretaria/jornada.md (fora do git). Quem usa é a técnica da Secretaria
 * municipal, com a planilha que ela tem, num computador muitas vezes compartilhado. Por isso:
 *   - a planilha é lida aqui e não sai do computador; o mapa usa a malha baixada, sem servidor de mapa;
 *   - nada fica guardado no navegador: para continuar outro dia, "Salvar o trabalho" baixa um arquivo;
 *   - o computador acha e ela confirma; o que está em dúvida vira uma fila, uma criança por vez.
 */

import { capacidade, escola as baixarEscola, nomes, rendimento } from "../dados";
import { AVISO_CAP, type DocCapacidade, type LinhaQuadro } from "../nucleo/capacidade";
import { h, trocar } from "../dom";
import { vivo } from "../estado";
import { ETAPA_ROTULO, horas, km, listaPt, mil, nomeLegivel, ordenarEtapas, plural, UF_NOME } from "../formato";
import { IndiceEscolas } from "../nucleo/escolas";
import {
  type Crianca, daEscola, type EscolaNaPlanilha, escolasDaPlanilha, extrair, ignoradas, type Mapa, normalizar,
  type Papel, reconhecer,
} from "../nucleo/importar";
import { achar, type DocLugares, IndiceLugares, kmPlano, norm as normLugar } from "../nucleo/lugares";
import { ErroPlanilha, lerPlanilha, type Planilha } from "../nucleo/planilha";
import { AVISO_REND, anosTexto, comparacao, type DocRendimento } from "../nucleo/rendimento";
import type { Bbox } from "../nucleo/blocos";
import type { Escola, Receptora } from "../nucleo/respostas";
import { haversineKm, type Rota } from "../nucleo/rota";
import {
  type Achada, aumento, buscarEscolas, caixa, type DocNomes, type EscolaDaUf, lerNomes, longeDaEscola, MIN_GRUPO, type Medidas, type Ponto, ROTULO_FAIXA, resumir,
  type Resumo,
} from "../nucleo/secretaria";
import { carregando, tabelaCapacidade, tabelaPercurso } from "./componentes";
import { type Desenho, MapaSecretaria, type Marca } from "./mapa-secretaria";

const MAX_RECEPTORAS = 3;

// ---------- o worker ----------

type Resposta = { ok: true; [k: string]: unknown } | { ok: false; erro: string };

class Calculo {
  private readonly w = new Worker(new URL("../secretaria.worker.ts", import.meta.url), { type: "module" });
  private n = 0;
  private readonly espera = new Map<number, { fim: (r: Resposta) => void; progresso?: (f: number, t: number) => void }>();

  constructor() {
    this.w.onmessage = (ev: MessageEvent) => {
      const d = ev.data;
      const e = this.espera.get(d.id);
      if (!e) return;
      if (d.tipo === "progresso") e.progresso?.(d.feitos, d.total);
      else {
        this.espera.delete(d.id);
        e.fim(d);
      }
    };
  }

  pedir<T>(msg: Record<string, unknown>, progresso?: (f: number, t: number) => void): Promise<T> {
    const id = ++this.n;
    return new Promise((ok, falha) => {
      this.espera.set(id, { fim: (r) => (r.ok ? ok(r as T) : falha(new Error((r as { erro: string }).erro))), progresso });
      this.w.postMessage({ ...msg, id });
    });
  }
}

let calculo: Calculo | null = null;
const trabalhador = () => (calculo ??= new Calculo());
const BASE_MALHA = () => new URL("malha/", location.href.split("#")[0]).href;
/** Os nomes de lugar (106 MB) moram num segundo site do Pages: com eles, o principal passava do limite de 1 GB e a
 * publicação travava (10/12/2026). Em desenvolvimento, o Vite serve a mesma pasta em /malha/lugares/. */
const BASE_LUGARES = () => (import.meta.env.DEV ? `${BASE_MALHA()}lugares/` : "https://iurileao-hub.github.io/escola-em-pauta-lugares/");

// ---------- coordenadas das escolas (malha/escolas/<UF>.json) ----------

const coordsUf = new Map<number, Promise<Record<string, [number, number]>>>();
async function coordEscola(c: number): Promise<Ponto | null> {
  const uf = Math.floor(c / 1_000_000);
  if (!coordsUf.has(uf)) {
    const p = fetch(`${BASE_MALHA()}escolas/${uf}.json`).then((r) => {
      if (!r.ok) throw new Error(`coordenadas das escolas: ${r.status}`);
      return r.json();
    });
    p.catch(() => coordsUf.delete(uf)); // sem internet agora: a próxima tentativa baixa de novo
    coordsUf.set(uf, p);
  }
  return (await coordsUf.get(uf)!)[String(c)] ?? null;
}

/** As escolas públicas da UF que podem receber crianças (malha/escolas/nomes-<UF>.json), para a busca do passo 4. */
const nomesUf = new Map<number, Promise<EscolaDaUf[]>>();
function escolasDaUf(uf: number): Promise<EscolaDaUf[]> {
  let p = nomesUf.get(uf);
  if (!p) {
    p = fetch(`${BASE_MALHA()}escolas/nomes-${uf}.json`).then((r) => {
      if (!r.ok) throw new Error(`lista de escolas: ${r.status}`);
      return r.json() as Promise<DocNomes>;
    }).then(lerNomes);
    p.catch(() => nomesUf.delete(uf)); // sem internet agora: a próxima tentativa baixa de novo
    nomesUf.set(uf, p);
  }
  return p;
}

/** Uma escola da lista da UF vira destino, com a coordenada do Catálogo do INEP. */
async function destinoExtra(e: EscolaDaUf, uf: string): Promise<Destino> {
  const p = await coordEscola(e.c).catch(() => null);
  return { r: { c: e.c, n: e.n, rural: e.rural, km: Number.NaN, etapas: e.etapas, m: e.m, uf }, p, extra: true };
}

// ---------- estado (só na memória desta aba) ----------

type Como = "planilha" | "nome" | "mapa";

interface Casa extends Crianca {
  ponto: Ponto | null;
  como: Como | null;
  /** Como o nome de lugar achou (nível de lugares.ts), ou "não achado". */
  nivel: string | null;
  /** Lugares possíveis quando o nome é ambíguo (o ponto é um deles: o mais perto da escola). */
  opcoes: Ponto[];
  /** O nome que o localizador achou no índice, quando não é o que está escrito (nome parecido). */
  achado?: string | null;
  /** A Secretaria conferiu (escolheu o lugar ou confirmou o ponto longe da escola). */
  ok: boolean;
  /** Por que a coordenada da planilha pede conferência (repetida, em cima da escola), ou null. */
  suspeita: string | null;
  /** Motivo de ter ficado de fora da conta (a Secretaria decidiu). */
  fora: string | null;
}

/** Vai para a fila de conferência: sem lugar, em dúvida entre lugares, ou longe demais da escola. */
function aConferir(k: Casa, escola: Ponto): boolean {
  return !k.fora && !k.ok && (!k.ponto || k.opcoes.length > 1 || longeDaEscola(k.ponto, escola) || k.suspeita !== null ||
    (k.como === "nome" && incerto(k.nivel)));
}

const PARECIDO = " (nome parecido)";
const OUTRA_CIDADE = " (cidade não reconhecida)";
/** O localizador achou por um nome escrito diferente, ou procurou no município da escola porque a cidade da planilha
 * não foi reconhecida: o ponto é um palpite e a Secretaria confere. */
const incerto = (nivel: string | null) => Boolean(nivel && (nivel.includes(PARECIDO) || nivel.includes(OUTRA_CIDADE)));
const nivelBase = (nivel: string | null) => (nivel ?? "").replace(PARECIDO, "").replace(OUTRA_CIDADE, "");

/** Coordenada de planilha que costuma ser a da escola ou a do centro da cidade, e não a da casa. */
function marcarSuspeitas(s: Estado): void {
  const cs = (s.casas ?? []).filter((k) => k.como === "planilha" && k.ponto);
  const chave = (p: Ponto) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
  const vezes = new Map<string, number>();
  for (const k of cs) vezes.set(chave(k.ponto!), (vezes.get(chave(k.ponto!)) ?? 0) + 1);
  for (const k of cs) {
    const n = vezes.get(chave(k.ponto!))!;
    k.suspeita = n >= 3 ? `${n} crianças da planilha têm exatamente esta coordenada: pode ser a da escola ou a do centro, não a da casa`
      : distEscola(k.ponto!, s.ponto) < 0.2 ? "fica em cima da escola (a menos de 200 m): pode ser a coordenada da escola, não a da casa"
      : null;
  }
}

interface Destino {
  r: Receptora;
  p: Ponto | null;
  /** Escolhida pela Secretaria fora das receptoras da ficha (a que a proposta de fechamento cita). */
  extra?: boolean;
}

interface Arquivo {
  nome: string;
  planilha: Planilha;
  aba: number;
  mapa: Mapa;
  nomes: number[];
  perfil: string;
  todas: Crianca[];
  escolas: EscolaNaPlanilha[];
}

interface Estado {
  escola: Escola;
  ponto: Ponto;
  destinos: Destino[];
  escolhidas: number[];
  /** O que está escrito na busca de outra escola de destino (passo 4). */
  buscaDestino: string;
  arquivo: Arquivo | null;
  marcadas: Set<string>;
  casas: Casa[] | null;
  filtro: "conferir" | "todas";
  /** Texto do localizador por nome enquanto trabalha (null: parado). */
  procurando: string | null;
  /** O índice de nomes de lugar não baixou (sem internet): dá para tentar de novo. */
  erroLugares: boolean;
  /** A última marcação no mapa, para desfazer. */
  desfazer: { i: number; antes: Pick<Casa, "ponto" | "como" | "opcoes" | "ok" | "suspeita"> } | null;
  selecionada: number | null;
  area: { bbox: Bbox; nos: number } | null;
  medidas: Medidas[] | null;
  /** As escolas de destino com que as medidas foram calculadas (na ordem das colunas de "depois"). */
  medidasDestinos: number[];
  /** Reprovação, abandono e IDEB da escola e dos destinos do último cálculo (null: dados sem o arquivo). */
  medidasRendimento: DocRendimento | null | "falhou";
  /** Alunos, turmas, salas e docentes da escola e dos destinos do último cálculo (null: dados sem o arquivo). */
  medidasCapacidade: DocCapacidade | null | "falhou";
  /** As medidas foram calculadas com outras casas ou outros destinos: o resultado na tela está velho. */
  velho: boolean;
  calculando: string | null;
  /** O último cálculo falhou (sem internet): o botão continua ativo para tentar de novo. */
  erroCalculo: string | null;
  /** Sobe a cada mudança nas casas ou nos destinos: o cálculo compara a do começo com a do fim. */
  geracao: number;
  /** Quantas crianças a aba "Todas" mostra (a lista cresce de 300 em 300). */
  limite: number;
  /** O trabalho feito em cada linha da planilha aberta, inclusive nas de escolas desmarcadas depois: remarcar a
   * escola traz de volta quem foi deixado de fora ou marcado no mapa. Zera quando abre outra planilha ou aba. */
  guardadas: Map<number, Casa>;
}

let S: Estado | null = null;
let mapa: MapaSecretaria | null = null;
let raiz: HTMLElement | null = null;

window.addEventListener("beforeunload", (ev) => {
  if (S?.casas?.length) ev.preventDefault(); // "sair desta página?": a lista não fica guardada
});

const PAPEL_ROTULO: Record<Papel, string> = {
  endereco: "Endereço", cidade: "Cidade", uf: "UF", lat: "Latitude", lon: "Longitude", coord: "Coordenada (as duas juntas)",
  escola: "Escola da criança", inep: "Código INEP da escola", id: "Para reconhecer a criança",
};

const recebeTodas = (r: Receptora, e: Escola) => Object.keys(e.e).every((x) => (r.etapas ?? []).includes(x));

function principal(e: Escola): Receptora | null {
  const rs = e.rota?.receptoras ?? [];
  const todas = rs.filter((r) => recebeTodas(r, e));
  const lista = todas.length ? todas : rs;
  return lista.length ? lista.reduce((a, b) => (b.km < a.km ? b : a)) : null;
}

const kmTxt = (x: number) => (x < 1 ? "menos de 1 km" : `${km(x)} km`);
const nomeEscola = (n: string) => nomeLegivel(n);
const rotuloCasa = (k: Casa) => `Linha ${k.linha}${k.id ? ` · ${k.id}` : ""}`;

// ---------- entrada ----------

export async function telaSecretaria(main: HTMLElement, g: number, codigo: number | null): Promise<void> {
  if (codigo === null || !Number.isFinite(codigo)) {
    trocar(main, escolherEscola(g));
    return;
  }
  if (S?.escola.c === codigo && raiz) {
    trocar(main, raiz);
    return;
  }
  trocar(main, carregando("Abrindo a escola..."));
  const e = await baixarEscola(codigo);
  if (!vivo(g)) return;
  if (!e) {
    trocar(main, h("section", { class: "verbete" }, h("h1", null, "Escola não encontrada"),
      h("p", null, `O código ${codigo} não está entre as escolas do campo do Escola em Pauta. `,
        h("a", { href: "#/secretaria" }, "Procurar outra escola"), ".")));
    return;
  }
  let ponto: Ponto | null = null;
  try {
    ponto = e.geo ? await coordEscola(e.c) : null;
  } catch {
    if (!vivo(g)) return;
    trocar(main, h("section", { class: "verbete" }, h("h1", null, nomeEscola(e.n)),
      h("p", null, "Não consegui baixar a coordenada da escola (a internet caiu?). Confira a conexão e ",
        h("a", { href: `#/secretaria/${e.c}`, onclick: (ev: Event) => { ev.preventDefault(); void telaSecretaria(main, g, codigo); } },
          "tente de novo"), ".")));
    return;
  }
  if (!vivo(g)) return;
  if (!ponto) {
    trocar(main, h("section", { class: "verbete" }, h("h1", null, nomeEscola(e.n)),
      h("p", null, "Esta escola não tem coordenada pública no Catálogo de Escolas do INEP, e sem ela não dá para medir a " +
        "estrada até as casas. Quando a Secretaria atualizar o endereço da escola no Censo Escolar, a coordenada aparece."),
      h("p", null, h("a", { href: `#/escola/${e.c}` }, "Voltar à ficha da escola"), ".")));
    return;
  }
  const rs = e.rota?.receptoras ?? [];
  const destinos = await Promise.all(rs.map(async (r) => ({ r, p: await coordEscola(r.c).catch(() => null) })));
  if (!vivo(g)) return;
  const p = principal(e);
  S = { escola: e, ponto, destinos, escolhidas: p ? [p.c] : [], buscaDestino: "", arquivo: null, marcadas: new Set(), casas: null,
    filtro: "conferir", procurando: null, erroLugares: false, desfazer: null, selecionada: null, area: null, medidas: null, medidasDestinos: [], medidasRendimento: null, medidasCapacidade: null, velho: false, calculando: null, erroCalculo: null, geracao: 0, limite: 300, guardadas: new Map() };
  mapa = new MapaSecretaria(marcarAqui, cancelarMarcacao);
  raiz = h("article", { class: "secretaria" });
  trocar(main, raiz);
  desenhar();
  void prepararArea([ponto, ...destinos.filter((d) => d.p).slice(0, 3).map((d) => d.p!)]);
}

// ---------- escolher a escola ----------

function escolherEscola(g: number): HTMLElement {
  const resultado = h("div", { "aria-live": "polite" });
  const campo = h("input", { type: "search", id: "sec-busca", class: "sec-campo", autocomplete: "off",
    placeholder: "Nome da escola, município ou código INEP" });
  let indice: IndiceEscolas | null = null;
  const buscar = async () => {
    indice ??= new IndiceEscolas(await nomes());
    if (!vivo(g)) return;
    const r = indice.buscar(campo.value);
    if (r.tipo === "vazia") return trocar(resultado);
    if (!r.escolas.length) return trocar(resultado, h("p", null, "Nenhuma escola do campo com esse nome. Tente o código INEP."));
    trocar(resultado, h("ul", { class: "sec-escolhas" }, r.escolas.slice(0, 20).map((e) =>
      h("li", null, h("a", { href: `#/secretaria/${e.c}` }, nomeEscola(e.n ?? String(e.c))),
        ` ${e.m ?? ""}${e.uf ? `/${e.uf}` : ""} · ${e.c}`))),
    r.escolas.length > 20 ? h("p", null, `Mais ${r.escolas.length - 20}: acrescente o município para filtrar.`) : null);
  };
  return h("article", { class: "secretaria" },
    cabecalho(),
    h("section", { class: "sec-passo" },
      h("h2", null, "Qual escola está em discussão?"),
      h("form", { class: "busca", role: "search", onsubmit: (ev: Event) => { ev.preventDefault(); void buscar(); } },
        h("label", { class: "sr", for: "sec-busca" }, "Escola"), campo,
        h("button", { class: "botao", type: "submit" }, "Procurar")),
      resultado));
}

function cabecalho(): HTMLElement {
  return h("header", { class: "sec-cabeca" },
    h("p", { class: "sec-sobretitulo" }, "Modo Secretaria"),
    h("h1", null, "A distância de cada criança, com a lista da Secretaria"),
    h("p", { class: "sec-lead" }, "Para o diagnóstico antes de fechar uma escola do campo: com o endereço dos alunos, a página " +
      "mede a estrada de cada casa até a escola de hoje e até a escola que receberia as crianças."),
    h("div", { class: "sec-privado" },
      h("p", null, h("b", null, "A lista dos alunos não sai deste computador. "),
        "A planilha é lida aqui, no navegador: nada da lista é enviado e nada fica guardado no navegador. A internet só " +
        "traz dados públicos (o mapa das estradas e os nomes de lugar do município); para isso, o GitHub, onde a página " +
        "está, fica sabendo a região das casas, em quadrados de uns 25 km, e o município, nunca o endereço. Quando o " +
        "resultado aparecer, pode desligar a internet e conferir que tudo continua funcionando."),
      h("p", null, "Por isso, ao fechar a página o trabalho se perde. Para continuar outro dia, use “Salvar o trabalho”.")));
}

// ---------- desenho geral ----------

function desenhar(): void {
  if (!S || !raiz) return;
  const foco = document.activeElement?.id;
  trocar(raiz, cabecalho(), passoEscola(S), passoLista(S), passoCasas(S), passoDestinos(S), passoResultado(S));
  atualizarMapa();
  if (foco) document.getElementById(foco)?.focus({ preventScroll: true });
}

function passo(n: number, titulo: string, ativo: boolean, ...filhos: unknown[]): HTMLElement {
  return h("section", { class: `sec-passo${ativo ? "" : " sec-espera"}`, id: `sec-passo-${n}`, "aria-labelledby": `sec-t${n}` },
    h("h2", { id: `sec-t${n}` }, h("span", { class: "sec-num" }, String(n)), titulo),
    ...(filhos as HTMLElement[]));
}

// ---------- 1. a escola ----------

let statusArea: HTMLElement | null = null;

function passoEscola(s: Estado): HTMLElement {
  const e = s.escola;
  const etapas = ordenarEtapas(Object.keys(e.e)).map((x) => ETAPA_ROTULO[x]).join(", ");
  statusArea ??= h("p", { class: "sec-status", "aria-live": "polite" });
  return passo(1, "A escola", true,
    h("p", { class: "sec-escola" }, h("b", null, nomeEscola(e.n)), ` · ${e.m}, ${UF_NOME[e.uf] ?? e.uf} · código INEP ${e.c}`),
    h("p", null, `${plural(e.t, "aluno", "alunos")} no Censo Escolar${etapas ? ` (${etapas})` : ""}. `,
      h("a", { href: `#/escola/${e.c}` }, "Ver a ficha"), " · ", h("a", { href: "#/secretaria" }, "Trocar de escola")),
    statusArea);
}

/** Um pedido de área por vez: o worker guarda UMA malha, e a que terminasse por último venceria. */
let filaArea: Promise<unknown> = Promise.resolve();

function prepararArea(pontos: Ponto[], margemKm = 6): Promise<boolean> {
  const vez = filaArea.then(() => prepararAreaAgora(pontos, margemKm));
  filaArea = vez.catch(() => undefined);
  return vez;
}

async function prepararAreaAgora(pontos: Ponto[], margemKm: number): Promise<boolean> {
  if (!S) return false;
  const s = S;
  const bbox = caixa(pontos, margemKm);
  if (s.area && bbox[0] >= s.area.bbox[0] && bbox[1] >= s.area.bbox[1] && bbox[2] <= s.area.bbox[2] && bbox[3] <= s.area.bbox[3]) return true;
  if (typeof DecompressionStream === "undefined") {
    status("Este navegador é antigo demais para o mapa das estradas. Use o Chrome, o Edge ou o Firefox atualizados.");
    return false;
  }
  status("Baixando o mapa das estradas da região...");
  try {
    const r = await trabalhador().pedir<{ nos: number; blocos: number; kb: number; desenho: Desenho }>(
      { tipo: "area", base: BASE_MALHA(), bbox },
      (f, t) => status(`Baixando o mapa das estradas da região: parte ${f} de ${t}...`));
    if (S !== s) return false;
    s.area = { bbox, nos: r.nos };
    mapa?.estradas(r.desenho);
    status("Mapa das estradas em volta da escola pronto.");
    atualizarMapa(true);
    return true;
  } catch (e) {
    status(`Não foi possível baixar o mapa das estradas (${e instanceof Error ? e.message : e}). Religue a internet e ` +
      "tente de novo (no passo 5, “Calcular”). Não recarregue a página: o trabalho se perderia.");
    return false;
  }
}

function status(t: string): void {
  if (statusArea) statusArea.textContent = t;
}

// ---------- 2. a lista ----------

function passoLista(s: Estado): HTMLElement {
  const entrada = h("input", { type: "file", id: "sec-arquivo", class: "sr",
    accept: ".xlsx,.ods,.csv,.txt,.json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" });
  entrada.addEventListener("change", () => {
    const f = entrada.files?.[0];
    if (f) void abrirArquivo(f);
  });
  const zona = h("label", { class: "sec-zona", for: "sec-arquivo" },
    h("b", null, s.arquivo ? "Trocar a planilha" : "Escolher a planilha dos alunos"),
    h("span", null, "Excel (.xlsx), LibreOffice (.ods) ou .csv, como sai do sistema de matrícula; ou o trabalho salvo antes " +
      "(.json). Pode arrastar o arquivo para cá."));
  zona.addEventListener("dragover", (ev) => { ev.preventDefault(); zona.classList.add("sobre"); });
  zona.addEventListener("dragleave", () => zona.classList.remove("sobre"));
  zona.addEventListener("drop", (ev) => {
    ev.preventDefault();
    zona.classList.remove("sobre");
    const f = ev.dataTransfer?.files?.[0];
    if (f) void abrirArquivo(f);
  });
  const filhos: (HTMLElement | null)[] = [
    s.arquivo ? null : h("p", null, "Basta o endereço de cada criança. Se a planilha tiver latitude e longitude, melhor. Se tiver a " +
      "escola de cada aluno, a página separa os desta escola. Nome, CPF e outras colunas são ignorados: se puder, exporte só o endereço."),
    h("div", null, entrada, zona),
    h("p", { id: "sec-erro-arquivo", class: "sec-erro", role: "alert" }),
  ];
  if (s.arquivo) filhos.push(resumoArquivo(s, s.arquivo));
  else if (s.casas) filhos.push(h("p", null, h("b", null, "Trabalho salvo aberto"), `, com ${plural(s.casas.length, "criança", "crianças")}.`));
  return passo(2, "A lista dos alunos", true, ...filhos);
}

async function abrirArquivo(f: File): Promise<void> {
  if (!S) return;
  const s = S;
  const erro = (t: string) => {
    const el = document.getElementById("sec-erro-arquivo");
    if (el) el.textContent = t;
  };
  erro("");
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (/\.json$/i.test(f.name)) return await abrirTrabalho(s, bytes); // await: o erro de um trabalho estragado cai no catch
    const planilha = await lerPlanilha(bytes, f.name);
    // a aba com mais linhas é quase sempre a dos alunos (a primeira pode ser um "Leia-me")
    const aba = planilha.abas.reduce((m, a, i) => (a.linhas.length > planilha.abas[m].linhas.length ? i : m), 0);
    if (!planilha.abas.length || !planilha.abas[aba].linhas.length) throw new ErroPlanilha("a planilha está vazia");
    usarAba(s, f.name, planilha, aba);
  } catch (e) {
    erro(e instanceof ErroPlanilha ? `Não consegui ler este arquivo: ${e.message}.` : `Não consegui ler este arquivo (${e instanceof Error ? e.message : e}).`);
  }
}

function usarAba(s: Estado, nome: string, planilha: Planilha, aba: number, mapaColunas?: Mapa): void {
  const linhas = planilha.abas[aba].linhas;
  const rec = reconhecer(linhas);
  const m = mapaColunas ?? rec.mapa;
  const todas = extrair(linhas, m, planilha.abas[aba].numeros);
  const escolas = escolasDaPlanilha(todas, { c: s.escola.c, n: s.escola.n });
  // trocar só a coluna de identificação (ou a aba de volta) não desfaz a escolha de escolas já feita
  const mesmaAba = s.arquivo?.planilha === planilha && s.arquivo.aba === aba;
  const mesmas = mapaColunas && mesmaAba;
  // outra planilha (ou outra aba): o trabalho da anterior não vale para ela, mesmo com linha e endereço iguais
  if (!mesmaAba) {
    s.casas = [];
    s.guardadas = new Map();
  }
  const antes = s.marcadas;
  s.arquivo = { nome, planilha, aba, mapa: m, nomes: rec.nomes, perfil: rec.perfil, todas, escolas };
  s.marcadas = mesmas ? new Set([...antes].filter((v) => escolas.some((x) => x.valor === v)))
    : new Set(escolas.filter((x) => x.sugerida).map((x) => x.valor));
  // uma escola só na planilha: é desta (a Secretaria exportou só ela). Se o nome não parece o desta escola, a tela
  // marca mesmo assim, mas mostra a escolha com um aviso (pode ser a planilha de outra escola)
  if (escolas.length === 1 && !mesmas) s.marcadas = new Set([escolas[0].valor]);
  aplicarEscolas(s);
  desenhar();
  document.getElementById("sec-resumo-arquivo")?.focus();
}

/** Monta as casas a partir das crianças das escolas marcadas; as outras linhas saem da memória da tela. O que a
 * Secretaria já fez numa linha (marcou no mapa, escolheu o lugar, deixou de fora) continua, se a linha é a mesma. */
function aplicarEscolas(s: Estado): void {
  const a = s.arquivo!;
  const minhas = a.escolas.length ? daEscola(a.todas, s.marcadas) : a.todas;
  for (const k of s.casas ?? []) s.guardadas.set(k.linha, k);
  const antes = s.guardadas;
  const igual = (x: Casa, k: Crianca) => x.endereco === k.endereco && x.cidade === k.cidade &&
    (x.coord?.[0] ?? null) === (k.coord?.[0] ?? null) && (x.coord?.[1] ?? null) === (k.coord?.[1] ?? null);
  s.casas = minhas.map((k) => {
    const x = antes.get(k.linha);
    if (x && igual(x, k)) {
      return { ...k, ponto: x.ponto, como: x.como, nivel: x.nivel, opcoes: x.opcoes, achado: x.achado, ok: x.ok, suspeita: null, fora: x.fora };
    }
    return { ...k, ponto: k.coord, como: k.coord ? "planilha" : null, nivel: null, opcoes: [], ok: false, suspeita: null, fora: null };
  });
  marcarSuspeitas(s);
  s.selecionada = null;
  s.desfazer = null;
  s.filtro = "conferir";
  s.limite = 300;
  s.medidas = null;
  mexeu(s);
  void localizarPorNome(s);
}

// ---------- localizar pelo nome do lugar (segundo site, CNEFE 2022) ----------

let municipios: Promise<Record<string, Record<string, number>>> | null = null;
const indicesLugares = new Map<number, Promise<IndiceLugares>>();

async function gunzipJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status}`);
  const fluxo = new Blob([await r.arrayBuffer()]).stream().pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(fluxo).text()) as T;
}

/** O índice de nomes de lugar do município (pelo nome, como a ficha e a planilha escrevem), ou null. */
async function indiceDe(uf: string, municipio: string): Promise<IndiceLugares | null> {
  // falha de rede não fica guardada: a próxima tentativa baixa de novo
  municipios ??= fetch(`${BASE_LUGARES()}indice.json`).then((r) => (r.ok ? r.json() : {}))
    .catch((e) => { municipios = null; throw e; });
  const cod = (await municipios)[uf.toUpperCase()]?.[normLugar(municipio)];
  if (!cod) return null;
  if (!indicesLugares.has(cod)) {
    indicesLugares.set(cod, gunzipJson<DocLugares>(`${BASE_LUGARES()}${cod}.json.gz`).then((d) => new IndiceLugares(d))
      .catch((e) => { indicesLugares.delete(cod); throw e; }));
  }
  return indicesLugares.get(cod)!;
}

const distEscola = (p: Ponto, e: Ponto) => kmPlano(p[0], p[1], e[0], e[1]);

/** Crianças sem coordenada e com endereço: procura os nomes de lugar do endereço no município. */
async function localizarPorNome(s: Estado): Promise<void> {
  const pendentes = (s.casas ?? []).filter((k) => !k.ponto && k.endereco && k.nivel === null);
  if (!pendentes.length || typeof DecompressionStream === "undefined") return;
  s.procurando = `Procurando ${plural(pendentes.length, "endereço", "endereços")} nos nomes de lugar do município...`;
  s.erroLugares = false;
  desenhar();
  let achadas = 0;
  for (const k of pendentes) {
    // a criança pode morar no município vizinho: vale a cidade da planilha, se houver índice dela
    const uf = k.uf && k.uf.length === 2 ? k.uf : s.escola.uf;
    let ix: IndiceLugares | null = null;
    let outraCidade = false;
    try {
      const daCidade = k.cidade ? await indiceDe(uf, k.cidade) : null;
      // cidade escrita na planilha e não reconhecida: procura no município da escola, mas avisa
      outraCidade = Boolean(k.cidade) && !daCidade && normLugar(k.cidade!) !== normLugar(s.escola.m);
      ix = daCidade ?? await indiceDe(s.escola.uf, s.escola.m);
    } catch {
      // sem internet: a criança fica sem nível e entra na próxima tentativa
      if (S !== s) return;
      s.erroLugares = true;
      break;
    }
    if (S !== s) return;
    // enquanto o índice baixava, ela pode ter marcado a casa no mapa (ou a lista mudou): o palpite não passa por cima
    if (k.ponto || k.nivel !== null || !s.casas?.includes(k)) continue;
    if (!ix) {
      k.nivel = "sem índice";
      continue;
    }
    const r = achar(ix, k.endereco);
    k.nivel = r.nivel + (outraCidade && r.pontos.length ? OUTRA_CIDADE : "");
    k.achado = r.nivel.includes(PARECIDO) ? r.nome ?? null : null;
    if (!r.pontos.length) continue;
    k.opcoes = r.pontos.map((x) => [x[0], x[1]] as const);
    // em dúvida, o lugar mais perto da escola da criança é o melhor palpite (e ela confere)
    k.ponto = k.opcoes.reduce((a, b) => (distEscola(b, s.ponto) < distEscola(a, s.ponto) ? b : a));
    k.como = "nome";
    achadas += 1;
  }
  s.procurando = null;
  if (achadas) mexeu(s);
  desenhar();
  anunciar(s.erroLugares ? "Não consegui baixar os nomes de lugar do município." :
    `${plural(achadas, "criança localizada", "crianças localizadas")} pelo nome do lugar no endereço.`);
}

// ---------- anúncios para leitor de tela (região fixa: recriada a cada desenho, não seria lida) ----------

let anunciador: HTMLElement | null = null;

function anunciar(t: string): void {
  if (!anunciador) {
    anunciador = h("p", { class: "sr", role: "status", "aria-live": "polite" });
    document.body.append(anunciador);
  }
  anunciador.textContent = "";
  setTimeout(() => { if (anunciador) anunciador.textContent = t; }, 50);
}

function resumoArquivo(s: Estado, a: Arquivo): HTMLElement {
  const linhas = a.planilha.abas[a.aba].linhas;
  const cab = linhas[a.mapa.cabecalho] ?? [];
  const exemplo = (i: number) => {
    for (let k = a.mapa.cabecalho + 1; k < linhas.length && k < a.mapa.cabecalho + 40; k++) if (linhas[k][i]) return linhas[k][i];
    return "";
  };
  const tipo = a.perfil === "i-Educar" ? "exportação do i-Educar" : a.planilha.formato === "csv" ? "planilha em CSV"
    : a.planilha.formato === "ods" ? "planilha do LibreOffice" : "planilha do Excel";
  const usadas: [Papel, number][] = [
    ...a.mapa.endereco.map((i): [Papel, number] => ["endereco", i]),
    ...(["cidade", "uf", "lat", "lon", "coord", "escola", "inep", "id"] as const)
      .filter((p) => a.mapa[p] !== null).map((p): [Papel, number] => [p, a.mapa[p] as number]),
  ];
  const ign = ignoradas(cab, a.mapa);
  const opcoesId = [...new Set([...(a.mapa.id !== null ? [a.mapa.id] : []), ...a.nomes])];
  const escolhaId = h("select", { id: "sec-id" },
    h("option", { value: "" }, "Só o número da linha"),
    opcoesId.map((i) => h("option", { value: String(i), selected: a.mapa.id === i }, cab[i])));
  escolhaId.addEventListener("change", () => {
    const v = escolhaId.value;
    usarAba(s, a.nome, a.planilha, a.aba, { ...a.mapa, id: v === "" ? null : Number(v) });
  });
  const abas = a.planilha.abas.length > 1 ? h("p", null, h("label", { for: "sec-aba" }, "Aba da planilha: "),
    (() => {
      const sel = h("select", { id: "sec-aba" }, a.planilha.abas.map((x, i) =>
        h("option", { value: String(i), selected: i === a.aba }, `${x.nome} (${plural(Math.max(0, x.linhas.length - 1), "linha", "linhas")})`)));
      sel.addEventListener("change", () => usarAba(s, a.nome, a.planilha, Number(sel.value)));
      return sel;
    })()) : null;
  const semEndereco = !a.mapa.endereco.length && a.mapa.lat === null && a.mapa.coord === null;
  return h("div", { class: "sec-arquivo" },
    h("p", { id: "sec-resumo-arquivo", tabindex: -1 }, h("b", null, a.nome), ` · ${tipo}, ${plural(a.todas.length, "linha com dados", "linhas com dados")}.`),
    abas,
    semEndereco ? h("p", { class: "aviso" }, "Não achei coluna de endereço nem de coordenada. Confira se a primeira linha tem os " +
      "nomes das colunas (Endereço, Logradouro, Bairro, Latitude...).") : null,
    h("div", { class: "tabela-rolagem" }, h("table", { class: "quadro sec-colunas" },
      h("caption", null, "Colunas que a página usa"),
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Para"), h("th", { scope: "col" }, "Coluna da planilha"), h("th", { scope: "col" }, "Exemplo"))),
      h("tbody", null, usadas.map(([p, i]) => h("tr", null, h("td", null, PAPEL_ROTULO[p]), h("td", null, cab[i]), h("td", null, exemplo(i))))))),
    h("p", null, h("label", { for: "sec-id" }, "Para reconhecer cada criança na tela, mostrar: "), escolhaId),
    ign.length ? h("p", { class: "sec-ignoradas" }, `Ignoradas (não entram na conta, no trabalho salvo nem nos arquivos baixados): ${ign.join(", ")}.`) : null,
    a.escolas.length > 1 || (a.escolas.length === 1 && !a.escolas[0].sugerida) ? escolhaDeEscolas(s, a) : null,
    s.casas ? h("p", null, h("b", null, plural(s.casas.length, "criança", "crianças")), " desta escola na lista.") : null);
}

function escolhaDeEscolas(s: Estado, a: Arquivo): HTMLElement {
  return h("fieldset", { class: "sec-escolas-plan" },
    h("legend", null, a.escolas.length > 1 ? `A planilha tem alunos de ${a.escolas.length} escolas. Marque as que são a ${nomeEscola(s.escola.n)}:`
      : `A planilha tem alunos de uma escola só, e o nome dela não parece o da ${nomeEscola(s.escola.n)}. Confira se é a planilha certa:`),
    a.escolas.map((x, i) => {
      const caixaMarca = h("input", { type: "checkbox", id: `sec-ep-${i}`, checked: s.marcadas.has(x.valor) });
      caixaMarca.addEventListener("change", () => {
        if (caixaMarca.checked) s.marcadas.add(x.valor);
        else s.marcadas.delete(x.valor);
        aplicarEscolas(s);
        desenhar();
      });
      return h("p", null, caixaMarca, h("label", { for: `sec-ep-${i}` }, ` ${x.valor} (${plural(x.n, "aluno", "alunos")})`));
    }));
}

// ---------- 3. onde as crianças moram ----------

function passoCasas(s: Estado): HTMLElement {
  if (!s.casas) return passo(3, "Onde as crianças moram", false, h("p", null, "Depois de abrir a lista dos alunos."), mapa!.el);
  const cs = s.casas;
  const dentro = cs.filter((k) => !k.fora);
  const conta = (c: Como) => dentro.filter((k) => k.como === c).length;
  const faltam = dentro.filter((k) => !k.ponto).length;
  const fora = cs.length - dentro.length;
  const conferir = cs.filter((k) => aConferir(k, s.ponto)).length;
  const lista = (s.filtro === "conferir" ? cs.map((k, i) => [k, i] as const).filter(([k]) => aConferir(k, s.ponto))
    : cs.map((k, i) => [k, i] as const));
  const aba = (f: Estado["filtro"], t: string) => h("button", { type: "button", class: "sec-aba", "aria-pressed": String(s.filtro === f),
    onclick: () => { s.filtro = f; desenhar(); } }, t);
  return passo(3, "Onde as crianças moram", true,
    s.procurando ? h("p", { class: "sec-status" }, s.procurando) : null,
    s.erroLugares ? h("p", { class: "aviso" }, "Não consegui baixar os nomes de lugar do município (a internet caiu?). ",
      h("button", { type: "button", class: "botao secundario sec-mini", id: "sec-lugares-de-novo", onclick: () => void localizarPorNome(s) },
        "Tentar de novo")) : null,
    h("ul", { class: "sec-contas" },
      h("li", null, h("b", null, mil(conta("planilha"))), " pela coordenada da planilha"),
      h("li", null, h("b", null, mil(conta("nome"))), " pelo nome do lugar no endereço"),
      h("li", null, h("b", null, mil(conta("mapa"))), conta("mapa") === 1 ? " marcada no mapa" : " marcadas no mapa"),
      h("li", { class: faltam ? "sec-falta" : "" }, h("b", null, mil(faltam)), " sem localização"),
      fora ? h("li", null, h("b", null, mil(fora)), fora === 1 ? " deixada de fora" : " deixadas de fora") : null),
    conta("nome") ? h("p", null, "Pelo nome do lugar, a página acha o povoado, o córrego ou a rua, não a casa: costuma errar " +
      "algumas centenas de metros, às vezes alguns quilômetros. Quando o nome existe em mais de um lugar do município, ela " +
      "marca o mais perto da escola e pede que você confira.") : null,
    conferir ? h("p", null, h("b", null, `${plural(conferir, "criança pede", "crianças pedem")} conferência`), " (sem localização, " +
      "em dúvida entre lugares, longe da escola ou com coordenada repetida). Para marcar no mapa, clique em \u201cMarcar no mapa\u201d " +
      "e depois no lugar da casa: quem conhece a região marca em segundos. Esc cancela.")
      : h("p", null, "Nenhuma criança pede conferência. Se quiser, olhe a lista inteira em \u201cTodas\u201d."),
    s.desfazer ? h("p", null, h("button", { type: "button", class: "botao secundario sec-mini", id: "sec-desfazer", onclick: desfazer },
      `Desfazer a última marcação (${rotuloCasa(s.casas[s.desfazer.i]).toLowerCase()})`)) : null,
    h("div", { class: "sec-casas-area" },
      mapa!.el,
      h("div", { class: "sec-casas-lado" },
        h("div", { class: "sec-abas", role: "group", "aria-label": "Mostrar" },
          aba("conferir", `A conferir (${conferir})`), aba("todas", `Todas (${cs.length})`)),
        lista.length ? h("ol", { class: "sec-casas" }, lista.slice(0, s.limite).map(([k, i]) => itemCasa(s, k, i)))
          : h("p", null, s.filtro === "conferir" ? "Nada a conferir." : "Nenhuma criança."),
        lista.length > s.limite ? h("p", null, `Mostrando ${mil(s.limite)} de ${mil(lista.length)}. `,
          h("button", { type: "button", class: "botao secundario sec-mini", id: "sec-mais", onclick: () => { s.limite += 300; desenhar(); } },
            "Mostrar mais 300")) : null)),
    guardar(s));
}

/** Salvar o trabalho a qualquer momento (não só depois do cálculo), com o cuidado com o computador compartilhado. */
function guardar(s: Estado): HTMLElement {
  return h("div", { class: "sec-guardar" },
    h("p", { class: "sec-nota" }, h("b", null, "O trabalho salvo e a lista por criança têm o endereço e a localização de cada criança. "),
      "Guarde como guarda a planilha de matrícula e não publique. O navegador salva na pasta Downloads: se o computador " +
      "é compartilhado, mova o arquivo para a pasta da Secretaria ou apague-o de lá ao terminar."),
    h("p", null, h("button", { type: "button", class: "botao secundario", id: "sec-salvar", onclick: () => salvarTrabalho(s) },
      "Salvar o trabalho para continuar depois")));
}

const LETRAS = "ABCDEFGHIJ";

function comoFoi(k: Casa): string {
  if (k.fora) return `deixada de fora (${k.fora})`;
  if (!k.ponto) {
    return k.nivel === "não achado" ? "sem localização: o endereço não tem nome de lugar conhecido no município"
      : k.nivel === "sem índice" ? "sem localização: não há índice de lugares para a cidade da planilha" : "sem localização";
  }
  if (k.como === "planilha") return k.ok && k.suspeita ? "pela coordenada da planilha, conferida por você" : "pela coordenada da planilha";
  if (k.como === "mapa") return "marcada no mapa";
  const ressalva = k.achado ? `; achado como \u201c${k.achado}\u201d, escrito diferente` : "";
  const cidade = k.nivel?.includes(OUTRA_CIDADE) ? "; a cidade da planilha não foi reconhecida e a busca foi no município da escola" : "";
  if (k.opcoes.length > 1) {
    return (k.ok ? "pelo nome do lugar, escolhido por você" : `em dúvida: ${k.opcoes.length} lugares com esse nome`) + ressalva + cidade;
  }
  return `pelo endereço (${nivelLegivel(k.nivel)}${k.ok ? ", conferido por você" : ""})` + ressalva + cidade;
}

const NIVEIS = new Set(["rua + lugar", "lugar", "rua", "desambiguado", "ambíguo", "não achado", "sem índice"]);
const nivelValido = (n: unknown) => n === null || (typeof n === "string" && NIVEIS.has(nivelBase(n)));

/** O nível do localizador em linguagem do serviço. */
function nivelLegivel(nivel: string | null): string {
  const parecido = nivel?.includes(PARECIDO) ? ", escrito um pouco diferente" : "";
  const outra = nivel?.includes(OUTRA_CIDADE) ? ", no município da escola" : "";
  const base = nivelBase(nivel);
  const t: Record<string, string> = { "rua + lugar": "a rua e a localidade batem", lugar: "nome da localidade",
    rua: "nome da rua ou estrada", desambiguado: "dois nomes do endereço apontam o mesmo lugar", "ambíguo": "nome em mais de um lugar" };
  return (t[base] ?? base) + parecido + outra;
}

function itemCasa(s: Estado, k: Casa, i: number): HTMLElement {
  const longe = k.ponto && !k.ok && longeDaEscola(k.ponto, s.ponto);
  const suspeita = k.ponto && !k.ok && k.suspeita;
  const palpiteNome = k.ponto && !k.ok && k.como === "nome" && k.opcoes.length <= 1 && incerto(k.nivel);
  // id estável em cada botão: depois de redesenhar, o foco volta para o mesmo botão (teclado e leitor de tela)
  const botao = (t: string, nome: string, f: () => void, principal = false, rotulo?: string) =>
    h("button", { type: "button", id: `sec-c${i}-${nome}`, class: principal ? "botao sec-mini" : "botao secundario sec-mini",
      // "Marcar" põe o foco no mapa (setas e Enter marcam): devolvê-lo ao botão faria o Enter apertar o botão de novo
      onclick: () => { f(); if (nome !== "marcar") focarNaFila(i, nome); }, "aria-label": rotulo }, t);
  const palpite = k.opcoes.length > 1 && !k.ok;
  const opcoes = k.opcoes.length > 1 && !k.fora ? h("div", null,
    h("p", { class: "sec-opcoes" },
      h("span", null, palpite ? "Qual destes? " : "Lugar escolhido: "),
      k.opcoes.map((p, j) => {
        const atual = k.ponto !== null && k.ponto[0] === p[0] && k.ponto[1] === p[1];
        const estado = atual ? (k.ok ? "escolhido por você" : "palpite da página, ainda não confirmado") : "";
        return h("button", { type: "button", id: `sec-c${i}-op${j}`, class: `sec-opcao${atual ? (k.ok ? " escolhida" : " palpite") : ""}`,
          "aria-label": `Lugar ${LETRAS[j]}, a ${km(distEscola(p, s.ponto))} km da escola em linha reta${estado ? `: ${estado}` : ""}`,
          onclick: () => { k.ponto = p; k.ok = true; S!.selecionada = i; mapa?.centrar(p, 3); mudou(); focarNaFila(i, `op${j}`); } },
        `${atual && k.ok ? "✓ " : ""}${LETRAS[j]}: ${km(distEscola(p, s.ponto))} km da escola em linha reta`);
      })),
    palpite ? h("p", { class: "sec-nota" }, `Palpite da página: ${LETRAS[k.opcoes.findIndex((p) => k.ponto && p[0] === k.ponto[0] && p[1] === k.ponto[1])]}, ` +
      "o mais perto da escola. Clique numa opção para confirmar, ou marque no mapa.") : null) : null;
  return h("li", { class: `sec-casa${s.selecionada === i ? " selecionada" : ""}`, id: `sec-casa-${i}` },
    h("p", { class: "sec-casa-quem" }, h("b", null, rotuloCasa(k)), ` · ${comoFoi(k)}`),
    h("p", { class: "sec-casa-end" }, k.endereco || "(sem endereço na planilha)", k.cidade && normalizar(k.cidade) !== normalizar(s.escola.m) ? ` · ${k.cidade}` : ""),
    k.notaCoord ? h("p", { class: "sec-nota" }, `Coordenada da planilha não usada: ${k.notaCoord}.`) : null,
    longe ? h("p", { class: "sec-nota" }, "Fica a mais de 25 km da escola em linha reta: confira se é isso mesmo.") : null,
    suspeita ? h("p", { class: "sec-nota" }, `A coordenada ${k.suspeita}. Confira.`) : null,
    opcoes,
    h("p", { class: "sec-casa-acoes" },
      !k.fora ? botao(k.ponto ? "Mudar no mapa" : "Marcar no mapa", "marcar", () => iniciarMarcacao(i), !k.ponto) : null,
      k.ponto && !k.fora ? botao("Ver no mapa", "ver", () => verNoMapa(i)) : null,
      longe || suspeita || palpiteNome ? botao("Está certo", "ok", () => { k.ok = true; mudou(); }) : null,
      k.fora ? botao("Incluir de novo", "incluir", () => { k.fora = null; mudou(); })
        : botao("Deixar de fora", "fora", () => { k.fora = "decisão da Secretaria"; if (s.selecionada === i) pararMarcacao(); mudou(); })));
}

/** Depois de uma ação na fila: o foco fica no mesmo botão; se a criança saiu da fila, vai para a próxima. */
function focarNaFila(i: number, nome: string): void {
  if (document.getElementById(`sec-c${i}-${nome}`)) {
    document.getElementById(`sec-c${i}-${nome}`)!.focus({ preventScroll: true });
    return;
  }
  const itens = [...document.querySelectorAll<HTMLElement>(".sec-casa")];
  const prox = itens.find((x) => Number(x.id.replace("sec-casa-", "")) > i) ?? itens[itens.length - 1];
  const alvo = prox?.querySelector<HTMLElement>("button");
  if (alvo) alvo.focus({ preventScroll: true });
  else document.getElementById("sec-t3")?.focus();
}

function iniciarMarcacao(i: number): void {
  if (!S || !S.casas) return;
  S.selecionada = i;
  const k = S.casas[i];
  const alvo = k.ponto ?? S.ponto;
  mapa?.centrar(alvo, k.ponto ? 1.5 : 6);
  desenhar();
  mapa?.el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  mapa?.modoMarcar(true, `Marcando a ${rotuloCasa(k).toLowerCase()}: ${k.endereco || "sem endereço"}. Clique no lugar da casa ` +
    `(ou mova o mapa com as setas e aperte Enter para marcar o centro). Esc cancela.`);
}

function pararMarcacao(): void {
  if (S) S.selecionada = null;
  mapa?.modoMarcar(false);
}

function marcarAqui(p: Ponto): void {
  if (!S || !S.casas || S.selecionada === null) return;
  const k = S.casas[S.selecionada];
  S.desfazer = { i: S.selecionada, antes: { ponto: k.ponto, como: k.como, opcoes: k.opcoes, ok: k.ok, suspeita: k.suspeita } };
  k.ponto = p;
  k.como = "mapa";
  k.opcoes = [];
  k.ok = true;
  k.suspeita = null;
  anunciar(`${rotuloCasa(k)} marcada no mapa.`);
  // a próxima a conferir, na ordem da planilha: a fila anda sozinha
  const e = S.ponto;
  const prox = S.casas.findIndex((x, j) => j > S!.selecionada! && aConferir(x, e));
  const outra = prox >= 0 ? prox : S.casas.findIndex((x) => aConferir(x, e));
  mudou();
  // a fila anda sozinha só para quem não tem ponto nenhum: um ponto que já existe (palpite, coordenada da
  // planilha) só muda com um clique de propósito em "Mudar no mapa", nunca por um clique solto no mapa
  if (outra >= 0 && !S.casas[outra].ponto) iniciarMarcacao(outra);
  else {
    pararMarcacao();
    if (outra >= 0) verNoMapa(outra);
    else desenhar();
  }
}

function desfazer(): void {
  if (!S?.casas || !S.desfazer) return;
  const { i, antes } = S.desfazer;
  Object.assign(S.casas[i], antes);
  S.desfazer = null;
  pararMarcacao();
  anunciar(`Desfeita a marcação de ${rotuloCasa(S.casas[i]).toLowerCase()}.`);
  mudou();
  document.getElementById(`sec-c${i}-marcar`)?.focus({ preventScroll: true });
}

function cancelarMarcacao(): void {
  if (!S || S.selecionada === null) return;
  const i = S.selecionada;
  pararMarcacao();
  desenhar();
  document.getElementById(`sec-c${i}-marcar`)?.focus({ preventScroll: true });
}

function verNoMapa(i: number): void {
  if (!S || !S.casas) return;
  pararMarcacao();
  S.selecionada = i;
  mapa?.centrar(S.casas[i].ponto!, 1.5);
  desenhar();
  mapa?.el.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/** Algo nas casas ou nos destinos mudou: o resultado calculado fica velho. */
function mudou(): void {
  if (S) mexeu(S);
  desenhar();
}

/** Registra que as casas ou os destinos mudaram: o resultado na tela, e o que estiver sendo calculado, ficam velhos. */
function mexeu(s: Estado): void {
  s.geracao += 1;
  if (s.medidas) s.velho = true;
}

function atualizarMapa(enquadrar = false): void {
  if (!S || !mapa) return;
  const ms: Marca[] = [{ p: S.ponto, tipo: "escola" }];
  S.escolhidas.forEach((c, i) => {
    const d = S!.destinos.find((x) => x.r.c === c);
    if (d?.p) ms.push({ p: d.p, tipo: "receptora", rotulo: String(i + 1) });
  });
  (S.casas ?? []).forEach((k, i) => {
    if (k.ponto && !k.fora) {
      ms.push({ p: k.ponto, tipo: aConferir(k, S!.ponto) ? "casa-conferir" : "casa", destaque: S!.selecionada === i });
    }
    // a criança selecionada, em dúvida: os lugares possíveis com a letra dos botões
    if (S!.selecionada === i && k.opcoes.length > 1) k.opcoes.forEach((p, j) => ms.push({ p, tipo: "candidato", rotulo: LETRAS[j] }));
  });
  mapa.marcas(ms);
  if (enquadrar) mapa.enquadrar(ms.map((m) => m.p), 1.5);
}

// ---------- 4. para qual escola ----------

function passoDestinos(s: Estado): HTMLElement {
  const cheio = s.escolhidas.length >= MAX_RECEPTORAS;
  const daFicha = s.destinos.some((d) => !d.extra);
  return passo(4, "Para qual escola iriam", Boolean(s.casas),
    h("p", null, daFicha
      ? "As escolas mais perto que oferecem as etapas desta, pela ficha. A página marcou a mais perto. Se a proposta de " +
        `fechamento indica outra escola, marque-a aqui ou procure-a logo abaixo. Marque até ${MAX_RECEPTORAS} para comparar.`
      : "A ficha desta escola não tem escolas receptoras calculadas (sem estrada mapeada até elas). Procure abaixo a escola " +
        "que a proposta de fechamento indica; sem nenhuma, a página mostra só a distância de hoje."),
    s.destinos.length ? h("ul", { class: "sec-destinos" }, s.destinos.map((d, i) => {
      const marcada = s.escolhidas.includes(d.r.c);
      const caixaMarca = h("input", { type: "checkbox", id: `sec-d-${d.r.c}`, checked: marcada, disabled: (!marcada && cheio) || !d.p });
      caixaMarca.addEventListener("change", () => {
        s.escolhidas = caixaMarca.checked ? [...s.escolhidas, d.r.c] : s.escolhidas.filter((c) => c !== d.r.c);
        mudou();
      });
      const n = s.escolhidas.indexOf(d.r.c);
      const etapas = (d.r.etapas ?? []).length && !recebeTodas(d.r, s.escola) ? " · não oferece todas as etapas desta" : "";
      const onde = d.extra
        ? ` · ${d.r.m ?? ""} · escolhida pela Secretaria${d.p ? ` · ${kmTxt(haversineKm(s.ponto[0], s.ponto[1], d.p[0], d.p[1]))} em linha reta desta escola` : ""}`
        : ` · ${kmTxt(d.r.km / 2)} pela estrada a partir desta escola`;
      return h("li", null, caixaMarca, h("label", { for: `sec-d-${d.r.c}` },
        n >= 0 ? h("span", { class: "sec-rec-num" }, String(n + 1)) : null,
        ` ${nomeEscola(d.r.n)}`, h("span", { class: "sec-rec-info" },
          ` · ${d.r.rural ? "rural" : "urbana"}${onde}${etapas}${d.p ? "" : " · sem coordenada pública"}`)),
        d.extra ? h("button", { type: "button", class: "botao-texto sec-tirar", id: `sec-tirar-${d.r.c}`, "aria-label": `Tirar ${nomeEscola(d.r.n)} da lista`,
          onclick: () => tirarDestino(s, i) }, "tirar da lista") : null);
    })) : null,
    outraEscola(s));
}

/** A busca de outra escola: o campo e a lista de achadas são desenhados aqui, sem redesenhar a página a cada letra. */
function outraEscola(s: Estado): HTMLElement {
  const uf = Math.floor(s.escola.c / 1_000_000);
  const saida = h("div", { id: "sec-outra-res", class: "sec-outra-res" });
  const campo = h("input", { type: "search", id: "sec-outra", autocomplete: "off", value: s.buscaDestino,
    "aria-describedby": "sec-outra-ajuda", "aria-controls": "sec-outra-res" }) as HTMLInputElement;
  let vez = 0;
  const procurar = async () => {
    const minha = ++vez;
    const q = s.buscaDestino.trim();
    if (q.length < 3) {
      saida.replaceChildren(q ? h("p", { class: "sec-ajuda" }, "Escreva ao menos 3 letras ou 4 números.") : "");
      return;
    }
    saida.replaceChildren(h("p", { class: "sec-ajuda" }, "Procurando..."));
    let achadas: Achada[];
    try {
      const [lista, coords] = await Promise.all([escolasDaUf(uf), coordsUf.get(uf) ?? Promise.resolve({} as Record<string, [number, number]>)]);
      const excluir = new Set([s.escola.c, ...s.destinos.map((d) => d.r.c)]);
      achadas = buscarEscolas(lista, q, { municipio: s.escola.m, excluir, km: (c) => {
        const p = coords[String(c)];
        return p ? haversineKm(s.ponto[0], s.ponto[1], p[0], p[1]) : null;
      } });
    } catch {
      if (minha === vez) saida.replaceChildren(h("p", { class: "aviso" }, "Não consegui baixar a lista de escolas. Confira a internet e escreva de novo."));
      return;
    }
    if (minha !== vez) return; // a pessoa já escreveu outra coisa
    const faltamEtapas = (e: EscolaDaUf) => Object.keys(s.escola.e).filter((x) => !e.etapas.includes(x)).map((x) => ETAPA_ROTULO[x] ?? x);
    saida.replaceChildren(achadas.length ? h("ul", { class: "sec-outra-lista" }, achadas.map((a) => {
      const faltam = faltamEtapas(a.e);
      return h("li", null, h("button", { type: "button", class: "botao secundario", onclick: () => void usarOutra(s, a.e) }, "Usar esta"),
        ` ${nomeEscola(a.e.n)}`, h("span", { class: "sec-rec-info" },
          ` · ${a.e.m} · ${a.e.rural ? "rural" : "urbana"} · código ${a.e.c}` +
          (a.km !== null ? ` · ${kmTxt(a.km)} em linha reta desta escola` : "") + (faltam.length ? ` · não oferece ${listaPt(faltam)}` : "")));
    })) : h("p", { class: "sec-ajuda" }, `Nenhuma escola pública ativa de ${UF_NOME[s.escola.uf] ?? s.escola.uf} com esse nome ou código.`));
    anunciar(achadas.length ? `${plural(achadas.length, "escola achada", "escolas achadas")}.` : "Nenhuma escola achada.");
  };
  campo.addEventListener("input", () => {
    s.buscaDestino = campo.value;
    void procurar();
  });
  if (s.buscaDestino.trim()) void procurar();
  return h("div", { class: "sec-outra" },
    h("label", { for: "sec-outra" }, "A escola da proposta não está na lista? Procure pelo nome ou pelo código INEP:"),
    campo,
    h("p", { id: "sec-outra-ajuda", class: "sec-ajuda" }, `Entre as escolas públicas ativas de ${UF_NOME[s.escola.uf] ?? s.escola.uf}, ` +
      "pelo Censo Escolar do INEP; as do mesmo município aparecem primeiro."),
    saida);
}

async function usarOutra(s: Estado, e: EscolaDaUf): Promise<void> {
  const d = await destinoExtra(e, s.escola.uf);
  if (S !== s) return;
  const nome = nomeEscola(e.n);
  if (!d.p) {
    anunciar(`${nome} não tem coordenada pública no Catálogo de Escolas do INEP, e sem ela não dá para medir a estrada.`);
    return;
  }
  if (!s.destinos.some((x) => x.r.c === e.c)) s.destinos.push(d);
  const cabe = s.escolhidas.length < MAX_RECEPTORAS;
  if (cabe && !s.escolhidas.includes(e.c)) s.escolhidas.push(e.c);
  s.buscaDestino = "";
  mudou();
  document.getElementById(`sec-d-${e.c}`)?.focus();
  anunciar(cabe ? `${nome} entrou na lista e foi marcada para comparar.`
    : `${nome} entrou na lista sem marcar: já há ${MAX_RECEPTORAS} escolas marcadas. Desmarque uma para comparar esta.`);
}

function tirarDestino(s: Estado, i: number): void {
  const [d] = s.destinos.splice(i, 1);
  s.escolhidas = s.escolhidas.filter((c) => c !== d.r.c);
  mudou();
  document.getElementById("sec-outra")?.focus();
  anunciar(`${nomeEscola(d.r.n)} saiu da lista.`);
}

// ---------- 5. o resultado ----------

function passoResultado(s: Estado): HTMLElement {
  const prontas = (s.casas ?? []).filter((k) => k.ponto && !k.fora);
  if (!s.casas || !prontas.length) {
    return passo(5, "O resultado", false, h("p", null, "Depois de localizar ao menos uma criança."));
  }
  const botao = h("button", { type: "button", class: "botao", disabled: Boolean(s.calculando || s.procurando),
    onclick: () => void calcular(s) }, s.medidas ? "Calcular de novo" : "Calcular as distâncias");
  const faltam = s.casas.filter((k) => !k.ponto && !k.fora).length;
  const palpites = naoConferidas(s).length;
  return passo(5, "O resultado", true,
    faltam ? h("p", { class: "aviso" }, `${plural(faltam, "criança está", "crianças estão")} sem localização e ${faltam === 1 ? "fica" : "ficam"} de ` +
      "fora da conta. Localize no passo 3 ou deixe de fora de propósito.") : null,
    palpites ? h("p", { class: "aviso" }, `${plural(palpites, "criança ainda não conferida entra", "crianças ainda não conferidas entram")} ` +
      "na conta com o palpite da página (lugar em dúvida, longe da escola ou coordenada repetida). O impresso diz quantas. " +
      "Confira no passo 3 para o número ficar firme.") : null,
    h("p", { class: "sec-acoes" }, botao, s.calculando ? h("span", { class: "sec-status" }, ` ${s.calculando}`)
      : s.procurando ? h("span", { class: "sec-status" }, " Espere a busca dos nomes de lugar terminar.") : null),
    s.erroCalculo ? h("p", { class: "aviso", role: "alert" }, s.erroCalculo) : null,
    // resultado velho não aparece: o impresso sairia com números que não batem com a tela
    s.medidas && s.velho ? h("p", { class: "aviso" }, "Você mudou as casas ou as escolas depois do cálculo. Calcule de novo para " +
      "ver o resultado e imprimir.") : null,
    s.medidas && !s.velho ? resultado(s) : null);
}

async function calcular(s: Estado): Promise<void> {
  // a fotografia do clique: as casas (com o ponto de agora), os destinos e a geração. A técnica pode continuar
  // mexendo enquanto o worker mede; o resultado volta para AS MESMAS casas e só aparece se nada mudou no meio
  const geracao = s.geracao;
  const casas = s.casas!.filter((k) => k.ponto && !k.fora);
  const pontos = casas.map((k) => [k.ponto![0], k.ponto![1]] as [number, number]);
  const destinos = s.escolhidas.map((c) => s.destinos.find((d) => d.r.c === c)!).filter((d) => d.p);
  s.calculando = "Preparando o mapa das estradas...";
  s.erroCalculo = null;
  desenhar();
  try {
    const ok = await prepararArea([s.ponto, ...destinos.map((d) => d.p!), ...casas.map((k) => k.ponto!)], 5);
    if (!ok) throw new Error("sem o mapa das estradas");
    s.calculando = "Medindo as estradas...";
    desenhar();
    const de = async (origem: Ponto) =>
      (await trabalhador().pedir<{ rotas: Rota[] }>({ tipo: "rotas", origem, destinos: pontos })).rotas;
    const hoje = await de(s.ponto);
    const depois: Rota[][] = [];
    for (const d of destinos) depois.push(await de(d.p!));
    // números públicos das escolas (não dependem da lista): sem internet agora, o resto do impresso sai assim mesmo
    const codigos = [s.escola.c, ...destinos.map((d) => d.r.c)];
    const [rd, cd] = await Promise.all([rendimento(codigos).catch(() => "falhou" as const),
      capacidade(codigos).catch(() => "falhou" as const)]);
    if (S !== s) return;
    const porCasa = new Map<Casa, Medidas>();
    casas.forEach((k, j) => porCasa.set(k, { hoje: hoje[j], depois: depois.map((r) => r[j]) }));
    s.medidas = (s.casas ?? []).map((k) => porCasa.get(k) ?? (null as unknown as Medidas));
    s.medidasDestinos = destinos.map((d) => d.r.c);
    s.medidasRendimento = rd;
    s.medidasCapacidade = cd;
    s.velho = s.geracao !== geracao;
    s.calculando = null;
    anunciar(s.velho ? "Você mudou a lista durante o cálculo: calcule de novo para ver o resultado."
      : "Resultado pronto. A partir daqui nada precisa da internet: se quiser, desligue-a e confira.");
  } catch (e) {
    s.calculando = null;
    s.erroCalculo = `Não deu certo: ${e instanceof Error ? e.message : e}. Religue a internet e clique de novo; não recarregue a página.`;
    anunciar(s.erroCalculo);
  }
  desenhar();
  if (!s.calculando && !s.erroCalculo && !s.velho) document.getElementById("sec-t5")?.scrollIntoView({ block: "start", behavior: "smooth" });
}

/** Crianças que entram na conta com localização ainda não conferida (palpite da página). */
function naoConferidas(s: Estado): Casa[] {
  return (s.casas ?? []).filter((k) => k.ponto && aConferir(k, s.ponto));
}

function resultado(s: Estado): HTMLElement {
  const casas = s.casas!;
  const ms = s.medidas!;
  const idx = casas.map((_, i) => i).filter((i) => ms[i]);
  const destinos = s.medidasDestinos.map((c) => s.destinos.find((d) => d.r.c === c)!).filter(Boolean);
  const rHoje = resumir(idx.map((i) => ms[i].hoje.km));
  const rDepois = destinos.map((_, j) => resumir(idx.map((i) => ms[i].depois[j]?.km ?? null)));
  return h("div", { class: "sec-resultado" },
    papel(s, idx.length, rHoje, destinos, rDepois, idx),
    h("p", { class: "sec-acoes nao-imprime" },
      h("button", { type: "button", class: "botao", onclick: () => window.print() }, "Imprimir para o processo"),
      h("button", { type: "button", class: "botao secundario", onclick: () => baixarCsv(s, destinos) }, "Baixar a lista por criança")),
    h("p", { class: "sec-nota nao-imprime" }, "A lista por criança tem o endereço e a localização de cada criança: guarde como " +
      "guarda a planilha de matrícula, não publique, e tire da pasta Downloads se o computador é compartilhado. Para continuar " +
      "outro dia, use “Salvar o trabalho”, no passo 3."),
    tabelaCriancas(s, idx, destinos));
}

/** O que vai para o processo: só faixas, sem pontos e sem máximo. Contagens exatas (Iúri, 10/12: o documento é da
 * Secretaria, no processo dela; a supressão "menos de 5" era desfazível por subtração do total). */
/** A frase no lugar da mediana quando há poucas crianças com rota na coluna. */
function poucas(comRota: number, total: number): string {
  const porque = `Com menos de ${MIN_GRUPO}, o resumo não mostra a distância típica: uma criança a mais ou a menos a muda ` +
    "muito. Veja a tabela.";
  return comRota === 0 ? "nenhuma criança tem rota pela estrada mapeada; veja a tabela."
    : comRota === total ? `${plural(total, "criança, com rota", "crianças, todas com rota")} pela estrada mapeada. ${porque}`
    : `só ${plural(comRota, "criança tem", "crianças têm")} rota pela estrada mapeada. ${porque}`;
}

function papel(s: Estado, n: number, rHoje: Resumo, destinos: Destino[], rDepois: Resumo[], idx: number[]): HTMLElement {
  const e = s.escola;
  const hoje = new Date().toLocaleDateString("pt-BR");
  const comoMapa = idx.filter((i) => s.casas![i].como === "mapa").length;
  const comoNome = idx.filter((i) => s.casas![i].como === "nome").length;
  const comoPlanilha = idx.length - comoMapa - comoNome;
  const foraDaConta = s.casas!.length - idx.length;
  const linhaFaixa = (rotulo: string, k: number) =>
    h("tr", null, h("th", { scope: "row" }, rotulo), h("td", null, mil(rHoje.porFaixa[k])),
      ...rDepois.map((r) => h("td", null, mil(r.porFaixa[k]))));
  // "metade tem ATÉ x": o x arredonda para CIMA (para baixo, a frase ficaria falsa: mediana 12,5 viraria "até 12");
  // "um quarto tem x OU MAIS": o x arredonda para baixo e a frase vale também com empate
  const ate = (x: number) => `${Math.max(1, Math.ceil(x))} km`;
  const semRota = (r: Resumo) => (r.semRota ? mil(r.semRota) : "0");
  const mais10 = destinos.map((_, j) => idx.filter((i) => (aumento(s.medidas![i], j) ?? 0) >= 10).length);
  // com rota até a escola de hoje e sem rota até a de destino: não cabem no "10 km a mais", ditas à parte
  const perdem = destinos.map((_, j) => idx.filter((i) => s.medidas![i].hoje.km !== null && (s.medidas![i].depois[j]?.km ?? null) === null).length);
  const palpites = idx.filter((i) => aConferir(s.casas![i], s.ponto)).length;
  // mais da metade do caminho em estrada de chão (o dado vem da malha: estradas marcadas como de terra)
  const chao = (r: (i: number) => Rota | undefined) => idx.filter((i) => {
    const x = r(i);
    return x?.km && x.chao !== null && x.chao !== undefined && x.chao > x.km / 2;
  }).length;
  const chaoHoje = chao((i) => s.medidas![i].hoje);
  const chaoDepois = destinos.map((_, j) => chao((i) => s.medidas![i].depois[j]));
  // tempo de ônibus escolar, com as velocidades declaradas da ficha (grafo.py): mediana e quem passa de 1 e de 2 horas
  const minHoje = resumir(idx.map((i) => s.medidas![i].hoje.min));
  const minDepois = destinos.map((_, j) => resumir(idx.map((i) => s.medidas![i].depois[j]?.min ?? null)));
  const cercaDe = (r: Resumo) => (r.mediana === null ? "" : ` (cerca de ${horas(r.mediana)} de ônibus)`);
  const acima = (r: (i: number) => Rota | undefined, min: number) => idx.filter((i) => (r(i)?.min ?? 0) > min).length;
  const linhaTempo = (rotulo: string, min: number) => h("tr", null, h("th", { scope: "row" }, rotulo),
    h("td", null, mil(acima((i) => s.medidas![i].hoje, min))),
    ...destinos.map((_, j) => h("td", null, mil(acima((i) => s.medidas![i].depois[j], min)))));
  const etapasFaltam = (d: Destino) => Object.keys(e.e).filter((x) => !(d.r.etapas ?? []).includes(x)).map((x) => ETAPA_ROTULO[x] ?? x);
  return h("section", { class: "sec-papel", "aria-labelledby": "sec-papel-t" },
    h("h3", { id: "sec-papel-t" }, `Distância entre a casa e a escola: ${nomeEscola(e.n)}`),
    h("p", { class: "sec-papel-sub" }, `${e.m}/${e.uf} · código INEP ${e.c} · calculado em ${hoje} pela Secretaria, com o Escola em Pauta`),
    h("p", null, `${plural(n, "criança considerada", "crianças consideradas")}. Como a casa foi localizada: ` +
      // contagens de MÉTODO saem exatas: não apontam casa nenhuma e são o que dá defesa ao resumo (a supressão
      // "menos de 5" fica nas faixas de distância, que poderiam apontar)
      [comoPlanilha ? `pela coordenada da planilha da Secretaria (${mil(comoPlanilha)})` : "",
        comoNome ? `pelo nome do lugar no endereço, com o Cadastro Nacional de Endereços do IBGE (${mil(comoNome)})` : "",
        comoMapa ? `marcada no mapa por quem conhece a região (${mil(comoMapa)})` : ""].filter(Boolean).join("; ") +
      ". Distância por dia, ida e volta, pela estrada mapeada entre a casa e a escola." +
      (palpites ? ` Destas, ${mil(palpites)} com localização ainda não conferida pela Secretaria.` : "")),
    destinos.length ? h("p", null, `Escola${destinos.length > 1 ? "s" : ""} que receberia${destinos.length > 1 ? "m" : ""} as ` +
      `crianças, escolhida${destinos.length > 1 ? "s" : ""} pela Secretaria para comparar: ` + destinos.map((d, j) => {
        const faltam = (d.r.etapas ?? []).length ? etapasFaltam(d) : [];
        return `(${j + 1}) ${nomeEscola(d.r.n)}, ${d.r.rural ? "rural" : "urbana"}` +
          (faltam.length ? `, não oferece ${listaPt(faltam)}` : "");
      }).join("; ") + ".") : null,
    foraDaConta ? h("p", null, `Da lista da Secretaria, ${plural(foraDaConta, "criança não entrou", "crianças não entraram")} na conta` +
      ` (sem localização ou ${foraDaConta === 1 ? "deixada" : "deixadas"} de fora pela Secretaria).`) : null,
    // a mediana de cada coluna só com MIN_GRUPO crianças COM ROTA nela (com 2 de 12, "metade das crianças" mentiria)
    h("ul", null,
      h("li", null, `Hoje, até a ${nomeEscola(e.n)}: ` + (rHoje.mediana === null || rHoje.n < MIN_GRUPO ? poucas(rHoje.n, n)
        : `metade ${rHoje.n < n ? `das ${mil(rHoje.n)} crianças com rota pela estrada mapeada` : "das crianças"} tem até ` +
          `${ate(rHoje.mediana)} de estrada por dia${cercaDe(minHoje)}.`)),
      destinos.map((d, j) => h("li", null, `Se forem para a ${nomeEscola(d.r.n)} (${j + 1}): ` +
        (rDepois[j].mediana === null || rDepois[j].n < MIN_GRUPO ? poucas(rDepois[j].n, n)
          : `metade${rDepois[j].n < n ? ` das ${mil(rDepois[j].n)} com rota pela estrada mapeada` : ""} teria até ` +
            `${ate(rDepois[j].mediana!)} de estrada por dia${cercaDe(minDepois[j])}` +
            (rDepois[j].p75 !== null && rDepois[j].p75! >= 1 ? `, e um quarto delas ${kmTxt(rDepois[j].p75!)} ou mais` : "") + ".") +
        ` ${mais10[j] ? plural(mais10[j], "criança passaria", "crianças passariam") : "Nenhuma criança passaria"} a ter pelo menos 10 km a mais por dia` +
        (perdem[j] ? `, e ${plural(perdem[j], "ficaria", "ficariam")} sem rota pela estrada mapeada` : "") + "."))),
    h("div", { class: "tabela-rolagem" }, h("table", { class: "quadro" },
      h("caption", null, "Crianças por faixa de distância por dia (ida e volta)"),
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Por dia"), h("th", { scope: "col" }, "Hoje"),
        ...destinos.map((d, j) => h("th", { scope: "col" }, `Se for para a escola ${j + 1} (${nomeEscola(d.r.n)})`)))),
      h("tbody", null, ROTULO_FAIXA.map((t, k) => linhaFaixa(t, k)),
        h("tr", null, h("th", { scope: "row" }, "Sem rota pela estrada mapeada"), h("td", null, semRota(rHoje)),
          ...rDepois.map((r) => h("td", null, semRota(r)))),
        h("tr", { class: "sec-total" }, h("th", { scope: "row" }, "Total"), h("td", null, mil(n)), ...rDepois.map(() => h("td", null, mil(n)))),
        h("tr", null, h("th", { scope: "row" }, "Com mais da metade do caminho em estrada de chão"),
          h("td", null, mil(chaoHoje)), ...chaoDepois.map((c) => h("td", null, mil(c)))),
        linhaTempo("Com mais de 1 hora de ônibus por dia", 60),
        linhaTempo("Com mais de 2 horas de ônibus por dia", 120)))),
    capacidadePapel(e, destinos, n, s.medidasCapacidade),
    percursoPapel(e, destinos, s.medidasRendimento),
    h("p", { class: "sec-papel-metodo" }, "Como foi medido: o caminho mais rápido pelo mapa de estradas do OpenStreetMap " +
      "(colaboradores do OpenStreetMap), da estrada mais perto da casa à estrada mais perto da escola, ida e volta. É a base " +
      "do caminho do ônibus: o transporte escolar passa por outras casas e quase sempre faz o caminho maior (pode haver " +
      "estrada mais curta e mais lenta). O tempo é o de um ônibus escolar sem paradas, com " +
      "velocidade por tipo de estrada (no asfalto, de 15 a 80 km/h; na estrada de chão, de 10 a 35 km/h, conforme o piso); " +
      "é o menor tempo de ônibus, e quem vai a pé ou de barco leva outro tempo. “Estrada de chão”: como está marcada no mapa, que nem sempre diz. “Sem rota”: casa ou escola a mais de 1 km da estrada " +
      "mapeada, ou sem ligação por estrada (travessia de rio, por exemplo). A localização pelo nome do lugar aponta o " +
      "povoado, o córrego ou a rua, não a casa, e costuma errar algumas centenas de metros. Os endereços e a localização das crianças ficaram no computador da Secretaria."),
    h("p", { class: "sec-papel-metodo" }, "Escola em Pauta: ferramenta não oficial, feita por estudantes da FIAP. " +
      "Confira os números antes de usar numa decisão."));
}

/** Percurso do aluno (PL 3.091/2024, art. 4º, III) no impresso: os números públicos da escola e dos destinos, por
 * etapa, como na ficha. Não usa a lista de alunos. */
/** O tamanho da escola e dos destinos (PL 3.091/2024, art. 4º, I), com as crianças DESTA lista chegando a cada
 * destino: aqui a Secretaria sabe quantas são, e a conta não precisa das etapas do Censo. */
function capacidadePapel(e: Escola, destinos: Destino[], n: number, cd: DocCapacidade | null | "falhou"): HTMLElement | null {
  if (cd === null || !destinos.length) return null;
  const titulo = h("h4", null, "Turmas, salas e docentes, pelo Censo Escolar");
  if (cd === "falhou") {
    return h("div", { class: "sec-capacidade" }, titulo, h("p", null, "Não foi possível baixar estes números no cálculo. " +
      "Com internet, calcule de novo."));
  }
  const linhas: LinhaQuadro<Destino>[] = [{ escola: null, c: e.c, n: e.n, cap: cd.escolas[String(e.c)], chegam: 0, etapas: [] },
    ...destinos.map((d) => ({ escola: d, c: d.r.c, n: d.r.n, cap: cd.escolas[String(d.r.c)], chegam: n, etapas: [] }))];
  return h("div", { class: "sec-capacidade" }, titulo,
    h("p", null, `Alunos e turmas da creche ao ensino médio, salas de aula em uso e docentes de cada escola (${cd.ano}), ` +
      `e o que muda se as ${mil(n)} crianças desta lista forem todas para a mesma escola de destino. A última coluna diz ` +
      "quantas turmas a mais seriam precisas para a média de alunos por turma ficar como é hoje."),
    tabelaCapacidade(linhas, cd.ano, (d) => `(${destinos.indexOf(d) + 1}) ${nomeEscola(d.r.n)}`, nomeEscola(e.n),
      "Chegariam desta lista"),
    h("p", { class: "sec-papel-metodo" }, AVISO_CAP));
}

function percursoPapel(e: Escola, destinos: Destino[], rd: DocRendimento | null | "falhou"): HTMLElement | null {
  if (rd === null || !(["anos_iniciais", "anos_finais", "medio"] as const).some((x) => e.e[x])) return null;
  const titulo = h("h4", null, "Reprovação, abandono e IDEB, pelo INEP");
  if (rd === "falhou") {
    return h("div", { class: "sec-percurso" }, titulo, h("p", null, "Não foi possível baixar estes números no cálculo. " +
      "Com internet, calcule de novo."));
  }
  const rs = destinos.map((d) => d.r);
  return h("div", { class: "sec-percurso" }, titulo,
    h("p", null, `Somados de ${anosTexto(rd.anos)}, nas etapas da ${nomeEscola(e.n)} e nas escolas de destino que recebem ` +
      "cada etapa. São os números públicos das escolas, sem a lista de alunos. A conta em crianças é aproximada (a taxa " +
      "do INEP vezes a matrícula do Censo), e a mesma criança conta uma vez em cada ano."),
    comparacao(e, rs, rd.escolas).map((c) =>
      tabelaPercurso(c, rd, (r) => `(${rs.indexOf(r) + 1}) ${nomeEscola(r.n)}`, nomeEscola(e.n))),
    h("p", { class: "sec-papel-metodo" }, `IDEB: a nota de 0 a 10 que o INEP calcula com a prova do SAEB e a aprovação ` +
      `(${rd.ano_ideb}). ` + AVISO_REND));
}

function tabelaCriancas(s: Estado, idx: number[], destinos: Destino[]): HTMLElement {
  const casas = s.casas!;
  const ms = s.medidas!;
  const kmCel = (r: Rota | undefined) => (r?.km === null || r?.km === undefined ? h("td", { class: "sec-sem" }, r?.aviso ? "sem rota" : "—")
    : h("td", { class: "num" }, kmTxt(r.km), r.min !== null ? h("span", { class: "sec-min" }, ` · ${horas(r.min)}`) : null));
  const ordenados = [...idx].sort((a, b) => (aumento(ms[b], 0) ?? -1) - (aumento(ms[a], 0) ?? -1));
  return h("details", { class: "sec-criancas nao-imprime", open: true },
    h("summary", null, "Por criança (só nesta tela; não vai para o impresso)"),
    h("div", { class: "tabela-rolagem" }, h("table", { class: "quadro" },
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Criança"), h("th", { scope: "col" }, "Localização"),
        h("th", { scope: "col" }, `Hoje (${nomeEscola(s.escola.n)})`),
        ...destinos.map((d, j) => h("th", { scope: "col" }, `${j + 1}: ${nomeEscola(d.r.n)}`)),
        destinos.length ? h("th", { scope: "col" }, "A mais (escola 1)") : null)),
      h("tbody", null, ordenados.map((i) => {
        const k = casas[i];
        const mais = aumento(ms[i], 0);
        const loc = k.como === "planilha" ? "planilha" : k.como === "mapa" ? "marcada no mapa" : "nome do lugar (aproximada)";
        return h("tr", null, h("th", { scope: "row" }, rotuloCasa(k)),
          h("td", null, loc + (aConferir(k, s.ponto) ? ", não conferida" : "")), kmCel(ms[i].hoje), ...ms[i].depois.map((r) => kmCel(r)),
          destinos.length ? h("td", { class: "num" }, mais === null ? "—" : Math.abs(mais) < 1 ? "quase igual"
            : `${mais < 0 ? "−" : "+"}${km(Math.abs(mais))} km`) : null);
      })))));
}

// ---------- arquivos que ficam com a Secretaria ----------

function baixar(nome: string, conteudo: BlobPart, tipo: string): void {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = h("a", { href: url, download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const num = (x: number | null | undefined) => (x === null || x === undefined ? "" : x.toFixed(1).replace(".", ","));
const minutos = (x: number | null | undefined) => (x === null || x === undefined ? "" : String(Math.round(x)));

/** CSV para o Excel brasileiro: ponto e vírgula, vírgula decimal e a marca de UTF-8 (sem ela o Excel troca os acentos). */
function baixarCsv(s: Estado, destinos: Destino[]): void {
  const casas = s.casas!;
  const ms = s.medidas!;
  const campo = (t: string) => (/[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
  // texto vindo da planilha que começa com = + - @ viraria FÓRMULA no Excel (injeção por CSV): o apóstrofo a
  // desarma. Só nos campos de texto: os números que a página gera (coordenada, km) continuam números
  const texto = (t: string) => campo(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t);
  const cab = ["Linha da planilha", "Identificação", "Endereço", "Como foi localizada", "Latitude", "Longitude",
    "Hoje: km por dia", "Hoje: km de chão", "Hoje: minutos de ônibus por dia",
    ...destinos.flatMap((d, j) => [`Escola ${j + 1} (${nomeEscola(d.r.n)}): km por dia`, `Escola ${j + 1}: km de chão`,
      `Escola ${j + 1}: minutos de ônibus por dia`, `Escola ${j + 1}: km a mais por dia`]), "Observação"];
  const linhas = casas.map((k, i) => {
    const m = ms[i];
    // o aviso da rota fala em "receptora" e "escola de origem" (a linguagem da ficha); aqui o destino é a casa
    const obs = k.fora ? `deixada de fora: ${k.fora}` : !k.ponto ? "sem localização"
      : (m?.hoje.aviso ?? "").replace(/^receptora a /, "casa a ").replace(/^a escola de origem fica a /, "a escola fica a ");
    const como = k.fora || !k.ponto ? "" : k.como === "planilha" ? "coordenada da planilha" : k.como === "mapa" ? "marcada no mapa"
      : (k.opcoes.length > 1 ? (k.ok ? "nome do lugar, escolhido entre vários" : "nome do lugar, em dúvida entre vários")
        : `nome do lugar: ${nivelLegivel(k.nivel)}`) + (k.achado ? ` (achado como "${k.achado}")` : "") +
        (k.opcoes.length > 1 && k.nivel?.includes(OUTRA_CIDADE) ? " (no município da escola)" : "");
    const numeros = [k.ponto ? k.ponto[0].toFixed(6).replace(".", ",") : "", k.ponto ? k.ponto[1].toFixed(6).replace(".", ",") : "",
      num(m?.hoje.km), num(m?.hoje.chao), minutos(m?.hoje.min),
      ...destinos.flatMap((_, j) => [num(m?.depois[j]?.km), num(m?.depois[j]?.chao), minutos(m?.depois[j]?.min), num(m ? aumento(m, j) : null)])];
    return [String(k.linha), texto(k.id ?? ""), texto(k.endereco), texto(como), ...numeros, texto(obs)].join(";");
  });
  baixar(`distancias-${s.escola.c}.csv`, "﻿" + [cab.map(campo).join(";"), ...linhas].join("\r\n") + "\r\n", "text/csv;charset=utf-8");
}

interface Trabalho {
  formato: "escola-em-pauta/secretaria";
  versao: 1;
  escola: number;
  escolhidas: number[];
  /** As escolas de destino que a Secretaria procurou fora das receptoras da ficha (opcional: trabalho antigo não tem). */
  extras?: number[];
  // sem "suspeita": é recalculada ao abrir
  casas: Pick<Casa, "linha" | "id" | "endereco" | "cidade" | "uf" | "ponto" | "como" | "nivel" | "opcoes" | "ok" | "fora" | "notaCoord" | "escola" | "inep" | "achado">[];
}

function salvarTrabalho(s: Estado): void {
  const t: Trabalho = { formato: "escola-em-pauta/secretaria", versao: 1, escola: s.escola.c, escolhidas: s.escolhidas,
    extras: s.destinos.filter((d) => d.extra).map((d) => d.r.c),
    casas: s.casas!.map(({ linha, id, endereco, cidade, uf, ponto, como, nivel, opcoes, ok, fora, notaCoord, escola, inep, achado }) =>
      ({ linha, id, endereco, cidade, uf, ponto, como, nivel, opcoes, ok, fora, notaCoord, escola, inep, achado: achado ?? null })) };
  baixar(`trabalho-secretaria-${s.escola.c}.json`, JSON.stringify(t), "application/json");
}

async function abrirTrabalho(s: Estado, bytes: Uint8Array): Promise<void> {
  let t: Trabalho;
  try {
    t = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ErroPlanilha("o arquivo .json não é um trabalho salvo por esta página");
  }
  if (t.formato !== "escola-em-pauta/secretaria") throw new ErroPlanilha("o arquivo .json não é um trabalho salvo por esta página");
  const ok = Array.isArray(t.casas) && Array.isArray(t.escolhidas) && t.casas.every((k) =>
    Number.isInteger(k.linha) && typeof k.endereco === "string" && (k.id === null || typeof k.id === "string") &&
    (k.ponto === null || (Array.isArray(k.ponto) && k.ponto.length === 2 && k.ponto.every(Number.isFinite))) &&
    (k.como === null || k.como === "planilha" || k.como === "nome" || k.como === "mapa") && (k.fora === null || typeof k.fora === "string") &&
    nivelValido(k.nivel) && (k.achado === undefined || k.achado === null || typeof k.achado === "string") && Array.isArray(k.opcoes) && k.opcoes.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) && typeof k.ok === "boolean");
  const extras = t.extras ?? [];
  if (!ok || !Array.isArray(extras) || !extras.every(Number.isInteger)) throw new ErroPlanilha("o trabalho salvo está corrompido ou foi editado à mão");
  if (t.escola !== s.escola.c) throw new ErroPlanilha(`este trabalho é de outra escola (código ${t.escola}); abra a página dela primeiro`);
  // as escolas que a Secretaria procurou voltam pela lista da UF (nome, etapas) e pelo Catálogo do INEP (coordenada)
  const faltam = extras.filter((c) => !s.destinos.some((d) => d.r.c === c));
  if (faltam.length) {
    let lista: EscolaDaUf[];
    try {
      lista = await escolasDaUf(Math.floor(s.escola.c / 1_000_000));
    } catch {
      throw new ErroPlanilha("faltou internet para trazer a lista de escolas; religue-a e abra o trabalho de novo");
    }
    for (const c of faltam) {
      const e = lista.find((x) => x.c === c);
      if (e) s.destinos.push(await destinoExtra(e, s.escola.uf));
    }
    if (S !== s) return;
  }
  s.arquivo = null;
  s.guardadas = new Map();
  s.casas = t.casas.map((k) => ({ ...k, suspeita: null, coord: k.como === "planilha" && k.ponto ? [k.ponto[0], k.ponto[1]] : null }));
  marcarSuspeitas(s);
  s.procurando = null;
  s.erroLugares = false;
  s.desfazer = null;
  s.escolhidas = t.escolhidas.filter((c) => s.destinos.some((d) => d.r.c === c));
  s.medidas = null;
  s.selecionada = null;
  s.filtro = "conferir";
  s.limite = 300;
  mexeu(s);
  desenhar();
  // o índice de lugares pode ter falhado quando o trabalho foi salvo: tenta localizar de novo quem ficou sem nível
  void localizarPorNome(s);
}
