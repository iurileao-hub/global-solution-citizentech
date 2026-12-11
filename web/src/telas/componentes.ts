/** Peças repetidas entre as telas: a caixa de busca, os botões de copiar e compartilhar, o aviso de carregamento. */

import { contexto, nomesProntos } from "../dados";
import { h } from "../dom";
import { mil } from "../formato";
import { type LinhaQuadro, media, turmasAMais } from "../nucleo/capacidade";
import { anosTexto, celulas, type Comparada, type DocRendimento, ROTULO_REND } from "../nucleo/rendimento";

export const EXEMPLOS = [
  "Durval Máximo",
  "A prefeitura pode fechar a escola sem consultar a gente?",
  "Quem paga o ônibus escolar?",
  "Quantas escolas fecharam no Piauí?",
];

export function irPara(hash: string): void {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = hash;
}

export function perguntar(texto: string): void {
  irPara("#/pergunta/" + encodeURIComponent(texto.trim()));
}

/** A caixa única: o núcleo decide se o texto é escola, código ou pergunta (como no terminal). */
export function caixaBusca(opcoes: { valor?: string; titulo?: boolean; exemplos?: boolean } = {}): HTMLElement {
  const id = "caixa-" + Math.random().toString(36).slice(2, 8);
  const entrada = h("input", {
    id, type: "search", name: "q", autocomplete: "off", enterkeyhint: "search", spellcheck: "false",
    placeholder: "Ex.: Durval Máximo, 32049501, quem paga o ônibus?",
  });
  if (opcoes.valor) entrada.value = opcoes.valor;
  const estado = h("p", { class: "estado", "aria-live": "polite" });
  const form = h("form", {
    class: "busca", role: "search",
    onsubmit: (ev: Event) => {
      ev.preventDefault();
      if (!entrada.value.trim()) {
        estado.textContent = "Escreva o nome da escola, o código INEP ou uma pergunta.";
        entrada.focus();
        return;
      }
      perguntar(entrada.value);
    },
  },
  h("label", { for: id }, opcoes.titulo === false ? "Outra escola ou outra pergunta" : "Nome da escola, código INEP ou sua pergunta"),
  h("div", { class: "busca-linha" }, entrada, h("button", { class: "botao", type: "submit" }, "Buscar")),
  opcoes.exemplos ? h("ul", { class: "exemplos", "aria-label": "Exemplos para experimentar" },
    EXEMPLOS.map((x) => h("li", null, h("button", { type: "button", class: "exemplo", onclick: () => perguntar(x) }, x)))) : null,
  estado);
  if (!nomesProntos()) {
    estado.textContent = "Preparando a lista das 53.759 escolas do campo...";
    contexto().then(() => {
      if (estado.textContent?.startsWith("Preparando")) estado.textContent = "";
    }).catch(() => {
      estado.textContent = "Sem conexão para baixar a lista de escolas. As orientações já abertas continuam aqui.";
    });
  }
  return form;
}

export function carregando(texto = "Carregando..."): HTMLElement {
  return h("p", { class: "carregando", role: "status" }, texto);
}

async function copiarTexto(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    const area = h("textarea", { readonly: true, style: "position:fixed;opacity:0" });
    area.value = texto;
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

/** Botão que copia um texto (para colar no WhatsApp) e diz que copiou. */
export function botaoCopiar(rotulo: string, texto: () => string): HTMLButtonElement {
  const b = h("button", { type: "button", class: "botao secundario" }, rotulo);
  b.addEventListener("click", async () => {
    const ok = await copiarTexto(texto());
    b.textContent = ok ? "Texto copiado" : "Não foi possível copiar";
    setTimeout(() => (b.textContent = rotulo), 2500);
  });
  return b;
}

/** Compartilhar pelo menu do celular (WhatsApp, e-mail...) ou, sem ele, copiar o link. */
export function botaoCompartilhar(titulo: string, url: string): HTMLButtonElement {
  const rotulo = "Compartilhar o link";
  const b = h("button", { type: "button", class: "botao secundario" }, rotulo);
  b.addEventListener("click", async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: titulo, url });
        return;
      } catch (e) {
        if ((e as DOMException).name === "AbortError") return;
      }
    }
    const ok = await copiarTexto(url);
    b.textContent = ok ? "Link copiado: cole no WhatsApp" : "Não foi possível copiar";
    setTimeout(() => (b.textContent = rotulo), 4000);
  });
  return b;
}

/** Corta o texto da base nas citações de outra orientação ("veja C1"): trechos de texto e, entre eles, a orientação
 * citada com a sua pergunta. Código que não existe na base fica como texto. Parte pura: os testes conferem que
 * nenhum trecho se perde. */
