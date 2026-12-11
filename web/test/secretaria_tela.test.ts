/**
 * A tela do modo Secretaria de ponta a ponta, com DOM, Worker e rede de mentira: os cenários da revisão final de
 * 10/12/2026 (Fable e Codex), cada um com o que a técnica da Secretaria LÊ na tela, no impresso e no arquivo.
 * A "estrada" de mentira: km por dia = 1000 x a diferença de latitude entre a escola e a casa (0,01 grau = 10 km);
 * minutos = 2 x km. Assim cada criança tem um número próprio e dá para ver quando ele vai parar em outra.
 */
// @vitest-environment node
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { documento, El } from "./dom_falso";

vi.mock("../src/dados", () => ({ escola: async (c: number) => ESCOLAS.get(c) ?? null, nomes: async () => [],
  rendimento: async () => { if (REND === "erro") throw new Error("sem sinal"); return REND; },
  capacidade: async () => { if (CAP === "erro") throw new Error("sem sinal"); return CAP; } }));
vi.mock("../src/estado", () => ({ vivo: () => true, novaGeracao: () => 1 }));
vi.mock("../src/telas/mapa-secretaria", async () => {
  const { El: E } = await import("./dom_falso");
  return { MapaSecretaria: class { el = new E("div"); estradas() {} centrar() {} modoMarcar() {} marcas() {} enquadrar() {} } };
});

type P = [number, number];
const ESCOLAS = new Map<number, unknown>();
/** O que rendimento() devolve: null (dados sem o arquivo), o documento, ou "erro" (sem internet). */
let REND: unknown = null;
/** O mesmo para capacidade(). */
let CAP: unknown = null;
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
escola(35000008, "Eldorado", "SP", E, [{ c: 35000095, n: "EMEF DO CENTRO", p: [E[0] + 0.04, E[1]] }]);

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

describe("A. a conta termina com a lista diferente da que começou", () => {
  it("A1: 'Deixar de fora' durante o cálculo: cada criança fica com a distância de OUTRA, sem aviso", async () => {
    await abrir(35000001, lista(12));
    expect(texto()).toContain("12 crianças desta escola na lista");
    Trabalhador.reter = true;                         // a internet lenta: o mapa das estradas ainda está baixando
    botao("Calcular as distâncias").click();
    await pausa();
    expect(texto()).toContain("Preparando o mapa das estradas...");
    botao("Todas (12)").click();                      // enquanto espera, a técnica olha a lista...
    documento.getElementById("sec-c0-fora")!.click(); // ...e tira a primeira criança (mudou de escola, por exemplo)
    await soltar();
    // mudou no meio: o resultado não aparece (sairia com o número de uma criança na linha de outra)
    expect(texto()).toContain("Você mudou as casas ou as escolas depois do cálculo");
    expect(main.querySelector(".sec-papel")).toBeNull();
    botao("Calcular de novo").click();
    await soltar();
    const tela = porCrianca();
    // a criança M2 mora a 0,02 grau = 20 km por dia; M12, 120 km
    expect(tela["Linha 3 · M2"]).toContain("20 km");
    expect(tela["Linha 13 · M12"]).toContain("120 km");
    expect(impresso()).toContain("11 crianças consideradas");
    botao("Baixar a lista por criança").click();
    const csv = (await ultimoArquivo!.text()).split("\r\n").slice(1, 4).map((l) => { const c = l.split(";"); return `${c[1]}:${c[6]}`; });
    expect(csv).toEqual(["M1:", "M2:20,0", "M3:30,0"]);
  });

  it("A2: trocar a escola de destino durante o cálculo: a coluna da escola B traz os números da escola A", async () => { // a 300 km
    await abrir(35000002, lista(12));
    Trabalhador.reter = true;
    botao("Calcular as distâncias").click();           // marcada: EMEF PERTO (a principal da ficha)
    await pausa();
    const perto = documento.getElementById("sec-d-35000092")!, longe = documento.getElementById("sec-d-35000093")!;
    perto.checked = false; perto.disparar("change");   // a proposta cita a outra: desmarca a PERTO...
    const longe2 = documento.getElementById("sec-d-35000093")!;
    longe2.checked = true; longe2.disparar("change");  // ...e marca a LONGE, sem esperar o cálculo acabar
    void longe;
    await soltar();
    expect(main.querySelector(".sec-papel")).toBeNull();
    botao("Calcular de novo").click();
    await soltar();
    const frase = /Se forem para a [^:]*: metade teria até [^.]*\./.exec(impresso())?.[0];
    // o certo para a EMEF LONGE: a criança do meio faria (300 + 65) km por dia; a frase traz os 85 km da EMEF PERTO
    expect(frase).toContain("Longe");
    expect(frase).toContain("365 km");
  });

  it("A3: 'Incluir de novo' durante o cálculo: a tela quebra (falta a medida de uma criança)", async () => {
    await abrir(35000007, lista(12));
    botao("Todas (12)").click();
    documento.getElementById("sec-c0-fora")!.click();    // antes de calcular: a primeira criança fica de fora
    Trabalhador.reter = true;
    botao("Calcular as distâncias").click();
    await pausa();
    documento.getElementById("sec-c0-incluir")!.click(); // durante o cálculo: ela volta atrás
    const erros: unknown[] = [];
    const pega = (e: unknown) => erros.push(e);
    process.on("unhandledRejection", pega);
    await soltar();
    process.off("unhandledRejection", pega);
    expect(erros).toEqual([]);
    expect(texto()).not.toMatch(/Medindo as estradas\.\.\.|Preparando o mapa das estradas\.\.\./);
    expect(texto()).toContain("Você mudou as casas ou as escolas depois do cálculo");
  });
});

