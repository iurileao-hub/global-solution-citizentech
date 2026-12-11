// @vitest-environment node
/** Leitura cruzada do Fable (revisão de 10/12/2026): marcar no mapa enquanto o índice de lugares baixa. */
/**
 * A tela do modo Secretaria de ponta a ponta, com DOM, Worker e rede de mentira: os cenários da revisão final de
 * 10/12/2026 (Fable e Codex), cada um com o que a técnica da Secretaria LÊ na tela, no impresso e no arquivo.
 * A "estrada" de mentira: km por dia = 1000 x a diferença de latitude entre a escola e a casa (0,01 grau = 10 km);
 * minutos = 2 x km. Assim cada criança tem um número próprio e dá para ver quando ele vai parar em outra.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { documento, El } from "./dom_falso";

vi.mock("../src/dados", () => ({ escola: async (c: number) => ESCOLAS.get(c) ?? null, nomes: async () => [], rendimento: async () => null, capacidade: async () => null }));
vi.mock("../src/estado", () => ({ vivo: () => true, novaGeracao: () => 1 }));
vi.mock("../src/telas/mapa-secretaria", async () => {
  const { El: E } = await import("./dom_falso");
  return { MapaSecretaria: class { el = new E("div"); constructor(marcar: unknown) { (globalThis as Record<string, unknown>).__marcar = marcar; } estradas() {} centrar() {} modoMarcar() {} marcas() {} enquadrar() {} } };
});

type P = [number, number];
const ESCOLAS = new Map<number, unknown>();
const COORD: Record<string, Record<string, P>> = { "35": {}, "32": {}, "29": {} };
function escola(c: number, m: string, uf: string, p: P, receptoras: { c: number; n: string; p: P }[]) {
  COORD[String(Math.floor(c / 1e6))][String(c)] = p;
  for (const r of receptoras) COORD[String(Math.floor(r.c / 1e6))][String(r.c)] = r.p;
  ESCOLAS.set(c, { c, n: "ESCOLA DO SITIO", m, uf, r: "municipal", z: "rural", d: null, t: 30, e: { anos_iniciais: 30 }, s: {}, geo: true,
    rota: { v: 1, receptoras: receptoras.map((r, i) => ({ c: r.c, n: r.n, rural: false, km: 20 + i, min: 40, chao: 0, etapas: ["anos_iniciais"] })) } });
}

const E: P = [-24.5, -48.1];
// todas as escolas dos cenários, antes de a página pedir as coordenadas da UF (ela guarda a 1ª resposta)
escola(35000001, "Eldorado", "SP", E, [{ c: 35000091, n: "EMEF DA CIDADE", p: [E[0] + 0.05, E[1]] }]);
escola(35000002, "Eldorado", "SP", E, [
      { c: 35000092, n: "EMEF PERTO", p: [E[0] + 0.02, E[1]] },   // a 20 km da escola de hoje
      { c: 35000093, n: "EMEF LONGE", p: [E[0] + 0.30, E[1]] }]);
escola(35000003, "Eldorado", "SP", E, [{ c: 35000094, n: "EMEF DA CIDADE", p: [E[0] + 0.05, E[1]] }]);
escola(35000004, "Eldorado", "SP", E, []);
escola(35000005, "Eldorado", "SP", E, []);
escola(35000007, "Eldorado", "SP", E, []);
escola(35000006, "Eldorado", "SP", [-24.52, -48.11], []);
escola(32000001, "Muniz Freire", "ES", [-20.39, -41.42], []);
for (const c of [35000011, 35000012, 35000013, 35000015, 35000016, 35000017]) escola(c, "Eldorado", "SP", [-24.52, -48.11], []);
escola(29000001, "Ibipitanga", "BA", [-12.99, -42.26], []); // um município que nenhum cenário anterior baixou

/** O Worker de mentira: responde na hora, ou guarda as respostas até o teste soltar (a internet lenta). */
class Trabalhador {
  static reter = false;
  static fila: (() => void)[] = [];
  static semRota = (_casa: P): boolean => false;
  static falharArea = false;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  postMessage(msg: { id: number; tipo: string; origem: P; destinos: P[] }): void {
    const responder = () => {
      if (msg.tipo === "area") {
        this.onmessage!({ data: Trabalhador.falharArea ? { id: msg.id, ok: false, erro: "sem sinal" }
          : { id: msg.id, ok: true, nos: 1, blocos: 1, kb: 1, desenho: {} } });
      }
      else this.onmessage!({ data: { id: msg.id, ok: true, rotas: msg.destinos.map((d) => {
        const km = Math.round(Math.abs(d[0] - msg.origem[0]) * 10000) / 10;
        return Trabalhador.semRota(d) ? { km: null, min: null, chao: null, reta: 1, acesso: 2, aviso: "casa a 2.0 km da estrada mapeada mais próxima" }
          : { km, min: km * 2, chao: 0, reta: km / 2, acesso: 0, aviso: null };
      }) } });
    };
    if (Trabalhador.reter) Trabalhador.fila.push(responder);
    else queueMicrotask(responder);
  }
}
const pausa = () => new Promise((r) => setTimeout(r, 5));

