"""Planilhas de teste do importador do modo Secretaria (web/test/planilhas/), com crianças FICTÍCIAS.

Cada arquivo imita um jeito real de a Secretaria entregar a lista:
  ieducar.csv           exportação do i-Educar (vírgula, aspas, UTF-8 sem BOM, rótulos em português)
  ieducar.xlsx          a mesma, aberta e salva pelo LibreOffice como XLSX
  excel_br.csv          planilha feita à mão e salva pelo Excel brasileiro (ponto e vírgula, Windows-1252,
                        vírgula decimal na coordenada, endereço numa coluna só)
  excel_br.ods          a mesma, salva pelo LibreOffice (ODS)
  coordenadas.xlsx      com latitude e longitude, gravada pelo openpyxl (o "Excel" do Python)
  feita_a_mao.xlsx      XLSX escrito byte a byte: texto inline, células puladas, entidades XML, aba extra
Os nomes e CPFs são inventados e existem para o teste provar que o importador os DESCARTA.
Uso: python scripts/gerar_planilhas_teste.py   (precisa do LibreOffice e do openpyxl)
"""
import csv
import io
import subprocess
import zipfile
from pathlib import Path

import openpyxl

SAIDA = Path(__file__).resolve().parents[1] / "web" / "test" / "planilhas"

IEDUCAR = ["Código do aluno", "Nome", "CPF", "Data de nascimento", "Escola", "Código INEP da escola", "Logradouro",
           "Número", "Complemento", "Bairro", "CEP", "Latitude", "Longitude", "Cidade", "Sigla do Estado", "Estado",
           "País", "Localização Diferenciada de Residência", "Transporte escolar público"]
LINHAS = [
    ["1001", "ALUNO FICTÍCIO UM", "000.000.001-91", "2016-03-01", "EMEF CÓRREGO DO PALMITAL", "32036731",
     "CÓRREGO DO PALMITAL", "S/N", "", "ZONA RURAL", "29380-000", "", "", "Muniz Freire", "ES", "Espírito Santo",
     "Brasil", "Não está em área de localização diferenciada", "Municipal"],
    ["1002", "ALUNO FICTÍCIO DOIS", "000.000.002-72", "2015-07-12", "EMEF CÓRREGO DO PALMITAL", "32036731",
     "Estrada Vicinal", "km 4", "perto da igreja, \"casa azul\"", "Povoado São José", "29380-000", "", "",
     "Muniz Freire", "ES", "Espírito Santo", "Brasil", "", "Municipal"],
    ["1003", "ALUNA FICTÍCIA TRÊS", "000.000.003-53", "2014-11-30", "EMEF SEDE", "32036740",
     "Rua Sete de Setembro", "120", "", "Centro", "29380-000", "-20.4641", "-41.4122", "Muniz Freire", "ES",
     "Espírito Santo", "Brasil", "", ""],
    ["1004", "ALUNO FICTÍCIO QUATRO", "000.000.004-34", "2017-01-05", "EMEF CÓRREGO DO PALMITAL", "32036731",
     "Sítio Boa Esperança", "", "linha 1\nlinha 2", "Córrego Alegre", "", "", "", "Muniz Freire", "ES",
     "Espírito Santo", "Brasil", "", "Municipal"],
]

EXCEL_BR = [["Nº", "Nome da criança", "Endereço", "Escola", "Latitude", "Longitude"],
            ["1", "Fictício Um", "Córrego do Palmital, s/n, zona rural", "Córrego do Palmital", "-20,3512", "-41,5123"],
            ["2", "Fictícia Dois", "Povoado São José; km 4", "Córrego do Palmital", "", ""],
            ["3", "Fictício Três", "Sítio Boa Esperança - Córrego Alegre", "Córrego do Palmital", "", ""],
            ["", "", "", "", "", ""]]


def libreoffice(origem: Path, formato: str, filtro: str) -> None:
    subprocess.run(["soffice", "--headless", f"--infilter={filtro}", "--convert-to", formato, "--outdir",
                    str(SAIDA), str(origem)], check=True, capture_output=True)


def feita_a_mao() -> bytes:
    tipos = ('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/'
             'content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')
    livro = ('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
             'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
             '<sheet name="Leia-me" sheetId="2" r:id="rId9"/><sheet name="Alunos &amp; casas" sheetId="1" r:id="rId1"/>'
             '</sheets></workbook>')
    rels = ('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/>'
            '<Relationship Id="rId9" Type="x" Target="/xl/worksheets/leiame.xml"/></Relationships>')
    leiame = ('<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Lista de '
              'alunos</t></is></c></row></sheetData></worksheet>')
    aba = ('<?xml version="1.0"?><worksheet><sheetData>'
           '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><r><t>Loc</t></r><r><t xml:space="preserve">'
           'alidade</t></r></is></c><c r="D1" t="s"><v>1</v></c></row>'
           '<row r="3"><c r="A3" t="inlineStr"><is><t>Fazenda &quot;Velha&quot; &amp; Cia &#233;</t></is></c>'
           '<c r="D3"><v>-20.35</v></c><c r="B3" t="b"><v>1</v></c></row>'
           '<row r="4" spans="1:4"/>'
           '<row r="5"><c r="C5" t="str"><v>Povoado &lt;Norte&gt;</v></c></row>'
           '</sheetData></worksheet>')
    compartilhados = ('<?xml version="1.0"?><sst><si><t>Endereço</t></si><si><r><t>Lati</t></r><r><t>tude</t></r>'
                      '<rPh><t>ラ</t></rPh></si></sst>')
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", tipos)
        z.writestr("xl/workbook.xml", livro)
        z.writestr("xl/_rels/workbook.xml.rels", rels)
        z.writestr("xl/sharedStrings.xml", compartilhados)
        z.writestr("xl/worksheets/sheet1.xml", aba)
        z.writestr("xl/worksheets/leiame.xml", leiame, compress_type=zipfile.ZIP_STORED)
    return b.getvalue()


def main() -> None:
    SAIDA.mkdir(parents=True, exist_ok=True)
    with open(SAIDA / "ieducar.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, quoting=csv.QUOTE_ALL, lineterminator="\n")
        w.writerow(IEDUCAR)
        w.writerows(LINHAS)
    with open(SAIDA / "excel_br.csv", "w", encoding="cp1252", newline="") as f:
        csv.writer(f, delimiter=";", lineterminator="\r\n").writerows(EXCEL_BR)
    # 44 = vírgula, 34 = aspas, 76 = UTF-8; 59 = ponto e vírgula, 1252 = Windows-1252
    libreoffice(SAIDA / "ieducar.csv", "xlsx", "CSV:44,34,76,1,,1046")
    libreoffice(SAIDA / "excel_br.csv", "ods", "CSV:59,34,1252,1,,1046")
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Crianças"
    ws.append(["Matrícula", "Nome", "Latitude", "Longitude", "Escola"])
    ws.append([2001, "Fictício A", -20.35123, -41.51234, "Córrego do Palmital"])
    ws.append([2002, "Fictício B", -20.36, -41.52, "Córrego do Palmital"])
    ws.append([2003, "Fictício C", None, None, "Córrego do Palmital"])
    wb.save(SAIDA / "coordenadas.xlsx")
    (SAIDA / "feita_a_mao.xlsx").write_bytes(feita_a_mao())
    for p in sorted(SAIDA.iterdir()):
        print(p.name, p.stat().st_size)


if __name__ == "__main__":
    main()
