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

import { escola as baixarEscola, nomes } from "../dados";
import { h, trocar } from "../dom";
import { vivo } from "../estado";
import { ETAPA_ROTULO, km, mil, nomeLegivel, ordenarEtapas, plural, UF_NOME } from "../formato";
import { IndiceEscolas } from "../nucleo/escolas";
import {
  type Crianca, daEscola, type EscolaNaPlanilha, escolasDaPlanilha, extrair, ignoradas, type Mapa, normalizar,
  type Papel, reconhecer,
} from "../nucleo/importar";
import { ErroPlanilha, lerPlanilha, type Planilha } from "../nucleo/planilha";
import type { Bbox } from "../nucleo/blocos";
import type { Escola, Receptora } from "../nucleo/respostas";
import type { Rota } from "../nucleo/rota";
import {
  aumento, caixa, contagemImpressa, longeDaEscola, MIN_GRUPO, type Medidas, type Ponto, ROTULO_FAIXA, resumir,
  type Resumo,
} from "../nucleo/secretaria";
import { carregando } from "./componentes";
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

// ---------- coordenadas das escolas (malha/escolas/<UF>.json) ----------

const coordsUf = new Map<number, Promise<Record<string, [number, number]>>>();
async function coordEscola(c: number): Promise<Ponto | null> {
  const uf = Math.floor(c / 1_000_000);
  if (!coordsUf.has(uf)) {
    coordsUf.set(uf, fetch(`${BASE_MALHA()}escolas/${uf}.json`).then((r) => {
      if (!r.ok) throw new Error(`coordenadas das escolas: ${r.status}`);
      return r.json();
    }));
  }
  return (await coordsUf.get(uf)!)[String(c)] ?? null;
}

// ---------- estado (só na memória desta aba) ----------

type Como = "planilha" | "mapa";

interface Casa extends Crianca {
  ponto: Ponto | null;
  como: Como | null;
  /** Motivo de ter ficado de fora da conta (a Secretaria decidiu). */
  fora: string | null;
}

interface Destino {
  r: Receptora;
  p: Ponto | null;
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
  arquivo: Arquivo | null;
  marcadas: Set<string>;
  casas: Casa[] | null;
  filtro: "localizar" | "todas";
  selecionada: number | null;
  area: { bbox: Bbox; nos: number } | null;
  medidas: Medidas[] | null;
  /** As medidas foram calculadas com outras casas ou outros destinos: o resultado na tela está velho. */
  velho: boolean;
  calculando: string | null;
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
  const ponto = e.geo ? await coordEscola(e.c).catch(() => null) : null;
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
  S = { escola: e, ponto, destinos, escolhidas: p ? [p.c] : [], arquivo: null, marcadas: new Set(), casas: null,
    filtro: "localizar", selecionada: null, area: null, medidas: null, velho: false, calculando: null };
  mapa = new MapaSecretaria(marcarAqui);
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
        "A planilha é lida aqui, no navegador: nada é enviado e nada fica guardado. Depois que o mapa das estradas " +
        "carregar, você pode desligar a internet e tudo continua funcionando."),
      h("p", null, "Por isso, ao fechar a página o trabalho se perde. Para continuar outro dia, use “Salvar o trabalho” no fim.")));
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

async function prepararArea(pontos: Ponto[], margemKm = 6): Promise<boolean> {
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
    status(`Mapa das estradas pronto. A partir daqui, nada mais precisa da internet.`);
    atualizarMapa(true);
    return true;
  } catch (e) {
    status(`Não foi possível baixar o mapa das estradas (${e instanceof Error ? e.message : e}). Confira a internet e recarregue a página.`);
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
    h("span", null, "Excel (.xlsx), LibreOffice (.ods) ou .csv, como sai do sistema de matrícula. Pode arrastar o arquivo para cá."));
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
    if (/\.json$/i.test(f.name)) return abrirTrabalho(s, bytes);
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
  const todas = extrair(linhas, m);
  const escolas = escolasDaPlanilha(todas, { c: s.escola.c, n: s.escola.n });
  s.arquivo = { nome, planilha, aba, mapa: m, nomes: rec.nomes, perfil: rec.perfil, todas, escolas };
  s.marcadas = new Set(escolas.filter((x) => x.sugerida).map((x) => x.valor));
  // uma escola só na planilha: é desta (a Secretaria exportou só ela)
  if (escolas.length === 1) s.marcadas = new Set([escolas[0].valor]);
  aplicarEscolas(s);
  desenhar();
  document.getElementById("sec-resumo-arquivo")?.focus();
}

