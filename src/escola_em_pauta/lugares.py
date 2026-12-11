"""Localizar a casa da criança pelo endereço em texto, sem internet: os nomes de lugar do CNEFE 2022 do município.

O CNEFE (Cadastro Nacional de Endereços para Fins Estatísticos, IBGE, Censo 2022) traz a coordenada de cada
domicílio, com o nome do logradouro e da localidade. Endereço do campo quase nunca tem número nem CEP útil
(Muniz Freire/ES tem 6 CEPs, um deles cobre 4.712 casas); tem NOME DE LUGAR: "Córrego do Palmital", "Povoado São
José", "Sítio Boa Esperança". Daí o índice: para cada nome de lugar do município, onde ficam as casas que o usam.

Um nome pode ter mais de um NÚCLEO (casas com o mesmo nome em pontos separados do município: "Comunidade São José"
em dois distritos). Núcleo = células de 1,5 km ligadas pelos vizinhos; só contam núcleos com ao menos 3 casas e 10%
das casas do nome (ou o maior, se nenhum passar). Nome com um núcleo localiza; com vários, é ambíguo, e quem decide
é a Secretaria, no mapa (o mais perto da escola da criança vem marcado).

Este módulo é a REFERÊNCIA do localizador do navegador (web/src/nucleo/lugares.ts): `achar` lê o índice no
formato exportado (o mesmo JSON que o site publica), e o contrato (scripts/exportar_contrato_lugares.py) prende
os dois. Desenho e medição: spike de 10/12 (geocodificacao_cnefe.py, fora do git): nas escolas do campo de 6 UFs,
70-75% a até 3 km no Nordeste e no ES, ~40% no Norte, onde endereço é rio.
"""
from __future__ import annotations

import math
import re
import unicodedata
from collections import defaultdict

ABREV = {"POV": "POVOADO", "POVO": "POVOADO", "PV": "POVOADO", "CORR": "CORREGO", "COR": "CORREGO", "CRG": "CORREGO",
         "FAZ": "FAZENDA", "FAZD": "FAZENDA", "FZ": "FAZENDA", "SIT": "SITIO", "STA": "SANTA", "STO": "SANTO",
         "S": "SAO", "N": "NOSSA", "SRA": "SENHORA", "ROD": "RODOVIA", "EST": "ESTRADA", "ESTR": "ESTRADA",
         "AV": "AVENIDA", "R": "RUA", "TV": "TRAVESSA", "COM": "COMUNIDADE", "COMUN": "COMUNIDADE",
         "ASSENT": "ASSENTAMENTO", "ASS": "ASSENTAMENTO", "LOC": "LOCALIDADE", "VL": "VILA",
         "LOT": "LOTEAMENTO", "LT": "LOTE", "GL": "GLEBA", "RAM": "RAMAL", "VIC": "VICINAL", "TRAV": "TRAVESSAO"}
LIGACAO = {"DE", "DO", "DA", "DOS", "DAS", "E"}
GENERICOS = {"ZONA RURAL", "RURAL", "AREA RURAL", "ZONA URBANA", "SN", "S N", "SEM NUMERO", "CASA", "PREDIO",
             "PREDIO ESCOLAR", "ESCOLA", "CENTRO", "POVOADO", "INTERIOR", "", "NAO INFORMADO", "SEM DENOMINACAO",
             "PROJETADA", "RUA PROJETADA", "RUA SEM DENOMINACAO", "ZONA RURAL MUNICIPIO", "KM", "LOCALIDADE",
             "COMUNIDADE", "DISTRITO", "SEDE"}
