"""Camada das casas (escola_em_pauta.casas): preparo dos dados, lote por escola e validação.

PASSOS
  preparar-setores      Agregados por Setores 2022 -> crianças estimadas por etapa em cada setor
  preparar-uf UF ...    CNEFE 2022 da UF -> casas em ladrilhos de 0,25 grau com o peso por etapa
  rodar                 a camada para uma lista de escolas (ou todas as com rota), uma linha JSON por escola,
                        gravada com fsync e retomável, como o pré-cálculo das rotas
  amostra-validacao     1º teste: amostra sorteada em 5 UFs (critério fixado antes de rodar)
  validar               1º teste: Spearman da distância das casas × fração que usa transporte (Censo Escolar)
  amostra-municipios    2º teste: escolas sorteadas dentro de municípios, em outras 5 UFs
  validar-mun           2º teste: concordância de pares de escolas do MESMO município
  amostra-nacional      amostra das escolas do país para os números agregados
  agregado              números agregados por bacia e o mais conservador deles

Resultado: o 1º teste (escolas de municípios diferentes) não passou, porque a política de transporte de
cada município se mistura com a geografia. O 2º, dentro do município, passou. Por isso a camada entra
como números agregados (a escola típica), não como faixa publicada por escola.

Dados (fora do git, públicos e re-baixáveis):
  dados/brutos/ibge_agregados_setores_2022/  (ftp.ibge.gov.br/Censos/Censo_Demografico_2022/Agregados_por_Setores_Censitarios/)
  dados/brutos/ibge_cnefe_2022/<cod>_<UF>.zip (ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/...)
Saídas em dados/processados/casas/.

Que malha cada escola usa: a menor célula do cache (dados/processados/osm_celulas) que contém a escola, a
receptora da ficha e 8 km de folga ao redor. A folga deixa as casas da bacia dentro do grafo; o teste
confere que o km escola a escola recalculado nessa malha é o mesmo da ficha.
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import random
import sys
import time
from collections import defaultdict
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ / "src"))
sys.path.insert(0, str(RAIZ / "scripts"))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from escola_em_pauta import casas, grafo  # noqa: E402

BRUTOS = RAIZ / "dados" / "brutos"
DIR = RAIZ / "dados" / "processados" / "casas"
SETORES = DIR / "criancas_setor.parquet"
LADRILHOS = DIR / "ladrilhos"
CELULAS = RAIZ / "dados" / "processados" / "osm_celulas"
INDICE = RAIZ / "data" / "escolas_campo.json.gz"
LADO = 0.25  # grau, o mesmo passo das células de rota
MARGEM_KM = 8.0
COD_UF = {"RO": 11, "AC": 12, "AM": 13, "RR": 14, "PA": 15, "AP": 16, "TO": 17, "MA": 21, "PI": 22, "CE": 23,
          "RN": 24, "PB": 25, "PE": 26, "AL": 27, "SE": 28, "BA": 29, "MG": 31, "ES": 32, "RJ": 33, "SP": 35,
          "PR": 41, "SC": 42, "RS": 43, "MS": 50, "MT": 51, "GO": 52, "DF": 53}


def log(msg: str) -> None:
    print(time.strftime("%H:%M:%S"), msg, file=sys.stderr, flush=True)


# ------------------------------------------------------------------------------------------------
# Preparo
# ------------------------------------------------------------------------------------------------
def cmd_preparar_setores(_a) -> None:
    d = BRUTOS / "ibge_agregados_setores_2022"
    dem = pd.read_csv(next(d.glob("Agregados_por_setores_demografia_BR*.zip")), sep=";", dtype=str,
                      usecols=["CD_setor", *casas.FAIXAS])
    bas = pd.read_csv(next(d.glob("Agregados_por_setores_basico_BR*.zip")), sep=";", dtype=str, encoding="latin1",
                      usecols=["CD_SETOR", "CD_SIT", "CD_MUN", "CD_UF", "v0001"])
    cr = casas.criancas_por_setor(dem, bas)
    DIR.mkdir(parents=True, exist_ok=True)
    cr.to_parquet(SETORES)
    log(f"{len(cr)} setores, {int(cr.suprimido.sum())} com idade suprimida; crianças estimadas: "
        + ", ".join(f"{e} {cr[e].sum() / 1e6:.2f} mi" for e in casas.ETAPAS))


def casas_da_uf(uf: str) -> pd.DataFrame:
    """Domicílios particulares (espécie 1) do CNEFE com coordenada de endereço (níveis 1 a 3)."""
    zp = BRUTOS / "ibge_cnefe_2022" / f"{COD_UF[uf]}_{uf}.zip"
    partes = []
    for ch in pd.read_csv(zp, sep=";", usecols=["COD_SETOR", "LATITUDE", "LONGITUDE", "NV_GEO_COORD", "COD_ESPECIE"],
                          dtype={"COD_SETOR": str}, chunksize=2_000_000, encoding="latin1"):
        ch = ch[(ch.COD_ESPECIE == 1) & (ch.NV_GEO_COORD <= 3)]
        partes.append(pd.DataFrame({"setor": ch.COD_SETOR.str[:15].to_numpy(),
                                    "lat": ch.LATITUDE.astype("float32").to_numpy(),
                                    "lon": ch.LONGITUDE.astype("float32").to_numpy()}))
    return pd.concat(partes, ignore_index=True)


GPKG = BRUTOS / "ibge_setores_2022_gpkg"


def poligonos_dos_setores(uf: str):
    """Códigos e polígonos da malha DEFINITIVA de setores 2022 da UF (GeoPackage do IBGE, SIRGAS 2000).

    Lido com sqlite3 (o GeoPackage é um banco SQLite): cada geometria é um cabeçalho "GP" + WKB; o tamanho
    do cabeçalho depende do envelope indicado nos bits 1-3 do byte de flags."""
    import sqlite3

    import shapely

    con = sqlite3.connect(GPKG / f"{uf}_setores_CD2022.gpkg")
    tab = con.execute("select table_name from gpkg_contents where data_type='features'").fetchone()[0]
    cods, wkbs = [], []
    for cod, blob in con.execute(f"select CD_SETOR, geom from '{tab}'"):
        env = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[(blob[3] >> 1) & 7]
        cods.append(str(cod)); wkbs.append(bytes(blob[8 + env:]))
    return np.array(cods), shapely.from_wkb(wkbs)


def setor_por_ponto(lat, lon, cods, geoms) -> np.ndarray:
    """Código do setor definitivo que contém cada ponto ('' se nenhum). Árvore R (STRtree) sobre os polígonos."""
    import shapely

    arv = shapely.STRtree(geoms)
    i_pt, i_pol = arv.query(shapely.points(np.asarray(lon, float), np.asarray(lat, float)), predicate="intersects")
    saida = np.full(len(lat), "", dtype=object)
    saida[i_pt[::-1]] = cods[i_pol[::-1]]  # na borda de dois setores, fica o primeiro
    return saida


def reatribuir(df: pd.DataFrame, uf: str, conhecidos) -> tuple[pd.DataFrame, dict]:
    """Casas cujo setor do CNEFE (malha de coleta) não existe nos Agregados (malha definitiva) recebem o setor
    definitivo em que o ponto cai. Sem isso, 7,9% das casas do país (até 22% em SE, PA, RO) ficavam com peso zero."""
    falta = ~df.setor.isin(conhecidos).to_numpy()
    info = {"sem_correspondencia": int(falta.sum())}
    if falta.any() and (GPKG / f"{uf}_setores_CD2022.gpkg").exists():
        cods, geoms = poligonos_dos_setores(uf)
        novo = setor_por_ponto(df.lat.to_numpy()[falta], df.lon.to_numpy()[falta], cods, geoms)
        setor = df.setor.to_numpy(object).copy()
        setor[falta] = np.where(novo != "", novo, setor[falta])
        df = df.assign(setor=setor)
        info["reatribuidas"] = int((novo != "").sum())
    return df, info


def cmd_preparar_uf(a) -> None:
    cr = pd.read_parquet(SETORES)
    LADRILHOS.mkdir(parents=True, exist_ok=True)
    for uf in a.ufs:
        t0 = time.time()
        df = casas_da_uf(uf)
        df, info = reatribuir(df, uf, cr.index)
        peso = casas.pesos_das_casas(df.setor.to_numpy(), cr)
        sem = ~pd.Series(df.setor.unique()).isin(cr.index)
        i = np.floor(df.lat.to_numpy() / LADO).astype(int)
        j = np.floor(df.lon.to_numpy() / LADO).astype(int)
        chave = pd.Series(list(zip(i, j)))
        n = 0
        for (ii, jj), idx in chave.groupby(chave).groups.items():
            idx = np.asarray(idx)
            np.savez(LADRILHOS / f"{ii}_{jj}_{uf}.npz", lat=df.lat.to_numpy()[idx], lon=df.lon.to_numpy()[idx], peso=peso[idx])
            n += 1
        log(f"{uf}: {len(df)} casas em {n} ladrilhos, {info}, {int(sem.sum())} setores ainda sem demografia, "
            f"crianças 4-17 estimadas {peso[:, 1:].sum() / 1e6:.2f} mi, {time.time() - t0:.0f} s")


def ufs_preparadas() -> set[str]:
    return {p.stem.split("_")[2] for p in LADRILHOS.glob("*.npz")}


def casas_na_bbox(bbox) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    s, o, n, l = bbox
    lats, lons, pesos = [], [], []
    for ii in range(math.floor(s / LADO), math.floor(n / LADO) + 1):
        for jj in range(math.floor(o / LADO), math.floor(l / LADO) + 1):
            for p in LADRILHOS.glob(f"{ii}_{jj}_*.npz"):
                z = np.load(p)
                m = (z["lat"] >= s) & (z["lat"] <= n) & (z["lon"] >= o) & (z["lon"] <= l)
                lats.append(z["lat"][m]); lons.append(z["lon"][m]); pesos.append(z["peso"][m])
    if not lats:
        return np.zeros(0), np.zeros(0), np.zeros((0, len(casas.ETAPAS)), np.float32)
    return (np.concatenate(lats).astype(float), np.concatenate(lons).astype(float), np.concatenate(pesos))


# ------------------------------------------------------------------------------------------------
# Escolas, receptoras e malhas
# ------------------------------------------------------------------------------------------------
def escolas_ativas() -> pd.DataFrame:
    """Escolas públicas ativas com coordenada e matrícula (o retrato do Censo só tem as públicas)."""
    censo = pd.read_parquet(RAIZ / "dados/processados/censo_retrato.parquet")
    coord = pd.read_parquet(RAIZ / "dados/processados/escolas_coord.parquet").dropna(subset=["lat"])
    esc = censo.merge(coord[["codigo_inep", "lat", "lon"]], on="codigo_inep")
    return esc


def indice() -> dict[int, dict]:
    with gzip.open(INDICE, "rt", encoding="utf-8") as f:
        return {e["c"]: e for e in json.load(f)["escolas"]}


def receptora_da_ficha(e: dict) -> dict | None:
    from gerar_retrato_rotas import principal
    r, _ = principal(e)
    return r


_CACHE = None


def malha_para(bbox) -> Path | None:
    global _CACHE
    if _CACHE is None:
        _CACHE = grafo._bboxes_em_cache(CELULAS)
    cont = [((bb[2] - bb[0]) * (bb[3] - bb[1]), p) for p, bb in _CACHE
            if bb[0] <= bbox[0] and bb[1] <= bbox[1] and bb[2] >= bbox[2] and bb[3] >= bbox[3]]
    return min(cont)[1] if cont else None


def bbox_do_arquivo(p: Path):
    return tuple(float(x) for x in p.name.removesuffix(".json.gz").split("_"))


# ------------------------------------------------------------------------------------------------
# Lote
# ------------------------------------------------------------------------------------------------
def planejar(codigos, idx, esc) -> tuple[dict, list[dict]]:
    """Agrupa as escolas pela malha que vão usar (o grafo e os rótulos são calculados uma vez por malha)."""
    por_cod = esc.set_index("codigo_inep")
    grupos: dict[Path, list] = defaultdict(list)
    sem: list[dict] = []
    for c in codigos:
        e = idx.get(c)
        r = receptora_da_ficha(e) if e else None
        if r is None or c not in por_cod.index or r["c"] not in por_cod.index:
            sem.append({"c": c, "pulou": "sem_receptora_ou_coordenada"}); continue
        o, rr = por_cod.loc[c], por_cod.loc[r["c"]]
        arq = malha_para(grafo.bbox_ao_redor([(o.lat, o.lon), (rr.lat, rr.lon)], margem_km=MARGEM_KM))
        if arq is None:
            sem.append({"c": c, "pulou": "malha_ausente"}); continue
        grupos[arq].append((c, r))
    return grupos, sem


def gravar(f, linha: dict) -> None:
    f.write(json.dumps(linha, ensure_ascii=False) + "\n")
    f.flush()
    os.fsync(f.fileno())


def feitos(saida: Path) -> set[int]:
    if not saida.exists():
        return set()
    return {json.loads(x)["c"] for x in saida.read_text().splitlines() if x.strip()}


def rodar(codigos: list[int], saida: Path) -> None:
    esc = escolas_ativas()
    ativas = esc[(esc.situacao == 1) & (esc.matricula_total > 0)]
    por_cod = esc.set_index("codigo_inep", drop=False)
    idx = indice()
    ja = feitos(saida)
    pend = [c for c in codigos if c not in ja]
    log(f"{len(pend)} escolas a fazer ({len(ja)} já feitas)")
    grupos, sem = planejar(pend, idx, esc)
    preparadas = ufs_preparadas()
    saida.parent.mkdir(parents=True, exist_ok=True)
    with open(saida, "a", encoding="utf-8") as f:
        for linha in sem:
            gravar(f, linha)
        for k, (arq, lista) in enumerate(sorted(grupos.items(), key=lambda t: t[0].name)):
            t0 = time.time()
            bbox = bbox_do_arquivo(arq)
            g = grafo._grafo_do_arquivo(arq)
            m = casas.Malha.de(g, bbox)
            hl, ho, hp = casas_na_bbox(bbox)
            # Escolas de UF cujo CNEFE não foi preparado, dentro da malha: casas do outro lado da divisa faltam.
            ufs_na_malha = set(ativas[ativas.lat.between(bbox[0], bbox[2]) & ativas.lon.between(bbox[1], bbox[3])].uf)
            faltam = sorted(ufs_na_malha - preparadas)
            for c, r in lista:
                try:
                    linha = casas.camada(m, por_cod.loc[c], por_cod.loc[r["c"]], ativas, hl, ho, hp)
                    linha["km_ficha"] = r["km"]
                    linha["uf"] = idx[c]["uf"]
                    if faltam:
                        linha["ufs_sem_cnefe_na_malha"] = faltam
                    linha["malha"] = arq.name
                except Exception as e:  # noqa: BLE001  (uma escola não derruba o lote)
                    linha = {"c": c, "erro": f"{type(e).__name__}: {e}"[:300]}
                gravar(f, linha)
            log(f"malha {k + 1}/{len(grupos)} {arq.name}: {len(lista)} escolas, {g.n_nos} nós, {len(hl)} casas, "
                f"{time.time() - t0:.1f} s")


def cmd_rodar(a) -> None:
    if a.codigos:
        codigos = [int(x) for x in Path(a.codigos).read_text().split()]
    else:
        idx = indice()
        codigos = sorted(c for c, e in idx.items() if receptora_da_ficha(e) and (not a.ufs or e["uf"] in a.ufs))
    rodar(codigos, Path(a.saida))


# ------------------------------------------------------------------------------------------------
# 1º teste: critério fixado antes de rodar
# ------------------------------------------------------------------------------------------------
UFS_VALIDACAO = ("TO", "CE", "MG", "RS", "GO")
SEMENTE_VALIDACAO = 2027


def elegiveis(idx: dict, uf: str) -> list[int]:
    return sorted(c for c, e in idx.items() if e["uf"] == uf and e.get("z") == "rural"
                  and (e.get("t") or 0) >= 10 and receptora_da_ficha(e) is not None)


def cmd_amostra_validacao(a) -> None:
    """Por UF: embaralha os códigos ordenados com random.Random(2027) e toma os `por_uf` primeiros.
    Ampliar = pedir mais por UF: a sequência continua, as primeiras não mudam."""
    idx = indice()
    saida = []
    for uf in UFS_VALIDACAO:
        cods = elegiveis(idx, uf)
        random.Random(SEMENTE_VALIDACAO).shuffle(cods)
        saida += cods[:a.por_uf]
    Path(a.saida).write_text("\n".join(map(str, saida)) + "\n")
    log(f"{len(saida)} escolas em {a.saida}")


def spearman(x, y) -> float:
    rx, ry = pd.Series(x).rank().to_numpy(), pd.Series(y).rank().to_numpy()
    return float(np.corrcoef(rx, ry)[0, 1])


def cmd_validar(a) -> None:
    """Critério fixado antes de rodar: métrica = mediana
    ponderada da distância casa -> escola na bacia limitada pela matrícula (lim_hO_p50); comparador = a bacia
    ingênua (toda escola ativa compete, peso igual por casa) pelo MAIOR dos dois resumos (fração > 2 km e mediana); exclusão = bacia limitada com
    menos de N_MINIMO_CASAS casas. PASSA se rho >= 0,50 e rho - max(ingênuas) >= 0,10."""
    linhas = [json.loads(x) for x in Path(a.entrada).read_text().splitlines() if x.strip()]
    esc = escolas_ativas().set_index("codigo_inep")
    met, ing_cols = a.metrica, ("ing_frac_gt2", "ing_hO_p50")
    def motivo(x):
        if x.get("pulou") or x.get("erro"):
            return x.get("pulou") or "erro"
        if x.get("n_casas_lim", 0) < casas.N_MINIMO_CASAS:
            return "bacia<20"
        if met not in x or any(c not in x for c in ing_cols):
            return "sem_metrica"
        return None
    mot = [motivo(x) for x in linhas]
    df = pd.DataFrame([x for x, m in zip(linhas, mot) if m is None])
    df["transp"] = [esc.loc[c, "usam_transporte_publico"] / esc.loc[c, "matricula_total"] for c in df.c]
    df["mat"] = [esc.loc[c, "matricula_total"] for c in df.c]
    df = df.dropna(subset=["transp"])
    t = df.transp.to_numpy()
    novo = df[met].to_numpy()
    ings = {c: df[c].to_numpy() for c in ing_cols}
    r_novo = spearman(novo, t)
    r_ing = {c: spearman(v, t) for c, v in ings.items()}
    melhor = max(r_ing, key=r_ing.get)
    rng = np.random.default_rng(SEMENTE_VALIDACAO)
    bs_n, bs_d = [], []
    for _ in range(2000):
        i = rng.integers(0, len(df), len(df))
        a1 = spearman(novo[i], t[i])
        bs_n.append(a1); bs_d.append(a1 - max(spearman(v[i], t[i]) for v in ings.values()))
    ic = lambda v: (round(float(np.nanpercentile(v, 2.5)), 3), round(float(np.nanpercentile(v, 97.5)), 3))  # noqa: E731
    rep = {
        "n_linhas": len(linhas), "n_validas": len(df),
        "exclusoes": pd.Series([m for m in mot if m]).value_counts().to_dict(),
        "metrica": met, "rho_novo": round(r_novo, 3), "rho_ingenuas": {k: round(v, 3) for k, v in r_ing.items()},
        "diferenca_para_melhor_ingenua": round(r_novo - r_ing[melhor], 3),
        "ic95_rho_novo": ic(bs_n), "ic95_diferenca": ic(bs_d),
        "por_uf": {uf: {"n": int(len(g)), "rho_novo": round(spearman(g[met], g.transp), 3),
                        **{k: round(spearman(g[k], g.transp), 3) for k in ing_cols}}
                   for uf, g in df.groupby("uf")},
        "rho_criancas_x_matricula": round(spearman(df.criancas_estimadas, df.mat), 3),
        "razao_criancas_matricula_mediana": round(float((df.criancas_estimadas / df.mat).median()), 2),
        "km_reproduz_ficha": f"{int((abs(df.km_escola_a_escola - df.km_ficha) <= 0.051).sum())}/{len(df)}",
        "PASSA": bool(r_novo >= 0.50 and r_novo - r_ing[melhor] >= 0.10),
    }
    print(json.dumps(rep, ensure_ascii=False, indent=1))


# ------------------------------------------------------------------------------------------------
# 2º teste: concordância DENTRO do município; números agregados pela bacia mais conservadora
# ------------------------------------------------------------------------------------------------
SEMENTE_2 = 2028


def cmd_amostra_municipios(a) -> None:
    """Por UF: municípios com >= 2 escolas elegíveis, embaralhados com random.Random(semente); os `municipios`
    primeiros; em cada um, as escolas embaralhadas com a mesma semente e as `por_mun` primeiras."""
    idx = indice()
    mun = escolas_ativas().set_index("codigo_inep").codigo_municipio
    saida = []
    for uf in a.ufs:
        grupos = defaultdict(list)
        for c in elegiveis(idx, uf):
            if c in mun.index:
                grupos[int(mun.loc[c])].append(c)
        chaves = sorted(k for k, v in grupos.items() if len(v) >= 2)
        rng = random.Random(a.semente)
        rng.shuffle(chaves)
        for k in chaves[:a.municipios]:
            cods = sorted(grupos[k])
            random.Random(a.semente + k).shuffle(cods)
            saida += cods[:a.por_mun]
    Path(a.saida).write_text("\n".join(map(str, saida)) + "\n")
    log(f"{len(saida)} escolas em {a.saida}")


def _pares(grupos, col):
    """Pares (i, j) dentro de cada município, com o sinal da diferença em `col` e no transporte."""
    conc = disc = 0
    for g in grupos:
        v, t = g[col].to_numpy(), g.transp.to_numpy()
        for i in range(len(g)):
            for j in range(i + 1, len(g)):
                s1, s2 = np.sign(v[i] - v[j]), np.sign(t[i] - t[j])
                if s1 == 0 or s2 == 0:
                    continue
                if s1 == s2:
                    conc += 1
                else:
                    disc += 1
    return conc, disc


def tabela_validos(entrada: Path, cols) -> pd.DataFrame:
    linhas = [json.loads(x) for x in Path(entrada).read_text().splitlines() if x.strip()]
    esc = escolas_ativas().set_index("codigo_inep")
    ok = [x for x in linhas if not x.get("pulou") and not x.get("erro")
          and x.get("n_casas_lim", 0) >= casas.N_MINIMO_CASAS and all(c in x for c in cols)]
    df = pd.DataFrame(ok)
    df["transp"] = [esc.loc[c, "usam_transporte_publico"] / esc.loc[c, "matricula_total"] for c in df.c]
    df["mun"] = [int(esc.loc[c, "codigo_municipio"]) for c in df.c]
    exc = pd.Series([x.get("pulou") or ("erro" if x.get("erro") else "bacia<20 ou sem metrica")
                     for x in linhas if x not in ok]).value_counts().to_dict()
    return df.dropna(subset=["transp"]), len(linhas), exc


def cmd_validar_mun(a) -> None:
    cols = ("lim_hO_p50", "hO_p50", "ing_hO_p50")
    df, n_lin, exc = tabela_validos(a.entrada, cols)
    grupos = [g for _, g in df.groupby("mun") if len(g) >= 2]
    rep = {"n_linhas": n_lin, "exclusoes": exc, "n_escolas_em_municipios_com_2": int(sum(len(g) for g in grupos)),
           "n_municipios": len(grupos)}
    rng = np.random.default_rng(SEMENTE_2)
    for col in cols:
        c, d = _pares(grupos, col)
        bs = []
        for _ in range(2000):
            amostra = [grupos[i] for i in rng.integers(0, len(grupos), len(grupos))]
            cc_, dd = _pares(amostra, col)
            bs.append(cc_ / (cc_ + dd) if cc_ + dd else np.nan)
        rep[col] = {"pares": c + d, "C": round(c / (c + d), 3),
                    "ic95": (round(float(np.nanpercentile(bs, 2.5)), 3), round(float(np.nanpercentile(bs, 97.5)), 3))}
    rep["PASSA"] = bool(rep["lim_hO_p50"]["ic95"][0] > 0.5)
    print(json.dumps(rep, ensure_ascii=False, indent=1))


def cmd_amostra_nacional(a) -> None:
    """Amostra dos números agregados: todas as escolas do índice com receptora da ficha,
    random.Random(semente).shuffle dos códigos ordenados, as n primeiras."""
    idx = indice()
    cods = sorted(c for c, e in idx.items() if receptora_da_ficha(e) is not None)
    random.Random(a.semente).shuffle(cods)
    Path(a.saida).write_text("\n".join(map(str, cods[:a.n])) + "\n")
    log(f"{a.n} de {len(cods)} escolas em {a.saida}")


FLUVIAIS = ("AM", "PA", "AP")


def _numeros(df: pd.DataFrame) -> dict:
    eae = df.km_escola_a_escola
    rep = {}
    for pre, nome in (("lim_", "limitada"), ("", "voronoi"), ("ing_", "ingenua")):
        rep[nome] = {"mediana_p50_sobre_eae": float((df[pre + "ivR_p50"] / eae).median()),
                     "mediana_p90_sobre_eae": float((df[pre + "ivR_p90"] / eae).median()),
                     "mediana_frac_abaixo_eae": float(df[pre + "frac_abaixo_escola_a_escola"].median())}
    rep["conservador"] = {k: min(rep[b][k] for b in ("limitada", "voronoi", "ingenua")) for k in rep["limitada"]}
    return rep


def cmd_agregado(a) -> None:
    """Os números agregados, por bacia, e o mais conservador (o menor) de cada um, com IC 95%
    por bootstrap de escolas do conservador; à parte, sem as UFs de transporte fluvial."""
    cols = ("lim_ivR_p50", "ivR_p50", "ing_ivR_p50")
    df, n_lin, exc = tabela_validos(a.entrada, cols)
    idx = indice()
    df["uf"] = [idx[c]["uf"] for c in df.c]
    r3 = lambda d: {k: {kk: round(vv, 3) for kk, vv in v.items()} for k, v in d.items()}  # noqa: E731
    rep = {"n": len(df), "exclusoes": exc, **r3(_numeros(df))}
    rng = np.random.default_rng(a.semente)
    bs = [_numeros(df.iloc[rng.integers(0, len(df), len(df))])["conservador"] for _ in range(a.reamostras)]
    rep["ic95_conservador"] = {k: (round(float(np.percentile([b[k] for b in bs], 2.5)), 3),
                                   round(float(np.percentile([b[k] for b in bs], 97.5)), 3)) for k in bs[0]}
    sem = df[~df.uf.isin(FLUVIAIS)]
    rep["sem_fluviais"] = {"n": len(sem), **{k: round(v, 3) for k, v in _numeros(sem)["conservador"].items()}}
    print(json.dumps(rep, ensure_ascii=False, indent=1))


def main(argv=None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("preparar-setores").set_defaults(f=cmd_preparar_setores)
    s = sub.add_parser("preparar-uf"); s.add_argument("ufs", nargs="+"); s.set_defaults(f=cmd_preparar_uf)
    s = sub.add_parser("rodar"); s.add_argument("--codigos"); s.add_argument("--ufs", nargs="*")
    s.add_argument("--saida", default=str(DIR / "camada.jsonl")); s.set_defaults(f=cmd_rodar)
    s = sub.add_parser("amostra-validacao"); s.add_argument("--por-uf", type=int, default=40)
    s.add_argument("--saida", default=str(DIR / "amostra_validacao.txt")); s.set_defaults(f=cmd_amostra_validacao)
    s = sub.add_parser("validar"); s.add_argument("entrada"); s.add_argument("--metrica", default="lim_hO_p50")
    s.set_defaults(f=cmd_validar)
    s = sub.add_parser("amostra-municipios"); s.add_argument("--ufs", nargs="+", required=True)
    s.add_argument("--municipios", type=int, default=12); s.add_argument("--por-mun", type=int, default=4)
    s.add_argument("--semente", type=int, default=SEMENTE_2); s.add_argument("--saida", required=True)
    s.set_defaults(f=cmd_amostra_municipios)
    s = sub.add_parser("validar-mun"); s.add_argument("entrada"); s.set_defaults(f=cmd_validar_mun)
    s = sub.add_parser("agregado"); s.add_argument("entrada"); s.add_argument("--semente", type=int, default=2029)
    s.add_argument("--reamostras", type=int, default=2000); s.set_defaults(f=cmd_agregado)
    s = sub.add_parser("amostra-nacional"); s.add_argument("--n", type=int, default=1000)
    s.add_argument("--semente", type=int, default=2029); s.add_argument("--saida", required=True)
    s.set_defaults(f=cmd_amostra_nacional)
    a = p.parse_args(argv)
    a.f(a)


if __name__ == "__main__":
    main()
