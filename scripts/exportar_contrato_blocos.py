"""Gera data/contrato_blocos/: o grafo que o Python monta a partir dos blocos da malha (blocos.montar), para o
TypeScript (web/src/nucleo/blocos.ts, testado em web/test/blocos.test.ts) montar o mesmo, nó por nó e aresta por
aresta, na mesma ordem.

Casos: a área em volta de escolas do campo do contrato da rota (data/contrato_rota), com os blocos REAIS que ela
toca, e um bloco inventado com ids acima de 2^32, mão única nos dois sentidos e nós compartilhados entre vias. Escolhe as áreas cujos blocos
somam pouco, para caber no repositório. O grafo esperado vai no formato EPM0 (malha_web.para_epm).

Uso:  python scripts/exportar_contrato_blocos.py      (depois de scripts/exportar_blocos.py)
"""

from __future__ import annotations

import gzip
import hashlib
import json
import shutil
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ / "src"))

from escola_em_pauta import blocos, grafo  # noqa: E402
from escola_em_pauta.malha_web import para_epm  # noqa: E402

BLOCOS = RAIZ / "dados" / "processados" / "blocos_web"
SAIDA = RAIZ / "data" / "contrato_blocos"
MAX_BYTES_CASO = 400_000
N_CASOS = 4


def sintetico() -> list[blocos.Via]:
    V = blocos.Via
    return [V(5, True, True, "não marcada", 25, (100, 101, 102), (-150000000, -150001000, -150002500), (-470000000, -470000900, -469999000)),
            V(9, True, False, "sem pavimento", 25, (102, 7, 103), (-150002500, -149990000, -150010000), (-469999000, -470010000, -470020000)),
            V(8_000_000_300, False, True, "pavimentada", 60, (103, 13_000_000_000, 13_000_000_001),
              (-150010000, -150015000, -150020000), (-470020000, -470025000, -470030000))]


def main() -> None:
    if SAIDA.exists():
        shutil.rmtree(SAIDA)
    SAIDA.mkdir(parents=True)
    rota = json.loads((RAIZ / "data/contrato_rota/casos.json").read_text())
    casos = []
    for c in rota["casos"]:
        if len(casos) >= N_CASOS or "escola, receptoras" not in c["nome"]:
            continue
        pts = [tuple(c["origem"]), *map(tuple, c["destinos"][:3])]  # escola e as receptoras mais à frente da lista
        bbox = grafo.bbox_ao_redor(pts, 1.5)
        nomes = [f"{i}_{j}" for i, j in blocos.blocos_da_bbox(bbox)]
        arqs = [BLOCOS / f"{blocos.nome_do_bloco(*map(int, x.split('_')))}.gz" for x in nomes]
        arqs = [a for a in arqs if a.exists()]
        if sum(a.stat().st_size for a in arqs) > MAX_BYTES_CASO:
            continue
        for a in arqs:
            shutil.copy(a, SAIDA / a.name)
        g = blocos.montar([blocos.decodificar(gzip.decompress(a.read_bytes())) for a in arqs], bbox)
        nome = c["nome"].split(":")[0]
        esperado = f"esperado_{nome.replace(' ', '_')}.epm.gz"
        (SAIDA / esperado).write_bytes(gzip.compress(para_epm(g), 9, mtime=0))
        casos.append({"nome": nome, "bbox": bbox, "blocos": [a.name for a in arqs], "esperado": esperado, "nos": g.n_nos})
        print(nome, g.n_nos, "nós,", sum(a.stat().st_size for a in arqs) // 1024, "KB de blocos", flush=True)
    vias = sintetico()
    (SAIDA / "sintetico.epb.gz").write_bytes(gzip.compress(blocos.codificar(vias), 9, mtime=0))
    bbox_s = (-15.002, -47.003, -14.998, -46.999)
    g = blocos.montar([vias], bbox_s)
    (SAIDA / "esperado_sintetico.epm.gz").write_bytes(gzip.compress(para_epm(g), 9, mtime=0))
    casos.append({"nome": "bloco inventado", "bbox": bbox_s, "blocos": ["sintetico.epb.gz"], "esperado": "esperado_sintetico.epm.gz",
                  "nos": g.n_nos})
    # As mesmas vias em DOIS blocos, o de ids maiores lido primeiro: a montagem tem de reordenar pelo id da via.
    a, b = [v for v in vias if v.id != 5], [v for v in vias if v.id == 5]
    (SAIDA / "sintetico_a.epb.gz").write_bytes(gzip.compress(blocos.codificar(a), 9, mtime=0))
    (SAIDA / "sintetico_b.epb.gz").write_bytes(gzip.compress(blocos.codificar(b), 9, mtime=0))
    g = blocos.montar([a, b], bbox_s)
    (SAIDA / "esperado_dois_blocos.epm.gz").write_bytes(gzip.compress(para_epm(g), 9, mtime=0))
    casos.append({"nome": "dois blocos, ids fora de ordem", "bbox": bbox_s, "blocos": ["sintetico_a.epb.gz", "sintetico_b.epb.gz"],
                  "esperado": "esperado_dois_blocos.epm.gz", "nos": g.n_nos})
    # Duas partes da rede desligadas, do mesmo tamanho: fica a que aparece primeiro (a da via de id menor).
    V = blocos.Via
    gemeas = [V(20, True, True, "pavimentada", 40, (500, 501, 502), (-150000000, -150005000, -150010000), (-470000000,) * 3),
              V(21, True, True, "pavimentada", 40, (400, 401, 402), (-150000000, -150005000, -150010000), (-470010000,) * 3)]
    (SAIDA / "sintetico_gemeas.epb.gz").write_bytes(gzip.compress(blocos.codificar(gemeas), 9, mtime=0))
    g = blocos.montar([gemeas], bbox_s)
    assert sorted(g.adj) == [500, 501, 502]
    (SAIDA / "esperado_gemeas.epm.gz").write_bytes(gzip.compress(para_epm(g), 9, mtime=0))
    casos.append({"nome": "duas partes do mesmo tamanho", "bbox": bbox_s, "blocos": ["sintetico_gemeas.epb.gz"],
                  "esperado": "esperado_gemeas.epm.gz", "nos": g.n_nos})
    fontes = {p: hashlib.sha256((RAIZ / p).read_bytes()).hexdigest()
              for p in ("src/escola_em_pauta/blocos.py", "src/escola_em_pauta/grafo.py")}
    (SAIDA / "casos.json").write_text(json.dumps({
        "fontes_sha256": fontes, "casos": casos,
        "sintetico_vias": [{**v.__dict__, "nos": list(v.nos), "lat": list(v.lat), "lon": list(v.lon)} for v in vias],
    }, ensure_ascii=False, indent=1) + "\n")


if __name__ == "__main__":
    main()