describe("B. a 'metade das crianças' do impresso", () => {
  it("B1: 12 crianças consideradas, só 2 com rota: o impresso ainda dá a distância típica (de 2 crianças)", async () => {
    Trabalhador.semRota = (casa) => casa[0] < E[0] - 0.025; // só as duas primeiras casas têm estrada mapeada perto
    await abrir(35000003, lista(12));
    botao("Calcular as distâncias").click();
    await soltar();
    const p = impresso();
    expect(p).not.toContain("metade das crianças tem até");
    expect(p).toContain("só 2 crianças têm rota pela estrada mapeada");
  });

  it("B2: nenhuma com rota: 'metade das crianças tem até sem rota de estrada por dia'", async () => {
    Trabalhador.semRota = () => true;
    await abrir(35000004, lista(12));
    botao("Calcular as distâncias").click();
    await soltar();
    expect(impresso()).not.toContain("até sem rota");
    expect(impresso()).toContain("nenhuma criança tem rota pela estrada mapeada");
    Trabalhador.semRota = () => false;
  });

  it("B3: 'metade tem até 12 km' com mediana 12,5: só 4 das 10 crianças têm até 12 km", async () => {
    const km = [3, 5, 8, 11, 12.2, 12.8, 20, 25, 30, 40];
    const csv = "Matrícula;Latitude;Longitude\n" + km.map((x, i) => `M${i + 1};${(E[0] - x / 1000).toFixed(5)};${(E[1] + 0.001 * i).toFixed(4)}`).join("\n") + "\n";
    Trabalhador.semRota = () => false;
    await abrir(35000005, csv);
    botao("Calcular as distâncias").click();
    await soltar();
    const frase = /Hoje, até[^.]*\./.exec(impresso())?.[0];
    // "até" arredonda para cima: 12,5 -> "até 13 km" (5 das 10 crianças têm até 13 km: a frase é verdadeira)
    expect(frase).toContain("até 13 km");
  });
});

describe("N6. nome parecido", () => {
  it("N6a: 'Córrego dos Carneiros' (não existe em Eldorado) cai na 'Carteiros': vai para a fila e diz o nome achado", async () => {
    const enderecos = ["Córrego dos Carneiros", "Bairro Itapeuna", "Abobral", "Barra do Braço", "Sitio no Sapatú", "Bairro Itapeuna",
      "Abobral", "Barra do Braço", "Bairro Itapeuna", "Abobral"];
    await abrir(35000006, "Matrícula;Endereço\n" + enderecos.map((e, i) => `M${i + 1};${e}`).join("\n") + "\n");
    for (let i = 0; i < 20; i++) await pausa();
    const passo3 = documento.getElementById("sec-passo-3")!.textContent;
    botao("Todas (10)").click();
    const item = documento.getElementById("sec-casa-0")!.textContent;
    expect(item).toContain("achado como \u201cCARTEIROS\u201d");
    botao("Calcular as distâncias").click();
    await soltar();
    // a afirmação N6: a tela avisa. O que se espera de um aviso: a criança na fila "A conferir" e contada no impresso
    expect(passo3).not.toContain("Nenhuma criança pede conferência");
    expect(impresso()).toContain("ainda não conferida");
  });

  it("N6b: nome parecido E em mais de um lugar ('Córrego Boa Esperansa', Muniz Freire): o aviso continua", async () => {
    await abrir(32000001, "Matrícula;Endereço\nM1;Córrego Boa Esperansa\nM2;Córrego Boa Esperança\n");
    for (let i = 0; i < 20; i++) await pausa();
    botao("Todas (2)").click();
    const [errado, certo] = [0, 1].map((i) => documento.getElementById(`sec-casa-${i}`)!.querySelector(".sec-casa-quem")!.textContent);
    documento.getElementById("sec-c0-op0")!.click(); // ela escolhe um dos lugares
    await pausa();
    botao("Calcular as distâncias").click();
    await soltar();
    main.querySelectorAll("button").find((b) => b.textContent === "Baixar a lista por criança")!.click();
    const csv = (await ultimoArquivo!.text()).split("\r\n").slice(1, 3).map((l) => l.split(";").slice(1, 4).join(" | "));
    expect(errado).toMatch(/diferente|parecido/);
    expect(certo).not.toMatch(/diferente|parecido/);
    expect(csv[0]).toContain("achado como");
  });
});