/** Monta as casas a partir das crianças das escolas marcadas; as outras linhas saem da memória da tela. */
function aplicarEscolas(s: Estado): void {
  const a = s.arquivo!;
  const minhas = a.escolas.length ? daEscola(a.todas, s.marcadas) : a.todas;
  s.casas = minhas.map((k) => ({ ...k, ponto: k.coord, como: k.coord ? "planilha" : null, fora: null }));
  s.selecionada = null;
  s.filtro = s.casas.some((k) => !k.ponto) ? "localizar" : "todas";
  s.medidas = null;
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
    ign.length ? h("p", { class: "sec-ignoradas" }, `Ignoradas, e não guardadas: ${ign.join(", ")}.`) : null,
    a.escolas.length > 1 ? escolhaDeEscolas(s, a) : null,
    s.casas ? h("p", null, h("b", null, plural(s.casas.length, "criança", "crianças")), " desta escola na lista.") : null);
}

function escolhaDeEscolas(s: Estado, a: Arquivo): HTMLElement {
  return h("fieldset", { class: "sec-escolas-plan" },
    h("legend", null, `A planilha tem alunos de ${a.escolas.length} escolas. Marque as que são a ${nomeEscola(s.escola.n)}:`),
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
  const pelaPlanilha = dentro.filter((k) => k.como === "planilha").length;
  const noMapa = dentro.filter((k) => k.como === "mapa").length;
  const faltam = dentro.filter((k) => !k.ponto).length;
  const fora = cs.length - dentro.length;
  const conferir = dentro.filter((k) => k.ponto && longeDaEscola(k.ponto, s.ponto)).length;
  const lista = s.filtro === "localizar" ? cs.map((k, i) => [k, i] as const).filter(([k]) => !k.ponto && !k.fora)
    : cs.map((k, i) => [k, i] as const);
  const aba = (f: Estado["filtro"], t: string) => h("button", { type: "button", class: "sec-aba", "aria-pressed": String(s.filtro === f),
    onclick: () => { s.filtro = f; desenhar(); } }, t);
  return passo(3, "Onde as crianças moram", true,
    h("ul", { class: "sec-contas" },
      h("li", null, h("b", null, mil(pelaPlanilha)), " pela coordenada da planilha"),
      h("li", null, h("b", null, mil(noMapa)), " marcadas no mapa"),
      h("li", { class: faltam ? "sec-falta" : "" }, h("b", null, mil(faltam)), " sem localização"),
      fora ? h("li", null, h("b", null, mil(fora)), " deixadas de fora") : null,
      conferir ? h("li", { class: "sec-falta" }, h("b", null, mil(conferir)), " longe da escola: confira") : null),
    faltam ? h("p", null, "Para cada criança sem localização, clique em “Marcar no mapa” e depois no lugar da casa. Quem " +
      "conhece a região marca em segundos: o povoado, o córrego, a beira da estrada. A página passa sozinha para a próxima.") : null,
    h("div", { class: "sec-casas-area" },
      mapa!.el,
      h("div", { class: "sec-casas-lado" },
        h("div", { class: "sec-abas", role: "group", "aria-label": "Mostrar" },
          aba("localizar", `Sem localização (${faltam})`), aba("todas", `Todas (${cs.length})`)),
        lista.length ? h("ol", { class: "sec-casas" }, lista.slice(0, 300).map(([k, i]) => itemCasa(s, k, i)))
          : h("p", null, s.filtro === "localizar" ? "Todas as crianças estão localizadas." : "Nenhuma criança."),
        lista.length > 300 ? h("p", null, `Mostrando 300 de ${lista.length}.`) : null)));
}

function itemCasa(s: Estado, k: Casa, i: number): HTMLElement {
  const longe = k.ponto && longeDaEscola(k.ponto, s.ponto);
  const situacao = k.fora ? `deixada de fora (${k.fora})` : !k.ponto ? "sem localização"
    : k.como === "planilha" ? "pela coordenada da planilha" : "marcada no mapa";
  const botao = (t: string, f: () => void, principal = false) =>
    h("button", { type: "button", class: principal ? "botao sec-mini" : "botao secundario sec-mini", onclick: f }, t);
  return h("li", { class: `sec-casa${s.selecionada === i ? " selecionada" : ""}`, id: `sec-casa-${i}` },
    h("p", { class: "sec-casa-quem" }, h("b", null, rotuloCasa(k)), ` · ${situacao}`),
    h("p", { class: "sec-casa-end" }, k.endereco || "(sem endereço na planilha)", k.cidade && normalizar(k.cidade) !== normalizar(s.escola.m) ? ` · ${k.cidade}` : ""),
    k.notaCoord ? h("p", { class: "sec-nota" }, `Coordenada da planilha não usada: ${k.notaCoord}.`) : null,
    longe ? h("p", { class: "sec-nota" }, "Fica a mais de 25 km da escola em linha reta: confira se é isso mesmo.") : null,
    h("p", { class: "sec-casa-acoes" },
      !k.fora ? botao(k.ponto ? "Mudar no mapa" : "Marcar no mapa", () => iniciarMarcacao(i), !k.ponto) : null,
      k.ponto && !k.fora ? botao("Ver no mapa", () => verNoMapa(i)) : null,
      k.fora ? botao("Incluir de novo", () => { k.fora = null; mudou(); })
        : botao("Deixar de fora", () => { k.fora = "decisão da Secretaria"; if (s.selecionada === i) pararMarcacao(); mudou(); })));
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
    `(ou mova o mapa com as setas e aperte Enter para marcar o centro).`);
}

