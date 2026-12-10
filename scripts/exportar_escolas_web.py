"""Escolas para o modo Secretaria, em dados/processados/blocos_web/escolas/:

- <UF>.json        {código: [lat, lon]}, com os mesmos números do Catálogo de Escolas do INEP que a ficha usa
                   (escolas_coord.parquet), sem arredondar, para a distância entre duas escolas no navegador bater
                   com a da ficha.
- nomes-<UF>.json  as escolas que podem RECEBER crianças, para a Secretaria escolher a escola que a proposta de
                   fechamento cita mesmo quando ela não está entre as receptoras da ficha. O universo é o mesmo das
                   receptoras (receptoras._ativas_com_coordenada: ativa, fora de unidade prisional ou
                   socioeducativa, com coordenada). Formato compacto:
                   {"municipios": [nome, ...], "colunas": [...], "escolas": [[código, nome, i_município, rural,
                   etapas], ...]}, com etapas = as letras das etapas que a escola oferece (c creche, p pré-escola,
                   i anos iniciais, f anos finais, m médio).

Os 2 primeiros dígitos do código INEP são o código IBGE da UF. Vai para o site junto com a malha (montar_site.mjs).
Uso: python scripts/exportar_escolas_web.py
"""
import json
from pathlib import Path

import pandas as pd

from escola_em_pauta import receptoras

RAIZ = Path(__file__).resolve().parents[1]
ORIGEM = RAIZ / "dados" / "processados" / "escolas_coord.parquet"
SAIDA = RAIZ / "dados" / "processados" / "blocos_web" / "escolas"

# A letra de cada etapa no arquivo de nomes; a tela (secretaria.ts, LETRA_ETAPA) lê a mesma tabela.
LETRA_ETAPA = {"creche": "c", "pre_escola": "p", "anos_iniciais": "i", "anos_finais": "f", "medio": "m"}


def coordenadas() -> int:
    d = pd.read_parquet(ORIGEM, columns=["codigo_inep", "lat", "lon"]).dropna()
    d = d[(d.lat != 0) | (d.lon != 0)].sort_values("codigo_inep")
    total = 0
    for uf, g in d.groupby(d.codigo_inep // 1_000_000):
        doc = {str(c): [float(a), float(b)] for c, a, b in zip(g.codigo_inep, g.lat, g.lon)}
        texto = json.dumps(doc, separators=(",", ":"))
        (SAIDA / f"{uf}.json").write_text(texto + "\n")
        total += len(texto)
    print(f"coordenadas: {len(d)} escolas em {d.codigo_inep.floordiv(1_000_000).nunique()} UFs, {total / 1e6:.1f} MB")
    return total


def nomes() -> int:
    d = receptoras._ativas_com_coordenada().sort_index()
    # só quem oferece alguma etapa: escola sem matrícula nas cinco não recebe criança
    d = d[(d[list(LETRA_ETAPA)] > 0).any(axis=1)]
    total = 0
    for uf, g in d.groupby(d.codigo_inep // 1_000_000):
        municipios = sorted(g.municipio.unique())
        i_mun = {m: i for i, m in enumerate(municipios)}
        escolas = [[int(x.codigo_inep), str(x.nome), i_mun[x.municipio], int(x.localizacao == 2),
                    "".join(letra for etapa, letra in LETRA_ETAPA.items() if getattr(x, etapa) > 0)]
                   for x in g.itertuples()]
        doc = {"municipios": municipios, "colunas": ["c", "n", "m", "rural", "etapas"], "escolas": escolas}
        texto = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
        (SAIDA / f"nomes-{uf}.json").write_text(texto + "\n")
        total += len(texto.encode())
    print(f"nomes: {len(d)} escolas, {total / 1e6:.1f} MB")
    return total


def main() -> None:
    SAIDA.mkdir(parents=True, exist_ok=True)
    coordenadas()
    nomes()


if __name__ == "__main__":
    main()
