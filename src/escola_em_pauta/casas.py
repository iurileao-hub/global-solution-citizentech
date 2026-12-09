"""Camada das casas: a distância a partir de onde as famílias moram, sem dado pessoal.

O número da ficha é de ESCOLA A ESCOLA (a estrada entre a escola que fecha e a receptora). É piso do
ônibus que sai da comunidade, não do caminho de cada criança: quem mora longe da escola anda mais, e
quem mora no caminho da receptora anda menos. Esta camada mede essa diferença como uma FAIXA ao lado
do número escola a escola, nunca no lugar dele.

Dados, todos públicos e agregados:
- onde ficam as casas: CNEFE 2022 do IBGE (Cadastro Nacional de Endereços para Fins Estatísticos),
  espécie 1 (domicílio particular), com coordenada de endereço (níveis de geocodificação 1 a 3). O
  CNEFE lista endereços, não moradores: não há nome, idade nem pessoa nele;
- quantas crianças há perto de cada casa: Agregados por Setores Censitários do Censo 2022, demografia.
  A idade vem só em faixas de 5 anos (V01031 = 0 a 4 anos, V01032 = 5 a 9, V01033 = 10 a 14,
  V01034 = 15 a 19). Supomos a idade uniforme dentro da faixa (FRACAO_FAIXA). Cada casa do CNEFE recebe
  as crianças do seu setor divididas pelas casas do setor: a média do setor, não a casa real (uma casa
  vaga e uma casa com 3 filhos recebem o mesmo peso). Setor com a idade suprimida pelo IBGE ("X", sigilo
  em setor pequeno) usa as pessoas do setor (v0001, nunca suprimido) vezes a razão etária dos setores
  rurais do mesmo município (ou da UF);
- a malha: o mesmo grafo e o mesmo Dijkstra das rotas da ficha (grafo.py, rota.py).

Quem pertence a qual escola (a "bacia"): para cada etapa, a casa é da escola pública ativa que oferece
aquela etapa e fica mais perto dela por estrada, em tempo de ônibus. É um diagrama de Voronoi sobre o
grafo: um Dijkstra com todas as escolas da etapa como origens ao mesmo tempo, no grafo reverso
(rotular). Uma creche ao lado não "rouba" as casas de uma escola de anos iniciais.

Em área esparsa o Voronoi exagera: dá à escolinha da vila todo o território ao redor, quando as crianças
de longe vão de ônibus para outra escola (na BA, Itaguaçu da Bahia: 11 alunos e casa mediana a 13 km).
Por isso a bacia publicada é LIMITADA PELA MATRÍCULA (limitar): em cada etapa, ficam as crianças mais
perto da escola por estrada até somar a matrícula dela naquela etapa no Censo Escolar. Bacia com menos
crianças que a matrícula fica inteira. As chaves com prefixo "lim_" são dessa bacia.

Privacidade: a saída é só uma faixa por escola (quantis ponderados), nunca pontos nem máximo, e escola
com menos de N_MINIMO_CASAS casas na bacia não tem faixa publicada.
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass

import numpy as np

from .grafo import Grafo
from .rota import KM_ACESSO_MAX, dijkstra_muitos

ETAPAS = ("creche", "pre_escola", "anos_iniciais", "anos_finais", "medio")

# Que parte de cada faixa etária do Censo 2022 (5 anos) cai em cada etapa, com idade uniforme na faixa.
# creche 0-3 anos; pré-escola 4-5; anos iniciais 6-10; anos finais 11-14; médio 15-17.
FRACAO_FAIXA = {
    "creche": {"V01031": 4 / 5},                       # 0,1,2,3 de 0-4
    "pre_escola": {"V01031": 1 / 5, "V01032": 1 / 5},  # 4 de 0-4; 5 de 5-9
    "anos_iniciais": {"V01032": 4 / 5, "V01033": 1 / 5},  # 6,7,8,9 de 5-9; 10 de 10-14
    "anos_finais": {"V01033": 4 / 5},                  # 11,12,13,14 de 10-14
    "medio": {"V01034": 3 / 5},                        # 15,16,17 de 15-19
}
FAIXAS = ("V01031", "V01032", "V01033", "V01034")

# Regra de publicação: bacia com menos casas que isto não tem faixa publicada. O IBGE não publica célula
# da grade estatística com 1 ou 2 registros; 20 dá folga para o p90 não ser uma casa só.
N_MINIMO_CASAS = 20


# ------------------------------------------------------------------------------------------------
# Crianças por setor e peso de cada casa
# ------------------------------------------------------------------------------------------------
def criancas_por_setor(demografia, basico):
    """Crianças ESTIMADAS por etapa em cada setor censitário (DataFrame indexado pelo código do setor).

    `demografia` e `basico` são os CSVs dos Agregados por Setores 2022 já lidos como texto (dtype=str),
    com as colunas CD_setor/V01031..V01034 e CD_SETOR/CD_SIT/CD_MUN/CD_UF/v0001. A coluna "suprimido"
    diz se o setor usou a razão do município (ou da UF) por falta da idade.
    """
    import pandas as pd

    dem = demografia.rename(columns={"CD_setor": "setor"}).set_index("setor")[list(FAIXAS)]
    bas = basico.rename(columns={"CD_SETOR": "setor"}).set_index("setor")
    faixas = dem.apply(pd.to_numeric, errors="coerce")  # "X" (sigilo) vira NaN
    pessoas = pd.to_numeric(bas["v0001"], errors="coerce").fillna(0.0)
    df = bas[["CD_MUN", "CD_UF", "CD_SIT"]].join(faixas, how="left")
    df["pessoas"] = pessoas
    df["rural"] = df["CD_SIT"].astype(str).isin(["5", "6", "7", "8"])
    suprimido = df[list(FAIXAS)].isna().any(axis=1) & (df["pessoas"] > 0)
    # Razão etária (crianças da faixa por pessoa) nos setores completos do mesmo município e situação
    # (rural/urbana); sem nenhum completo, a da UF na mesma situação.
    completos = df[~suprimido & (df["pessoas"] > 0)]
    def razoes(chaves):
        soma = completos.groupby(chaves)[list(FAIXAS) + ["pessoas"]].sum()
        return soma[list(FAIXAS)].div(soma["pessoas"], axis=0)
    r_mun, r_uf = razoes(["CD_MUN", "rural"]), razoes(["CD_UF", "rural"])
    sup = df[suprimido]
    est = r_mun.reindex(pd.MultiIndex.from_arrays([sup["CD_MUN"], sup["rural"]])).to_numpy()
    est_uf = r_uf.reindex(pd.MultiIndex.from_arrays([sup["CD_UF"], sup["rural"]])).to_numpy()
    est = np.where(np.isnan(est), est_uf, est)
    df.loc[suprimido, list(FAIXAS)] = est * sup["pessoas"].to_numpy()[:, None]
    df[list(FAIXAS)] = df[list(FAIXAS)].fillna(0.0)
    saida = pd.DataFrame(index=df.index)
    for etapa, partes in FRACAO_FAIXA.items():
        saida[etapa] = sum(df[f] * p for f, p in partes.items())
    saida["suprimido"] = suprimido
    return saida


def pesos_das_casas(setor_das_casas: np.ndarray, criancas) -> np.ndarray:
    """Crianças estimadas por etapa em cada casa: as do setor divididas pelas casas do setor no CNEFE.

    `setor_das_casas`: código do setor de cada casa (15 dígitos, sem o "P" do CNEFE).
    Devolve uma matriz (n_casas, 5) na ordem de ETAPAS. A soma dos pesos das casas de um setor é igual
    às crianças estimadas do setor (o teste confere). Casa de setor sem dado demográfico pesa zero.
    """
    import pandas as pd

    s = pd.Series(setor_das_casas)
    casas_no_setor = s.map(s.value_counts()).to_numpy(dtype=float)
    tab = criancas.reindex(s.to_numpy())[list(ETAPAS)].to_numpy(dtype=float)
    tab = np.nan_to_num(tab, nan=0.0)
    return (tab / casas_no_setor[:, None]).astype(np.float32)


# ------------------------------------------------------------------------------------------------
# Bacia: quem pertence a qual escola
# ------------------------------------------------------------------------------------------------
def rotular(reverso: dict[int, list], fontes: list[tuple[int, int]]) -> dict[int, int]:
    """Dijkstra com várias origens no grafo REVERSO: para cada nó, a escola que se alcança mais rápido A
    PARTIR dele (o tempo vai do nó até a escola, por isso o grafo reverso).

    `fontes`: [(nó da escola, código INEP)]. Todas entram no heap com tempo zero; cada nó é fechado uma
    vez, pela primeira frente que chega, e herda o rótulo dela. Mesmo custo de um Dijkstra só:
    O((V + E) log V), qualquer que seja o número de escolas. Empate exato de tempo: vence a escola de
    menor código (o heap compara a tupla inteira), o que torna o resultado reprodutível.
    """
    rotulo: dict[int, int] = {}
    tempo: dict[int, float] = {}
    heap = [(0.0, c, n) for n, c in fontes]
    for _, _, n in heap:
        tempo[n] = 0.0
    heapq.heapify(heap)
    while heap:
        t, c, u = heapq.heappop(heap)
        if u in rotulo:
            continue
        rotulo[u] = c
        for v, minutos, _, _ in reverso.get(u, ()):
            novo = t + minutos
            if v not in rotulo and novo < tempo.get(v, math.inf):
                tempo[v] = novo
                heapq.heappush(heap, (novo, c, v))
    return rotulo


def quantil_ponderado(valores: np.ndarray, pesos: np.ndarray, q: float) -> float:
    """Quantil q (0 a 1) de valores com pesos: o menor valor em que o peso acumulado alcança q do total.

    Sem interpolação: devolve sempre um valor observado, como a mediana de uma lista com repetições.
    """
    ordem = np.argsort(valores, kind="stable")
    v, w = valores[ordem], pesos[ordem]
    acum = np.cumsum(w)
    total = acum[-1]
    if total <= 0:
        return float("nan")
    i = int(np.searchsorted(acum, q * total, side="left"))
    return float(v[min(i, len(v) - 1)])


# ------------------------------------------------------------------------------------------------
# A camada para uma escola
# ------------------------------------------------------------------------------------------------
@dataclass
class Malha:
    """Uma célula da malha pronta para a camada: grafo, árvore de busca dos nós e rótulos por etapa."""
    g: Grafo
    bbox: tuple[float, float, float, float]  # sul, oeste, norte, leste
    arvore: object                         # scipy.spatial.cKDTree sobre (lat, lon * cos(lat0))
    c0: float
    rotulos: dict                          # etapa (ou "ingenua") -> {nó: código INEP}

    @classmethod
    def de(cls, g: Grafo, bbox):
        from scipy.spatial import cKDTree
        _, la, lo = g._nos_np
        c0 = math.cos(math.radians((bbox[0] + bbox[2]) / 2))
        return cls(g=g, bbox=tuple(bbox), arvore=cKDTree(np.c_[la, lo * c0]), c0=c0, rotulos={})

    def nos_de(self, lat, lon) -> tuple[np.ndarray, np.ndarray]:
        """Nó mais próximo e distância até ele (km, aproximação equirretangular) para vários pontos."""
        ids = self.g._nos_np[0]
        dist, i = self.arvore.query(np.c_[np.asarray(lat, float), np.asarray(lon, float) * self.c0])
        return ids[i], dist * 111.2

    def no_de(self, lat: float, lon: float) -> tuple[int, float]:
        n, d = self.nos_de([lat], [lon])
        return int(n[0]), float(d[0])

    def rotulos_de(self, chave: str, escolas) -> dict[int, int]:
        """Rótulos da bacia para uma etapa (ou "ingenua": toda escola ativa compete), calculados uma vez.

        `escolas`: DataFrame com codigo_inep, lat, lon e as colunas de matrícula por etapa, só ativas.
        Escola a mais de KM_ACESSO_MAX da estrada mapeada não compete (não está na malha).
        """
        if chave not in self.rotulos:
            s, o, n, l = self.bbox
            dentro = escolas[escolas.lat.between(s, n) & escolas.lon.between(o, l)]
            if chave != "ingenua":
                dentro = dentro[dentro[chave] > 0]
            fontes = []
            if len(dentro):
                nos, ac = self.nos_de(dentro.lat.to_numpy(), dentro.lon.to_numpy())
                fontes = [(int(nn), int(c)) for nn, a, c in zip(nos, ac, dentro.codigo_inep) if a <= KM_ACESSO_MAX]
            self.rotulos[chave] = rotular(self.g.reverso, fontes)
        return self.rotulos[chave]


def _ida_volta(g: Grafo, no: int, alvos: set[int]) -> tuple[dict, dict]:
    """km de cada alvo ATÉ o nó (ida da casa) e do nó até cada alvo (volta para casa)."""
    ida = dijkstra_muitos(g.reverso, no, alvos)
    volta = dijkstra_muitos(g.adj, no, alvos)
    return ida, volta


def camada(m: Malha, origem, receptora, escolas, casas_lat, casas_lon, casas_peso,
           limiares_km=(2.0, 3.0)) -> dict:
    """A faixa das casas para uma escola de origem O e a receptora R da ficha.

    `origem` e `receptora`: linhas do retrato do Censo (codigo_inep, lat, lon e matrícula por etapa).
    `casas_*`: as casas do CNEFE dentro da malha (lat, lon e a matriz de pesos por etapa).
    Devolve um dict com o km escola a escola recalculado (tem de bater com o da ficha), os quantis
    ponderados por criança e, para a validação, a fração de crianças a mais de cada limiar da escola de
    hoje, pelo método novo e pela bacia ingênua (toda escola ativa compete, peso igual por casa).
    """
    g = m.g
    o_cod = int(origem.codigo_inep)
    # As duas escolas pela MESMA função das rotas da ficha (nó e acesso em haversine); a árvore KD,
    # aproximada, fica só para as casas.
    no_o, ac_o = g.no_mais_proximo(float(origem.lat), float(origem.lon))
    no_r, ac_r = g.no_mais_proximo(float(receptora.lat), float(receptora.lon))
    out: dict = {"c": o_cod, "receptora": int(receptora.codigo_inep), "acesso_o": round(ac_o, 3)}
    if ac_o > KM_ACESSO_MAX or ac_r > KM_ACESSO_MAX:
        return {**out, "pulou": "escola_longe_da_estrada"}

    # Escola a escola, exatamente como rota.pisos: ida O->R no grafo, volta R->O no reverso.
    ida_or = dijkstra_muitos(g.adj, no_o, {no_r}).get(no_r)
    volta_or = dijkstra_muitos(g.reverso, no_o, {no_r}).get(no_r)
    if ida_or is None or volta_or is None:
        return {**out, "pulou": "sem_rota_O_R"}
    out["km_escola_a_escola"] = ida_or[1] + volta_or[1] + 2 * (ac_o + ac_r)

    nos_h, ac_h = m.nos_de(casas_lat, casas_lon)
    na_estrada = ac_h <= KM_ACESSO_MAX
    etapas_o = [e for e in ETAPAS if getattr(origem, e, 0) > 0]

    # Bacia por etapa: a casa entra na coluna da etapa e se O é a escola da etapa e mais perto dela.
    W = np.zeros((len(nos_h), len(etapas_o)), dtype=np.float64)  # crianças da casa em cada etapa de O
    for k, e in enumerate(etapas_o):
        rot = m.rotulos_de(e, escolas)
        dela = np.fromiter((rot.get(int(x), -1) == o_cod for x in nos_h), bool, len(nos_h)) & na_estrada
        W[:, k] = np.where(dela, casas_peso[:, ETAPAS.index(e)], 0.0)
    na_bacia = (W > 0).any(axis=1)
    rot_ing = m.rotulos_de("ingenua", escolas)
    ingenua = np.fromiter((rot_ing.get(int(x), -1) == o_cod for x in nos_h), bool, len(nos_h)) & na_estrada

    idx = np.flatnonzero(na_bacia | ingenua)
    alvos = {int(nos_h[i]) for i in idx}
    ida_o, volta_o = _ida_volta(g, no_o, alvos)
    ida_r, volta_r = _ida_volta(g, no_r, alvos)

    hO_ida = np.full(len(nos_h), np.nan)  # casa -> O, só ida (para a fração a mais de D km)
    ivO = np.full(len(nos_h), np.nan)     # casa <-> O, ida e volta
    ivR = np.full(len(nos_h), np.nan)     # casa <-> R, ida e volta
    ok = np.zeros(len(nos_h), bool)
    for i in idx:
        x, a = int(nos_h[i]), float(ac_h[i])
        if x in ida_o and x in volta_o and x in ida_r and x in volta_r:
            hO_ida[i] = ida_o[x][1] + a + ac_o
            ivO[i] = ida_o[x][1] + volta_o[x][1] + 2 * (a + ac_o)
            ivR[i] = ida_r[x][1] + volta_r[x][1] + 2 * (a + ac_r)
            ok[i] = True
    W[~ok] = 0.0

    out["etapas"] = etapas_o
    out["n_casas"] = int((na_bacia & ok).sum())
    s, o_, n, l = m.bbox
    perto_borda = np.minimum.reduce([casas_lat - s, n - casas_lat, (casas_lon - o_) * m.c0, (l - casas_lon) * m.c0]) * 111.2 < 1.0
    peso = W.sum(axis=1)
    out["criancas_estimadas"] = round(float(peso.sum()), 1)
    out["frac_peso_borda"] = round(float(peso[perto_borda].sum() / peso.sum()), 3) if peso.sum() > 0 else None
    out.update(_resumo("", peso, hO_ida, ivO, ivR, out["km_escola_a_escola"], limiares_km))
    # Variante: bacia LIMITADA PELA MATRÍCULA de cada etapa (as crianças mais perto de O por estrada, até a
    # matrícula de O naquela etapa no Censo Escolar). Se a bacia tem menos crianças que a matrícula, fica inteira.
    Wm = np.column_stack([limitar(W[:, k], hO_ida, float(getattr(origem, e))) for k, e in enumerate(etapas_o)]) \
        if etapas_o else W
    pm = Wm.sum(axis=1)
    out["criancas_limitadas"] = round(float(pm.sum()), 1)
    out["n_casas_lim"] = int((pm > 0).sum())
    out.update(_resumo("lim_", pm, hO_ida, ivO, ivR, out["km_escola_a_escola"], limiares_km))
    bi = ingenua & ok
    out["n_casas_ingenua"] = int(bi.sum())
    if bi.sum():
        for d in limiares_km:
            out[f"ing_frac_gt{d:g}"] = round(float((hO_ida[bi] > d).mean()), 4)
        out["ing_hO_p50"] = round(float(np.median(hO_ida[bi])), 2)
        # mesmos quantis da faixa, na bacia ingênua (peso uniforme por casa): os números agregados
        # usam o mais conservador das três bacias
        r_ing = _resumo("ing_", bi.astype(float), hO_ida, ivO, ivR, out["km_escola_a_escola"], ())
        out.update({k: v for k, v in r_ing.items() if k != "ing_hO_p50"})
    return out


def limitar(w: np.ndarray, dist: np.ndarray, teto: float) -> np.ndarray:
    """Mantém o peso das casas mais perto (por `dist`) até somar `teto`; a casa da fronteira entra em parte.

    Ex.: pesos [2, 2, 2] em distâncias [1, 3, 2] com teto 3 -> [2, 0, 1] (a de 1 km inteira, a de 2 km
    pela metade, a de 3 km fora).
    """
    saida = np.zeros_like(w)
    tem = w > 0
    if not tem.any() or w[tem].sum() <= teto:
        return np.where(tem, w, 0.0)
    i = np.flatnonzero(tem)
    i = i[np.argsort(dist[i], kind="stable")]
    acum = np.cumsum(w[i])
    saida[i] = np.clip(teto - (acum - w[i]), 0.0, w[i])
    return saida


def _resumo(pre: str, w_casa: np.ndarray, hO_ida, ivO, ivR, km_oo: float, limiares_km) -> dict:
    """Quantis ponderados por criança da ida e volta casa <-> receptora, do "a mais" e da distância à escola."""
    b = w_casa > 0
    w = w_casa[b]
    if not b.any() or w.sum() <= 0:
        return {}
    extra = ivR[b] - ivO[b]
    q = lambda v, p: round(quantil_ponderado(v, w, p), 2)  # noqa: E731
    r = {"ivR_p25": q(ivR[b], 0.25), "ivR_p50": q(ivR[b], 0.5), "ivR_p90": q(ivR[b], 0.9),
         "extra_p50": q(extra, 0.5),
         "frac_abaixo_escola_a_escola": round(float(w[ivR[b] < km_oo].sum() / w.sum()), 3),
         "hO_p50": q(hO_ida[b], 0.5)}
    for d in limiares_km:
        r[f"frac_gt{d:g}"] = round(float(w[hO_ida[b] > d].sum() / w.sum()), 4)
    return {pre + k: v for k, v in r.items()}


def publicavel(linha: dict) -> dict | None:
    """O que pode sair para o site: os quantis da bacia LIMITADA PELA MATRÍCULA (o método validado),
    arredondados a 1 km, só com N_MINIMO_CASAS casas ou mais. Nunca pontos nem máximo."""
    if linha.get("pulou") or linha.get("n_casas_lim", 0) < N_MINIMO_CASAS or "lim_ivR_p50" not in linha:
        return None
    return {k: round(linha["lim_" + k]) for k in ("ivR_p25", "ivR_p50", "ivR_p90", "extra_p50")} | {
        "n_casas": linha["n_casas_lim"]}
