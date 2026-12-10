// @vitest-environment node
import { describe, expect, it } from "vitest";
import { colunaDe, latDaLinha, linhaDe, pedacos, sombrear, terrarium, zoomPara } from "../src/telas/fundo";

describe("pedaços do Web Mercator", () => {
  it("Eldorado/SP cai no pedaço 1497/2336 do zoom 12 (conferido no servidor)", () => {
    expect(Math.floor(colunaDe(-48.4063, 12))).toBe(1497);
    expect(Math.floor(linhaDe(-24.6015, 12))).toBe(2336);
  });
  it("latDaLinha é o inverso de linhaDe", () => {
    for (const lat of [-33.7, -24.6, -3.1, 0, 4.5]) expect(latDaLinha(linhaDe(lat, 12), 12)).toBeCloseTo(lat, 9);
  });
  it("pedaços cobrem os limites, com o norte na linha menor", () => {
    const p = pedacos({ lat0: -24.7, lat1: -24.5, lon0: -48.5, lon1: -48.3 }, 12);
    expect(p.x0).toBeLessThanOrEqual(p.x1);
    expect(p.y0).toBeLessThanOrEqual(p.y1);
    expect(latDaLinha(p.y0, 12)).toBeGreaterThanOrEqual(-24.5);
    expect(latDaLinha(p.y1 + 1, 12)).toBeLessThanOrEqual(-24.7);
  });
});

describe("zoom do fundo", () => {
  const lim = { lat0: -24.7, lat1: -24.5, lon0: -48.5, lon1: -48.3 };
  it("pede pixels suficientes para a largura", () => {
    const z = zoomPara(lim, 1080, 512, 16);
    expect((512 * 2 ** z * 0.2) / 360).toBeGreaterThanOrEqual(1080);
    expect((512 * 2 ** (z - 1) * 0.2) / 360).toBeLessThan(1080);
  });
  it("respeita o zoom máximo da fonte", () => expect(zoomPara(lim, 1e6, 512, 12)).toBe(12));
  it("desce o zoom quando seriam pedaços demais", () => {
    const largo = { lat0: -26, lat1: -22, lon0: -50, lon1: -46 };
    const z = zoomPara(largo, 1080, 256, 14);
    const p = pedacos(largo, z);
    expect((p.x1 - p.x0 + 1) * (p.y1 - p.y0 + 1)).toBeLessThanOrEqual(36);
  });
});

describe("relevo", () => {
  it("terrarium: 128,0,0 é o nível do mar", () => {
    expect(terrarium(128, 0, 0)).toBe(0);
    expect(terrarium(130, 10, 128)).toBeCloseTo(522.5, 6);
  });
  it("plano dá sen(45°); encosta virada para noroeste clareia, para sudeste escurece", () => {
    const n = 5;
    const plano = sombrear(new Float32Array(n * n), n, n, 30);
    expect(plano[12]).toBeCloseTo(Math.SQRT1_2, 6);
    // terreno que sobe para o leste: a encosta olha para oeste (luz do noroeste bate de frente, em parte)
    const sobeLeste = Float32Array.from({ length: n * n }, (_, k) => (k % n) * 30);
    // terreno que sobe para o oeste: olha para leste, de costas para a luz
    const sobeOeste = Float32Array.from({ length: n * n }, (_, k) => (n - 1 - (k % n)) * 30);
    expect(sombrear(sobeLeste, n, n, 30)[12]).toBeGreaterThan(Math.SQRT1_2);
    expect(sombrear(sobeOeste, n, n, 30)[12]).toBeLessThan(Math.SQRT1_2);
    // a linha 0 é o norte: terreno que sobe para o sul olha para o norte e clareia
    const sobeSul = Float32Array.from({ length: n * n }, (_, k) => Math.floor(k / n) * 30);
    expect(sombrear(sobeSul, n, n, 30)[12]).toBeGreaterThan(Math.SQRT1_2);
  });
});

describe("graus na moldura", async () => {
  const { grau } = await import("../src/telas/prancha");
  it("minutos no passo comum", () => {
    expect(grau(-48.4, "lon", 0.05)).toBe("48°24′ O");
    expect(grau(-24, "lat", 0.25)).toBe("24° S");
  });
  it("com passo de 0,005° (18″), duas linhas vizinhas não repetem o rótulo", () => {
    expect(grau(-48.415, "lon", 0.005)).not.toBe(grau(-48.42, "lon", 0.005));
    expect(grau(-48.415, "lon", 0.005)).toBe("48°24′54″ O");
  });
});
