/**
 * O mapa do modo Secretaria: as estradas da malha que o navegador já baixou, desenhadas num <canvas>, com a escola,
 * as escolas que receberiam e as casas por cima.
 *
 * Por que não um mapa de fundo (OpenStreetMap, Google): cada pedaço de mapa pedido a um servidor diz a ele onde a
 * pessoa está olhando, e aqui ela olha para a casa de cada criança. Com a malha local, nada sai do computador.
 *
 * Uso: arrastar move; botões + e − (ou Ctrl + roda do mouse) aproximam. Pelo teclado, com o mapa em foco: setas
 * movem, + e − aproximam, e no modo "marcar" Enter marca o ponto da mira, no centro. A lista ao lado do mapa é o
 * caminho principal para quem não usa o mouse: o mapa é apoio.
 */

import { h } from "../dom";
import type { Ponto } from "../nucleo/secretaria";

export interface Desenho {
  lat: Float64Array;
  lon: Float64Array;
  a: Uint32Array;
  b: Uint32Array;
  chao: Uint8Array;
}

export type TipoMarca = "escola" | "receptora" | "casa" | "casa-conferir" | "candidato";

export interface Marca {
  p: Ponto;
  tipo: TipoMarca;
  rotulo?: string;
  destaque?: boolean;
}

const KM_GRAU = 111.2;

export class MapaSecretaria {
  readonly el: HTMLElement;
  private readonly tela: HTMLCanvasElement;
  private readonly aviso: HTMLElement;
  private readonly mira: HTMLElement;
  private estradasPavim: Path2D | null = null;
  private estradasChao: Path2D | null = null;
  private lista: Marca[] = [];
  private kx = KM_GRAU;
  private cx = 0; // centro da vista, em km (x = leste, y = norte)
  private cy = 0;
  private escala = 20; // pixels por km
  private marcando = false;
  private arrasto: { x: number; y: number; cx: number; cy: number; moveu: boolean } | null = null;
  private pendente = false;

  constructor(private readonly aoMarcar: (p: Ponto) => void, private readonly aoCancelar: () => void = () => {}) {
    this.tela = h("canvas", { class: "sec-mapa-tela", tabindex: 0, role: "img",
      "aria-label": "Mapa das estradas da região, com a escola e as casas. Setas movem, mais e menos aproximam." });
    this.aviso = h("p", { class: "sec-mapa-aviso", "aria-live": "polite" });
    this.mira = h("div", { class: "sec-mapa-mira", "aria-hidden": "true" });
    const botao = (rotulo: string, titulo: string, f: () => void) =>
      h("button", { type: "button", class: "sec-mapa-botao", "aria-label": titulo, title: titulo, onclick: f }, rotulo);
    this.el = h("div", { class: "sec-mapa" },
      this.tela, this.mira,
      h("div", { class: "sec-mapa-zoom" }, botao("+", "Aproximar", () => this.zoom(1.6)), botao("−", "Afastar", () => this.zoom(1 / 1.6))),
      this.aviso,
      h("p", { class: "sec-mapa-credito" }, "Estradas: © colaboradores do OpenStreetMap"));
    this.ligar();
    new ResizeObserver(() => this.redesenhar()).observe(this.tela);
  }

  /** As estradas da área montada (uma vez por área). */
  estradas(d: Desenho): void {
    // sem Math.min(...d.lat): com centenas de milhares de pontos, o "..." estoura a pilha de argumentos
    let s = Infinity, n = -Infinity;
    for (const x of d.lat) {
      if (x < s) s = x;
      if (x > n) n = x;
    }
    const c = d.lat.length ? (s + n) / 2 : 0;
    this.kx = KM_GRAU * Math.cos((c * Math.PI) / 180);
    const pav = new Path2D();
    const chao = new Path2D();
    for (let i = 0; i < d.a.length; i++) {
      const p = d.chao[i] === 1 ? chao : pav;
      p.moveTo(d.lon[d.a[i]] * this.kx, -d.lat[d.a[i]] * KM_GRAU);
      p.lineTo(d.lon[d.b[i]] * this.kx, -d.lat[d.b[i]] * KM_GRAU);
    }
    this.estradasPavim = pav;
    this.estradasChao = chao;
    this.redesenhar();
  }