describe("C. o trabalho da técnica não se perde nem engana", () => {
  it("trocar a coluna de identificação mantém quem ela deixou de fora", async () => {
    await abrir(35000011, "Matrícula;Nome;Latitude;Longitude\nM1;Fictícia A;-24.53;-48.11\nM2;Fictícia B;-24.54;-48.11\n");
    botao("Todas (2)").click();
    documento.getElementById("sec-c0-fora")!.click();
    expect(texto()).toContain("1 deixada de fora");
    const sel = documento.getElementById("sec-id")!;
    sel.value = "1"; // a coluna Nome
    sel.disparar("change");
    expect(texto()).toContain("1 deixada de fora");
  });

  it("cidade da planilha que o índice não conhece: o palpite no município da escola vai para a conferência", async () => {
    await abrir(35000012, "Matrícula;Endereço;Cidade\nM1;Barra do Braço;Eldoradinho\n");
    for (let i = 0; i < 20; i++) await pausa();
    const passo3 = documento.getElementById("sec-passo-3")!.textContent;
    expect(passo3).toContain("1 criança pede conferência");
    expect(documento.getElementById("sec-casa-0")!.textContent).toContain("a cidade da planilha não foi reconhecida");
  });

  it("falhou o download do mapa: o botão continua ativo e, com a internet de volta, calcula", async () => {
    await abrir(35000013, lista(12));
    Trabalhador.falharArea = true;
    botao("Calcular as distâncias").click();
    await soltar();
    expect(texto()).toContain("Religue a internet e clique de novo");
    expect(botao("Calcular as distâncias").getAttribute("disabled")).toBeNull();
    Trabalhador.falharArea = false;
    botao("Calcular as distâncias").click();
    await soltar();
    expect(impresso()).toContain("12 crianças consideradas");
  });

  it("trabalho salvo quando faltou internet: ao reabrir, procura os nomes de lugar de novo", async () => {
    vi.stubGlobal("fetch", async (u: string) => (String(u).includes("lugares/") ? Promise.reject(new Error("sem sinal")) : rede(u)));
    await abrir(29000001, "Matrícula;Endereço\nM1;Açude Velho\n");
    for (let i = 0; i < 10; i++) await pausa();
    expect(documento.getElementById("sec-lugares-de-novo")).not.toBeNull();
    documento.getElementById("sec-salvar")!.click();
    const salvo = await ultimoArquivo!.text();
    vi.stubGlobal("fetch", rede);
    const entrada = documento.getElementById("sec-arquivo")!;
    entrada.files = [{ name: "trabalho.json", arrayBuffer: async () => new TextEncoder().encode(salvo).buffer }];
    entrada.disparar("change");
    for (let i = 0; i < 20; i++) await pausa();
    expect(documento.getElementById("sec-passo-3")!.textContent).toMatch(/1 pelo nome do lugar/);
  });
});

describe("D. leitura cruzada do Codex (10/12)", () => {
  it("outra planilha, mesma linha e mesmo endereço: não herda o 'deixar de fora' da anterior", async () => {
    await abrir(35000015, "Matrícula;Endereço;Latitude;Longitude\nM1;Estrada A;-24.53;-48.11\n");
    botao("Todas (1)").click();
    documento.getElementById("sec-c0-fora")!.click();
    expect(texto()).toContain("1 deixada de fora");
    await abrir(35000015, "Matrícula;Endereço;Latitude;Longitude\nM9;Estrada A;-24.53;-48.11\n");
    expect(texto()).not.toContain("deixada de fora");
  });

  it("desmarcar e remarcar a escola traz de volta quem foi deixado de fora", async () => {
    await abrir(35000016, "Matrícula;Escola;Latitude;Longitude\nM1;ESCOLA DO SITIO;-24.53;-48.11\nM2;Riacho;-24.54;-48.11\n");
    botao("Todas (1)").click();
    documento.getElementById("sec-c0-fora")!.click();
    let caixa = main.querySelectorAll("input").find((b) => b.id.startsWith("sec-ep-") && b.checked)!;
    const id = caixa.id;
    caixa.checked = false;
    caixa.disparar("change");
    caixa = documento.getElementById(id)!;
    caixa.checked = true;
    caixa.disparar("change");
    expect(documento.getElementById("sec-passo-3")!.textContent).toContain("1 deixada de fora");
  });

  it("só parte da turma com rota: a mediana diz de quantas crianças é", async () => {
    Trabalhador.semRota = (p) => p[0] < E[0] - 0.105; // 10 de 30 com rota
    await abrir(35000017, lista(30));
    botao("Calcular as distâncias").click();
    await soltar();
    expect(impresso()).toContain("metade das 10 crianças com rota pela estrada mapeada tem até");
    Trabalhador.semRota = () => false;
  });
});

