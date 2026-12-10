"""Contrato do localizador por nome de lugar: data/contrato_lugares/ (o índice de 4 municípios e os casos).

web/test/lugares.test.ts confere que web/src/nucleo/lugares.ts acha os MESMOS pontos, com o mesmo nível, que
src/escola_em_pauta/lugares.py, sobre o mesmo índice publicado.

Endereços dos casos: (1) os das escolas do município no Catálogo de Escolas do INEP (públicos); (2) montados com
nomes de lugar dos domicílios do CNEFE (liberado por Iúri em 10/12 para teste), como uma Secretaria escreveria:
com abreviação, minúscula e acento, erro de digitação, separadores diferentes, só a localidade, lixo.
Nenhum endereço é de criança. Uso: python scripts/exportar_contrato_lugares.py
"""
from __future__ import annotations

import gzip
import hashlib
import json
import random
import sys
from pathlib import Path

import pandas as pd

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ / "src"))
sys.path.insert(0, str(RAIZ / "scripts"))
from escola_em_pauta import lugares  # noqa: E402
from exportar_lugares import indice_do_municipio, municipios_da_uf, nomes_municipios  # noqa: E402

SAIDA = RAIZ / "data" / "contrato_lugares"
MUNICIPIOS = [3203700, 2309409, 1502806, 2912509, 3514809]  # Muniz Freire/ES, Novo Oriente/CE, Curralinho/PA, Ibipitanga/BA,
# Eldorado/SP (comunidades quilombolas do Vale do Ribeira)
ACENTOS = {"A": "Á", "O": "Ó", "E": "É", "C": "Ç"}


def variantes(r: random.Random, tipo: str, nome: str, loc: str) -> list[str]:
    rua = f"{tipo} {nome}".strip()
    curta = rua.replace("CORREGO", "Cor.").replace("POVOADO", "Pov.").replace("FAZENDA", "Faz.").replace("SITIO", "Sit.")
    com_acento = "".join(ACENTOS.get(c, c) if r.random() < 0.15 else c for c in rua.title())
    erro = nome[:max(1, len(nome) // 2)] + nome[len(nome) // 2 + 1:] if len(nome) > 6 else nome
    return [f"{rua}, S/N, {loc}", f"{curta} - {loc}", f"{com_acento}; zona rural", f"{tipo} {erro}, {loc.lower()}",
            loc, f"{rua} km {r.randint(1, 30)}, 29380-000 Cidade - UF", f"Rua {r.randint(1, 99)}, {loc} ({nome.lower()})",
            f"Sítio no {nome.title()}", f"Casa na {loc.title()}"]


def main() -> None:
    SAIDA.mkdir(parents=True, exist_ok=True)
    nomes = nomes_municipios()
    coord = pd.read_parquet(RAIZ / "dados" / "processados" / "escolas_coord.parquet")
    r = random.Random(2041)
    casos = []
    for cod in MUNICIPIOS:
        uf, m = nomes[cod]
        [(c, df)] = list(municipios_da_uf(cod // 100_000, {cod}))
        doc = indice_do_municipio(c, df, nomes)
        (SAIDA / f"{cod}.json.gz").write_bytes(gzip.compress(json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode(), 9, mtime=0))
        ix = lugares.Indice(doc)
        enderecos = [e for e in coord.endereco.dropna() if e.endswith(f"{m} - {uf}.")]
        amostra = df.sample(n=min(40, len(df)), random_state=r.randint(0, 10**6))
        for tipo, nome, loc in zip(amostra.NOM_TIPO_SEGLOGR, amostra.NOM_SEGLOGR, amostra.DSC_LOCALIDADE):
            enderecos += variantes(r, tipo, nome, loc)
        enderecos += ["", "Zona Rural", "S/N", "Rua 12, 120", f"{m}", "zzzz qqqq", "Córrego do Nada Que Existe, s/n"]
        for e in dict.fromkeys(enderecos):
            pontos, nivel = lugares.achar(ix, e)
            casos.append({"m": cod, "e": e, "pontos": [list(p) for p in pontos], "nivel": nivel})
        print(f"{m}/{uf}: {len(doc['nomes'])} nomes, {len(doc['pares'])} pares")
    # município inventado (código 9999999) para o desempate legítimo, que os reais da amostra não exercitam:
    # "Córrego Fundo" e "Boa Vista" têm dois núcleos cada; só um núcleo de um encosta num do outro
    t, n, loc, la, lo = [], [], [], [], []
    for k in range(8):
        for (tipo, nome, local, a, b) in (("CORREGO", "FUNDO", "ZONA RURAL", -10.00, -40.00), ("CORREGO", "FUNDO", "ZONA RURAL", -10.30, -40.00),
                                          ("RUA", "PRINCIPAL", "BOA VISTA", -10.31, -40.01), ("RUA", "PRINCIPAL", "BOA VISTA", -10.60, -40.20)):
            t.append(tipo); n.append(nome); loc.append(local); la.append(a + k * 1e-4); lo.append(b)
    doc = lugares.indice(t, n, loc, la, lo, "Inventado", "ZZ")
    (SAIDA / "9999999.json.gz").write_bytes(gzip.compress(json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode(), 9, mtime=0))
    ix = lugares.Indice(doc)
    for e in ["Córrego Fundo, Boa Vista", "Boa Vista - Cor. Fundo", "Córrego Fundo", "Boa Vista", "Rua Principal, Boa Vista"]:
        pontos, nivel = lugares.achar(ix, e)
        casos.append({"m": 9999999, "e": e, "pontos": [list(p) for p in pontos], "nivel": nivel})
    fonte = hashlib.sha256((RAIZ / "src" / "escola_em_pauta" / "lugares.py").read_bytes()).hexdigest()
    (SAIDA / "casos.json").write_text(json.dumps({"lugares_py_sha256": fonte, "casos": casos}, ensure_ascii=False, indent=0) + "\n")
    niveis: dict[str, int] = {}
    for c in casos:
        niveis[c["nivel"]] = niveis.get(c["nivel"], 0) + 1
    print(len(casos), "casos", niveis)


if __name__ == "__main__":
    main()