TIPOS = {"RUA", "AVENIDA", "TRAVESSA", "RODOVIA", "ESTRADA", "CORREGO", "FAZENDA", "SITIO", "POVOADO", "VILA",
         "COMUNIDADE", "ASSENTAMENTO", "RAMAL", "VICINAL", "TRAVESSAO", "LOCALIDADE", "GLEBA", "LOTEAMENTO", "RIO",
         "IGARAPE", "LINHA", "BR", "ALAMEDA", "PRACA", "CHACARA", "AREA", "ILHA", "LAGO", "SERRA", "BAIRRO",
         "DISTRITO", "REGIAO", "ALDEIA", "QUILOMBO", "ACAMPAMENTO", "LUGAR", "LUGAREJO",
         # adjetivos que vêm colados no tipo: "Comunidade Quilombola Nhuguara", "Aldeia Indígena X"
         "QUILOMBOLA", "INDIGENA", "RIBEIRINHA"}
# "Sítio no Sapatu", "Casa na Barra": o nome do lugar é o que vem depois da contração (só na consulta)
CONTRACAO = {"NO", "NA", "NOS", "NAS"}
# tipos de logradouro que são LUGAR (o nome vale mais que nome de rua: "Rua Principal" existe em todo povoado)
LUGAR = {"POVOADO", "COMUNIDADE", "CORREGO", "FAZENDA", "SITIO", "RIO", "VILA", "ASSENTAMENTO", "LOCALIDADE", "IGARAPE",
         "LAGO", "ALDEIA", "QUILOMBO", "GLEBA", "LINHA", "RAMAL", "TRAVESSAO", "VICINAL", "CHACARA", "ILHA", "SERRA",
         "REGIAO", "LUGAR", "LUGAREJO", "ACAMPAMENTO", "DISTRITO", "AREA"}
CELULA_KM = 1.5
JUNTOS_KM = 3.0  # dois nomes do mesmo endereço com núcleos a até isto um do outro: o endereço aponta para ali
PARECIDO = 0.6   # trigramas em comum (Jaccard) para "nome parecido" (erro de digitação)
ESCALA = 10_000  # coordenadas no índice: inteiros de 1e-4 grau (~11 m)


def norm(s: str) -> str:
    """Maiúsculo, sem acento, só letras e números, abreviações expandidas, sem "de/da/do"."""
    s = unicodedata.normalize("NFKD", str(s).upper()).encode("ascii", "ignore").decode()
    s = re.sub(r"[^A-Z0-9 ]", " ", s)
    return " ".join(w for w in (ABREV.get(w, w) for w in s.split()) if w not in LIGACAO)


def sem_tipo(s: str) -> str:
    ws = s.split()
    while ws and ws[0] in TIPOS:
        ws = ws[1:]
    return " ".join(ws)


def depois_da_contracao(s: str) -> str:
    ws = s.split()
    for i, w in enumerate(ws[:-1]):
        if w in CONTRACAO:
            return " ".join(ws[i + 1:])
    return ""


def uma_letra(a: str, b: str) -> bool:
    """Diferem em no máximo uma letra: trocada, faltando, sobrando, ou duas vizinhas invertidas."""
    la, lb = len(a), len(b)
    if abs(la - lb) > 1:
        return False
    i = 0
    while i < min(la, lb) and a[i] == b[i]:
        i += 1
    if la == lb:
        return a[i + 1:] == b[i + 1:] or (i + 1 < la and a[i] == b[i + 1] and a[i + 1] == b[i] and a[i + 2:] == b[i + 2:])
    return a[i + 1:] == b[i:] if la > lb else a[i:] == b[i + 1:]


def trigramas(s: str) -> set[str]:
    s = f"  {s} "
    return {s[i:i + 3] for i in range(len(s) - 2)}


def km_plano(a: float, b: float, c: float, d: float) -> float:
    """Distância aproximada (plano tangente), boa para poucos km: é a usada para juntar núcleos.

    Raiz da soma dos quadrados, e não math.hypot: a raiz é arredondada igual no Python e no navegador; o hypot de
    cada um pode diferir no último bit (o contrato com web/src/nucleo/lugares.ts pede o mesmo número)."""
    x = (a - c) * 111.2
    y = (b - d) * 111.2 * math.cos(c * (math.pi / 180))
    return math.sqrt(x * x + y * y)


# ---------- construir (Python, a partir do CNEFE) ----------