function pararMarcacao(): void {
  if (S) S.selecionada = null;
  mapa?.modoMarcar(false);
}

function marcarAqui(p: Ponto): void {
  if (!S || !S.casas || S.selecionada === null) return;
  const k = S.casas[S.selecionada];
  k.ponto = p;
  k.como = "mapa";
  // a próxima sem localização, na ordem da planilha: a fila anda sozinha
  const prox = S.casas.findIndex((x, j) => j > S!.selecionada! && !x.ponto && !x.fora);
  const outra = prox >= 0 ? prox : S.casas.findIndex((x) => !x.ponto && !x.fora);
  mudou();
  if (outra >= 0) iniciarMarcacao(outra);
  else {
    pararMarcacao();
    desenhar();
  }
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
  if (S?.medidas) S.velho = true;
  desenhar();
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
      ms.push({ p: k.ponto, tipo: longeDaEscola(k.ponto, S!.ponto) ? "casa-conferir" : "casa", destaque: S!.selecionada === i });
    }
  });
  mapa.marcas(ms);
  if (enquadrar) mapa.enquadrar(ms.map((m) => m.p), 1.5);
}

// ---------- 4. para qual escola ----------

function passoDestinos(s: Estado): HTMLElement {
  if (!s.destinos.length) {
    return passo(4, "Para qual escola iriam", true, h("p", null, "A ficha desta escola não tem escolas receptoras calculadas " +
      "(sem estrada mapeada até elas). Sem destino, a página mostra só a distância de hoje."));
  }
  const cheio = s.escolhidas.length >= MAX_RECEPTORAS;
  return passo(4, "Para qual escola iriam", Boolean(s.casas),
    h("p", null, `As escolas mais perto que oferecem as etapas desta, pela ficha. Marque até ${MAX_RECEPTORAS} para comparar.`),
    h("ul", { class: "sec-destinos" }, s.destinos.map((d, i) => {
      const marcada = s.escolhidas.includes(d.r.c);
      const caixaMarca = h("input", { type: "checkbox", id: `sec-d-${i}`, checked: marcada, disabled: (!marcada && cheio) || !d.p });
      caixaMarca.addEventListener("change", () => {
        s.escolhidas = caixaMarca.checked ? [...s.escolhidas, d.r.c] : s.escolhidas.filter((c) => c !== d.r.c);
        mudou();
      });
      const n = s.escolhidas.indexOf(d.r.c);
      const etapas = (d.r.etapas ?? []).length && !recebeTodas(d.r, s.escola) ? " · não oferece todas as etapas desta" : "";
      return h("li", null, caixaMarca, h("label", { for: `sec-d-${i}` },
        n >= 0 ? h("span", { class: "sec-rec-num" }, String(n + 1)) : null,
        ` ${nomeEscola(d.r.n)}`, h("span", { class: "sec-rec-info" },
          ` · ${d.r.rural ? "rural" : "urbana"} · ${kmTxt(d.r.km)} por dia de escola a escola${etapas}${d.p ? "" : " · sem coordenada pública"}`)));
    })));
}

