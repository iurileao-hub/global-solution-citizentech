"""Gera os blocos da malha viária do país (blocos.py) a partir dos PBFs só de vias (dados/processados/osm_vias).

Uma passada por região. Cada via de carro vai, inteira, para todo bloco que tem algum nó dela, já com a
velocidade, o piso e a mão calculados pelo grafo.py. Blocos na divisa entre regiões recebem vias dos dois arquivos
da Geofabrik (as regiões se sobrepõem na borda): no fim, esses blocos são juntados sem repetir via.

Saída: dados/processados/blocos_web/<i>_<j>.epb.gz e indice.json (tamanho de cada bloco). Só Python, sem rede.

Uso:  python scripts/exportar_blocos.py [regiao ...]     (padrão: as cinco)
"""

from __future__ import annotations

import gzip
import json
import sys
import time
from collections import defaultdict
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ / "src"))

from escola_em_pauta import blocos  # noqa: E402
from escola_em_pauta.grafo import VELOCIDADE_PAVIMENTADA, mao_da_via, velocidade_kmh  # noqa: E402
from escola_em_pauta.osm_local import VIAS_DIR  # noqa: E402

SAIDA = RAIZ / "dados" / "processados" / "blocos_web"


class Escritor:
    """Um bloco sendo escrito numa passada, em formato BRUTO (via por via, cada via com todos os seus nós; as
    diferenças contadas a partir da via e do nó anteriores). Ocupa pouca memória durante a leitura do PBF; no fim,
    cada bloco é relido (ler_bruto) e regravado no formato do site (blocos.codificar)."""
    __slots__ = ("buf", "n", "via", "no", "lat", "lon")

    def __init__(self):
        self.buf = bytearray()
        self.n = self.via = self.no = self.lat = self.lon = 0

    def via_(self, vid: int, flags: int, kmh: int, nos: list[int], lats: list[int], lons: list[int]) -> None:
        b = self.buf
        x = vid - self.via
        while x >= 0x80:
            b.append((x & 0x7F) | 0x80); x >>= 7
        b.append(x)
        b.append(flags); b.append(kmh)
        x = len(nos)
        while x >= 0x80:
            b.append((x & 0x7F) | 0x80); x >>= 7
        b.append(x)
        no, la, lo = self.no, self.lat, self.lon
        for a, c, d in zip(nos, lats, lons):
            for x in (a - no, c - la, d - lo):
                x = -2 * x - 1 if x < 0 else 2 * x
                while x >= 0x80:
                    b.append((x & 0x7F) | 0x80); x >>= 7
                b.append(x)
            no, la, lo = a, c, d
        self.no, self.lat, self.lon = no, la, lo
        self.via = vid
        self.n += 1

    def bytes(self) -> bytes:
        return self.n.to_bytes(4, "little") + bytes(self.buf)


def ler_bruto(b: bytes) -> list[blocos.Via]:
    n, p = int.from_bytes(b[:4], "little"), 4

    def varint() -> int:
        nonlocal p
        x = sh = 0
        while True:
            c = b[p]
            p += 1
            x |= (c & 0x7F) << sh
            if c < 0x80:
                return x
            sh += 7

    def zz() -> int:
        x = varint()
        return (x >> 1) ^ -(x & 1)

    vias, via, no, la, lo = [], 0, 0, 0, 0
    for _ in range(n):
        via += varint()
        f, kmh = b[p], b[p + 1]
        p += 2
        nos, lats, lons = [], [], []
        for _ in range(varint()):
            no += zz(); la += zz(); lo += zz()
            nos.append(no); lats.append(la); lons.append(lo)
        vias.append(blocos.Via(via, bool(f & 1), bool(f & 2), blocos.PISOS[f >> 2 & 3], kmh, tuple(nos), tuple(lats), tuple(lons)))
    assert p == len(b)
    return vias


def exportar_regiao(pbf: Path) -> tuple[dict[tuple[int, int], bytes], str | None, dict]:
    import osmium

    fp = (osmium.FileProcessor(str(pbf), osmium.osm.NODE | osmium.osm.WAY)
          .with_locations()
          .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
          .with_filter(osmium.filter.TagFilter(*[("highway", v) for v in VELOCIDADE_PAVIMENTADA])))
    data_osm = fp.header.get("osmosis_replication_timestamp") or None
    esc: dict[tuple[int, int], Escritor] = defaultdict(Escritor)
    tam, via_ant, cont = blocos.TAMANHO, -1, {"vias": 0, "nos": 0, "copias": 0}
    for via in fp:
        nos, lats, lons = [], [], []
        for n in via.nodes:
            if n.location.valid():
                nos.append(n.ref); lats.append(n.location.y); lons.append(n.location.x)
        if len(nos) < 2:
            continue
        assert via.id > via_ant, "o PBF não está em ordem de id"
        via_ant = via.id
        tags = {k: via.tags[k] for k in ("highway", "surface", "tracktype", "oneway") if k in via.tags}
        kmh, piso = velocidade_kmh(tags)
        ida, volta = mao_da_via(tags)
        flags = int(ida) | int(volta) << 1 | blocos.PISOS.index(piso) << 2
        onde = {(int(la // (tam * 1e7)), int(lo // (tam * 1e7))) for la, lo in zip(lats, lons)}
        for b in onde:
            esc[b].via_(via.id, flags, int(kmh), nos, lats, lons)
        cont["vias"] += 1; cont["nos"] += len(nos); cont["copias"] += len(onde)
    return {b: e.bytes() for b, e in esc.items()}, data_osm, cont


def main() -> None:
    regioes = sys.argv[1:] or ["centro-oeste", "nordeste", "norte", "sudeste", "sul"]
    SAIDA.mkdir(parents=True, exist_ok=True)
    partes: dict[tuple[int, int], list[bytes]] = defaultdict(list)
    datas, resumo = {}, {}
    for r in regioes:
        t0 = time.time()
        pbf = VIAS_DIR / f"{r}-latest.vias.osm.pbf"
        bl, data_osm, cont = exportar_regiao(pbf)
        for b, x in bl.items():
            partes[b].append(x)
        datas[r], resumo[r] = data_osm, {**cont, "blocos": len(bl), "s": round(time.time() - t0)}
        print(r, resumo[r], flush=True)
    indice = {}
    for (i, j), xs in sorted(partes.items()):
        # divisa entre regiões: a mesma via pode ter vindo dos dois arquivos
        unicas = {v.id: v for x in xs for v in ler_bruto(x)}
        corpo = blocos.codificar([unicas[k] for k in sorted(unicas)])
        z = gzip.compress(corpo, 9, mtime=0)
        (SAIDA / f"{blocos.nome_do_bloco(i, j)}.gz").write_bytes(z)
        indice[f"{i}_{j}"] = len(z)
    total = sum(indice.values())
    (SAIDA / "indice.json").write_text(json.dumps({"tamanho_graus": blocos.TAMANHO, "data_osm": datas,
                                                   "resumo": resumo, "bytes": total, "blocos": indice}) + "\n")
    print(f"{len(indice)} blocos, {total / 1e6:.0f} MB (gzip); maior: {max(indice.values()) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