const LUGARES = new URL("../../data/contrato_lugares/", import.meta.url);
async function rede(url: string): Promise<Response> {
  const u = String(url);
  const m = /malha\/escolas\/(\d+)\.json$/.exec(u);
  if (m) return new Response(JSON.stringify(COORD[m[1]] ?? {}));
  if (u.endsWith("lugares/indice.json")) return new Response(JSON.stringify({ SP: { ELDORADO: 3514809 }, ES: { "MUNIZ FREIRE": 3203700 }, BA: { IBIPITANGA: 2912509 } }));
  const l = /lugares\/(\d+)\.json\.gz$/.exec(u);
  if (l) return new Response(readFileSync(new URL(`${l[1]}.json.gz`, LUGARES)));
  return new Response("", { status: 404 });
}


// ---- escolas e rede destes cenários (revisão Fable 2) ----
for (const c of [35000021, 35000022, 35000023, 35000024, 35000025, 35000026, 35000027, 35000028, 35000029]) escola(c, "Eldorado", "SP", [-24.52, -48.11], []);
escola(29000002, "Ibipitanga", "BA", [-12.88, -42.49], []);
escola(32000002, "Muniz Freire", "ES", [-20.39, -41.42], []);
/** Segura o download do índice de lugares de um município até o teste soltar. */
const portao: { cod: string | null; soltar: (() => void) | null } = { cod: null, soltar: null };
async function redeLenta(url: string): Promise<Response> {
  const l = /lugares\/(\d+)\.json\.gz$/.exec(String(url));
  if (l && l[1] === portao.cod) await new Promise<void>((ok) => { portao.soltar = ok; });
  return rede(url);
}
let telaSecretaria: (main: unknown, g: number, codigo: number | null) => Promise<void>;
let ultimoArquivo: Blob | null = null;
const main = new El("main");

beforeAll(async () => {
  documento.body.append(main);
  vi.stubGlobal("Node", El);
  vi.stubGlobal("document", documento);
  vi.stubGlobal("window", { addEventListener: () => {}, print: () => {} });
  vi.stubGlobal("location", { href: "http://local/#/secretaria" });
  vi.stubGlobal("Worker", Trabalhador);
  vi.stubGlobal("fetch", rede);
  URL.createObjectURL = (b: Blob) => { ultimoArquivo = b; return "blob:x"; };
  ({ telaSecretaria } = await import("../src/telas/secretaria") as never);
});

const botao = (t: string) => main.querySelectorAll("button").find((b) => b.textContent === t)!;
async function abrir(codigo: number, csv: string): Promise<void> {
  await telaSecretaria(main, 1, codigo);
  await pausa();
  const entrada = documento.getElementById("sec-arquivo")!;
  entrada.files = [{ name: "alunos.csv", arrayBuffer: async () => new TextEncoder().encode(csv).buffer }];
  entrada.disparar("change");
  for (let i = 0; i < 10; i++) await pausa();
}

const passo3 = () => documento.getElementById("sec-passo-3")!.textContent;
const clicarNoMapa = (p: [number, number]) => ((globalThis as Record<string, unknown>).__marcar as (p: [number, number]) => void)(p);

describe("T10: marcar no mapa enquanto o índice de lugares ainda baixa", () => {
  it("o palpite pelo nome chega depois e NÃO passa por cima do ponto que ela marcou", async () => {
    vi.stubGlobal("fetch", redeLenta);
    portao.cod = "3514809";            // a internet lenta: o índice de Eldorado demora
    await abrir(35000029, "Matrícula;Endereço\nM1;Barra do Braço\nM2;Abobral\n");
    expect(passo3()).toContain("Procurando 2 endereços");
    // enquanto espera, ela marca a casa da M1 no mapa (conhece a família; a casa fica noutro canto do bairro)
    documento.getElementById("sec-c0-marcar")!.click();
    const marcado: [number, number] = [-24.6, -48.3];
    clicarNoMapa(marcado);
    botao("Todas (2)").click();
    const logoDepois = documento.getElementById("sec-casa-0")!.querySelector(".sec-casa-quem")!.textContent;
    documento.getElementById("sec-salvar")!.click();
    const pontoMarcado = JSON.parse(await ultimoArquivo!.text()).casas[0].ponto;
    portao.soltar?.();                 // o índice chega
    for (let i = 0; i < 30; i++) await pausa();
    botao("Todas (2)").click();
    const noFim = documento.getElementById("sec-casa-0")!.querySelector(".sec-casa-quem")!.textContent;
    documento.getElementById("sec-salvar")!.click();
    const k = JSON.parse(await ultimoArquivo!.text()).casas[0];
    vi.stubGlobal("fetch", rede);
    portao.cod = null;
    expect(logoDepois).toContain("marcada no mapa");
    expect(pontoMarcado).toEqual(marcado);
    expect(noFim).toContain("marcada no mapa");
    expect(k.ponto).toEqual(marcado);
    expect(k.como).toBe("mapa");
  });
});
