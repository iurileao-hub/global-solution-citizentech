"""Gera data/contrato_capacidade/casos.json: o que src/assistente/capacidade.py responde, para o TypeScript conferir.

É o CONTRATO do bloco de capacidade (alunos, turmas, salas e docentes das receptoras) no navegador
(web/src/nucleo/capacidade.ts, testado em web/test/capacidade.test.ts): as mesmas contas e o mesmo texto.

Casos:
  - unidades: media e turmas_a_mais em valores de borda (meio exato, divisão exata, uma turma, milhar);
  - escolas: a Durval Máximo (caso de validação) e 200 escolas do campo sorteadas (semente 2026), com as
    receptoras da ficha e as linhas do arquivo de capacidade; mais casos montados à mão (receptora sem dado,
    receptora sem a lista de etapas, receptora que não recebe nenhuma etapa da escola, singulares, sem receptora).

Uso:  python scripts/exportar_contrato_capacidade.py   (depois de scripts/preparar_capacidade.py)
"""

from __future__ import annotations

import gzip
import hashlib
import json
import random
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ / "src"))

from assistente import capacidade as cap_mod

SAIDA = RAIZ / "data" / "contrato_capacidade" / "casos.json"
DURVAL = 32049501


def caso(e: dict, rs: list[dict], cap_doc: dict, ano: int) -> dict:
    cap = {str(c): cap_doc[str(c)] for c in [e["c"], *(r["c"] for r in rs)] if str(c) in cap_doc}
    so_e = {"c": e["c"], "n": e["n"], "e": e["e"]}
    so_rs = [{k: r[k] for k in ("c", "n", "etapas") if k in r} for r in rs]
    return {"e": so_e, "receptoras": so_rs, "cap": cap, "ano": ano, "texto": cap_mod.texto(so_e, so_rs, cap, ano)}


def main() -> None:
    doc = cap_mod.carregar(RAIZ / "data" / "capacidade.json.gz")
    ano, cap_doc = doc["ano"], doc["escolas"]
    idx = json.loads(gzip.decompress((RAIZ / "data" / "escolas_campo.json.gz").read_bytes()))["escolas"]
    por_c = {e["c"]: e for e in idx}

    def rs_de(e: dict) -> list[dict]:
        return (e.get("rota") or {}).get("receptoras") or []

    sorteio = random.Random(2026).sample(sorted(por_c), 200)
    escolas = [caso(por_c[c], rs_de(por_c[c]), cap_doc, ano) for c in [DURVAL, *sorteio]]

    # à mão: receptora sem dado, sem "etapas" (índice da 1ª passada), que não recebe nada; singulares; milhar
    e = {"c": 1, "n": "ESCOLA A", "e": {"pre_escola": 1, "anos_iniciais": 12, "anos_finais": 3}}
    rs = [{"c": 2, "n": "ESCOLA B"}, {"c": 3, "n": "ESCOLA C", "etapas": ["medio"]},
          {"c": 4, "n": "ESCOLA D", "etapas": ["pre_escola"]}, {"c": 5, "n": "ESCOLA E", "etapas": ["anos_finais"]}]
    cap = {"1": [1, 1, 1, 1], "2": [1234, 41, 20, 60], "3": [300, 10, 10, 20], "4": [7, 1, 1, 1]}
    escolas.append({"e": e, "receptoras": rs, "cap": cap, "ano": ano, "texto": cap_mod.texto(e, rs, cap, ano)})
    escolas.append({"e": e, "receptoras": [], "cap": cap, "ano": ano, "texto": cap_mod.texto(e, [], cap, ano)})

    unidades = {
        "media": [[m, t, cap_mod.media(m, t)] for m, t in ((56, 6), (1, 1), (5, 2), (1, 8), (3, 16), (1234, 41),
                                                           (25, 1), (7, 4), (100000, 3))],
        "turmas_a_mais": [[k, m, t, cap_mod.turmas_a_mais(k, m, t)] for k, m, t in
                          ((36, 42, 4), (38, 644, 26), (1, 1000, 1), (25, 25, 1), (26, 25, 1), (6, 250, 10), (1, 1, 1))],
    }
    fonte = (RAIZ / "src" / "assistente" / "capacidade.py").read_bytes()
    saida = {"capacidade_py_sha256": hashlib.sha256(fonte).hexdigest(), "unidades": unidades, "escolas": escolas}
    SAIDA.parent.mkdir(parents=True, exist_ok=True)
    SAIDA.write_text(json.dumps(saida, ensure_ascii=False, separators=(",", ":")) + "\n")
    com = sum(bool(x["texto"]) for x in escolas)
    print(f"{SAIDA.relative_to(RAIZ)}: {len(escolas)} escolas ({com} com bloco), {SAIDA.stat().st_size / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
