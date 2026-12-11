// @vitest-environment node
/** web/public/sw.js num ambiente de mentira (leitura cruzada do Fable, revisão de 10/12/2026). */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const ORIGEM = "https://conta.github.io";
const ESCOPO = ORIGEM + "/escola/";

function ambiente(iniciais: Record<string, string[]>) {
  const lojas = new Map<string, Map<string, unknown>>();
  for (const [nome, urls] of Object.entries(iniciais)) lojas.set(nome, new Map(urls.map((u) => [u, { de: "antes" }])));
  const chave = (r: unknown) => new URL(typeof r === "string" ? r : (r as { url: string }).url).href;
  const caches = {
    keys: async () => [...lojas.keys()],
    delete: async (n: string) => lojas.delete(n),
    open: async (n: string) => {
      if (!lojas.has(n)) lojas.set(n, new Map());
      const m = lojas.get(n)!;
      return {
        match: async (r: unknown) => m.get(chave(r)),
        put: async (r: unknown, resp: unknown) => { m.set(chave(r), resp); },
        keys: async () => [...m.keys()].map((url) => ({ url })),
        delete: async (r: unknown) => m.delete(chave(r)),
        addAll: async (l: string[]) => { for (const u of l) m.set(new URL(u, ESCOPO).href, { de: "casca" }); },
      };
    },
  };
  const ouvintes: Record<string, (ev: unknown) => void> = {};
  const pedidos: string[] = [];
  const self = {
    addEventListener: (t: string, f: (ev: unknown) => void) => { ouvintes[t] = f; },
    registration: { scope: ESCOPO, unregister: async () => true },
    clients: { claim: async () => undefined, matchAll: async () => [] },
    location: { origin: ORIGEM },
    skipWaiting: async () => undefined,
  };
  const fetch = async (u: unknown) => { pedidos.push(chave(u)); return { ok: true, clone() { return this; }, de: "rede" }; };
  const codigo = readFileSync(new URL("../public/sw.js", import.meta.url), "utf-8").replace("__VERSAO__", "v2").replace("__CASCA__", '["./", "assets/app.js"]');
  vm.runInNewContext(codigo, { self, caches, fetch, URL, Response, Date, console });
  const disparar = async (t: string, ev: Record<string, unknown> = {}) => {
    const esperas: Promise<unknown>[] = [];
    ouvintes[t]({ ...ev, waitUntil: (p: Promise<unknown>) => esperas.push(p) });
    await Promise.all(esperas);
  };
  return { lojas, disparar, pedidos };
}

describe("service worker: só os próprios caches", () => {
  it("activate: apaga os seus (novos e antigos sem prefixo) e deixa os dos outros sites do domínio", async () => {
    const a = ambiente({
      "escola-em-pauta-casca-v1": [ESCOPO + "assets/velho.js"],
      "casca-v0": [ESCOPO, ESCOPO + "assets/velho.js"],                              // antigo, só deste site
      "dados": [ESCOPO + "dados/base.json?v=1", ORIGEM + "/outro-site/dados/x.json"], // antigo, misturado com outro site
      "outro-site-v3": [ORIGEM + "/outro-site/index.html"],
      "casca-de-outro": [ORIGEM + "/outro-site/app.js"],
    });
    await a.disparar("activate");
    expect([...a.lojas.keys()].sort()).toEqual(["casca-de-outro", "dados", "outro-site-v3"]);
  });

  it("guardar: recusa endereço que começa com escopo/dados/ mas sai do escopo ('..')", async () => {
    const a = ambiente({});
    const fora = ESCOPO + "dados/../../outro-site/qualquer.json?v=1";
    await a.disparar("message", { data: { tipo: "guardar", urls: [ESCOPO + "dados/base.json?v=1", fora, ORIGEM + "/outro-site/y.json?v=1", ESCOPO + "dados/sem-versao.json"] } });
    const guardados = [...(a.lojas.get("escola-em-pauta-dados")?.keys() ?? [])];
    expect(guardados).toContain(ESCOPO + "dados/base.json?v=1");
    expect(guardados).not.toContain(ORIGEM + "/outro-site/qualquer.json?v=1");
    expect(guardados).not.toContain(ORIGEM + "/outro-site/y.json?v=1");
    expect(guardados).not.toContain(ESCOPO + "dados/sem-versao.json");
  });
});