def _nucleos(lat, lon) -> list[tuple[float, float, int]]:
    import numpy as np
    lat, lon = np.asarray(lat), np.asarray(lon)
    c = math.cos(math.radians(float(np.median(lat))))
    gi = np.floor(lat * 111.2 / CELULA_KM).astype(int)
    gj = np.floor(lon * 111.2 * c / CELULA_KM).astype(int)
    cel: dict[tuple[int, int], list[int]] = defaultdict(list)
    for k, (a, b) in enumerate(zip(gi.tolist(), gj.tolist())):
        cel[(a, b)].append(k)
    vistos, saida = set(), []
    for ini in cel:
        if ini in vistos:
            continue
        pilha, comp = [ini], []
        vistos.add(ini)
        while pilha:
            x = pilha.pop()
            comp += cel[x]
            for da in (-1, 0, 1):
                for db in (-1, 0, 1):
                    y = (x[0] + da, x[1] + db)
                    if y in cel and y not in vistos:
                        vistos.add(y)
                        pilha.append(y)
        saida.append((float(np.median(lat[comp])), float(np.median(lon[comp])), len(comp)))
    fortes = [x for x in saida if x[2] >= 3 and x[2] >= 0.10 * len(lat)]
    return sorted(fortes or [max(saida, key=lambda x: x[2])], key=lambda x: -x[2])


def indice(tipos, nomes, locs, lat, lon, municipio: str = "", uf: str = "") -> dict:
    """O índice de um município, no formato publicado (JSON). Entradas: colunas dos domicílios do CNEFE."""
    import numpy as np
    lat, lon = np.asarray(lat, dtype=float), np.asarray(lon, dtype=float)
    grupos: dict[str, list[int]] = defaultdict(list)
    lugar: set[str] = set()
    pares: dict[tuple[str, str], list[int]] = defaultdict(list)
    for i, (tipo, nome, loc) in enumerate(zip(tipos, nomes, locs)):
        com_tipo = norm(f"{tipo} {nome}")
        e_lugar = norm(tipo) in LUGAR
        ruas = {k for k in (com_tipo, sem_tipo(com_tipo)) if k and k not in GENERICOS and len(k) >= 3}
        for k in ruas:
            grupos[k].append(i)
            if e_lugar:
                lugar.add(k)
        nl = norm(loc)
        locais = {k for k in (nl, sem_tipo(nl)) if k and k not in GENERICOS and len(k) >= 3}
        for k in locais:
            grupos[k].append(i)
            lugar.add(k)
        for a in ruas:
            for b in locais:
                if a != b:
                    pares[(a, b)].append(i)
    ordem = sorted(grupos)
    pos = {k: j for j, k in enumerate(ordem)}
    q = lambda x: int(round(x * ESCALA))
    nuc = [[[q(a), q(b), n] for a, b, n in _nucleos(lat[grupos[k]], lon[grupos[k]])] for k in ordem]
    lista_pares = []
    for (a, b) in sorted(pares):
        ns = _nucleos(lat[pares[(a, b)]], lon[pares[(a, b)]])
        if len(ns) == 1:  # par com núcleos separados não desfaz dúvida nenhuma: não vai para o índice
            la, lo, n = ns[0]
            lista_pares.append([pos[a], pos[b], q(la), q(lo), n])
    return {"v": 1, "m": municipio, "uf": uf, "nomes": ordem, "nuc": nuc,
            "lugar": sorted(pos[k] for k in lugar), "pares": lista_pares}


# ---------- achar (a referência do navegador) ----------

class Indice:
    """O índice publicado, pronto para consulta."""

    def __init__(self, doc: dict):
        self.nomes: list[str] = doc["nomes"]
        self.pos = {k: j for j, k in enumerate(self.nomes)}
        self.nuc = [[(a / ESCALA, b / ESCALA, n) for a, b, n in v] for v in doc["nuc"]]
        self.lugar = set(doc["lugar"])
        self.pares = {(a, b): (la / ESCALA, lo / ESCALA, n) for a, b, la, lo, n in doc["pares"]}
        self.tri = [trigramas(k) for k in self.nomes]
        self.municipio = norm(doc.get("m", ""))