  marcas(ms: Marca[]): void {
    this.lista = ms;
    this.redesenhar();
  }

  /** Mostra todos os pontos, com uma margem. */
  enquadrar(pontos: readonly Ponto[], margemKm = 2): void {
    if (!pontos.length) return;
    const xs = pontos.map((p) => p[1] * this.kx);
    const ys = pontos.map((p) => -p[0] * KM_GRAU);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    this.cx = (x0 + x1) / 2;
    this.cy = (y0 + y1) / 2;
    const { w, alt } = this.tamanho();
    this.escala = Math.min(w / (x1 - x0 + 2 * margemKm), alt / (y1 - y0 + 2 * margemKm), 400);
    this.redesenhar();
  }

  centrar(p: Ponto, raioKm = 2): void {
    this.cx = p[1] * this.kx;
    this.cy = -p[0] * KM_GRAU;
    const { w, alt } = this.tamanho();
    this.escala = Math.min(w, alt) / (2 * raioKm);
    this.redesenhar();
  }

  /** No modo marcar, o clique (ou Enter na mira) devolve o ponto para quem criou o mapa. */
  modoMarcar(ativo: boolean, texto = ""): void {
    this.marcando = ativo;
    this.el.classList.toggle("marcando", ativo);
    this.aviso.textContent = ativo ? texto : "";
    if (ativo) this.tela.focus({ preventScroll: true });
  }

  private tamanho(): { w: number; alt: number } {
    return { w: this.tela.clientWidth || 600, alt: this.tela.clientHeight || 400 };
  }

  private paraPonto(px: number, py: number): Ponto {
    const { w, alt } = this.tamanho();
    const x = this.cx + (px - w / 2) / this.escala;
    const y = this.cy + (py - alt / 2) / this.escala;
    return [-y / KM_GRAU, x / this.kx];
  }

  private zoom(f: number): void {
    this.escala = Math.max(0.5, Math.min(2000, this.escala * f));
    this.redesenhar();
  }

