// @vitest-environment node
/** Leitura cruzada do Fable (revisão de 10/12/2026): a tela do modo Secretaria, já com o comportamento certo. */
/**
 * A tela do modo Secretaria de ponta a ponta, com DOM, Worker e rede de mentira: os cenários da revisão final de
 * 10/12/2026 (Fable e Codex), cada um com o que a técnica da Secretaria LÊ na tela, no impresso e no arquivo.
 * A "estrada" de mentira: km por dia = 1000 x a diferença de latitude entre a escola e a casa (0,01 grau = 10 km);
 * minutos = 2 x km. Assim cada criança tem um número próprio e dá para ver quando ele vai parar em outra.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { documento, El } from "./dom_falso";

vi.mock("../src/dados", () => ({ escola: async (c: number) => ESCOLAS.get(c) ?? null, nomes: async () => [], rendimento: async () => null, capacidade: async () => null }));
vi.mock("../src/estado", () => ({ vivo: () => true, novaGeracao: () => 1 }));
vi.mock("../src/telas/mapa-secretaria", async () => {
  const { El: E } = await import("./dom_falso");
  return { MapaSecretaria: class { el = new E("div"); estradas() {} centrar() {} modoMarcar() {} marcas() {} enquadrar() {} } };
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
async function soltar(): Promise<void> {
  Trabalhador.reter = false;
  for (let i = 0; i < 20; i++) {
    while (Trabalhador.fila.length) Trabalhador.fila.shift()!();
    await pausa();
  }
}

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
async function abrirBytes(codigo: number, bytes: Uint8Array, nome: string): Promise<void> {
  await telaSecretaria(main, 1, codigo);
  await pausa();
  const entrada = documento.getElementById("sec-arquivo")!;
  entrada.files = [{ name: nome, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }];
  entrada.disparar("change");
  for (let i = 0; i < 20; i++) await pausa();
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

const texto = () => main.textContent;
const botao = (t: string) => main.querySelectorAll("button").find((b) => b.textContent === t)!;
async function abrir(codigo: number, csv: string): Promise<void> {
  await telaSecretaria(main, 1, codigo);
  await pausa();
  const entrada = documento.getElementById("sec-arquivo")!;
  entrada.files = [{ name: "alunos.csv", arrayBuffer: async () => new TextEncoder().encode(csv).buffer }];
  entrada.disparar("change");
  for (let i = 0; i < 10; i++) await pausa();
}
/** A lista "Por criança" da tela: rótulo da criança -> o que está na coluna "Hoje". */
function porCrianca(): Record<string, string> {
  const linhas = main.querySelector(".sec-criancas")!.querySelectorAll("tr").slice(1);
  return Object.fromEntries(linhas.map((tr) => { const c = tr.filhos as El[]; return [c[0].textContent, c[2].textContent]; }));
}
const impresso = () => main.querySelector(".sec-papel")!.textContent;
/** n crianças com coordenada, a 0,01 grau (10 km por dia) uma da outra: a criança i tem 10 x (i+1) km hoje. */
const lista = (n: number, passo = 0.01) => "Matrícula;Latitude;Longitude\n" +
  Array.from({ length: n }, (_, i) => `M${i + 1};${(E[0] - passo * (i + 1)).toFixed(4)};${(E[1] + 0.001 * i).toFixed(4)}`).join("\n") + "\n";