# número solto (da casa, do lote, "KM 12") sai da consulta; o número da RODOVIA fica: "ES 379" e "ES 181" são
# estradas diferentes, e sem o número as duas viravam "RODOVIA ES" (revisão de 10/12)
_B, _E = r"(?<![A-Za-z0-9_])", r"(?![A-Za-z0-9_])"  # o \b do JavaScript (só ASCII)
TODO_NUMERO = re.compile(r"\b(SN|S N|KM \d+|N \d+|\d+)\b")
# nome de rodovia ("ES 181", "BR 364", "RODOVIA 262"): sem o número do endereço, o "nome parecido" não pode cair nele
RODOVIA = re.compile(r"\b(?:AC|AL|AM|AP|BA|BR|CE|DF|ES|GO|MA|MG|MS|MT|PA|PB|PE|PI|PR|RJ|RN|RO|RR|RS|SC|SE|SP|TO|RODOVIA) \d+\b")
NUMERO_SOLTO = re.compile(r"\b(SN|S N|KM \d+|N \d+|(?<!\b(?:AC|AL|AM|AP|BA|BR|CE|DF|ES|GO|MA|MG|MS|MT|PA|PB|PE|PI|PR|RJ|RN|RO|RR|RS|SC|SE|SP|TO) )(?<!\bRODOVIA )\d+)\b")


def digitos(t: str) -> list[str]:
    """Os números de um nome: no "nome parecido", ES 379 não pode virar ES 181 (quando os dois têm número)."""
    return re.findall(r"\d+", t)


def candidatos(endereco: str, municipio: str = "", rodovia: bool = False) -> list[str]:
    """Os trechos do endereço que podem ser nome de lugar, na ordem em que aparecem (e cada um sem o tipo), sem
    número nenhum. Com rodovia=True, só os que mudam quando o número da rodovia fica ("RODOVIA ES 379"): a reserva
    de achar(), para quando nada mais foi achado."""
    # igual ao TypeScript, que é o que roda na página: lá o \b e o \d são só ASCII ("S/Nº": o "º" não é letra para o
    # \b do JavaScript, é para o do Python) e o "." não atravessa quebra de linha nenhuma (revisão de 10/12)
    s = re.sub(r"[\r\n\u2028\u2029\u0085]", " ", endereco)
    s = re.sub(r"[0-9]{5}-?[0-9]{3}.*$", "", s)  # do CEP em diante: CEP, município, UF
    # o número da casa sai ANTES de normalizar: senão "nº 12" vira "N 12" e o N vira "NOSSA" (de "N. Sra.")
    s = re.sub(rf"{_B}(?:N[º°]?|NO|NUM|NUMERO)\.?\s*[0-9]+|{_B}S\s*/\s*N{_E}", " ", s, flags=re.IGNORECASE)  # e o "S/N"
    brutos = [norm(t) for t in re.split(r"[,.;/()]|\s-\s", s)]
    m = norm(municipio)
    sem = _candidatos([re.sub(r"\s+", " ", TODO_NUMERO.sub(" ", t)).strip() for t in brutos], m)
    if not rodovia:
        return sem
    com = _candidatos([re.sub(r"\s+", " ", NUMERO_SOLTO.sub(" ", t)).strip() for t in brutos], m)
    return [t for t in com if t not in sem]


def _candidatos(trechos: list[str], m: str) -> list[str]:
    cand = [t for t in trechos if t and t not in GENERICOS and t != m]
    cand += [sem_tipo(t) for t in cand if sem_tipo(t) and sem_tipo(t) not in GENERICOS and sem_tipo(t) != m]
    depois = [depois_da_contracao(t) for t in cand]
    depois = [x for x in depois + [sem_tipo(x) for x in depois] if x and x not in GENERICOS and x != m]
    return list(dict.fromkeys(cand + depois))


