"""A malha viária num arquivo binário que o navegador lê e roteia sem servidor (modo Secretaria).

O site calcula a rota no computador de quem usa: a Secretaria carrega a lista das crianças, e nenhum endereço
sai da máquina dela. Para isso o navegador precisa do mesmo grafo que o Python usa (grafo.construir) e de um
Dijkstra que dê os MESMOS números (web/src/nucleo/rota.ts). Este módulo escreve o grafo no formato que o
TypeScript lê; o contrato entre os dois está em scripts/exportar_contrato_rota.py.

Formato EPM0 (little-endian):
    "EPM0" | u32 n | u32 m | i32 lat[n] | i32 lon[n] | u32 ordem[n] | u32 inicio[n+1] | u32 alvo[m] | u8 kmh[m] | u8 chao[m]

- Coordenadas em 1e-7 grau (inteiros): reproduzem exatamente o número do OpenStreetMap.
- Nós ordenados pelo id do OSM. O heap do Python desempata (tempo, id do OSM); com os nós nessa ordem,
  desempatar pelo índice dá o mesmo caminho.
- Lista de adjacência compacta (CSR): os vizinhos do nó i são alvo[inicio[i] .. inicio[i+1]), na ordem do Python.
- `ordem`: os nós na ordem em que o dict do Python os guarda. O nó mais próximo de um ponto desempata por ela.
- O km de cada aresta não é gravado: o leitor recalcula pela haversine, e os minutos por km / kmh * 60, como
  grafo.construir. A velocidade cabe num byte porque a tabela de velocidades só tem inteiros.
"""

from __future__ import annotations

import struct

from .grafo import Grafo

MAGICO = b"EPM0"


def para_epm(g: Grafo) -> bytes:
    """O grafo em EPM0. Falha (AssertionError) se o leitor não fosse reproduzir os números bit a bit."""
    ids = sorted(g.adj)
    pos = {n: i for i, n in enumerate(ids)}
    lat = [round(g.coord[n][0] * 1e7) for n in ids]
    lon = [round(g.coord[n][1] * 1e7) for n in ids]
    for i, n in enumerate(ids):
        assert lat[i] / 1e7 == g.coord[n][0] and lon[i] / 1e7 == g.coord[n][1], f"coordenada do nó {n} não cabe em 1e-7"
    inicio, alvo, kmh, chao = [0], [], [], []
    for n in ids:
        for v, minutos, km, c in g.adj[n]:
            k = round(km / minutos * 60) if minutos else 1
            assert 0 < k < 256 and km / k * 60 == minutos, f"aresta {n}->{v}: {minutos} min não sai de {km} km a {k} km/h"
            alvo.append(pos[v])
            kmh.append(k)
            chao.append(1 if c else 0)
        inicio.append(len(alvo))
    n, m = len(ids), len(alvo)
    ordem = [pos[x] for x in g.adj]
    return (MAGICO + struct.pack("<II", n, m) + struct.pack(f"<{n}i", *lat) + struct.pack(f"<{n}i", *lon)
            + struct.pack(f"<{n}I", *ordem) + struct.pack(f"<{n + 1}I", *inicio) + struct.pack(f"<{m}I", *alvo)
            + bytes(kmh) + bytes(chao))
