"""O coração do Escola em Pauta: uma função que diagnostica UMA escola.

`diagnosticar(codigo_inep)` não sabe se está rodando num laço (v1: gerador de
site estático para os territórios de demonstração) ou num servidor (v2:
qualquer escola do Brasil, calculada na hora). Essa separação entre a lógica
("o quê") e a entrega ("onde") é o que permite à v2 ser um acréscimo e não uma
reescrita.

Unidade de saída: a CRIANÇA (quantas são afetadas, quantos km e minutos a
mais), nunca o custo por aluno. Distâncias são PISO ("pelo menos"), porque o
cálculo vai de escola a escola e não conhece a casa de cada criança nem a
estrada na chuva (README, seção 8).
"""

from __future__ import annotations

from .modelos import ORIGEM_LONGE, Diagnostico, Escola, Receptora

__all__ = ["Diagnostico", "Escola", "Receptora", "diagnosticar"]

# Referências externas conhecidas, com fonte (servem de régua na ficha e na validação).
# Conferido no texto da decisão em 04/11/2026: "apontou-se que os alunos percorreriam ATÉ 52 km
# por dia em estradas precárias" (estimativa de máximo da área técnica, não medição), com a
# EEEFM Arquimimo Mattos como receptora indicada. A cautelar foi DEFERIDA (o fundamental não foi
# suprimido; a escola seguiu aberta por liminar).
REFERENCIAS_EXTERNAS = {
    32049501: {"km_dia": 52.0, "quem": "Tribunal de Contas do ES", "fonte": "Decisão 02423/2025-2",
               "tipo": "estimativa de máximo", "receptora": 32050364,
               "texto": ("Em 2025, a prefeitura anunciou o fim do ensino fundamental nesta escola. A área técnica do "
                         "Tribunal de Contas do ES estimou que os alunos percorreriam até 52 km por dia, em estradas "
                         "precárias, até a escola indicada para recebê-los, e a medida foi barrada pela Justiça e "
                         "pelo Tribunal (Decisão 02423/2025-2).")},
}


def diagnosticar(codigo_inep: int, k: int = 6, grafo_area=None) -> Diagnostico:
    """Monta o diagnóstico completo de uma escola.

    `grafo_area` (opcional): um grafo já construído que cobre a área da escola e das candidatas. Sem ele
    (o normal: site e ficha avulsa), a malha é procurada no cache pela área. O pré-cálculo
    nacional (scripts/precalcular_rotas.py) passa o grafo da célula de grade: cada célula é
    construída uma vez, em vez de o cache alternar entre malhas sobrepostas.

    Passos (cada um num módulo próprio):
      1. censo.escola_e_serie(codigo)        -> matrículas, etapas, transporte, série
      2. geo.coordenada(codigo)              -> coordenada (Ipea); sem ela, sem rota (aviso)
      3. receptoras.candidatas(escola, k)    -> mesmas etapas, pré-filtro em linha reta, rota real
         (rota.piso: Dijkstra no grafo OSM com velocidade de ônibus por superfície)
      4. tendencia.ajustar(serie)            -> descrição da série + backtest contra linha de base
      5. checklist.avaliar(diagnostico)      -> LDB 28, Decreto 7.352, CNE/CEB 2/2008, PL 3.091, CME Santa Cruz

    Levanta KeyError se a escola não for pública ou não estiver no Censo mais recente.
    """
    from . import censo, checklist, receptoras, tendencia

    info, serie = censo.escola_e_serie(codigo_inep)
    escola = receptoras.escola(codigo_inep)
    avisos: list[str] = []
    if info["situacao"] != "ativa":
        avisos.append(f"No Censo {info['ano_referencia']} a escola consta como {info['situacao']}.")

    etapas = list(info["matriculas_por_etapa"])
    lista, g = ([], None)
    if escola.lat is None:
        avisos.append("Escola sem coordenada pública (nem no Catálogo de Escolas do INEP, nem na base do Ipea): distâncias não calculadas.")
    elif not etapas:
        avisos.append("Escola sem matrícula no ano de referência: não há receptoras a calcular.")
    else:
        lista, g = receptoras.candidatas(escola, etapas, k=k, g=grafo_area)
        origem_longe = next((r.aviso for r in lista if r.aviso and r.aviso.startswith(ORIGEM_LONGE)), None)
        if origem_longe:  # a mesma causa para todas as linhas: dita uma vez aqui, não em cada receptora
            avisos.append(origem_longe.replace(ORIGEM_LONGE, "Esta escola fica a", 1)
                          + " no OpenStreetMap (pode haver estrada local mais perto, sem ligação com essa rede), por isso não há "
                          "rota calculada; a distância em linha reta aparece como limite inferior.")
        elif not any(r.km_ida_volta_piso is not None for r in lista):
            avisos.append("Nenhuma rota encontrada na malha do OpenStreetMap; a linha reta aparece como limite inferior.")

    d = Diagnostico(
        escola=escola,
        situacao=info["situacao"],
        ano_referencia=info["ano_referencia"],
        matriculas_por_etapa=info["matriculas_por_etapa"],
        matricula_total=info["matricula_total"],
        moram_zona_rural=info["moram_zona_rural"],
        usam_transporte_publico=info["usam_transporte_publico"],
        serie_matricula=serie,
        tendencia=tendencia.ajustar(serie),
        receptoras=lista,
        avisos=avisos,
        malha={"data_osm": g.data_osm, "km_por_piso": g.km_por_piso} if g else {},
        perfil={k: info[k] for k in ("dependencia", "por_ano_escolar", "educacao_especial", "professores",
                                     "salas_utilizadas", "infraestrutura", "sem_energia")},
        referencia_externa=REFERENCIAS_EXTERNAS.get(codigo_inep),
    )
    d.checklist = checklist.avaliar(d)
    return d