/** Um ZIP mínimo, sem compressão (método 0): o leitor não confere o CRC. */
function zip(arquivos: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const partes: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let pos = 0;
  for (const [nome, texto] of Object.entries(arquivos)) {
    const n = enc.encode(nome);
    const d = enc.encode(texto);
    const local = new Uint8Array(30 + n.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint32(18, d.length, true);
    lv.setUint32(22, d.length, true);
    lv.setUint16(26, n.length, true);
    local.set(n, 30);
    const c = new Uint8Array(46 + n.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(20, d.length, true);
    cv.setUint32(24, d.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, pos, true);
    c.set(n, 46);
    partes.push(local, d);
    central.push(c);
    pos += local.length + d.length;
  }
  const tamCentral = central.reduce((s, c) => s + c.length, 0);
  const fim = new Uint8Array(22);
  const fv = new DataView(fim.buffer);
  fv.setUint32(0, 0x06054b50, true);
  fv.setUint16(8, central.length, true);
  fv.setUint16(10, central.length, true);
  fv.setUint32(12, tamCentral, true);
  fv.setUint32(16, pos, true);
  const tudo = [...partes, ...central, fim];
  const out = new Uint8Array(tudo.reduce((s, x) => s + x.length, 0));
  let k = 0;
  for (const x of tudo) {
    out.set(x, k);
    k += x.length;
  }
  return out;
}


const xlsx = (sheet: string) => zip({ "xl/workbook.xml": '<workbook><sheets><sheet name="Alunos" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml": sheet });
const cel = (ref: string, t: string) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`;
const passo3 = () => documento.getElementById("sec-passo-3")!.textContent;
const passo5 = () => documento.getElementById("sec-passo-5")!.textContent;

describe("T1: cabeçalho em dois andares com mescla (XLSX) chega ao impresso", () => {
  it("o cabeçalho de verdade (linha 2) não vira criança: 12 na lista e 12 no impresso", async () => {
    const doc = JSON.parse(gunzipSync(readFileSync(new URL("2912509.json.gz", LUGARES))).toString());
    const lugar = new Set<number>(doc.lugar);
    const nomes: string[] = doc.nomes.filter((k: string, j: number) => lugar.has(j) && doc.nuc[j].length === 1 && k.length >= 8 && !/\d/.test(k)).slice(0, 12);
    expect(nomes).toHaveLength(12);
    const linhas = nomes.map((k, i) => `<row r="${i + 3}">${cel(`A${i + 3}`, `Fictícia ${i + 1}`)}${cel(`B${i + 3}`, "3A")}${cel(`C${i + 3}`, k)}${cel(`D${i + 3}`, "s/n")}${cel(`E${i + 3}`, "Zona Rural")}</row>`).join("");
    const sheet = "<worksheet><sheetData>" +
      `<row r="1">${cel("A1", "Dados do aluno")}${cel("C1", "Endereço")}</row>` +
      `<row r="2">${cel("A2", "Nome")}${cel("B2", "Turma")}${cel("C2", "Rua")}${cel("D2", "Nº")}${cel("E2", "Bairro")}</row>` + linhas +
      '</sheetData><mergeCells count="2"><mergeCell ref="A1:B1"/><mergeCell ref="C1:E1"/></mergeCells></worksheet>';
    await abrirBytes(29000002, xlsx(sheet), "turma.xlsx");
    botao("Todas (12)").click();
    const item = documento.getElementById("sec-casa-0")!.textContent;
    botao("Calcular as distâncias").click();
    await soltar();
    expect(texto()).toContain("12 crianças desta escola na lista");
    expect(item).toContain("Linha 3");
    expect(item).not.toContain("Rua, Nº, Bairro");
    expect(impresso()).toContain("12 crianças consideradas");
  });
});

describe("T2: linha de turma e de total não entram como criança", () => {
  it("12 crianças na lista e nenhuma 'fora da conta'", async () => {
    const kids = Array.from({ length: 12 }, (_, i) => `Fictícia ${i + 1};${(E[0] - 0.01 * (i + 1)).toFixed(4)};${(E[1] + 0.001 * i).toFixed(4)}`).join("\n");
    await abrir(35000021, "Nome;Latitude;Longitude\nTURMA 3º ANO A;;\n" + kids + "\nTotal: 12 alunos;;\n");
    botao("Calcular as distâncias").click();
    await soltar();
    const frase = /Da lista da Secretaria[^.]*\./.exec(impresso())?.[0];
    expect(texto()).toContain("12 crianças desta escola na lista");
    expect(frase).toBeUndefined();
  });
});

describe("T3: cidade escrita com a UF junto", () => {
  it("'Eldorado/SP' e 'Eldorado - SP' são o município da escola: nenhuma vai para a conferência por isso", async () => {
    await abrir(35000022, "Matrícula;Endereço;Cidade\nM1;Barra do Braço;Eldorado/SP\nM2;Abobral;Eldorado - SP\nM3;Bairro Itapeuna;ELDORADO\n");
    for (let i = 0; i < 20; i++) await pausa();
    botao("Todas (3)").click();
    const itens = [0, 1, 2].map((i) => documento.getElementById(`sec-casa-${i}`)!.querySelector(".sec-casa-quem")!.textContent);
    for (const t of itens) expect(t).not.toContain("não foi reconhecida");
  });
});

describe("T4: escola pequena, todas as crianças com rota", () => {
  it("8 de 8 com rota: o impresso não diz 'só 8'", async () => {
    await abrir(35000023, lista(8));
    botao("Calcular as distâncias").click();
    await soltar();
    const frase = /Hoje, até[^.]*\.[^.]*\./.exec(impresso())?.[0];
    expect(frase).toContain("8 crianças, todas com rota pela estrada mapeada");
    expect(frase).not.toContain("só 8");
  });
});

describe("T5: o localizador ainda está baixando o índice de outra cidade quando ela clica em Calcular", () => {
  it("Calcular espera a busca terminar; depois, o resultado aparece e fica", async () => {
    vi.stubGlobal("fetch", redeLenta);
    portao.cod = "3203700"; // Muniz Freire/ES: uma criança mora no município vizinho (fictício), e a internet está lenta
    const kids = Array.from({ length: 10 }, (_, i) => `M${i + 1};;;;${(E[0] - 0.01 * (i + 1)).toFixed(4)};${(E[1] + 0.001 * i).toFixed(4)}`).join("\n");
    await abrir(35000024, "Matrícula;Endereço;Cidade;UF;Latitude;Longitude\n" + kids +
      "\nM11;Barra do Braço;Eldorado;SP;;\nM12;Abobral;Eldorado;SP;;\nM13;Córrego Boa Esperança;Muniz Freire;ES;;\nM14;Bairro Itapeuna;Eldorado;SP;;\n");
    for (let i = 0; i < 10; i++) await pausa();
    expect(botao("Calcular as distâncias").getAttribute("disabled")).not.toBeNull();
    expect(passo5()).toContain("Espere a busca dos nomes de lugar terminar");
    portao.soltar?.();                 // o índice de Muniz Freire chega
    for (let i = 0; i < 30; i++) await pausa();
    botao("Calcular as distâncias").click();
    await soltar();
    vi.stubGlobal("fetch", rede);
    portao.cod = null;
    expect(main.querySelector(".sec-papel")).not.toBeNull();
    expect(passo5()).not.toContain("Você mudou as casas ou as escolas depois do cálculo");
  });
});

describe("T6: as correções da corrida aguentam outros caminhos (devem PASSAR)", () => {
  it("trocar a coluna de identificação durante o cálculo: resultado escondido; calculando de novo, cada criança com o seu número", async () => {
    await abrir(35000025, "Matrícula;Nome;Latitude;Longitude\n" + Array.from({ length: 12 }, (_, i) =>
      `M${i + 1};Fictícia ${i + 1};${(E[0] - 0.02 - 0.01 * (i + 1)).toFixed(4)};${(E[1] - 0.01 + 0.001 * i).toFixed(4)}`).join("\n") + "\n");
    Trabalhador.reter = true;
    botao("Calcular as distâncias").click();
    await pausa();
    const sel = documento.getElementById("sec-id")!;
    sel.value = "1";
    sel.disparar("change");
    await soltar();
    expect(main.querySelector(".sec-papel")).toBeNull();
    botao(main.querySelectorAll("button").some((b) => b.textContent === "Calcular de novo") ? "Calcular de novo" : "Calcular as distâncias").click();
    await soltar();
    const tela = porCrianca();
    expect(tela["Linha 2 · Fictícia 1"]).toContain("10 km");
    expect(tela["Linha 13 · Fictícia 12"]).toContain("120 km");
  });

  it("abrir OUTRA planilha durante o cálculo: nenhum número da primeira aparece na segunda", async () => {
    await abrir(35000026, lista(12));
    Trabalhador.reter = true;
    botao("Calcular as distâncias").click();
    await pausa();
    const entrada = documento.getElementById("sec-arquivo")!;
    const outra = "Matrícula;Latitude;Longitude\n" + Array.from({ length: 12 }, (_, i) => `Z${i + 1};${(E[0] - 0.05 * (i + 1)).toFixed(4)};${(E[1]).toFixed(4)}`).join("\n") + "\n";
    entrada.files = [{ name: "outra.csv", arrayBuffer: async () => new TextEncoder().encode(outra).buffer }];
    entrada.disparar("change");
    for (let i = 0; i < 10; i++) await pausa();
    await soltar();
    expect(main.querySelector(".sec-papel")).toBeNull();
    const b = main.querySelectorAll("button").find((x) => x.textContent === "Calcular de novo" || x.textContent === "Calcular as distâncias")!;
    expect(b.getAttribute("disabled")).toBeNull();
    b.click();
    await soltar();
    const tela = porCrianca();
    expect(tela["Linha 2 · Z1"]).toContain("30 km");   // Z1 em -24,55; a escola em -24,52: 0,03 grau = 30 km (na 1ª planilha a linha 2 tinha 10 km)
    expect(Object.keys(tela).every((k) => k.includes("Z"))).toBe(true);
  });

  it("abrir um trabalho salvo durante o cálculo", async () => {
    await abrir(35000027, lista(12));
    documento.getElementById("sec-salvar")!.click();
    const salvo = JSON.parse(await ultimoArquivo!.text());
    salvo.casas = salvo.casas.slice(0, 11).reverse();     // outro trabalho: 11 crianças, noutra ordem
    Trabalhador.reter = true;
    botao("Calcular as distâncias").click();
    await pausa();
    const entrada = documento.getElementById("sec-arquivo")!;
    entrada.files = [{ name: "trabalho.json", arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(salvo)).buffer }];
    entrada.disparar("change");
    for (let i = 0; i < 10; i++) await pausa();
    await soltar();
    expect(main.querySelector(".sec-papel")).toBeNull();
    const b = main.querySelectorAll("button").find((x) => x.textContent === "Calcular de novo" || x.textContent === "Calcular as distâncias")!;
    b.click();
    await soltar();
    const tela = porCrianca();
    expect(Object.keys(tela)).toHaveLength(11);
    expect(tela["Linha 2 · M1"]).toContain("10 km");      // M1 em -24,51; a escola em -24,52
    expect(tela["Linha 12 · M11"]).toContain("90 km");
  });
});

describe("T7: o trabalho por linha (guardadas)", () => {
  it("escolher o lugar de um nome ambíguo e depois trocar a coluna de identificação: a escolha continua", async () => {
    await abrir(32000002, "Matrícula;Nome;Endereço\nM1;Fictícia A;Córrego Boa Esperança\nM2;Fictícia B;Córrego Boa Esperança\n");
    for (let i = 0; i < 20; i++) await pausa();
    botao("Todas (2)").click();
    documento.getElementById("sec-c0-op1")!.click();
    const antes = documento.getElementById("sec-casa-0")!.textContent;
    const sel = documento.getElementById("sec-id")!;
    sel.value = "1";
    sel.disparar("change");
    for (let i = 0; i < 20; i++) await pausa();
    botao("Todas (2)").click();
    const depois = documento.getElementById("sec-casa-0")!.textContent;
    expect(antes).toContain("escolhido por você");
    expect(depois).toContain("escolhido por você");
    expect(depois).toContain("✓ B");
  });

  it("trocar a coluna de identificação ENQUANTO o índice de lugares baixa: no fim, todas localizadas uma vez só", async () => {
    vi.stubGlobal("fetch", redeLenta);
    portao.cod = "2912509";
    // (o índice de Ibipitanga pode já estar guardado pelo T1; aí o portão não segura e o teste só confere o estado final)
    await abrir(29000002, "Matrícula;Nome;Endereço\nM1;Fictícia A;Açude Velho\nM2;Fictícia B;Açude Velho\n");
    const sel = documento.getElementById("sec-id")!;
    sel.value = "1";
    sel.disparar("change");
    portao.soltar?.();
    for (let i = 0; i < 30; i++) await pausa();
    vi.stubGlobal("fetch", rede);
    portao.cod = null;
    expect(passo3()).toMatch(/2 pelo nome do lugar/);
    expect(passo3()).not.toContain("Procurando");
  });
});

describe("T8: trabalho salvo com 'cidade não reconhecida' reabre", () => {
  it("salva e abre de novo: o aviso da cidade continua", async () => {
    await abrir(35000028, "Matrícula;Endereço;Cidade\nM1;Barra do Braço;Eldoradinho\n");
    for (let i = 0; i < 20; i++) await pausa();
    documento.getElementById("sec-salvar")!.click();
    const salvo = await ultimoArquivo!.text();
    const entrada = documento.getElementById("sec-arquivo")!;
    entrada.files = [{ name: "trabalho.json", arrayBuffer: async () => new TextEncoder().encode(salvo).buffer }];
    entrada.disparar("change");
    for (let i = 0; i < 20; i++) await pausa();
    expect(documento.getElementById("sec-erro-arquivo")!.textContent).toBe("");
    expect(passo3()).toContain("1 criança pede conferência");
  });
});