// ---------- 5. o resultado ----------

function passoResultado(s: Estado): HTMLElement {
  const prontas = (s.casas ?? []).filter((k) => k.ponto && !k.fora);
  if (!s.casas || !prontas.length) {
    return passo(5, "O resultado", false, h("p", null, "Depois de localizar ao menos uma criança."));
  }
  const botao = h("button", { type: "button", class: "botao", disabled: Boolean(s.calculando), onclick: () => void calcular(s) },
    s.medidas ? "Calcular de novo" : "Calcular as distâncias");
  const faltam = s.casas.filter((k) => !k.ponto && !k.fora).length;
  return passo(5, "O resultado", true,
    faltam ? h("p", { class: "aviso" }, `${plural(faltam, "criança está", "crianças estão")} sem localização e ${faltam === 1 ? "fica" : "ficam"} de ` +
      "fora da conta. Localize no passo 3 ou deixe de fora de propósito.") : null,
    h("p", { class: "sec-acoes" }, botao, s.calculando ? h("span", { class: "sec-status", role: "status" }, ` ${s.calculando}`) : null),
    s.medidas && s.velho ? h("p", { class: "aviso" }, "Você mudou as casas ou as escolas depois do cálculo: calcule de novo.") : null,
    s.medidas ? resultado(s) : null);
}

async function calcular(s: Estado): Promise<void> {
  const casas = s.casas!.filter((k) => k.ponto && !k.fora);
  const destinos = s.escolhidas.map((c) => s.destinos.find((d) => d.r.c === c)!).filter((d) => d.p);
  s.calculando = "Preparando o mapa das estradas...";
  desenhar();
  try {
    const ok = await prepararArea([s.ponto, ...destinos.map((d) => d.p!), ...casas.map((k) => k.ponto!)], 5);
    if (!ok) throw new Error("sem o mapa das estradas");
    s.calculando = "Medindo as estradas...";
    desenhar();
    const pontos = casas.map((k) => k.ponto as [number, number]);
    const de = async (origem: Ponto) =>
      (await trabalhador().pedir<{ rotas: Rota[] }>({ tipo: "rotas", origem, destinos: pontos })).rotas;
    const hoje = await de(s.ponto);
    const depois: Rota[][] = [];
    for (const d of destinos) depois.push(await de(d.p!));
    const medidas: Medidas[] = s.casas!.map(() => null as unknown as Medidas);
    let j = 0;
    s.casas!.forEach((k, i) => {
      if (k.ponto && !k.fora) {
        medidas[i] = { hoje: hoje[j], depois: depois.map((r) => r[j]) };
        j += 1;
      }
    });
    s.medidas = medidas;
    s.velho = false;
    s.calculando = null;
  } catch (e) {
    s.calculando = `Não deu certo: ${e instanceof Error ? e.message : e}.`;
  }
  desenhar();
  if (!s.calculando) document.getElementById("sec-t5")?.scrollIntoView({ block: "start", behavior: "smooth" });
}

