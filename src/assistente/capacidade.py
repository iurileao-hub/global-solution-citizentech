"""Capacidade das escolas que receberiam (PL 3.091/2024, art. 4º, I): alunos, turmas, salas em uso e docentes.

Lê data/capacidade.json.gz (scripts/preparar_capacidade.py). A versão web (web/src/nucleo/capacidade.ts) faz as
mesmas contas e escreve o mesmo texto; data/contrato_capacidade/casos.json prende as duas.

Regras (Iúri, 11/12/2026: "turmas a mais"):
- a escola inteira, não cada etapa: a turma multisseriada junta etapas e a conta por etapa não fecha;
- quanto a escola mudaria: a média de alunos por turma hoje e com as crianças desta escola, e quantas turmas a
  mais manteriam a média de hoje. Pura aritmética sobre o Censo, sem número de referência de tamanho de turma;
- sem veredito: vaga, turno e o limite de alunos por turma de cada rede não são públicos, e o aviso diz isso.
Todas as contas são inteiras, para o Python e o TypeScript escreverem o mesmo número.
"""

from __future__ import annotations

import gzip
import json
from pathlib import Path

ESQUEMA = 1
ETAPAS = ("creche", "pre_escola", "anos_iniciais", "anos_finais", "medio")
NOME_ETAPA = {"creche": "creche", "pre_escola": "pré-escola", "anos_iniciais": "anos iniciais",
              "anos_finais": "anos finais", "medio": "ensino médio"}
AVISO = ("Vaga, turno e o limite de alunos por turma de cada rede não são públicos: a conta mostra o tamanho da "
         "mudança, não se a escola comporta. Cada turma a mais precisa de sala livre em algum turno e de professor.")


class ErroCapacidade(Exception):
    pass


def carregar(caminho: str | Path) -> dict:
    caminho = Path(caminho)
    try:
        doc = json.loads(gzip.decompress(caminho.read_bytes()).decode("utf-8"))
    except (OSError, EOFError, json.JSONDecodeError, UnicodeDecodeError) as e:
        raise ErroCapacidade(f"Arquivo de capacidade ilegível ({caminho.name}): {e}") from None
    if doc.get("esquema") != ESQUEMA or not doc.get("escolas"):
        raise ErroCapacidade("Arquivo de capacidade vazio ou de versão desconhecida.")
    return doc


def mil(x: int) -> str:
    return f"{x:,}".replace(",", ".")


def media(alunos: int, turmas: int) -> str:
    """Alunos por turma com uma casa, arredondada pela conta inteira: 56 em 6 -> "9,3"."""
    k = (20 * alunos + turmas) // (2 * turmas)
    return f"{k // 10},{k % 10}"


def turmas_a_mais(chegam: int, alunos: int, turmas: int) -> int:
    """Quantas turmas a mais manteriam a média de hoje: o teto de chegam / (alunos / turmas)."""
    return (chegam * turmas + alunos - 1) // alunos


def lista(itens: list[str]) -> str:
    return itens[0] if len(itens) == 1 else ", ".join(itens[:-1]) + f" e {itens[-1]}"


def chegam(e: dict, r: dict) -> tuple[int, list[str]]:
    """As crianças desta escola que a receptora receberia: as das etapas que ela oferece (todas, sem a lista)."""
    etapas = [x for x in ETAPAS if e.get("e", {}).get(x) and (r.get("etapas") is None or x in r["etapas"])]
    return sum(e["e"][x] for x in etapas), etapas


def quadro(e: dict, receptoras: list[dict], cap: dict[str, list]) -> list[dict]:
    """A própria escola e cada receptora: os números de hoje (ou None, sem dado) e quanto ela mudaria.
    `cap`: código (texto) -> [matrículas, turmas, salas, docentes, específico]; o específico não entra no texto."""
    linhas = [{"c": e["c"], "n": e["n"], "cap": cap.get(str(e["c"])), "chegam": 0, "etapas": []}]
    for r in receptoras:
        n, etapas = chegam(e, r)
        linhas.append({"c": r["c"], "n": r["n"], "cap": cap.get(str(r["c"])), "chegam": n, "etapas": etapas})
    return linhas


def hoje(c: list) -> str:
    m, t, s, d = c[:4]
    return (f"{mil(m)} {'aluno' if m == 1 else 'alunos'} em {t} {'turma' if t == 1 else 'turmas'} (média de "
            f"{media(m, t)} por turma), {s} {'sala' if s == 1 else 'salas'} de aula em uso, {d} "
            f"{'docente' if d == 1 else 'docentes'}")


def mudanca(x: dict) -> str | None:
    """O que muda na receptora com as crianças desta escola; None se ela não recebe nenhuma ou não tem dado."""
    if not x["cap"] or not x["chegam"]:
        return None
    m, t = x["cap"][0], x["cap"][1]
    k, mais = x["chegam"], turmas_a_mais(x["chegam"], m, t)
    return (f"com {k} {'criança' if k == 1 else 'crianças'} desta escola ({lista([NOME_ETAPA[y] for y in x['etapas']])}), "
            f"a média iria a {media(m + k, t)} por turma; para manter a de hoje, "
            f"{'seria 1 turma' if mais == 1 else f'seriam {mais} turmas'} a mais")


def texto(e: dict, receptoras: list[dict], cap: dict[str, list], ano: int) -> list[str]:
    """O bloco do terminal e do "copiar o texto da ficha". Vazio sem receptora."""
    if not receptoras:
        return []
    linhas = [(f"Tamanho das escolas que receberiam, pelo Censo Escolar {ano} (alunos e turmas da creche ao ensino "
               "médio, salas de aula em uso e docentes):")]
    for i, x in enumerate(quadro(e, receptoras, cap)):
        nome = "Esta escola" if i == 0 else x["n"]
        if not x["cap"]:
            linhas.append(f"  - {nome}: sem turmas no Censo {ano}.")
            continue
        mud = mudanca(x)
        linhas.append(f"  - {nome}: {hoje(x['cap'])}" + (f"; {mud}" if mud else "") + ".")
    linhas.append(AVISO)
    return linhas
