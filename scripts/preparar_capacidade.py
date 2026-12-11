"""Capacidade das escolas (PL 3.091/2024, art. 4º, I): alunos, turmas, salas em uso e docentes de cada escola pública.

Gera data/capacidade.json.gz, VERSIONADO: o assistente de terminal lê o arquivo inteiro, e
scripts/dividir_para_web.py o divide em pedaços para o site (ficha e modo Secretaria).

Fonte (pública, fora do git): dados/brutos/microdados_censo_escolar_2025.zip, tabelas por escola de Matrícula,
Turma, Docente e Escola (Censo Escolar 2025, INEP).

Por que a escola inteira e não cada etapa: as turmas multisseriadas juntam etapas, e o Censo conta o aluno pela
etapa dele e a turma pela etapa da turma. Medido em 11/12/2026: em 6.283 receptoras principais há alunos de anos
iniciais e nenhuma turma de anos iniciais. Somando a matrícula e as turmas regulares (creche, pré-escola,
fundamental e médio) a conta fecha: nenhuma das 173.664 escolas com matrícula regular fica sem turma.

O que NÃO é público e fica dito na ficha: vaga, turno de cada turma (só se sabe quantas são de tempo integral)
e o tamanho máximo de turma de cada rede.

Formato de cada escola: [matrículas regulares, turmas regulares, salas em uso, docentes, específico]
  docentes = QT_DOC_BAS (pessoas em regência de classe na data do Censo, todas as etapas e modalidades);
  específico = o que a escola DECLARA ter para a educação própria (art. 4º, I: "recursos [...] pedagógicos
    específicos"), em letras: "c" material pedagógico para a educação do campo (IN_MATERIAL_PED_CAMPO), "i" material
    indígena (IN_MATERIAL_PED_INDIGENA), "q" material quilombola (IN_MATERIAL_PED_QUILOMBOLA), "e" escola indígena
    (IN_EDUCACAO_INDIGENA), seguida da língua do ensino (TP_INDIGENA_LINGUA: 1 só indígena, 2 só português, 3 as duas).
    Medido em 11/12/2026: só 16% das escolas rurais públicas em atividade declaram material para a educação do campo.
Entram as escolas públicas (federal, estadual, municipal) com matrícula regular.

Uso: python scripts/preparar_capacidade.py
"""

from __future__ import annotations

import gzip
import json
import zipfile
from pathlib import Path

import pandas as pd

RAIZ = Path(__file__).resolve().parents[1]
ANO = 2025
ZIP = RAIZ / "dados" / "brutos" / f"microdados_censo_escolar_{ANO}.zip"
PASTA = f"microdados_censo_escolar_{ANO}_v2/dados/"
SAIDA = RAIZ / "data" / "capacidade.json.gz"
ESQUEMA = 1
PRIVADA = 4  # TP_DEPENDENCIA: 1 federal, 2 estadual, 3 municipal, 4 privada


def _tabela(z: zipfile.ZipFile, nome: str, colunas: list[str]) -> pd.DataFrame:
    with z.open(f"{PASTA}Tabela_{nome}_{ANO}_V2.csv") as f:
        d = pd.read_csv(f, sep=";", encoding="latin-1", usecols=["CO_ENTIDADE", *colunas])
    return d.set_index("CO_ENTIDADE")


def _especifico(x) -> str:
    s = "".join(k for k, col in (("c", "IN_MATERIAL_PED_CAMPO"), ("i", "IN_MATERIAL_PED_INDIGENA"),
                                 ("q", "IN_MATERIAL_PED_QUILOMBOLA")) if x[col] == 1)
    if x.IN_EDUCACAO_INDIGENA == 1:
        s += "e" + (str(int(x.TP_INDIGENA_LINGUA)) if x.TP_INDIGENA_LINGUA in (1, 2, 3) else "")
    return s


def main() -> None:
    with zipfile.ZipFile(ZIP) as z:
        esc = _tabela(z, "Escola", ["TP_DEPENDENCIA", "QT_SALAS_UTILIZADAS", "IN_MATERIAL_PED_CAMPO",
                                    "IN_MATERIAL_PED_INDIGENA", "IN_MATERIAL_PED_QUILOMBOLA", "IN_EDUCACAO_INDIGENA",
                                    "TP_INDIGENA_LINGUA"])
        mat = _tabela(z, "Matricula", ["QT_MAT_INF", "QT_MAT_FUND", "QT_MAT_MED"]).fillna(0).sum(axis=1)
        tur = _tabela(z, "Turma", ["QT_TUR_INF", "QT_TUR_FUND", "QT_TUR_MED"]).fillna(0).sum(axis=1)
        doc = _tabela(z, "Docente", ["QT_DOC_BAS"])["QT_DOC_BAS"]
    d = esc.join(mat.rename("m")).join(tur.rename("t")).join(doc.rename("d"))
    d = d[(d.TP_DEPENDENCIA != PRIVADA) & (d.m > 0) & (d.t > 0)].fillna(0)
    escolas = {str(c): [int(x.m), int(x.t), int(x.QT_SALAS_UTILIZADAS), int(x.d), _especifico(x)]
               for c, x in d.sort_index().iterrows()}
    doc_saida = {
        "esquema": ESQUEMA, "ano": ANO,
        "fonte": f"Censo Escolar {ANO}, INEP: matrícula e turmas regulares (creche, pré-escola, fundamental e médio), "
                 "salas de aula em uso, docentes e material pedagógico específico declarado, por escola",
        "colunas": ["matriculas", "turmas", "salas", "docentes", "especifico"],
        "escolas": escolas,
    }
    bruto = json.dumps(doc_saida, ensure_ascii=False, separators=(",", ":")).encode()
    SAIDA.write_bytes(gzip.compress(bruto, 9, mtime=0))
    print(f"{SAIDA.relative_to(RAIZ)}: {len(escolas)} escolas, {len(bruto) / 1e6:.1f} MB, "
          f"{SAIDA.stat().st_size / 1e6:.1f} MB comprimido")


if __name__ == "__main__":
    main()
