"""Coordenadas das escolas para o modo Secretaria: dados/processados/blocos_web/escolas/<UF>.json.

Um arquivo por UF (os 2 primeiros dígitos do código INEP são o código IBGE da UF): {código: [lat, lon]}, com os
mesmos números do Catálogo de Escolas do INEP que a ficha usa (escolas_coord.parquet), sem arredondar, para a
distância entre duas escolas no navegador bater com a da ficha. Vai para o site junto com a malha (montar_site.mjs).
Uso: python scripts/exportar_escolas_web.py
"""
import json
from pathlib import Path

import pandas as pd

RAIZ = Path(__file__).resolve().parents[1]
ORIGEM = RAIZ / "dados" / "processados" / "escolas_coord.parquet"
SAIDA = RAIZ / "dados" / "processados" / "blocos_web" / "escolas"


def main() -> None:
    d = pd.read_parquet(ORIGEM, columns=["codigo_inep", "lat", "lon"]).dropna()
    d = d[(d.lat != 0) | (d.lon != 0)].sort_values("codigo_inep")
    SAIDA.mkdir(parents=True, exist_ok=True)
    total = 0
    for uf, g in d.groupby(d.codigo_inep // 1_000_000):
        doc = {str(c): [float(a), float(b)] for c, a, b in zip(g.codigo_inep, g.lat, g.lon)}
        texto = json.dumps(doc, separators=(",", ":"))
        (SAIDA / f"{uf}.json").write_text(texto + "\n")
        total += len(texto)
    print(f"{len(d)} escolas em {d.codigo_inep.floordiv(1_000_000).nunique()} UFs, {total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
