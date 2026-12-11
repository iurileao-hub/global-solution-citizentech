/**
 * Da planilha às crianças: reconhecer para que serve cada coluna, ficar só com o necessário e descartar o resto.
 *
 * O necessário: as partes do endereço (logradouro, número, complemento, bairro, localidade...), cidade e UF, a
 * coordenada se houver, a escola da criança (nome ou código INEP) e, se a Secretaria quiser, UMA coluna para
 * reconhecer a criança na tela (matrícula, de preferência; o nome só se ela escolher). Nome, CPF, NIS, data de
 * nascimento, filiação, telefone, deficiência: nunca entram (minimização da LGPD, art. 6º, III). A tela lista as
 * colunas ignoradas para ela ver o que ficou de fora.
 *
 * Perfis reconhecidos: a exportação do i-Educar (rótulos do exportador de alunos, CSV com vírgula), a planilha
 * do Excel brasileiro e qualquer outra; em todas, a Secretaria pode corrigir o papel de cada coluna.
 */

export type Papel = "endereco" | "cidade" | "uf" | "lat" | "lon" | "coord" | "escola" | "inep" | "id";

export interface Mapa {
  /** Linha do cabeçalho (índice na aba, do zero). */
  cabecalho: number;
  /** Colunas do endereço, na ordem da planilha. */
  endereco: number[];
  cidade: number | null;
  uf: number | null;
  lat: number | null;
  lon: number | null;
  /** Uma coluna só com "lat, lon". */
  coord: number | null;
  escola: number | null;
  inep: number | null;
  /** A coluna que identifica a criança na tela (matrícula, código; nome só se a Secretaria escolher). */
  id: number | null;
}

export interface Reconhecimento {
  mapa: Mapa;
  perfil: "i-Educar" | "planilha";
  /** Colunas que parecem o nome da criança: a tela oferece, mas não escolhe sozinha. */
  nomes: number[];
}

export interface Crianca {
  /** Número da linha na planilha, como o Excel mostra (o cabeçalho na linha 1, se começar no topo). */
  linha: number;
  id: string | null;
  /** As partes do endereço, juntas por ", " (vazias de fora). */
  endereco: string;
  cidade: string | null;
  uf: string | null;
  coord: [number, number] | null;
  /** Por que a coordenada da planilha não foi usada, ou o que foi corrigido nela. */
  notaCoord: string | null;
  escola: string | null;
  inep: number | null;
}

