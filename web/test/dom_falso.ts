/** Um DOM de mentira, o mínimo para a tela do modo Secretaria rodar no vitest sem jsdom (revisão de 10/12). Não é teste. */
type Ouvinte = (ev: Record<string, unknown>) => void;

export class El {
  attrs = new Map<string, string>();
  filhos: (El | string)[] = [];
  ouvintes = new Map<string, Ouvinte[]>();
  pai: El | null = null;
  value = "";
  files: unknown[] | null = null;
  private marcado: boolean | null = null;
  classList = { add: () => {}, remove: () => {} };
  constructor(public tagName: string) {}
  append(...xs: (El | string)[]): void {
    for (const x of xs) {
      if (x instanceof El) { x.remove(); x.pai = this; }
      this.filhos.push(x);
    }
  }
  replaceChildren(...xs: (El | string)[]): void { for (const f of this.filhos) if (f instanceof El) f.pai = null; this.filhos = []; this.append(...xs); }
  remove(): void { if (this.pai) { this.pai.filhos = this.pai.filhos.filter((f) => f !== this); this.pai = null; } }
  setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); if (k === "value") this.value = String(v); }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  addEventListener(t: string, f: Ouvinte): void { this.ouvintes.set(t, [...(this.ouvintes.get(t) ?? []), f]); }
  disparar(t: string, ev: Record<string, unknown> = {}): void {
    for (const f of this.ouvintes.get(t) ?? []) f({ preventDefault: () => {}, target: this, ...ev });
  }
  click(): void { if (!this.attrs.has("disabled")) this.disparar("click"); }
  get id(): string { return this.attrs.get("id") ?? ""; }
  get checked(): boolean { return this.marcado ?? this.attrs.has("checked"); }
  set checked(v: boolean) { this.marcado = v; }
  get textContent(): string { return this.filhos.map((f) => (typeof f === "string" ? f : f.textContent)).join(""); }
  set textContent(t: string) { this.replaceChildren(...(t ? [t] : [])); }
  focus(): void { documento.activeElement = this; }
  scrollIntoView(): void {}
  cloneNode(fundo = false): El {
    const c = new El(this.tagName);
    for (const [k, v] of this.attrs) c.attrs.set(k, v);
    if (fundo) c.append(...this.filhos.map((f) => (typeof f === "string" ? f : f.cloneNode(true))));
    return c;
  }
  todos(): El[] { return this.filhos.flatMap((f) => (f instanceof El ? [f, ...f.todos()] : [])); }
  tem(classe: string): boolean { return (this.attrs.get("class") ?? "").split(" ").includes(classe); }
  private casa(sel: string): boolean { return sel.startsWith(".") ? this.tem(sel.slice(1)) : sel.startsWith("#") ? this.id === sel.slice(1) : this.tagName === sel; }
  querySelectorAll(sel: string): El[] { return this.todos().filter((e) => e.casa(sel)); }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
}

export const documento = {
  body: new El("body"),
  activeElement: null as El | null,
  baseURI: "http://local/",
  createElement: (t: string) => new El(t),
  createElementNS: (_: string, t: string) => new El(t),
  getElementById: (id: string): El | null => documento.body.querySelector(`#${id}`),
  querySelectorAll: (sel: string): El[] => documento.body.querySelectorAll(sel),
};