function resultado(s: Estado): HTMLElement {
  const casas = s.casas!;
  const ms = s.medidas!;
  const idx = casas.map((_, i) => i).filter((i) => ms[i]);
  const destinos = s.escolhidas.map((c) => s.destinos.find((d) => d.r.c === c)!).filter((d) => d.p);
  const rHoje = resumir(idx.map((i) => ms[i].hoje.km));
  const rDepois = destinos.map((_, j) => resumir(idx.map((i) => ms[i].depois[j]?.km ?? null)));
  return h("div", { class: "sec-resultado" },
    papel(s, idx.length, rHoje, destinos, rDepois, idx),
    h("p", { class: "sec-acoes nao-imprime" },
      h("button", { type: "button", class: "botao", onclick: () => window.print() }, "Imprimir para o processo"),
      h("button", { type: "button", class: "botao secundario", onclick: () => baixarCsv(s, destinos) }, "Baixar a lista por criança"),
      h("button", { type: "button", class: "botao secundario", onclick: () => salvarTrabalho(s) }, "Salvar o trabalho")),
    h("p", { class: "sec-nota nao-imprime" }, "A lista por criança e o trabalho salvo têm o endereço e a localização de cada " +
      "criança: guarde como guarda a planilha de matrícula e não publique."),
    tabelaCriancas(s, idx, destinos));
}