def achar(ix: Indice, endereco: str) -> tuple[list[tuple[float, float, int]], str]:
    """-> (pontos, nível). Um ponto = localizado; vários = ambíguo (núcleos de um nome); nenhum = não achado.

    Níveis: "rua + lugar", "lugar", "rua", "desambiguado", "ambíguo" (com " (nome parecido)" se veio de um nome
    escrito diferente: trigramas em comum acima de PARECIDO ou, sem isso, uma letra de diferença) e "não achado".

    Duas passadas: primeiro os nomes sem número nenhum; se nada, a rodovia com o número ("ES 379"). A rodovia vem
    por último porque é comprida: "BR 364 + Cidade Jardim" cai num trecho da estrada, e o centro do lugar fica mais
    perto da casa (medido em 37.832 endereços de escola, revisão de 10/12)."""
    r = _achar(ix, candidatos(endereco, ix.municipio), rodovia=False)
    if r[1] == "não achado":
        extra = candidatos(endereco, ix.municipio, rodovia=True)
        if extra:
            r = _achar(ix, extra, rodovia=True)
    return r


def _achar(ix: Indice, cand: list[str], rodovia: bool) -> tuple[list[tuple[float, float, int]], str]:
    # o "nome parecido" respeita o número: sem número no endereço, não cai em rodovia; com número, só no mesmo
    def pode(t: str, k: str) -> bool:
        return (not (digitos(t) and digitos(k) and digitos(k) != digitos(t))) if rodovia else not RODOVIA.search(k)

    for a in cand:
        for b in cand:
            if a != b and a in ix.pos and b in ix.pos and (ix.pos[a], ix.pos[b]) in ix.pares:
                return [ix.pares[(ix.pos[a], ix.pos[b])]], "rua + lugar"
    achados = {t: ix.nuc[ix.pos[t]] for t in cand if t in ix.pos}
    sufixo = ""
    if not achados:
        melhor, sim = -1, 0.0
        for t in cand:
            if len(t) < 5:
                continue
            tt = trigramas(t)
            for j, kt in enumerate(ix.tri):
                if not pode(t, ix.nomes[j]):
                    continue
                s = len(tt & kt) / len(tt | kt)
                if s > sim:
                    melhor, sim = j, s
        if not (melhor >= 0 and sim >= PARECIDO):
            # uma letra de diferença num nome de 6 ou mais ("Nhunguara" e "Nhuguara"): os trigramas punem demais
            # palavra curta; entre vários assim, o de mais trigramas em comum
            melhor, sim = -1, 0.0
            for t in cand:
                if len(t) < 6:
                    continue
                tt = trigramas(t)
                for j, k in enumerate(ix.nomes):
                    if uma_letra(t, k) and pode(t, k):
                        s = len(tt & ix.tri[j]) / len(tt | ix.tri[j])
                        if s > sim:
                            melhor, sim = j, s
        if melhor >= 0:
            achados, sufixo = {ix.nomes[melhor]: ix.nuc[melhor]}, " (nome parecido)"
    if not achados:
        return [], "não achado"
    lugares = {t: v for t, v in achados.items() if ix.pos[t] in ix.lugar}
    for grupo, rotulo in ((lugares, "lugar"), (achados, "rua")):
        unicos = [t for t, v in grupo.items() if len(v) == 1]
        if unicos:
            t = max(unicos, key=lambda k: grupo[k][0][2])  # o nome com mais casas: o mais "dono" do lugar
            return [grupo[t][0]], rotulo + sufixo
    nomes = list(achados)
    for i, a in enumerate(nomes):
        for b in nomes[i + 1:]:
            if sem_tipo(a) == b or sem_tipo(b) == a:
                continue  # "Comunidade São José" e "São José" são o mesmo nome: um não desempata o outro
            juntos = [(x, km_plano(x[0], x[1], y[0], y[1])) for x in achados[a] for y in achados[b]]
            juntos = [p for p in juntos if p[1] <= JUNTOS_KM]
            if juntos:
                return [min(juntos, key=lambda p: p[1])[0]], "desambiguado" + sufixo
    t = max(nomes, key=lambda k: sum(n for *_, n in achados[k]))
    return list(achados[t]), "ambíguo" + sufixo