/** Cabeçalho comparável: sem acento, minúsculo, só letras, números e um espaço entre palavras. */
export function normalizar(t: string): string {
  return t.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const PARTES_ENDERECO = /^(logradouro|endereco|endereco residencial|endereco completo|rua|complemento|bairro|localidade|comunidade|povoado|distrito|sitio|fazenda|ponto de referencia|referencia|nome do logradouro|tipo de logradouro|tipo do logradouro)$/;
const NUMERO = /^(numero|n|no|num|nro|n do endereco)$/;
// a ordem importa: a primeira regra que casa dá o papel, e cada papel (menos o endereço) fica com UMA coluna
const REGRAS: [Exclude<Papel, "endereco">, RegExp][] = [
  ["inep", /\binep\b/],
  ["id", /^(matricula|n da matricula|numero da matricula|codigo da matricula|codigo do aluno|cod aluno|codigo aluno|id aluno|id do aluno|ra|registro do aluno|codigo)$/],
  ["escola", /^(escola|nome da escola|escola do aluno|unidade escolar|unidade de ensino|ue|instituicao|escola atual)$/],
  // a coluna conjunta antes: "Latitude Longitude" casaria com a regra da latitude sozinha
  ["coord", /^(coordenadas?|coordenadas geograficas|geolocalizacao|localizacao gps|gps|lat long|latitude longitude|lat lon|lat lng|ponto gps)$/],
  ["lat", /^(lat|latitude)( .*)?$/],
  ["lon", /^(lon|lng|long|longitude)( .*)?$/],
  ["cidade", /^(cidade|municipio|municipio de residencia|cidade de residencia)$/],
  ["uf", /^(uf|sigla do estado|sigla uf|estado)$/],
];
const NOME = /^(nome|nome do aluno|nome da crianca|nome do estudante|aluno|crianca|estudante|nome completo|nome social)$/;
/** Rótulos que só o exportador de alunos do i-Educar usa juntos. */
const IEDUCAR = ["localizacao diferenciada de residencia", "sigla do estado", "transporte escolar publico", "codigo do aluno"];

function mapear(cab: string[], linha: number): { mapa: Mapa; nomes: number[]; pontos: number } {
  const mapa: Mapa = { cabecalho: linha, endereco: [], cidade: null, uf: null, lat: null, lon: null, coord: null,
    escola: null, inep: null, id: null };
  const nomes: number[] = [];
  let pontos = 0;
  cab.forEach((bruto, i) => {
    const c = normalizar(bruto);
    if (!c) return;
    if (PARTES_ENDERECO.test(c)) {
      mapa.endereco.push(i);
      pontos += 1;
      return;
    }
    // "Nº" só é número do endereço logo depois de uma coluna de endereço; na primeira coluna é a ordem da lista
    if (NUMERO.test(c)) {
      if (mapa.endereco.includes(i - 1)) {
        mapa.endereco.push(i);
        pontos += 1;
      }
      return;
    }
    for (const [papel, re] of REGRAS) {
      if (re.test(c) && mapa[papel] === null) {
        mapa[papel] = i;
        pontos += 1;
        return;
      }
    }
    if (NOME.test(c)) nomes.push(i);
  });
  return { mapa, nomes, pontos };
}

/** Acha o cabeçalho (uma das 10 primeiras linhas: há planilha com título em cima) e o papel de cada coluna. */
export function reconhecer(linhas: string[][]): Reconhecimento {
  let melhor = mapear(linhas[0] ?? [], 0);
  for (let i = 1; i < Math.min(10, linhas.length); i++) {
    const m = mapear(linhas[i], i);
    if (m.pontos > melhor.pontos) melhor = m;
  }
  const cab = (linhas[melhor.mapa.cabecalho] ?? []).map(normalizar);
  const perfil = IEDUCAR.filter((r) => cab.includes(r)).length >= 2 ? "i-Educar" : "planilha";
  return { mapa: melhor.mapa, perfil, nomes: melhor.nomes };
}

/** Colunas que a leitura não usa (para a tela dizer o que foi ignorado). */
export function ignoradas(cab: string[], mapa: Mapa): string[] {
  const usadas = new Set<number>([...mapa.endereco, mapa.cidade, mapa.uf, mapa.lat, mapa.lon, mapa.coord, mapa.escola,
    mapa.inep, mapa.id].filter((x): x is number => x !== null));
  return cab.map((c, i) => (usadas.has(i) || !c.trim() ? null : c.trim())).filter((c): c is string => c !== null);
}

// ---------- coordenadas ----------

/** Brasil com folga (inclui Fernando de Noronha, Trindade fica de fora: lá não há escola municipal). */
export const BRASIL = { sul: -34.0, norte: 5.5, oeste: -74.5, leste: -28.5 };
const dentro = (lat: number, lon: number) =>
  lat >= BRASIL.sul && lat <= BRASIL.norte && lon >= BRASIL.oeste && lon <= BRASIL.leste;

/** Número com ponto OU vírgula decimal ("-20,35" e "-20.35"); com os dois, ou com lixo, não é número. */
export function numero(t: string): number | null {
  let s = t.trim().replace(/\s+/g, "").replace(/^\+/, "");
  if (!s) return null;
  if (s.includes(",") && s.includes(".")) return null;
  s = s.replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

/** Valida e corrige o que dá para corrigir com segurança (latitude e longitude trocadas). */
export function coordenada(latTxt: string, lonTxt: string): { coord: [number, number] | null; nota: string | null } {
  if (!latTxt.trim() && !lonTxt.trim()) return { coord: null, nota: null };
  const lat = numero(latTxt);
  const lon = numero(lonTxt);
  if (lat === null || lon === null) return { coord: null, nota: "coordenada incompleta ou com texto no meio" };
  if (lat === 0 && lon === 0) return { coord: null, nota: null };
  if (dentro(lat, lon)) return { coord: [lat, lon], nota: null };
  if (dentro(lon, lat)) return { coord: [lon, lat], nota: "latitude e longitude estavam trocadas na planilha" };
  // "-20.4641" lido pelo Excel em português vira -204641 (o ponto passa por separador de milhar)
  if (Number.isInteger(lat) && Number.isInteger(lon) && (Math.abs(lat) > 90 || Math.abs(lon) > 180)) {
    return { coord: null, nota: "a coordenada perdeu a vírgula decimal (acontece quando o Excel abre um CSV): localize pelo endereço ou no mapa" };
  }
  if (lat > 0 && lon > 0) return { coord: null, nota: "coordenada sem o sinal de menos (o Brasil fica a oeste e quase todo ao sul)" };
  return { coord: null, nota: "coordenada fora do Brasil" };
}

/** Uma coluna com os dois números: "-20.35, -41.51", "-20,35; -41,51", "(-20.35,-41.51)". */
export function coordenadaJunta(t: string): { coord: [number, number] | null; nota: string | null } {
  if (!t.trim()) return { coord: null, nota: null };
  const nums = [...t.matchAll(/-?\d+(?:[.,]\d+)?/g)].map((m) => m[0]);
  if (nums.length !== 2) return { coord: null, nota: "não achei dois números (latitude e longitude) na coordenada" };
  return coordenada(nums[0], nums[1]);
}

// ---------- extrair ----------

const SECAO = /^(sub)?total\b|^(turma|turno|s[ée]rie|classe|sala|ano|etapa|escola)\b.{0,40}$|\b\d+\s+alunos?\b|^alunos?\b/i;

/** "Eldorado/SP", "Eldorado - SP", "Eldorado (SP)": a cidade e a UF separadas. */
function cidadeUf(t: string | null): [string | null, string | null] {
  if (!t) return [null, null];
  const m = new RegExp("^(.*?)\\s*(?:[/,-]|\\()\\s*(AC|AL|AM|AP|BA|CE|DF|ES|GO|MA|MG|MS|MT|PA|PB|PE|PI|PR|RJ|RN|RO|RR|RS|SC|SE|SP|TO)\\)?\\s*$", "i").exec(t);
  return m && m[1].trim() ? [m[1].trim(), m[2].toUpperCase()] : [t, null];
}

const valor = (l: string[], i: number | null): string | null => {
  if (i === null) return null;
  const v = (l[i] ?? "").replace(/\s+/g, " ").trim();
  return v || null;
};

/** As crianças da aba, só com o que o mapa manda ler. Toda linha com algum conteúdo depois do cabeçalho é uma
 * criança, mesmo sem endereço nem coordenada: ela aparece como "sem localização" e o impresso a conta entre as que
 * ficaram de fora, em vez de sumir na leitura (revisão de 10/12). `numeros` é o número de cada linha na planilha. */
export function extrair(linhas: string[][], mapa: Mapa, numeros?: readonly number[]): Crianca[] {
  const saida: Crianca[] = [];
  for (let i = mapa.cabecalho + 1; i < linhas.length; i++) {
    const l = linhas[i];
    const endereco = mapa.endereco.map((k) => valor(l, k)).filter((x): x is string => x !== null).join(", ");
    const c = mapa.coord !== null ? coordenadaJunta(l[mapa.coord] ?? "")
      : mapa.lat !== null && mapa.lon !== null ? coordenada(l[mapa.lat] ?? "", l[mapa.lon] ?? "")
      : { coord: null, nota: null };
    const id = valor(l, mapa.id);
    const cheias = l.filter((x) => (x ?? "").trim());
    if (!cheias.length) continue;
    // linha de turma, de total ou de seção, com uma célula só ("TURMA 3º ANO A", "Total: 12 alunos"): não é criança
    if (cheias.length === 1 && !c.coord && SECAO.test(cheias[0].trim())) continue;
    const inepTxt = valor(l, mapa.inep);
    saida.push({
      linha: numeros?.[i] ?? i + 1,
      id,
      endereco,
      cidade: cidadeUf(valor(l, mapa.cidade))[0],
      uf: valor(l, mapa.uf) ?? cidadeUf(valor(l, mapa.cidade))[1],
      coord: c.coord,
      notaCoord: c.nota,
      escola: valor(l, mapa.escola),
      inep: inepTxt && /^\d{8}$/.test(inepTxt) ? Number(inepTxt) : null,
    });
  }
  return saida;
}

// ---------- a escola de cada criança ----------

const GENERICAS = new Set(("escola municipal estadual emef emeief emei eef eeef eem emeb cmei cei de da do das dos e " +
  "ensino fundamental infantil medio educacao basica unidade escolar ue em ef ei prof professor professora").split(" "));

function palavras(t: string): Set<string> {
  return new Set(normalizar(t).split(" ").filter((w) => w && !GENERICAS.has(w)));
}

/** Quanto o nome da planilha parece o nome do INEP (0 a 1), sem as palavras de todo nome de escola. */
export function parecenca(a: string, b: string): number {
  const x = palavras(a);
  const y = palavras(b);
  if (!x.size || !y.size) return 0;
  let comum = 0;
  for (const w of x) if (y.has(w)) comum += 1;
  return comum / Math.min(x.size, y.size);
}

export interface EscolaNaPlanilha {
  /** O nome como está na planilha (ou o código INEP, em texto). */
  valor: string;
  n: number;
  /** Se parece ser a escola escolhida (a tela marca, a Secretaria confirma). */
  sugerida: boolean;
}

/** As escolas que aparecem na planilha, com a contagem, para a Secretaria dizer quais são a escola em discussão. */
export function escolasDaPlanilha(criancas: Crianca[], alvo: { c: number; n: string }): EscolaNaPlanilha[] {
  const conta = new Map<string, { n: number; sugerida: boolean }>();
  for (const k of criancas) {
    const v = k.inep !== null ? String(k.inep) : k.escola;
    if (v === null) continue;
    const e = conta.get(v) ?? { n: 0, sugerida: k.inep !== null ? k.inep === alvo.c : parecenca(v, alvo.n) >= 0.6 };
    e.n += 1;
    conta.set(v, e);
  }
  return [...conta.entries()].map(([valor, e]) => ({ valor, ...e })).sort((a, b) => b.n - a.n || a.valor.localeCompare(b.valor));
}

/** Só as crianças das escolas marcadas (as outras linhas são descartadas aqui, não ficam na memória da tela). */
export function daEscola(criancas: Crianca[], marcadas: ReadonlySet<string>): Crianca[] {
  return criancas.filter((k) => {
    const v = k.inep !== null ? String(k.inep) : k.escola;
    return v === null || marcadas.has(v);
  });
}