/** O que vai para o processo: só faixas, sem pontos, sem máximo, e nada de faixa de grupo pequeno. */
function papel(s: Estado, n: number, rHoje: Resumo, destinos: Destino[], rDepois: Resumo[], idx: number[]): HTMLElement {
  const e = s.escola;
  const hoje = new Date().toLocaleDateString("pt-BR");
  const pequeno = n < MIN_GRUPO;
  const comoMapa = idx.filter((i) => s.casas![i].como === "mapa").length;
  const foraDaConta = s.casas!.length - idx.length;
  const linhaFaixa = (rotulo: string, k: number) =>
    h("tr", null, h("th", { scope: "row" }, rotulo), h("td", null, contagemImpressa(rHoje.porFaixa[k])),
      ...rDepois.map((r) => h("td", null, contagemImpressa(r.porFaixa[k]))));
  const mediana = (r: Resumo) => (r.mediana === null ? "sem rota" : kmTxt(r.mediana));
  const semRota = (r: Resumo) => (r.semRota ? contagemImpressa(r.semRota) : "0");
  const mais10 = destinos.map((_, j) => idx.filter((i) => (aumento(s.medidas![i], j) ?? 0) >= 10).length);
  return h("section", { class: "sec-papel", "aria-labelledby": "sec-papel-t" },
    h("h3", { id: "sec-papel-t" }, `Distância entre a casa e a escola: ${nomeEscola(e.n)}`),
    h("p", { class: "sec-papel-sub" }, `${e.m}/${e.uf} · código INEP ${e.c} · calculado em ${hoje} pela Secretaria, com o Escola em Pauta`),
    h("p", null, `${plural(n, "criança considerada", "crianças consideradas")}, localizadas pela coordenada da planilha da Secretaria` +
      `${comoMapa ? ` ou marcadas no mapa por quem conhece a região (${contagemImpressa(comoMapa)} delas)` : ""}. ` +
      "Distância por dia, ida e volta, pela estrada mapeada entre a casa e a escola."),
    foraDaConta ? h("p", null, `Da lista da Secretaria, ${contagemImpressa(foraDaConta)} não ${foraDaConta === 1 ? "entrou" : "entraram"} na conta` +
      ` (sem localização ou deixadas de fora pela Secretaria).`) : null,
    pequeno ? h("p", null, `Com menos de ${MIN_GRUPO} crianças, este resumo não mostra mediana nem quartis: com tão poucas, ` +
      "os números apontariam casas.") : h("ul", null,
      h("li", null, `Hoje, até a ${nomeEscola(e.n)}: metade das crianças percorre até ${mediana(rHoje)} por dia.`),
      destinos.map((d, j) => h("li", null, `Se forem para a ${nomeEscola(d.r.n)} (${j + 1}): metade percorreria até ${mediana(rDepois[j])} por dia` +
        `${rDepois[j].p75 !== null ? `, e um quarto delas mais de ${kmTxt(rDepois[j].p75!)}` : ""}; ` +
        `${contagemImpressa(mais10[j])} passariam a percorrer pelo menos 10 km a mais por dia.`))),
    h("div", { class: "tabela-rolagem" }, h("table", { class: "quadro" },
      h("caption", null, "Crianças por faixa de distância por dia (ida e volta)"),
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Por dia"), h("th", { scope: "col" }, "Hoje"),
        ...destinos.map((d, j) => h("th", { scope: "col" }, `Se for para a escola ${j + 1} (${nomeEscola(d.r.n)})`)))),
      h("tbody", null, ROTULO_FAIXA.map((t, k) => linhaFaixa(t, k)),
        h("tr", null, h("th", { scope: "row" }, "Sem rota pela estrada mapeada"), h("td", null, semRota(rHoje)),
          ...rDepois.map((r) => h("td", null, semRota(r))))))),
    h("p", { class: "sec-papel-metodo" }, "Como foi medido: menor caminho pela malha viária do OpenStreetMap (colaboradores do " +
      "OpenStreetMap), da estrada mais perto da casa à estrada mais perto da escola, ida e volta. É o mínimo: o transporte " +
      "escolar passa por outras casas e faz o caminho maior. “Sem rota”: casa ou escola a mais de 1 km da estrada " +
      "mapeada, ou sem ligação por estrada (travessia de rio, por exemplo). Faixas com 1 a 4 crianças aparecem como " +
      "“menos de 5”. Os endereços e a localização das crianças ficaram no computador da Secretaria."),
    h("p", { class: "sec-papel-metodo" }, "Escola em Pauta: ferramenta não oficial, feita por estudantes da FIAP. " +
      "Confira os números antes de usar numa decisão."));
}

