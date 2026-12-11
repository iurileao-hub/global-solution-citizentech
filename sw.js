/* Service worker do Escola em Pauta: a página funciona sem sinal depois da primeira visita.
 *
 * O que guarda:
 *   - a casca do app (HTML, JS, CSS, fontes, ícones), na instalação;
 *   - os dados que a pessoa já abriu (base, lista de nomes, pedaços de escola, traçados), na hora em que abre.
 * Estratégia:
 *   - página (navegação) e dados/versao.json: rede primeiro; sem rede, o que está guardado;
 *   - arquivos com hash no nome (assets/) e dados com ?v=<versão>: o guardado primeiro (o nome muda quando o
 *     conteúdo muda, então o guardado nunca fica velho).
 * Desligar (kill switch): publicar um arquivo "desligar-sw.txt" na raiz do site. Na próxima vez que a página abrir
 * com sinal, o service worker apaga o que guardou e se remove. Sem o arquivo, nada muda.
 */
const VERSAO = "e3e97af0e8-552f10f9750b"; // trocado pelo scripts/montar_site.mjs a cada build
// O armazenamento de cache é do DOMÍNIO (iurileao-hub.github.io), dividido com os outros sites do Pages da mesma
// conta: todo nome leva o prefixo do projeto, e o service worker só lê e só apaga os seus (revisão de 10/12).
const PREFIXO = "escola-em-pauta-";
const CASCA = PREFIXO + "casca-" + VERSAO;
const DADOS = PREFIXO + "dados";
const ARQUIVOS_CASCA = ["./","assets/alegreya-BG9rTJo4.woff2","assets/alegreya-italico-BXpar-rJ.woff2","assets/atkinson-next-BcXVPD7q.woff2","assets/ficha-CM_DGP6Z.js","assets/formato-BolGjMTQ.js","assets/index-Bl8oCCQc.js","assets/index-Dvrh9ryZ.css","assets/prancha-DdEn1VKE.js","assets/retrato-BOtolEzl.js","assets/secretaria-DO5Ep1DS.js","assets/secretaria.worker-Ddmxu_8W.js","assets/simulador-ClcgzrHw.js","assets/sobre-DYjWMQF3.js","assets/ufs-Bm-G0-1V.js","icone-192.png","icone-512.png","icone.svg","manifest.webmanifest"]; // lista trocada pelo scripts/montar_site.mjs

self.addEventListener("install", (ev) => {
  ev.waitUntil(caches.open(CASCA).then((c) => c.addAll(ARQUIVOS_CASCA)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil((async () => {
    for (const nome of await caches.keys()) {
      if (nome.startsWith(PREFIXO + "casca-") && nome !== CASCA) await caches.delete(nome);
      // os nomes sem prefixo das versões até 10/12: apaga só se o que está lá é deste site
      else if ((nome === "dados" || nome.startsWith("casca-")) && await desteSite(nome)) await caches.delete(nome);
    }
    await self.clients.claim();
  })());
});

async function desteSite(nome) {
  const escopo = self.registration.scope;
  const reqs = await (await caches.open(nome)).keys();
  return reqs.length > 0 && reqs.every((r) => r.url.startsWith(escopo));
}

/** O guardado, só nos caches deste site. */
async function guardado(req, opcoes) {
  for (const nome of [CASCA, DADOS]) {
    const r = await (await caches.open(nome)).match(req, opcoes);
    if (r) return r;
  }
  return undefined;
}

let ultimaChecagem = 0;
async function talvezDesligar() {
  if (Date.now() - ultimaChecagem < 3600e3) return;
  ultimaChecagem = Date.now();
  try {
    const r = await fetch(new URL("desligar-sw.txt", self.registration.scope), { cache: "no-store" });
    if (!r.ok) return;
    for (const nome of await caches.keys()) if (nome.startsWith(PREFIXO)) await caches.delete(nome);
    await self.registration.unregister();
    for (const c of await self.clients.matchAll({ type: "window" })) c.navigate(c.url);
  } catch {
    /* sem rede: fica como está */
  }
}

async function redePrimeiro(req, cache) {
  try {
    const resp = await fetch(req);
    if (resp.ok) (await caches.open(cache)).put(req, resp.clone());
    return resp;
  } catch (e) {
    const salvo = await guardado(req, { ignoreSearch: req.mode === "navigate" });
    if (salvo) return salvo;
    if (req.mode === "navigate") {
      // link de prévia (escola/<código>.html) sem rede: manda para a ficha no app, que está guardado. Servir a casca
      // ali quebraria, porque os caminhos relativos dela (./assets/) apontariam para escola/assets/.
      const escola = new URL(req.url).pathname.match(/\/escola\/(\d+)\.html$/);
      if (escola) return Response.redirect(new URL(`./#/escola/${escola[1]}`, self.registration.scope).href, 302);
      const casca = await guardado(new URL("./", self.registration.scope).href);
      if (casca) return casca;
    }
    throw e;
  }
}

/** Dados de uma versão anterior (outro ?v=) não servem mais: apaga, para o aparelho não acumular. */
async function limparDadosVelhos(versao) {
  const cache = await caches.open(DADOS);
  for (const req of await cache.keys()) {
    const v = new URL(req.url).searchParams.get("v");
    if (v && v !== versao) await cache.delete(req);
  }
}

async function guardadoPrimeiro(req, cache) {
  const salvo = await guardado(req);
  if (salvo) return salvo;
  const resp = await fetch(req);
  if (resp.ok) (await caches.open(cache)).put(req, resp.clone());
  return resp;
}

// Na primeira visita, a página baixa os dados ANTES de o service worker assumir: ela manda a lista do que já baixou
// e ele guarda (do cache HTTP do navegador, quase sempre sem ir à rede). Assim a primeira visita já vale sem sinal.
self.addEventListener("message", (ev) => {
  if (ev.data?.tipo !== "guardar" || !Array.isArray(ev.data.urls)) return;
  const escopo = self.registration.scope;
  ev.waitUntil((async () => {
    const cache = await caches.open(DADOS);
    for (const u of ev.data.urls.slice(0, 500)) {
      if (typeof u !== "string") continue;
      let url;
      try {
        url = new URL(u, escopo); // normaliza ("dados/../../outro-site/" deixa de começar com o escopo)
      } catch {
        continue;
      }
      if (url.origin !== self.location.origin || !url.href.startsWith(escopo + "dados/")) continue;
      if (!url.searchParams.has("v") && url.pathname !== new URL("dados/versao.json", escopo).pathname) continue;
      if (await cache.match(url.href)) continue;
      try {
        const r = await fetch(url.href);
        if (r.ok) await cache.put(url.href, r);
      } catch {
        /* sem rede: na próxima */
      }
    }
  })());
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const caminho = url.pathname.slice(new URL(self.registration.scope).pathname.length);
  if (req.mode === "navigate") {
    ev.waitUntil(talvezDesligar());
    ev.respondWith(redePrimeiro(req, CASCA));
  } else if (caminho === "dados/versao.json") {
    const resp = redePrimeiro(req, DADOS);
    ev.respondWith(resp.then((r) => r.clone()));
    ev.waitUntil(resp.then((r) => r.clone().json()).then((v) => limparDadosVelhos(v.versao)).catch(() => undefined));
  } else if (caminho.startsWith("dados/") && url.searchParams.has("v")) {
    ev.respondWith(guardadoPrimeiro(req, DADOS));
  } else if (caminho.startsWith("assets/")) {
    ev.respondWith(guardadoPrimeiro(req, CASCA));
  }
});
