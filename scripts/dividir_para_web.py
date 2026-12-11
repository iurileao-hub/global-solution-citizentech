"""Divide os dados do assistente em arquivos pequenos para o navegador (camada 1): site/dados/ por padrão.

Por que dividir: o índice nacional (data/escolas_campo.json.gz) passa de 5 MB comprimido com as rotas. Num
celular com internet rural, baixar tudo para abrir UMA escola levaria minutos. Medido em 05/11 (rotas de 15
UFs): um arquivo por UF ainda daria ~800 KB no MA e na BA. Por isso as escolas vão em PEDAÇOS POR CÓDIGO:

  escolas/NNN.json   pedaço = código INEP % PEDACOS. Abrir uma escola, inclusive por link compartilhado
                     (?escola=32049501), baixa um arquivo de ~200 escolas, sem precisar de mais nada: o
                     navegador calcula o pedaço a partir do código.
  nomes.json         código, nome, município e UF de TODAS as escolas: é o que a busca por nome e a regra
                     "a pergunta nomeia uma escola" do assistente precisam. Município e UF vão numa tabela à
                     parte (cada escola guarda só o número da linha): ~20% menor que repetir os textos.
  base_orientacoes.json, fechamentos.json, retrato_rotas.json   cópias sem mudança (pequenos).
  manifesto.json     esquema, fonte, legendas dos campos, PEDACOS e o hash e o tamanho de cada arquivo.
  versao.json        o resumo que o navegador lê ao abrir: fonte, data, PEDACOS e a VERSÃO (hash de todos os
                     hashes), que vai em cada pedido (?v=...) para o cache velho nunca servir dado misturado.

Com --rotas-v2 (segunda passada, scripts/precalcular_rotas_v2.py), mais dois conjuntos para a camada 2:

  simulacao/NNN.json   os municípios em PEDACOS_SIMULACAO pedaços por número de linha da tabela "lugares" de
                       nomes.json (pedaço = linha % PEDACOS_SIMULACAO; dentro, {"municipios": {linha: ...}}): as
                       escolas do campo de cada município com matrícula por etapa e até 10 receptoras SEM traçado.
                       Era um arquivo por município (4.479); em 06/11 o deploy do Pages passou a estourar o limite
                       de 10 minutos (que é fixo, inclusive pelo workflow) e os municípios foram agrupados. É tudo de que o
                       simulador "e se estas escolas fecharem?" precisa, no navegador, sem servidor: a cascata
                       percorre a lista de cada escola pulando as que também fecham. Receptora de outro
                       município não fecha na simulação (o simulador é por município).
  data/simulacao.json.gz  os mesmos municípios num arquivo só, VERSIONADO: é o que o simulador do terminal
                       (src/assistente/simulacao.py, `python src/sistema.py --simular`) e o contrato
                       data/regressao_simulacao.json leem. Sai do MESMO dicionário que simulacao/: não divergem.
  tracados/NNNN.json   traçado da ida de cada rota (polyline do Google, precisão 5) e trechos de chão, em
                       PEDACOS_TRACADO pedaços por código INEP. Só baixa quando a pessoa abre o mapa da escola.

Se data/rendimento.json.gz existe (scripts/preparar_rendimento.py), mais um conjunto, para a ficha e o modo Secretaria:

  rendimento/NNN.json  reprovação, abandono e IDEB de TODAS as escolas públicas com taxa ou IDEB (as receptoras
                       também, e qualquer destino que a Secretaria escolha), pedaço = código INEP % PEDACOS_RENDIMENTO.
E se data/capacidade.json.gz existe (scripts/preparar_capacidade.py), mais um, com a mesma regra de pedaço:
  capacidade/NNN.json  alunos, turmas, salas de aula em uso e docentes de todas as escolas públicas (Censo 2025).

Os pedaços escolas/ trazem a rota do ÍNDICE, a mesma que o assistente de terminal lê e o contrato
data/regressao_web.json prende: as 4 receptoras mais próximas e, depois de `precalcular_rotas.py fundir --v2`,
a mais próxima que recebe todas as etapas em 5º quando nenhuma das 4 recebe.

Os registros de escola saem IGUAIS aos do índice (mesmas chaves, mesmos valores): a versão web lê o mesmo
formato que o assistente de terminal, e a suíte de testes Python confere que juntar os pedaços devolve o índice.
O ORCAMENTO abaixo é verificado a cada geração: arquivo comprimido acima do limite faz o script falhar.

Uso:  python scripts/dividir_para_web.py [--saida site/dados] [--rotas-v2 dados/processados/rotas_v2]
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import shutil
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
DADOS = RAIZ / "data"
INDICE = DADOS / "escolas_campo.json.gz"
SAIDA = RAIZ / "site" / "dados"
COPIAS = ("base_orientacoes.json", "fechamentos.json", "retrato_rotas.json")  # o retrato só existe após o fundir
PEDACOS = 256
PEDACOS_SIMULACAO = 512  # maior pedaço 41 KB comprimido (256 daria 60 KB, no limite do orçamento)
PEDACOS_TRACADO = 2048  # ~18 escolas com rota por pedaço; ~1,4 KB comprimido por escola (amostra de 05/11)
PEDACOS_RENDIMENTO = 256  # ~410 escolas por pedaço, ~5 KB comprimido: a ficha baixa o da escola e os das receptoras
RENDIMENTO = DADOS / "rendimento.json.gz"  # scripts/preparar_rendimento.py; sem ele, o site sai sem o percurso
CAPACIDADE = DADOS / "capacidade.json.gz"  # scripts/preparar_capacidade.py; sem ele, sem o tamanho das receptoras
SEM_UF = ""  # 1 escola do índice vem sem UF/município no Censo: entra na tabela como ("", "")

# Orçamento de transferência (bytes comprimidos com gzip, que é como o GitHub Pages serve JSON).
# Referência (HIPÓTESE, não medida no campo): ~1 Mbit/s efetivo no celular rural -> 125 KB por segundo.
# Conferido em 05/11: o GitHub Pages serve JSON com content-encoding gzip.
ORCAMENTO = {
    "pedaco": 60_000,          # abrir uma escola: < 0,5 s
    "nomes.json": 800_000,     # busca por nome: < 7 s, baixado em segundo plano depois da primeira tela
    "base_orientacoes.json": 30_000,
    "fechamentos.json": 90_000,
    "retrato_rotas.json": 30_000,
    "simulacao": 60_000,       # abrir o simulador de um município
    "tracado": 60_000,         # abrir o mapa de uma escola
    "rendimento": 20_000,      # abrir uma ficha baixa até 6 destes (a escola e as receptoras)
    "capacidade": 20_000,      # idem
}
# Colunas de cada receptora em simulacao/: as mesmas chaves da segunda passada, sem o traçado (p, pc).
# m e uf só quando a receptora é de outro município ou UF (null quando é do mesmo), como na segunda passada.
COLUNAS_RECEPTORA = ["c", "n", "rural", "km", "min", "chao", "etapas", "mat", "salas", "m", "uf"]


def compacto(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def pedaco_de(codigo: int) -> int:
    return codigo % PEDACOS


def nome_pedaco(i: int) -> str:
    return f"escolas/{i:03d}.json"


def nome_tracado(i: int) -> str:
    return f"tracados/{i:04d}.json"


def nome_simulacao(pedaco: int) -> str:
    return f"simulacao/{pedaco:03d}.json"


def dividir_por_codigo(doc: dict, pasta: str, meta: tuple[str, ...]) -> dict[str, bytes]:
    """<pasta>/NNN.json: as escolas de código % PEDACOS_RENDIMENTO == NNN, com os metadados em cada pedaço
    (a ficha lê um pedaço e já sabe o que escrever, sem outro arquivo). Serve ao rendimento e à capacidade."""
    pedacos: list[dict] = [{} for _ in range(PEDACOS_RENDIMENTO)]
    for c, v in doc["escolas"].items():
        pedacos[int(c) % PEDACOS_RENDIMENTO][c] = v
    m = {k: doc[k] for k in meta}
    return {f"{pasta}/{i:03d}.json": compacto({"pedaco": i, **m, "escolas": es}) for i, es in enumerate(pedacos)}


def dividir_rendimento(doc: dict) -> dict[str, bytes]:
    return dividir_por_codigo(doc, "rendimento", ("anos", "ano_ideb", "fonte"))


def dividir_capacidade(doc: dict) -> dict[str, bytes]:
    return dividir_por_codigo(doc, "capacidade", ("ano", "fonte"))


def lugares_de(doc: dict) -> list[tuple[str, str]]:
    """Tabela (UF, município) de nomes.json, na ordem: o número da linha identifica o município."""
    return sorted({(e["uf"] or SEM_UF, e["m"] or SEM_UF) for e in doc["escolas"]})


def dividir_v2(doc_v2: dict, lugares: list[tuple[str, str]]) -> dict[str, bytes]:
    """Índice com a rota da segunda passada (gerar_retrato_rotas.aplicar_v2) -> simulacao/ e tracados/.

    Escola sem rota entra na simulação com a lista vazia e o motivo (sem coordenada, origem longe...): o
    simulador conta essas crianças como "não calculado", em vez de sumir com elas."""
    linha = {lugar: i for i, lugar in enumerate(lugares)}
    por_lugar: dict[int, list] = {}
    tracados: list[dict] = [{} for _ in range(PEDACOS_TRACADO)]
    for e in sorted(doc_v2["escolas"], key=lambda e: e["c"]):
        lugar = linha[(e["uf"] or SEM_UF, e["m"] or SEM_UF)]
        rota = e.get("rota") or {}
        rs = rota.get("receptoras") or []
        item = {"c": e["c"], "n": e["n"], "t": e["t"], "e": e["e"],
                "r": [[r["c"], r["n"], r["rural"], r["km"], r["min"], r["chao"], r["etapas"], r.get("mat"),
                       r.get("salas"), r.get("m"), r.get("uf")] for r in rs]}
        if rota.get("todas"):
            item["todas"] = True
        if not rs:
            item["motivo"] = rota.get("motivo") or ("sem_coordenada" if not e.get("geo") else "nao_calculada")
        por_lugar.setdefault(lugar, []).append(item)
        if rs:
            tracados[e["c"] % PEDACOS_TRACADO][str(e["c"])] = [[r["c"], r["p"], r.get("pc") or []] for r in rs]  # sem chão, sem pc
    pedacos_sim: dict[int, dict] = {}
    for i, es in sorted(por_lugar.items()):
        pedacos_sim.setdefault(i % PEDACOS_SIMULACAO, {})[str(i)] = {"uf": lugares[i][0], "municipio": lugares[i][1],
                                                                      "escolas": es}
    arquivos = {nome_simulacao(k): compacto({"pedaco": k, "colunas_receptora": COLUNAS_RECEPTORA, "municipios": m})
                for k, m in sorted(pedacos_sim.items())}
    for i, t in enumerate(tracados):
        arquivos[nome_tracado(i)] = compacto({"pedaco": i, "escolas": t})
    return arquivos


ARQ_SIMULACAO = DADOS / "simulacao.json.gz"


def juntar_simulacao(arquivos: dict[str, bytes], doc: dict, lugares: list[tuple[str, str]]) -> bytes:
    """simulacao/NNN.json -> um gzip só (data/simulacao.json.gz), com mtime zero para o hash não mudar à toa.
    Municípios em ordem de linha: o arquivo não depende de como a web agrupa os pedaços."""
    municipios = {}
    for nome, conteudo in arquivos.items():
        if nome.startswith("simulacao/"):
            for linha, m in json.loads(conteudo)["municipios"].items():
                municipios[linha] = m["escolas"]
    municipios = dict(sorted(municipios.items(), key=lambda x: int(x[0])))
    junto = compacto({"esquema": 1, "fonte": doc.get("fonte"), "data_verificacao": doc.get("data_verificacao"),
                      "colunas_receptora": COLUNAS_RECEPTORA, "lugares": [list(x) for x in lugares],
                      "municipios": municipios})
    return gzip.compress(junto, compresslevel=9, mtime=0)


def dividir(doc: dict) -> dict[str, bytes]:
    """Índice -> {caminho relativo: conteúdo}. Sem tocar em disco (o teste usa direto)."""
    arquivos: dict[str, bytes] = {}
    pedacos: list[list[dict]] = [[] for _ in range(PEDACOS)]
    for e in sorted(doc["escolas"], key=lambda e: e["c"]):
        pedacos[pedaco_de(e["c"])].append(e)
    for i, es in enumerate(pedacos):
        arquivos[nome_pedaco(i)] = compacto({"pedaco": i, "escolas": es})
    lugares = lugares_de(doc)
    linha = {lugar: i for i, lugar in enumerate(lugares)}
    arquivos["nomes.json"] = compacto({
        "colunas": ["c", "n", "lugar"],
        "lugares": [list(x) for x in lugares],
        "escolas": [[e["c"], e["n"], linha[(e["uf"] or SEM_UF, e["m"] or SEM_UF)]]
                    for e in sorted(doc["escolas"], key=lambda e: e["c"])],
    })
    return arquivos


def juntar(arquivos: dict[str, bytes]) -> list[dict]:
    """O inverso de dividir() para as escolas: o que o navegador reconstruiria lendo todos os pedaços."""
    es = []
    for i in range(PEDACOS):
        es += json.loads(arquivos[nome_pedaco(i)])["escolas"]
    return sorted(es, key=lambda e: e["c"])


def manifesto(doc: dict, arquivos: dict[str, bytes]) -> dict:
    return {
        "esquema": 1,
        "fonte": doc["fonte"], "data_verificacao": doc["data_verificacao"], "criterio": doc["criterio"],
        "campos": doc["campos"], "campos_rota": doc.get("campos_rota"),
        "pedacos": PEDACOS, "regra_pedaco": "codigo_inep % pedacos, arquivo escolas/NNN.json com 3 dígitos",
        "escolas": len(doc["escolas"]),
        "arquivos": {k: {"sha256": hashlib.sha256(v).hexdigest()[:16], "bytes": len(v),
                         "gzip": len(gzip.compress(v, 9))} for k, v in sorted(arquivos.items())},
    }


def estouros(man: dict) -> list[str]:
    saida = []
    for k, info in man["arquivos"].items():
        limite = ORCAMENTO.get({"escolas": "pedaco", "simulacao": "simulacao", "tracados": "tracado",
                                "rendimento": "rendimento", "capacidade": "capacidade"}.get(
            k.split("/")[0], k))
        if limite is not None and info["gzip"] > limite:
            saida.append(f"{k}: {info['gzip'] / 1e3:.0f} KB comprimido > orçamento de {limite / 1e3:.0f} KB")
    return saida


def versao(man: dict) -> dict:
    """O pouco que o navegador lê ao abrir (versao.json, ~1 KB): o manifesto inteiro passa de 300 KB com os
    pedaços da camada 2. "versao" é o hash de todos os hashes: muda quando QUALQUER arquivo muda, e o navegador
    pede os arquivos com ?v=<versao>, o que fura o cache velho de uma vez só."""
    tudo = "".join(f"{k}:{v['sha256']}" for k, v in sorted(man["arquivos"].items()))
    saida = {k: man[k] for k in ("esquema", "fonte", "data_verificacao", "pedacos", "escolas")}
    saida["versao"] = hashlib.sha256(tudo.encode()).hexdigest()[:12]
    if "rendimento" in man:
        saida["pedacos_rendimento"] = man["rendimento"]["pedacos"]
    if "capacidade" in man:
        saida["pedacos_capacidade"] = man["capacidade"]["pedacos"]
    if "rotas_v2" in man:
        saida["pedacos_tracado"] = man["rotas_v2"]["pedacos_tracado"]
        saida["pedacos_simulacao"] = man["rotas_v2"]["pedacos_simulacao"]
    return saida


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--saida", type=Path, default=SAIDA)
    p.add_argument("--indice", type=Path, default=INDICE)
    p.add_argument("--rotas-v2", type=Path, help="pasta da segunda passada: gera simulacao/ e tracados/")
    a = p.parse_args(argv)
    doc = json.loads(gzip.decompress(a.indice.read_bytes()))
    arquivos = dividir(doc)
    v2 = None
    if a.rotas_v2:
        sys.path.insert(0, str(RAIZ / "scripts"))
        from gerar_retrato_rotas import aplicar_v2
        from precalcular_rotas import ler_todas
        v2 = json.loads((a.rotas_v2 / "meta.json").read_text())
        arquivos.update(dividir_v2(aplicar_v2(doc, ler_todas(a.rotas_v2)), lugares_de(doc)))
        ARQ_SIMULACAO.write_bytes(juntar_simulacao(arquivos, doc, lugares_de(doc)))
        print(f"  {ARQ_SIMULACAO.relative_to(RAIZ)}: {ARQ_SIMULACAO.stat().st_size / 1e6:.1f} MB")
    rend = None
    if RENDIMENTO.exists():
        rend = json.loads(gzip.decompress(RENDIMENTO.read_bytes()))
        arquivos.update(dividir_rendimento(rend))
    else:
        print(f"  aviso: {RENDIMENTO.relative_to(RAIZ)} não existe; o site sai sem o percurso (rode preparar_rendimento.py)")
    cap = None
    if CAPACIDADE.exists():
        cap = json.loads(gzip.decompress(CAPACIDADE.read_bytes()))
        arquivos.update(dividir_capacidade(cap))
    else:
        print(f"  aviso: {CAPACIDADE.relative_to(RAIZ)} não existe; o site sai sem o tamanho das receptoras "
              "(rode preparar_capacidade.py)")
    for nome in COPIAS:
        if (DADOS / nome).exists():
            arquivos[nome] = (DADOS / nome).read_bytes()
        else:
            print(f"  aviso: data/{nome} não existe ainda; fica fora desta geração")
    man = manifesto(doc, arquivos)
    if rend:
        man["rendimento"] = {"pedacos": PEDACOS_RENDIMENTO, "fonte": rend["fonte"], "anos": rend["anos"],
                             "ano_ideb": rend["ano_ideb"], "escolas": len(rend["escolas"]),
                             "regra": "codigo_inep % pedacos, arquivo rendimento/NNN.json com 3 dígitos"}
    if cap:
        man["capacidade"] = {"pedacos": PEDACOS_RENDIMENTO, "fonte": cap["fonte"], "ano": cap["ano"],
                             "colunas": cap["colunas"], "escolas": len(cap["escolas"]),
                             "regra": "codigo_inep % pedacos, arquivo capacidade/NNN.json com 3 dígitos"}
    if v2:
        man["rotas_v2"] = {"k": v2["k"], "tolerancia_m": v2["tolerancia_m"], "precisao": v2["precisao"],
                           "campos": v2["campos"], "colunas_receptora": COLUNAS_RECEPTORA,
                           "pedacos_tracado": PEDACOS_TRACADO, "pedacos_simulacao": PEDACOS_SIMULACAO,
                           "regra_tracado": "codigo_inep % pedacos_tracado, arquivo tracados/NNNN.json com 4 dígitos",
                           "regra_simulacao": "linha de lugares em nomes.json % pedacos_simulacao, arquivo "
                                              "simulacao/NNN.json com 3 dígitos; dentro, municipios[linha]"}
    if a.saida.exists():
        shutil.rmtree(a.saida)  # pasta gerada: sobra de pedaço velho não pode ficar
    for k, v in {**arquivos, "manifesto.json": compacto(man), "versao.json": compacto(versao(man))}.items():
        (a.saida / k).parent.mkdir(parents=True, exist_ok=True)
        (a.saida / k).write_bytes(v)
    gz = [v["gzip"] for k, v in man["arquivos"].items() if k.startswith("escolas/")]
    print(f"{a.saida}: {len(man['arquivos'])} arquivos | pedaço de escolas: maior {max(gz) / 1e3:.0f} KB, "
          f"média {sum(gz) / len(gz) / 1e3:.0f} KB comprimido | nomes {man['arquivos']['nomes.json']['gzip'] / 1e3:.0f} KB")
    for pasta in (("simulacao/", "tracados/") if v2 else ()) + (("rendimento/",) if rend else ()) + (("capacidade/",) if cap else ()):
        gz = [v["gzip"] for k, v in man["arquivos"].items() if k.startswith(pasta)]
        print(f"  {pasta} {len(gz)} arquivos, maior {max(gz) / 1e3:.0f} KB, média {sum(gz) / len(gz) / 1e3:.1f} KB, "
              f"total {sum(gz) / 1e6:.1f} MB comprimido")
    problemas = estouros(man)
    for x in problemas:
        print("  ORÇAMENTO:", x)
    return 1 if problemas else 0


if __name__ == "__main__":
    sys.exit(main())
