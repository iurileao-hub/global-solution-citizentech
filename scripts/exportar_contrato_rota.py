"""Gera data/contrato_rota/: o que o Dijkstra do Python (rota.pisos) responde em malhas pequenas e reais.

É o CONTRATO da rota no navegador (web/src/nucleo/rota.ts, testado em web/test/rota.test.ts): a mesma malha,
a mesma origem e os mesmos destinos têm de dar os mesmos km, minutos, km de chão, distância até a estrada e
aviso. Sem isso, a conta feita no computador da Secretaria daria números diferentes dos da ficha.

Cada caso é uma escola do campo de verdade e as receptoras da ficha dela, numa malha RECORTADA do cache
(só a área em volta das escolas, para o arquivo caber no repositório). O recorte muda a rota, então os números
não são os da ficha: o que se compara é o Python e o TypeScript na mesma malha. Também entram:
  - pontos sorteados perto das estradas, como as casas de crianças FICTÍCIAS (nunca endereço real);
  - um ponto longe de qualquer estrada (aviso de acesso) e uma origem longe da estrada;
  - uma malha vazia (área sem estrada mapeada).

Só lê o cache de malhas (dados/processados/osm_celulas); nunca extrai nem grava malha.

Uso:  python scripts/exportar_contrato_rota.py
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import random
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ / "src"))
sys.path.insert(0, str(RAIZ / "scripts"))

import pandas as pd  # noqa: E402

import calcular_casas  # noqa: E402  (malha_para: só lê o cache)
from escola_em_pauta import grafo, rota  # noqa: E402
from escola_em_pauta.malha_web import para_epm  # noqa: E402

SAIDA = RAIZ / "data" / "contrato_rota"
MARGEM_KM = 1.5
LADO_MAX_GRAUS = 0.14  # ~15 km: malha pequena o bastante para o repositório
N_ESCOLAS = 8
N_CRIANCAS = 12


def recortar(malha: dict, bbox: tuple[float, float, float, float]) -> dict:
    """Só os nós dentro da bbox. Uma via que sai e volta vira duas vias: nunca liga pontos que não se ligam."""
    s, o, n, l = bbox
    nos = {k: v for k, v in malha["nos"].items() if s <= v[0] <= n and o <= v[1] <= l}
    vias = []
    for via in malha["vias"]:
        trecho: list[int] = []
        for x in [*via["nodes"], None]:
            if x is not None and str(x) in nos:
                trecho.append(x)
                continue
            if len(trecho) >= 2:
                vias.append({"nodes": trecho, "tags": via["tags"]})
            trecho = []
    return {"nos": nos, "vias": vias, "data_osm": malha.get("data_osm")}


def resultado(r: rota.Rota) -> dict:
    fin = lambda x: None if x is None or math.isinf(x) else x  # noqa: E731  (JSON não tem infinito)
    return {"km": r.km_ida_volta, "min": r.minutos_ida_volta, "chao": r.km_chao_ida_volta,
            "reta": r.km_linha_reta_ida_volta, "acesso": fin(r.km_acesso), "aviso": r.aviso}


def criancas_ficticias(g: grafo.Grafo, rnd: random.Random, n: int) -> list[tuple[float, float]]:
    """Pontos sorteados entre os nós da estrada, deslocados até ~200 m: casas inventadas, nunca reais."""
    nos = sorted(g.coord)
    pts = []
    for _ in range(n):
        lat, lon = g.coord[rnd.choice(nos)]
        pts.append((round(lat + rnd.uniform(-0.0018, 0.0018), 7), round(lon + rnd.uniform(-0.0018, 0.0018), 7)))
    return pts


def _via(nos: list[int], **tags: str) -> dict:
    return {"nodes": nos, "tags": {"highway": "residential", **tags}}


# Malhas inventadas para o que as reais raramente mostram.
# EMPATE: dois losangos espelhados (a haversine é simétrica bit a bit, então os dois lados do losango têm
# exatamente o mesmo tempo). Um lado é de chão e o outro asfaltado, na mesma velocidade: qual lado a rota
# usa só depende do desempate. No losango 1 o lado de chão tem o id menor; no 2, o asfaltado. Os pontos no
# meio dos losangos ficam à mesma distância dos dois lados: aí desempata a ordem do dict, que no losango 2
# (a via de chão vem antes na lista) é diferente da ordem dos ids. Entre os losangos, duas vias PARALELAS ligam
# os mesmos nós, a asfaltada primeiro: com o mesmo tempo, fica a primeira da lista de vizinhos.
_EMPATE = {
    "nos": {"10": [0.0, 0.0], "11": [0.004, 0.01], "12": [-0.004, 0.01], "13": [0.0, 0.02],
            "20": [0.0, 0.05], "21": [-0.004, 0.06], "22": [0.004, 0.06], "23": [0.0, 0.07]},
    "vias": [_via([10, 11, 13], surface="dirt"), _via([10, 12, 13], surface="asphalt"), _via([13, 20], surface="asphalt"), _via([13, 20], surface="dirt"),
             _via([20, 22, 23], surface="dirt"), _via([20, 21, 23], surface="asphalt")],
}
# MÃO ÚNICA: 1 - 2 nos dois sentidos, 2 -> 3 só de ida. Chega-se a 3, mas não se volta.
_MAO_UNICA = {
    "nos": {"1": [0.0, 0.0], "2": [0.0, 0.005], "3": [0.0, 0.01]},
    "vias": [_via([1, 2]), _via([2, 3], oneway="yes")],
}
SINTETICAS = [
    ("empate", "empate: chão ou asfalto pelo desempate", _EMPATE, (0.0, 0.0), [(0.0, 0.02), (0.0, 0.07), (0.0, 0.01), (0.0, 0.06)]),
    ("mao_unica", "mão única: ida sem volta", _MAO_UNICA, (0.0, 0.0), [(0.0, 0.005), (0.0, 0.01)]),
    ("mao_unica", "mão única: origem sem saída", _MAO_UNICA, (0.0, 0.01), [(0.0, 0.0), (0.0, 0.005)]),
]


def main() -> None:
    coord = pd.read_parquet(RAIZ / "dados/processados/escolas_coord.parquet").set_index("codigo_inep")
    candidatos = []
    for arq in sorted((RAIZ / "dados/processados/rotas_v2").glob("*.jsonl")):
        for linha in arq.read_text().splitlines():
            e = json.loads(linha)
            rec = [r for r in (e.get("rota") or {}).get("receptoras") or [] if r["c"] in coord.index]
            if len(rec) >= 3 and e["c"] in coord.index:
                candidatos.append((e, rec))
    rnd = random.Random(2040)
    rnd.shuffle(candidatos)

    SAIDA.mkdir(parents=True, exist_ok=True)
    for velho in SAIDA.glob("*.epm.gz"):
        velho.unlink()
    casos, ufs = [], set()
    for e, rec in candidatos:
        if len(ufs) >= N_ESCOLAS:
            break
        if e["uf"] in ufs:
            continue  # um caso por UF: malhas de regiões diferentes
        o = tuple(coord.loc[e["c"], ["lat", "lon"]])
        ds = [tuple(coord.loc[r["c"], ["lat", "lon"]]) for r in rec]
        bbox = grafo.bbox_ao_redor([o, *ds], MARGEM_KM)
        if bbox[2] - bbox[0] > LADO_MAX_GRAUS or bbox[3] - bbox[1] > LADO_MAX_GRAUS:
            continue
        arq = calcular_casas.malha_para(bbox)
        if arq is None:
            continue
        with gzip.open(arq, "rt") as f:
            g = grafo.construir(recortar(json.load(f), bbox))
        if g.n_nos < 200:
            continue
        ufs.add(e["uf"])
        nome = f"{e['c']}.epm.gz"
        (SAIDA / nome).write_bytes(gzip.compress(para_epm(g), 9, mtime=0))
        destinos = [*ds, *criancas_ficticias(g, rnd, N_CRIANCAS), (bbox[0], bbox[1])]  # canto: longe da estrada?
        casos.append({"nome": f"{e['uf']} {e['c']}: escola, receptoras e crianças fictícias", "malha": nome,
                      "origem": o, "destinos": destinos, "esperado": [resultado(r) for r in rota.pisos(g, o, destinos)]})
        # a origem longe da estrada: todos os destinos recebem o aviso da escola de origem
        casos.append({"nome": f"{e['uf']} {e['c']}: origem no canto da área", "malha": nome,
                      "origem": (bbox[2], bbox[3]), "destinos": ds,
                      "esperado": [resultado(r) for r in rota.pisos(g, (bbox[2], bbox[3]), ds)]})
        print(e["uf"], e["c"], g.n_nos, "nós", (SAIDA / nome).stat().st_size // 1024, "KB", flush=True)
    vazio = grafo.Grafo()
    (SAIDA / "vazia.epm.gz").write_bytes(gzip.compress(para_epm(vazio), 9, mtime=0))
    casos.append({"nome": "malha vazia (área sem estrada mapeada)", "malha": "vazia.epm.gz",
                  "origem": casos[0]["origem"], "destinos": casos[0]["destinos"][:3],
                  "esperado": [resultado(r) for r in rota.pisos(vazio, casos[0]["origem"], casos[0]["destinos"][:3])]})
    for slug, nome, malha, origem, destinos in SINTETICAS:
        g = grafo.construir(malha)
        arq = f"sintetica_{slug}.epm.gz"
        (SAIDA / arq).write_bytes(gzip.compress(para_epm(g), 9, mtime=0))
        casos.append({"nome": f"sintética, {nome}", "malha": arq, "origem": origem, "destinos": destinos,
                      "esperado": [resultado(r) for r in rota.pisos(g, origem, destinos)]})

    fonte = hashlib.sha256((RAIZ / "src/escola_em_pauta/rota.py").read_bytes()).hexdigest()
    (SAIDA / "casos.json").write_text(json.dumps({"rota_py_sha256": fonte, "casos": casos}, ensure_ascii=False, indent=1) + "\n")
    tipos: dict[str, int] = {}
    for c in casos:
        for r in c["esperado"]:
            t = "rota" if r["aviso"] is None else r["aviso"].split(" ")[0]
            tipos[t] = tipos.get(t, 0) + 1
    print(len(casos), "casos;", sum(tipos.values()), "rotas:", tipos)


if __name__ == "__main__":
    main()
