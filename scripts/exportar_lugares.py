"""Índice de nomes de lugar por município (CNEFE 2022), para o modo Secretaria localizar casas pelo endereço.

Saída: dados/processados/blocos_web/lugares/<código IBGE>.json.gz (formato de src/escola_em_pauta/lugares.py) e
lugares/indice.json ({UF: {nome do município normalizado: código}}), para o navegador achar o arquivo pelo nome
que a ficha e a planilha usam. Vai para o site junto com a malha (montar_site.mjs).

Lê o CSV de cada UF (só os domicílios, COD_ESPECIE 1) e monta um município por vez.
Só Python, sem rede. Uso: python scripts/exportar_lugares.py [--uf 32 ...] [--municipio 3203809 ...]
"""
from __future__ import annotations

import argparse
import gzip
import json
import sys
import time
from pathlib import Path

import pandas as pd

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ / "src"))
from escola_em_pauta import lugares  # noqa: E402

CNEFE = RAIZ / "dados" / "brutos" / "ibge_cnefe_2022"
SAIDA = RAIZ / "dados" / "processados" / "blocos_web" / "lugares"
COLUNAS = ["COD_MUNICIPIO", "DSC_LOCALIDADE", "NOM_TIPO_SEGLOGR", "NOM_SEGLOGR", "LATITUDE", "LONGITUDE", "COD_ESPECIE"]


def nomes_municipios() -> dict[int, tuple[str, str]]:
    """Código IBGE -> (UF, nome do município como o INEP escreve, que é o que a ficha mostra)."""
    d = pd.read_parquet(RAIZ / "dados" / "processados" / "censo_retrato.parquet", columns=["uf", "municipio", "codigo_municipio"])
    d = d.dropna().drop_duplicates("codigo_municipio")
    return {int(c): (uf, m) for c, uf, m in zip(d.codigo_municipio, d.uf, d.municipio)}


def municipios_da_uf(cod_uf: int, so: set[int] | None = None):
    """Gera (código do município, DataFrame dos domicílios), um município por vez.

    O CSV não vem ordenado por município: lê a UF inteira (só as colunas usadas, texto em Arrow: São Paulo, com
    18 milhões de domicílios, fica em ~1,5 GB) e agrupa depois.
    """
    arq = next(CNEFE.glob(f"{cod_uf}_*.zip"))
    partes = []
    for ch in pd.read_csv(arq, sep=";", usecols=COLUNAS, dtype=str, encoding="latin-1", chunksize=1_000_000, keep_default_na=False):
        ch = ch[ch.COD_ESPECIE == "1"]
        if so is not None:
            ch = ch[ch.COD_MUNICIPIO.astype(int).isin(so)]
        partes.append(ch.drop(columns="COD_ESPECIE"))
    df = pd.concat(partes, ignore_index=True)
    del partes
    for cod, g in df.groupby("COD_MUNICIPIO", sort=True):
        yield int(cod), g


def indice_do_municipio(cod: int, df: pd.DataFrame, nomes: dict[int, tuple[str, str]]) -> dict:
    uf, m = nomes.get(cod, ("", ""))
    return lugares.indice(df.NOM_TIPO_SEGLOGR.tolist(), df.NOM_SEGLOGR.tolist(), df.DSC_LOCALIDADE.tolist(),
                          df.LATITUDE.astype(float).to_numpy(), df.LONGITUDE.astype(float).to_numpy(), m, uf)


def gravar(caminho: Path, doc: dict) -> int:
    dado = gzip.compress(json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode(), 9, mtime=0)
    caminho.write_bytes(dado)
    return len(dado)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--uf", type=int, nargs="*", help="códigos IBGE das UFs (padrão: todas)")
    p.add_argument("--municipio", type=int, nargs="*", help="só estes municípios")
    a = p.parse_args()
    SAIDA.mkdir(parents=True, exist_ok=True)
    nomes = nomes_municipios()
    ufs = a.uf or sorted(int(x.name[:2]) for x in CNEFE.glob("[0-9][0-9]_*.zip"))
    so = set(a.municipio) if a.municipio else None
    total = 0
    for cod_uf in ufs:
        t = time.time()
        n, b = 0, 0
        for cod, df in municipios_da_uf(cod_uf, so):
            b += gravar(SAIDA / f"{cod}.json.gz", indice_do_municipio(cod, df, nomes))
            n += 1
        total += b
        print(f"UF {cod_uf}: {n} municípios, {b / 1e6:.1f} MB, {time.time() - t:.0f} s", flush=True)
    # o índice dos nomes cobre todos os arquivos que existem (inclusive de rodadas anteriores)
    feitos = {int(x.name.split(".")[0]) for x in SAIDA.glob("*.json.gz")}
    indice: dict[str, dict[str, int]] = {}
    for cod in sorted(feitos):
        uf, m = nomes.get(cod, ("", ""))
        if uf:
            indice.setdefault(uf, {})[lugares.norm(m)] = cod
    (SAIDA / "indice.json").write_text(json.dumps(indice, separators=(",", ":"), ensure_ascii=False) + "\n")
    print(f"{len(feitos)} municípios no índice; {total / 1e6:.1f} MB nesta rodada")


if __name__ == "__main__":
    main()