  private ligar(): void {
    const t = this.tela;
    t.addEventListener("pointerdown", (ev) => {
      t.setPointerCapture(ev.pointerId);
      this.arrasto = { x: ev.clientX, y: ev.clientY, cx: this.cx, cy: this.cy, moveu: false };
    });
    t.addEventListener("pointermove", (ev) => {
      const a = this.arrasto;
      if (!a) return;
      const dx = ev.clientX - a.x;
      const dy = ev.clientY - a.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) a.moveu = true;
      this.cx = a.cx - dx / this.escala;
      this.cy = a.cy - dy / this.escala;
      this.redesenhar();
    });
    t.addEventListener("pointerup", (ev) => {
      const a = this.arrasto;
      this.arrasto = null;
      if (a && !a.moveu && this.marcando) {
        const r = t.getBoundingClientRect();
        this.aoMarcar(this.paraPonto(ev.clientX - r.left, ev.clientY - r.top));
      }
    });
    t.addEventListener("wheel", (ev) => {
      if (!ev.ctrlKey && !ev.metaKey) return; // a roda sozinha rola a página, como em qualquer página
      ev.preventDefault();
      this.zoom(ev.deltaY < 0 ? 1.25 : 0.8);
    }, { passive: false });
    t.addEventListener("keydown", (ev) => {
      const passo = 80 / this.escala;
      const mover: Record<string, [number, number]> = { ArrowLeft: [-passo, 0], ArrowRight: [passo, 0], ArrowUp: [0, -passo], ArrowDown: [0, passo] };
      if (ev.key in mover) {
        this.cx += mover[ev.key][0];
        this.cy += mover[ev.key][1];
        this.redesenhar();
      } else if (ev.key === "+" || ev.key === "=") this.zoom(1.6);
      else if (ev.key === "-") this.zoom(1 / 1.6);
      else if (ev.key === "Escape" && this.marcando) this.aoCancelar();
      else if (ev.key === "Enter" && this.marcando) {
        const { w, alt } = this.tamanho();
        this.aoMarcar(this.paraPonto(w / 2, alt / 2));
      } else return;
      ev.preventDefault();
    });
  }

  private redesenhar(): void {
    if (this.pendente) return;
    this.pendente = true;
    requestAnimationFrame(() => {
      this.pendente = false;
      this.desenhar();
    });
  }

  private desenhar(): void {
    const t = this.tela;
    const { w, alt } = this.tamanho();
    const dpr = window.devicePixelRatio || 1;
    if (t.width !== Math.round(w * dpr) || t.height !== Math.round(alt * dpr)) {
      t.width = Math.round(w * dpr);
      t.height = Math.round(alt * dpr);
    }
    const ctx = t.getContext("2d");
    if (!ctx) return;
    const cor = (nome: string) => getComputedStyle(this.el).getPropertyValue(nome).trim() || "#888";
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = cor("--papel");
    ctx.fillRect(0, 0, t.width, t.height);
    // estradas em km, com a transformação da vista; a espessura em pixels não depende do zoom
    const k = this.escala * dpr;
    ctx.setTransform(k, 0, 0, k, dpr * (w / 2) - this.cx * k, dpr * (alt / 2) - this.cy * k);
    ctx.lineCap = "round";
    if (this.estradasChao) {
      ctx.strokeStyle = cor("--c4");
      ctx.lineWidth = 1.6 / this.escala;
      ctx.stroke(this.estradasChao);
    }
    if (this.estradasPavim) {
      ctx.strokeStyle = cor("--tinta-2");
      ctx.lineWidth = 1.3 / this.escala;
      ctx.stroke(this.estradasPavim);
    }
    // marcas em pixels de tela
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const tela = (p: Ponto): [number, number] =>
      [w / 2 + (p[1] * this.kx - this.cx) * this.escala, alt / 2 + (-p[0] * KM_GRAU - this.cy) * this.escala];
    const ordem: Record<TipoMarca, number> = { casa: 0, "casa-conferir": 1, candidato: 2, receptora: 3, escola: 4 };
    const lista = [...this.lista].sort((a, b) => ordem[a.tipo] - ordem[b.tipo] || Number(a.destaque ?? 0) - Number(b.destaque ?? 0));
    ctx.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const m of lista) {
      const [x, y] = tela(m.p);
      if (x < -20 || y < -20 || x > w + 20 || y > alt + 20) continue;
      ctx.lineWidth = 1.5;
      if (m.tipo === "escola") {
        ctx.fillStyle = cor("--tinta");
        ctx.fillRect(x - 8, y - 8, 16, 16);
        ctx.fillStyle = cor("--papel");
        ctx.fillText("E", x, y + 1);
      } else if (m.tipo === "receptora") {
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, 2 * Math.PI);
        ctx.fillStyle = cor("--mata-forte");
        ctx.fill();
        ctx.fillStyle = cor("--papel");
        ctx.fillText(m.rotulo ?? "", x, y + 1);
      } else if (m.tipo === "candidato") {
        ctx.beginPath();
        ctx.arc(x, y, 10, 0, 2 * Math.PI);
        ctx.fillStyle = cor("--ocre-claro");
        ctx.strokeStyle = cor("--ocre");
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = cor("--tinta");
        ctx.fillText(m.rotulo ?? "", x, y + 1);
      } else {
        ctx.beginPath();
        ctx.arc(x, y, m.destaque ? 7 : 4, 0, 2 * Math.PI);
        ctx.fillStyle = m.tipo === "casa-conferir" ? cor("--ocre") : cor("--rio");
        ctx.strokeStyle = cor("--papel");
        ctx.fill();
        ctx.stroke();
        if (m.destaque) {
          ctx.beginPath();
          ctx.arc(x, y, 12, 0, 2 * Math.PI);
          ctx.strokeStyle = cor("--alerta");
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
      }
    }
    // escala gráfica: o maior número redondo de km que cabe em ~100 px
    const kmBarra = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].filter((x) => x * this.escala <= 110).pop() ?? 0.1;
    const largura = kmBarra * this.escala;
    ctx.fillStyle = cor("--tinta");
    ctx.fillRect(12, alt - 18, largura, 3);
    ctx.textAlign = "left";
    ctx.fillText(kmBarra < 1 ? `${Math.round(kmBarra * 1000)} m` : `${kmBarra} km`, 12, alt - 28);
  }
}