describe("R. reprovação, abandono e IDEB no impresso (PL 3.091/2024, art. 4º, III)", () => {
  it("a escola e o destino lado a lado, na mesma etapa, em crianças e porcentagem", async () => {
    REND = { anos: [2023, 2024, 2025], ano_ideb: 2023, fonte: "INEP", escolas: {
      "35000008": { anos_iniciais: [45, 1, 0, [2023, 2024, 2025], null] },
      "35000095": { anos_iniciais: [900, 9.0, 1.8, [2023, 2024, 2025], 6.1] } } };
    await abrir(35000008, lista(6));
    botao("Calcular as distâncias").click();
    await soltar();
    const p = impresso();
    expect(p).toContain("Reprovação, abandono e IDEB, pelo INEP");
    expect(p).toContain("Somados de 2023 a 2025");
    expect(p).toContain("cerca de 1 (2,2%)");   // 1 reprovação em 45 matrículas
    expect(p).toContain("cerca de 9 (1,0%)");   // 9 em 900
    expect(p).toContain("cerca de 2 (0,2%)");   // 1,8 abandonos: arredonda para 2
    expect(p).toContain("não divulgado");
    expect(p).toContain("6,1");
    expect(p).toContain("Sem IDEB não quer dizer resultado ruim");
    REND = null;
  });

  it("sem internet na hora de baixar: o resto do impresso sai, e diz o que faltou", async () => {
    REND = "erro";
    await abrir(35000008, lista(6));
    botao("Calcular as distâncias").click();
    await soltar();
    const p = impresso();
    expect(p).toContain("crianças consideradas");
    expect(p).toContain("Não foi possível baixar estes números no cálculo");
    REND = null;
  });

  it("dados sem o arquivo de rendimento: a seção não aparece", async () => {
    await abrir(35000008, lista(6));
    botao("Calcular as distâncias").click();
    await soltar();
    expect(impresso()).not.toContain("Reprovação, abandono e IDEB");
  });
});

describe("C. turmas, salas e docentes no impresso (PL 3.091/2024, art. 4º, I)", () => {
  it("a escola e o destino, com as crianças DA LISTA chegando: média de hoje e com elas, e turmas a mais", async () => {
    CAP = { ano: 2025, fonte: "Censo", escolas: { "35000008": [30, 2, 2, 3], "35000095": [250, 10, 8, 14] } };
    await abrir(35000008, lista(6));
    botao("Calcular as distâncias").click();
    await soltar();
    const p = impresso();
    expect(p).toContain("Turmas, salas e docentes, pelo Censo Escolar");
    expect(p).toContain("as 6 crianças desta lista");
    expect(p).toContain("250 em 10");
    expect(p).toContain("25,0 → 25,6");   // (250 + 6) / 10
    expect(p).toContain("Vaga, turno e o limite de alunos por turma");
    const linhas = main.querySelector(".sec-papel")!.querySelector(".capacidade")!.querySelectorAll("tr");
    expect(linhas.at(-1)!.textContent.endsWith("1")).toBe(true); // 6 crianças em turmas de 25: 1 turma a mais
    CAP = null;
  });

  it("sem internet na hora de baixar: diz o que faltou", async () => {
    CAP = "erro";
    await abrir(35000008, lista(6));
    botao("Calcular as distâncias").click();
    await soltar();
    expect(impresso()).toContain("Turmas, salas e docentes");
    expect(impresso()).toContain("Não foi possível baixar estes números no cálculo");
    CAP = null;
  });

  it("dados sem o arquivo de capacidade: a seção não aparece", async () => {
    await abrir(35000008, lista(6));
    botao("Calcular as distâncias").click();
    await soltar();
    expect(impresso()).not.toContain("Turmas, salas e docentes");
  });
});
