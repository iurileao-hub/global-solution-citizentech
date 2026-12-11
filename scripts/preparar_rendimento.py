"""Percurso do aluno (PL 3.091/2024, art. 4º, III): rendimento e IDEB de cada escola do país, num arquivo só.

Gera data/rendimento.json.gz, VERSIONADO: o assistente de terminal lê o arquivo inteiro, e
scripts/dividir_para_web.py o divide em pedaços para o site (ficha e modo Secretaria).

Fontes (públicas, fora do git; o md5 de cada planilha confere com o que o INEP publica dentro do zip):
  dados/brutos/inep_rendimento/tx_rend_escolas_AAAA/tx_rend_escolas_AAAA.xlsx, AAAA = 2023, 2024, 2025
      https://download.inep.gov.br/informacoes_estatisticas/indicadores_educacionais/AAAA/tx_rend_escolas_AAAA.zip
  dados/brutos/inep_ideb/divulgacao_<etapa>_escolas_2023/divulgacao_<etapa>_escolas_2023.xlsx
      https://download.inep.gov.br/ideb/resultados/divulgacao_<etapa>_escolas_2023.zip
      <etapa> = anos_iniciais, anos_finais, ensino_medio
  dados/processados/censo_serie.parquet (matrícula por etapa e ano, do Censo Escolar)

Por que contar crianças e somar três anos: 4 em cada 10 escolas do campo têm menos de 30 alunos no
fundamental, e nelas a taxa de um ano quase não prevê a do ano seguinte (Spearman 0,30 entre 2024 e 2025,
medido em 11/12/2026). Uma criança reprovada numa turma de 15 vira 6,7%. Somando 2023 a 2025 e dizendo
quantas crianças são, quem lê vê o tamanho do número.

A contagem é APROXIMADA: o INEP publica a taxa (uma casa decimal), não o número de alunos. Aqui,
reprovações ≈ taxa × matrícula do Censo na etapa, ano a ano. A base da taxa do INEP exclui transferidos e
falecidos, então a matrícula do Censo é um pouco maior que ela.

Formato de cada escola: {etapa: [matrículas, reprovações, abandonos, anos, ideb]}
  etapa        anos_iniciais | anos_finais | medio
  matrículas   soma das matrículas da etapa nos anos com taxa publicada (a mesma criança conta uma vez por ano)
  reprovações  soma aproximada, uma casa decimal
  abandonos    idem
  anos         os anos somados, em ordem
  ideb         IDEB 2023 da etapa, ou null quando o INEP não divulga (participação insuficiente no SAEB,
               pedido de não divulgação, escola fora da avaliação)
Uma escola entra se tem taxa publicada OU IDEB em alguma etapa.

Uso: python scripts/preparar_rendimento.py   (pede o grupo opcional: pip install -e ".[rendimento]")
"""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import openpyxl
import pandas as pd

RAIZ = Path(__file__).resolve().parents[1]
BRUTOS = RAIZ / "dados" / "brutos"
SERIE = RAIZ / "dados" / "processados" / "censo_serie.parquet"
SAIDA = RAIZ / "data" / "rendimento.json.gz"

ANOS = (2023, 2024, 2025)
ANO_IDEB = 2023
ESQUEMA = 1
# coluna da planilha de rendimento (sem o prefixo 1_, 2_, 3_ = aprovação, reprovação, abandono) e da série do Censo
ETAPAS = {"anos_iniciais": "CAT_FUN_AI", "anos_finais": "CAT_FUN_AF", "medio": "CAT_MED"}
ARQ_IDEB = {"anos_iniciais": "anos_iniciais", "anos_finais": "anos_finais", "medio": "ensino_medio"}


