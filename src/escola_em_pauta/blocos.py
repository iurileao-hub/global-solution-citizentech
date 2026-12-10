"""A malha viária do país em blocos, para o navegador montar o grafo de qualquer área sem servidor (modo Secretaria).

O Python monta a malha de uma área (bbox) assim (osm_local.extrair + grafo.construir): toda via de carro com ALGUM
nó dentro da bbox entra inteira, na ordem do arquivo do OSM (ordem crescente do id da via), e o grafo fica só com
a maior componente conexa. Os blocos guardam o necessário para o navegador repetir exatamente isso:

- a grade é de TAMANHO graus; uma via vai, inteira, para todo bloco que contém algum nó dela;
- para montar uma bbox: juntar os blocos que ela toca, tirar as vias repetidas (pelo id), ordenar pelo id, ficar
  com as que têm nó dentro da bbox e montar o grafo como grafo.construir_vias.

A velocidade, o piso e a mão de cada via são calculados aqui, pelas mesmas funções do grafo.py: o navegador não
precisa da tabela de velocidades.

Formato de um bloco (EPB1, servido com gzip): guardado POR COLUNA, porque o gzip comprime melhor números parecidos
lado a lado (ids com ids, latitudes com latitudes), e cada nó aparece uma vez só, mesmo quando é o cruzamento de
várias vias (as outras vias apontam para ele). Juntas, as duas coisas tiram ~15% do tamanho.
    "EPB1" | u32 vias | u32 nós distintos | u32 tamanho de cada coluna (5) | as 5 colunas:
    vias  por via, em ordem crescente de id, quatro varints: id (diferença para a via anterior) | ida (bit 0),
          volta (bit 1) e piso (bits 2-3: 0 pavimentada, 1 sem pavimento, 2 não marcada) | km/h | número de nós
    ref   por nó de cada via: varint 0 = nó novo (o próximo das colunas abaixo); k > 0 = o k-ésimo nó distinto
          contando de trás para a frente (já apareceu numa via anterior do bloco)
    ids, lat, lon   por nó novo: varint zigzag da diferença para o nó novo anterior (id do OSM; lat e lon em 1e-7 grau)
"""

from __future__ import annotations

import math
import struct
from dataclasses import dataclass

from .grafo import Grafo, construir_vias

TAMANHO = 0.25
MAGICO = b"EPB1"
PISOS = ("pavimentada", "sem pavimento", "não marcada")


@dataclass(frozen=True)
class Via:
    id: int
    ida: bool
    volta: bool
    piso: str
    kmh: int
    nos: tuple[int, ...]
    lat: tuple[int, ...]  # 1e-7 grau
    lon: tuple[int, ...]


def bloco_de(lat: float, lon: float) -> tuple[int, int]:
    return math.floor(lat / TAMANHO), math.floor(lon / TAMANHO)


def blocos_da_bbox(bbox: tuple[float, float, float, float]) -> list[tuple[int, int]]:
    s, o, n, l = bbox
    (i0, j0), (i1, j1) = bloco_de(s, o), bloco_de(n, l)
    return [(i, j) for i in range(i0, i1 + 1) for j in range(j0, j1 + 1)]


def nome_do_bloco(i: int, j: int) -> str:
    return f"{i}_{j}.epb"


def _varint(x: int, out: bytearray) -> None:
    while x >= 0x80:
        out.append((x & 0x7F) | 0x80)
        x >>= 7
    out.append(x)


def _zz(x: int) -> int:
    return (x << 1) ^ (x >> 63) if x < 0 else x << 1


def codificar(vias: list[Via]) -> bytes:
    """Bloco EPB1 (sem o gzip). As vias têm de vir em ordem crescente de id e sem repetição."""
    cab, ref, ids, lat, lon = bytearray(), bytearray(), bytearray(), bytearray(), bytearray()
    via_ant = no_ant = lat_ant = lon_ant = 0
    vistos: dict[int, int] = {}
    for v in vias:
        assert v.id > via_ant, "vias fora de ordem ou repetidas"
        _varint(v.id - via_ant, cab)
        via_ant = v.id
        assert 0 < v.kmh < 256 and v.kmh == int(v.kmh)
        _varint(int(v.ida) | int(v.volta) << 1 | PISOS.index(v.piso) << 2, cab)
        _varint(int(v.kmh), cab)
        _varint(len(v.nos), cab)
        for no, la, lo in zip(v.nos, v.lat, v.lon):
            if no in vistos:
                _varint(len(vistos) - vistos[no], ref)
                continue
            ref.append(0)
            vistos[no] = len(vistos)
            _varint(_zz(no - no_ant), ids)
            _varint(_zz(la - lat_ant), lat)
            _varint(_zz(lo - lon_ant), lon)
            no_ant, lat_ant, lon_ant = no, la, lo
    colunas = (cab, ref, ids, lat, lon)
    return (MAGICO + struct.pack("<II", len(vias), len(vistos)) + struct.pack("<5I", *map(len, colunas))
            + b"".join(colunas))


def decodificar(b: bytes) -> list[Via]:
    assert b[:4] == MAGICO, "não é um bloco EPB1"
    n_vias, _ = struct.unpack_from("<II", b, 4)
    tams = struct.unpack_from("<5I", b, 12)
    assert len(b) == 32 + sum(tams), "bloco cortado ou com sobra"
    pos = [32]
    for t in tams[:-1]:
        pos.append(pos[-1] + t)

    def leitor(k: int):
        p = pos[k]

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
        return varint

    cab, ref, ids, lat, lon = (leitor(k) for k in range(5))
    zz = lambda f: (lambda x: (x >> 1) ^ -(x & 1))(f())  # noqa: E731
    distintos: list[tuple[int, int, int]] = []
    vias, via = [], 0
    no = la = lo = 0
    for _ in range(n_vias):
        via += cab()
        f, kmh, k = cab(), cab(), cab()
        nos, lats, lons = [], [], []
        for _ in range(k):
            r = ref()
            if r:
                x = distintos[len(distintos) - r]
            else:
                no += zz(ids); la += zz(lat); lo += zz(lon)
                x = (no, la, lo)
                distintos.append(x)
            nos.append(x[0]); lats.append(x[1]); lons.append(x[2])
        vias.append(Via(via, bool(f & 1), bool(f & 2), PISOS[f >> 2 & 3], kmh, tuple(nos), tuple(lats), tuple(lons)))
    return vias


def montar(blocos: list[list[Via]], bbox: tuple[float, float, float, float], data_osm: str | None = None) -> Grafo:
    """O grafo da bbox a partir dos blocos que ela toca: o mesmo de construir(extrair(bbox))."""
    s, o, n, l = bbox
    unicas = {v.id: v for bl in blocos for v in bl}
    coord: dict[int, tuple[float, float]] = {}
    escolhidas = []
    for vid in sorted(unicas):
        v = unicas[vid]
        pts = [(no, la / 1e7, lo / 1e7) for no, la, lo in zip(v.nos, v.lat, v.lon)]
        if not any(s <= la <= n and o <= lo <= l for _, la, lo in pts):
            continue  # como no extrair: a via entra se algum nó dela estiver dentro
        for no, la, lo in pts:
            coord[no] = (la, lo)
        escolhidas.append((v.nos, v.kmh, v.piso, v.ida, v.volta))
    return construir_vias(escolhidas, coord, data_osm)
