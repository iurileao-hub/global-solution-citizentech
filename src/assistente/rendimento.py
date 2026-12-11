"""Percurso do aluno (PL 3.091/2024, art. 4º, III): reprovação, abandono e IDEB da escola e das que receberiam.

Lê data/rendimento.json.gz (scripts/preparar_rendimento.py). A versão web (web/src/nucleo/rendimento.ts) faz as
mesmas contas e escreve o mesmo texto; data/contrato_rendimento/casos.json prende as duas.

Regras de texto:
- conta crianças, com a porcentagem ao lado: numa escola pequena, uma criança reprovada muda muito a taxa;
- a conta é aproximada (taxa do INEP × matrícula do Censo) e diz isso; taxa acima de zero nunca vira "nenhuma";
- compara só a MESMA etapa: anos finais reprovam mais que anos iniciais, e somar as etapas de cada escola
  compararia coisas diferentes;
- não dá veredito (decisão de Iúri, 11/12/2026): os números lado a lado, e o aviso de que aprovação não mede
  aprendizagem e de que a falta de IDEB não é resultado ruim.
"""

from __future__ import annotations

import gzip
import json
import math
from pathlib import Path

ESQUEMA = 1
ETAPAS = ("anos_iniciais", "anos_finais", "medio")
ROTULO = {"anos_iniciais": "Anos iniciais", "anos_finais": "Anos finais", "medio": "Ensino médio"}
AVISO = ("Sem IDEB não quer dizer resultado ruim: o INEP só divulga a nota quando há alunos suficientes na prova "
         "do SAEB, o que quase nunca acontece em escola pequena. E a aprovação não mede o quanto as crianças aprendem.")


class ErroRendimento(Exception):
    pass


def carregar(caminho: str | Path) -> dict:
    caminho = Path(caminho)
    try:
        doc = json.loads(gzip.decompress(caminho.read_bytes()).decode("utf-8"))
    except (OSError, EOFError, json.JSONDecodeError, UnicodeDecodeError) as e:
        raise ErroRendimento(f"Arquivo de rendimento ilegível ({caminho.name}): {e}") from None
    if doc.get("esquema") != ESQUEMA or not doc.get("escolas"):
        raise ErroRendimento("Arquivo de rendimento vazio ou de versão desconhecida.")
    return doc


def mil(x: int) -> str:
    return f"{x:,}".replace(",", ".")


def contar(x: float) -> int:
    """Crianças, da soma aproximada: arredonda ao inteiro mais perto, mas taxa acima de zero é pelo menos 1."""
    return 0 if x <= 0 else max(1, math.floor(x + 0.5))


def pct(x: float, n: int) -> str:
    """Porcentagem com uma casa, pela conta inteira (a mesma em Python e TypeScript, sem formatação de float)."""
    k = math.floor(1000 * x / n + 0.5)
    return "menos de 0,1%" if k == 0 else f"{k // 10},{k % 10}%"


def anos_texto(anos: list[int]) -> str:
    """[2023, 2024, 2025] -> "2023 a 2025"; [2023, 2025] -> "2023 e 2025"."""
    if len(anos) >= 3 and anos[-1] - anos[0] == len(anos) - 1:
        return f"{anos[0]} a {anos[-1]}"
    return str(anos[0]) if len(anos) == 1 else ", ".join(map(str, anos[:-1])) + f" e {anos[-1]}"


def ideb(v: float | None) -> str | None:
    return None if v is None else f"{v:.1f}".replace(".", ",")


def _conta(x: float, n: int, um: str, varios: str, nenhum: str) -> str:
    q = contar(x)
    return nenhum if q == 0 else f"cerca de {mil(q)} {um if q == 1 else varios} ({pct(x, n)})"


def frase(linha: list | None, todos: list[int]) -> str:
    """O que uma escola tem numa etapa: matrículas somadas, reprovações, abandonos e IDEB."""
    if not linha or not linha[0]:
        partes = ["sem taxa publicada"]
        v = ideb(linha[4]) if linha else None
    else:
        n, rep, ab, anos, v = linha[0], linha[1], linha[2], linha[3], ideb(linha[4])
        so = f" (só {anos_texto(anos)})" if anos != todos else ""
        partes = [f"{mil(n)} matrículas{so}", _conta(rep, n, "reprovação", "reprovações", "nenhuma reprovação"),
                  _conta(ab, n, "abandono", "abandonos", "nenhum abandono")]
    partes.append(f"IDEB {v}" if v else "sem IDEB divulgado")
    return ", ".join(partes)


def comparacao(e: dict, receptoras: list[dict], rd: dict[str, dict]) -> list[dict]:
    """Uma entrada por etapa da escola com rendimento (anos iniciais, finais, médio): a própria escola e cada
    receptora que recebe aquela etapa. `rd`: código (texto) -> {etapa: linha} do arquivo de rendimento."""
    saida = []
    for etapa in ETAPAS:
        if not e.get("e", {}).get(etapa):
            continue
        linhas = [{"c": e["c"], "n": e["n"], "linha": rd.get(str(e["c"]), {}).get(etapa)}]
        for r in receptoras:
            if r.get("etapas") is None or etapa in r["etapas"]:
                linhas.append({"c": r["c"], "n": r["n"], "linha": rd.get(str(r["c"]), {}).get(etapa)})
        saida.append({"etapa": etapa, "linhas": linhas})
    return saida


def texto(e: dict, receptoras: list[dict], rd: dict[str, dict], doc_anos: list[int], ano_ideb: int) -> list[str]:
    """O bloco do terminal e do "copiar o texto da ficha": uma linha por etapa, mais o cabeçalho e o aviso.
    Vazio quando a escola não tem anos iniciais, finais nem médio (creche e pré-escola não têm taxa)."""
    comp = comparacao(e, receptoras, rd)
    if not comp:
        return []
    linhas = [(f"Percurso dos alunos, pelo INEP: reprovações e abandonos somados de {anos_texto(doc_anos)} (conta "
               f"aproximada em alunos; o mesmo aluno conta uma vez por ano) e IDEB de {ano_ideb}:")]
    for c in comp:
        partes = [("Esta escola" if i == 0 else x["n"]) + ": " + frase(x["linha"], doc_anos)
                  for i, x in enumerate(c["linhas"])]
        linhas.append(f"  - {ROTULO[c['etapa']]}. " + ". ".join(partes) + ".")
    linhas.append(AVISO)
    return linhas