function tabelaCriancas(s: Estado, idx: number[], destinos: Destino[]): HTMLElement {
  const casas = s.casas!;
  const ms = s.medidas!;
  const kmCel = (r: Rota | undefined) => (r?.km === null || r?.km === undefined ? h("td", { class: "sec-sem" }, r?.aviso ? "sem rota" : "—")
    : h("td", { class: "num" }, kmTxt(r.km)));
  const ordenados = [...idx].sort((a, b) => (aumento(ms[b], 0) ?? -1) - (aumento(ms[a], 0) ?? -1));
  return h("details", { class: "sec-criancas nao-imprime", open: true },
    h("summary", null, "Por criança (só nesta tela; não vai para o impresso)"),
    h("div", { class: "tabela-rolagem" }, h("table", { class: "quadro" },
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Criança"), h("th", { scope: "col" }, "Hoje"),
        ...destinos.map((_, j) => h("th", { scope: "col" }, `Escola ${j + 1}`)),
        destinos.length ? h("th", { scope: "col" }, "A mais (escola 1)") : null)),
      h("tbody", null, ordenados.map((i) => {
        const k = casas[i];
        const mais = aumento(ms[i], 0);
        return h("tr", null, h("th", { scope: "row" }, rotuloCasa(k)), kmCel(ms[i].hoje), ...ms[i].depois.map((r) => kmCel(r)),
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

/** CSV para o Excel brasileiro: ponto e vírgula, vírgula decimal e a marca de UTF-8 (sem ela o Excel troca os acentos). */
function baixarCsv(s: Estado, destinos: Destino[]): void {
  const casas = s.casas!;
  const ms = s.medidas!;
  const campo = (t: string) => (/[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
  // texto vindo da planilha que começa com = + - @ viraria FÓRMULA no Excel (injeção por CSV): o apóstrofo a
  // desarma. Só nos campos de texto: os números que a página gera (coordenada, km) continuam números
  const texto = (t: string) => campo(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t);
  const cab = ["Linha da planilha", "Identificação", "Endereço", "Como foi localizada", "Latitude", "Longitude",
    "Hoje: km por dia", "Hoje: km de chão", ...destinos.flatMap((d, j) => [`Escola ${j + 1} (${nomeEscola(d.r.n)}): km por dia`,
      `Escola ${j + 1}: km de chão`, `Escola ${j + 1}: a mais por dia`]), "Observação"];
  const linhas = casas.map((k, i) => {
    const m = ms[i];
    const obs = k.fora ? `deixada de fora: ${k.fora}` : !k.ponto ? "sem localização" : m?.hoje.aviso ?? "";
    const como = k.fora ? "" : k.como === "planilha" ? "coordenada da planilha" : k.como === "mapa" ? "marcada no mapa" : "";
    const numeros = [k.ponto ? k.ponto[0].toFixed(6).replace(".", ",") : "", k.ponto ? k.ponto[1].toFixed(6).replace(".", ",") : "",
      num(m?.hoje.km), num(m?.hoje.chao), ...destinos.flatMap((_, j) => [num(m?.depois[j]?.km), num(m?.depois[j]?.chao), num(m ? aumento(m, j) : null)])];
    return [String(k.linha), texto(k.id ?? ""), texto(k.endereco), como, ...numeros, texto(obs)].join(";");
  });
  baixar(`distancias-${s.escola.c}.csv`, "﻿" + [cab.map(campo).join(";"), ...linhas].join("\r\n") + "\r\n", "text/csv;charset=utf-8");
}

interface Trabalho {
  formato: "escola-em-pauta/secretaria";
  versao: 1;
  escola: number;
  escolhidas: number[];
  casas: Pick<Casa, "linha" | "id" | "endereco" | "cidade" | "uf" | "ponto" | "como" | "fora" | "notaCoord" | "escola" | "inep">[];
}

function salvarTrabalho(s: Estado): void {
  const t: Trabalho = { formato: "escola-em-pauta/secretaria", versao: 1, escola: s.escola.c, escolhidas: s.escolhidas,
    casas: s.casas!.map(({ linha, id, endereco, cidade, uf, ponto, como, fora, notaCoord, escola, inep }) =>
      ({ linha, id, endereco, cidade, uf, ponto, como, fora, notaCoord, escola, inep })) };
  baixar(`trabalho-secretaria-${s.escola.c}.json`, JSON.stringify(t), "application/json");
}

function abrirTrabalho(s: Estado, bytes: Uint8Array): void {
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
    (k.como === null || k.como === "planilha" || k.como === "mapa") && (k.fora === null || typeof k.fora === "string"));
  if (!ok) throw new ErroPlanilha("o trabalho salvo está corrompido ou foi editado à mão");
  if (t.escola !== s.escola.c) throw new ErroPlanilha(`este trabalho é de outra escola (código ${t.escola}); abra a página dela primeiro`);
  s.arquivo = null;
  s.casas = t.casas.map((k) => ({ ...k, coord: k.como === "planilha" && k.ponto ? [k.ponto[0], k.ponto[1]] : null }));
  s.escolhidas = t.escolhidas.filter((c) => s.destinos.some((d) => d.r.c === c));
  s.medidas = null;
  s.selecionada = null;
  s.filtro = t.casas.some((k) => !k.ponto && !k.fora) ? "localizar" : "todas";
  desenhar();
}