export function partesComCodigos(texto: string, pergunta: (c: string) => string | undefined):
  (string | { rid: string; pergunta: string })[] {
  const partes: (string | { rid: string; pergunta: string })[] = [];
  let ultimo = 0;
  for (const m of texto.matchAll(/\b([CDFT]\d{1,2})\b/g)) {
    const p = pergunta(m[1]);
    if (!p) continue;
    partes.push(texto.slice(ultimo, m.index), { rid: m[1], pergunta: p });
    ultimo = m.index! + m[0].length;
  }
  partes.push(texto.slice(ultimo));
  return partes;
}

/** "(veja C1)" vira "(veja “Como pedir à prefeitura…?”)", com link: o código só faz sentido no terminal. */
export function comCodigos(texto: string, pergunta: (c: string) => string | undefined): (string | HTMLElement)[] {
  return partesComCodigos(texto, pergunta).map((x) =>
    typeof x === "string" ? x : h("a", { href: `#/orientacao/${x.rid}` }, `“${x.pergunta}”`));
}

/** A tabela de reprovação, abandono e IDEB de uma etapa (rendimento.comparacao): a escola em discussão, destacada,
 * depois cada escola que recebe a etapa. A ficha rotula as receptoras com a letra da lista; o impresso da
 * Secretaria, com o número do destino. */
export function tabelaPercurso<R extends { c: number; n: string }>(c: Comparada<R>, doc: DocRendimento,
  rotulo: (r: R) => string, propria = "Esta escola"): HTMLElement {
  return h("div", { class: "tabela-rolagem" }, h("table", { class: "quadro percurso" },
    h("caption", null, ROTULO_REND[c.etapa]),
    h("thead", null, h("tr", null, h("th", { scope: "col" }, "Escola"),
      h("th", { scope: "col", class: "num" }, `Matrículas, ${anosTexto(doc.anos)}`), h("th", { scope: "col", class: "num" }, "Reprovações"),
      h("th", { scope: "col", class: "num" }, "Abandonos"), h("th", { scope: "col", class: "num" }, `IDEB ${doc.ano_ideb}`))),
    h("tbody", null, c.linhas.map((x) => {
      const k = celulas(x.linha, doc.anos);
      return h("tr", { class: x.escola ? null : "destaque" },
        h("th", { scope: "row" }, x.escola ? rotulo(x.escola) : propria),
        h("td", { class: "num" }, k.matriculas), h("td", { class: "num" }, k.rep), h("td", { class: "num" }, k.ab),
        h("td", { class: "num" }, k.ideb));
    }))));
}

/** O tamanho da escola e das que receberiam (PL 3.091/2024, art. 4º, I), para a ficha e o impresso da Secretaria:
 * alunos e turmas hoje, salas em uso, docentes, quantas crianças chegariam e o que muda na média por turma. */
export function tabelaCapacidade<R>(linhas: LinhaQuadro<R>[], ano: number, rotulo: (r: R) => string,
  propria = "Esta escola", chegamRotulo = "Chegariam desta escola"): HTMLElement {
  return h("div", { class: "tabela-rolagem" }, h("table", { class: "quadro capacidade" },
    h("thead", null, h("tr", null, h("th", { scope: "col" }, "Escola"),
      h("th", { scope: "col", class: "num" }, `Alunos em turmas, ${ano}`), h("th", { scope: "col", class: "num" }, "Salas em uso"),
      h("th", { scope: "col", class: "num" }, "Docentes"), h("th", { scope: "col", class: "num" }, chegamRotulo),
      h("th", { scope: "col", class: "num" }, "Alunos por turma: hoje → com elas"),
      h("th", { scope: "col", class: "num" }, "Turmas a mais para manter a média"))),
    h("tbody", null, linhas.map((x) => {
      const nome = h("th", { scope: "row" }, x.escola === null ? propria : rotulo(x.escola));
      const tr = (...tds: HTMLElement[]) => h("tr", { class: x.escola === null ? "destaque" : null }, nome, ...tds);
      const td = (t: string) => h("td", { class: "num" }, t);
      if (!x.cap) return tr(h("td", { colspan: "6" }, `sem turmas no Censo ${ano}`));
      const [m, t, s, d] = x.cap;
      const recebe = x.escola !== null && x.chegam > 0;
      return tr(td(`${mil(m)} em ${t}`), td(String(s)), td(String(d)), td(x.escola === null ? "—" : String(x.chegam)),
        td(recebe ? `${media(m, t)} → ${media(m + x.chegam, t)}` : media(m, t)),
        td(recebe ? String(turmasAMais(x.chegam, m, t)) : "—"));
    }))));
}