def _linhas(caminho: Path, chave: str):
    """Linhas de dados de uma planilha do INEP: o cabeçalho é a linha que contém `chave`; as notas do fim
    (texto na primeira coluna) ficam de fora porque a coluna da chave não é um código."""
    ws = openpyxl.load_workbook(caminho, read_only=True).worksheets[0]
    cab = None
    for r in ws.iter_rows(values_only=True):
        if cab is None:
            if r and chave in r:
                cab = {str(c): i for i, c in enumerate(r) if c is not None}
            continue
        codigo = r[cab[chave]] if len(r) > cab[chave] else None
        if isinstance(codigo, (int, float)) or (isinstance(codigo, str) and codigo.strip().isdigit()):
            yield int(codigo), r, cab
    if cab is None:
        raise SystemExit(f"{caminho}: cabeçalho com {chave} não encontrado")


def _taxa(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) else None  # "--" = etapa sem aluno naquele ano


def rendimento() -> dict[int, dict[str, list]]:
    serie = pd.read_parquet(SERIE, columns=["ano", "codigo_inep", *ETAPAS]).set_index(["codigo_inep", "ano"])
    mat = serie.to_dict("index")
    saida: dict[int, dict[str, list]] = {}
    for ano in ANOS:
        arq = BRUTOS / "inep_rendimento" / f"tx_rend_escolas_{ano}" / f"tx_rend_escolas_{ano}.xlsx"
        n = 0
        for codigo, r, cab in _linhas(arq, "CO_ENTIDADE"):
            m = mat.get((codigo, ano))
            for etapa, col in ETAPAS.items():
                rep, ab = _taxa(r[cab["2_" + col]]), _taxa(r[cab["3_" + col]])
                q = int(m[etapa]) if m else 0
                if rep is None or ab is None or q <= 0:
                    continue  # sem taxa, ou sem a matrícula que a transforma em crianças
                x = saida.setdefault(codigo, {}).setdefault(etapa, [0, 0.0, 0.0, [], None])
                x[0] += q
                x[1] += rep / 100 * q
                x[2] += ab / 100 * q
                x[3].append(ano)
            n += 1
        print(f"rendimento {ano}: {n} escolas na planilha")
    for etapas in saida.values():
        for x in etapas.values():
            x[1], x[2] = round(x[1], 1), round(x[2], 1)
    return saida


def ideb(saida: dict[int, dict[str, list]]) -> None:
    for etapa, nome in ARQ_IDEB.items():
        arq = BRUTOS / "inep_ideb" / f"divulgacao_{nome}_escolas_{ANO_IDEB}" / f"divulgacao_{nome}_escolas_{ANO_IDEB}.xlsx"
        com = 0
        for codigo, r, cab in _linhas(arq, "ID_ESCOLA"):
            v = r[cab[f"VL_OBSERVADO_{ANO_IDEB}"]]
            if isinstance(v, (int, float)):
                saida.setdefault(codigo, {}).setdefault(etapa, [0, 0.0, 0.0, [], None])[4] = round(float(v), 1)
                com += 1
        print(f"IDEB {ANO_IDEB} {etapa}: {com} escolas com valor")


def main() -> None:
    saida = rendimento()
    ideb(saida)
    doc = {
        "esquema": ESQUEMA,
        "fonte": f"INEP: Taxas de Rendimento Escolar por escola ({ANOS[0]} a {ANOS[-1]}), Ideb por escola ({ANO_IDEB}) "
                 "e matrícula por etapa do Censo Escolar",
        "anos": list(ANOS), "ano_ideb": ANO_IDEB,
        "colunas": ["matriculas", "reprovacoes", "abandonos", "anos", "ideb"],
        "escolas": {str(c): saida[c] for c in sorted(saida)},
    }
    bruto = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode()
    SAIDA.write_bytes(gzip.compress(bruto, 9, mtime=0))  # mtime fixo: o mesmo dado dá o mesmo arquivo
    print(f"{SAIDA.relative_to(RAIZ)}: {len(saida)} escolas, {len(bruto) / 1e6:.1f} MB, "
          f"{SAIDA.stat().st_size / 1e6:.1f} MB comprimido")


if __name__ == "__main__":
    main()
