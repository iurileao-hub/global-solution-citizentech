"""Gera data/contrato_rendimento/casos.json: o que src/assistente/rendimento.py responde, para o TypeScript conferir.

É o CONTRATO do bloco de percurso (reprovação, abandono, IDEB) no navegador (web/src/nucleo/rendimento.ts,
testado em web/test/rendimento.test.ts): as mesmas contas (crianças, porcentagem, anos) e o mesmo texto.

Casos:
  - unidades: contar, pct e anos_texto em valores de borda (zero, taxa minúscula, meio exato, milhar);
  - escolas: a Durval Máximo (caso de validação) e 200 escolas do campo sorteadas (semente 2026), com as
    receptoras da ficha e as linhas do arquivo de rendimento que o bloco usa; mais casos montados à mão
    (ano faltando, IDEB sem taxa, receptora sem a lista de etapas, escola só com pré-escola).

Uso:  python scripts/exportar_contrato_rendimento.py   (depois de scripts/preparar_rendimento.py)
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

from assistente import rendimento as rend

SAIDA = RAIZ / "data" / "contrato_rendimento" / "casos.json"
DURVAL = 32049501


def caso(e: dict, rs: list[dict], rd_doc: dict, anos: list[int], ano_ideb: int) -> dict:
    rd = {str(c): rd_doc[str(c)] for c in [e["c"], *(r["c"] for r in rs)] if str(c) in rd_doc}
    so_e = {"c": e["c"], "n": e["n"], "e": e["e"]}
    so_rs = [{k: r[k] for k in ("c", "n", "etapas") if k in r} for r in rs]
    return {"e": so_e, "receptoras": so_rs, "rd": rd, "anos": anos, "ano_ideb": ano_ideb,
            "texto": rend.texto(so_e, so_rs, rd, anos, ano_ideb)}


def main() -> None:
    doc = rend.carregar(RAIZ / "data" / "rendimento.json.gz")
    anos, ano_ideb, rd_doc = doc["anos"], doc["ano_ideb"], doc["escolas"]
    idx = json.loads(gzip.decompress((RAIZ / "data" / "escolas_campo.json.gz").read_bytes()))["escolas"]
    por_c = {e["c"]: e for e in idx}
    rs_de = lambda e: (e.get("rota") or {}).get("receptoras") or []

    sorteio = random.Random(2026).sample(sorted(por_c), 200)
    escolas = [caso(por_c[c], rs_de(por_c[c]), rd_doc, anos, ano_ideb) for c in [DURVAL, *sorteio]]

    # à mão: ano faltando, IDEB sem taxa, receptora sem "etapas" (índice da 1ª passada), só pré-escola, milhar
    e = {"c": 1, "n": "ESCOLA A", "e": {"pre_escola": 5, "anos_iniciais": 12, "anos_finais": 3, "medio": 40}}
    rs = [{"c": 2, "n": "ESCOLA B"}, {"c": 3, "n": "ESCOLA C", "etapas": ["anos_finais"]}]
    rd = {"1": {"anos_iniciais": [36, 0.4, 0.0, [2024, 2025], None], "anos_finais": [0, 0.0, 0.0, [], 4.8],
                "medio": [120, 2.5, 1.5, [2023, 2025], 3.9]},
          "2": {"anos_iniciais": [2400, 12.0, 0.6, [2023, 2024, 2025], 6.1], "medio": [1234, 61.7, 0.0, [2025], None]},
          "3": {"anos_finais": [15, 1.0, 1.0, [2023, 2024, 2025], None]}}
    escolas.append({"e": e, "receptoras": rs, "rd": rd, "anos": anos, "ano_ideb": ano_ideb,
                    "texto": rend.texto(e, rs, rd, anos, ano_ideb)})
    so_pre = {"c": 4, "n": "CRECHE D", "e": {"creche": 10, "pre_escola": 8}}
    escolas.append({"e": so_pre, "receptoras": [], "rd": {}, "anos": anos, "ano_ideb": ano_ideb,
                    "texto": rend.texto(so_pre, [], {}, anos, ano_ideb)})

    unidades = {
        "contar": [[x, rend.contar(x)] for x in (0, 0.0, 0.1, 0.49, 0.5, 1.5, 2.5, 2.4999, 999.5, 1234.6)],
        "pct": [[x, n, rend.pct(x, n)] for x, n in ((0, 10), (0.1, 2000), (0.5, 1000), (1, 3), (2, 3), (1, 15), (0.3, 7),
                                                    (61.7, 1234), (12.0, 2400), (1, 1), (5, 8))],
        "anos": [[a, rend.anos_texto(a)] for a in ([2023, 2024, 2025], [2023, 2025], [2024, 2025], [2025], [2023, 2024])],
    }
    fonte = (RAIZ / "src" / "assistente" / "rendimento.py").read_bytes()
    saida = {"rendimento_py_sha256": hashlib.sha256(fonte).hexdigest(), "unidades": unidades, "escolas": escolas}
    SAIDA.parent.mkdir(parents=True, exist_ok=True)
    SAIDA.write_text(json.dumps(saida, ensure_ascii=False, separators=(",", ":")) + "\n")
    com = sum(bool(x["texto"]) for x in escolas)
    print(f"{SAIDA.relative_to(RAIZ)}: {len(escolas)} escolas ({com} com bloco), {SAIDA.stat().st_size / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
