import { calcular, parcelaDoMes, restante, mesesEntre, categorizar, categoriaValida, grupoDa, CATEGORIAS, type Avulso, type Custo, type Entrada, type Parcelamento } from "./calc";
import { pagina, ENTRAR } from "./pagina";
import { conversar, transcrever } from "./assistente";
import { sincronizar } from "./pluggy";
import ICONE_192 from "./icones/icone-192.png";
import ICONE_512 from "./icones/icone-512.png";
import ICONE_APPLE from "./icones/apple-touch-icon.png";

// App instalavel (PWA): manifesto, icones e service worker ficam fora da senha,
// porque o celular busca esses arquivos sem o cookie de sessao.
const MANIFESTO = JSON.stringify({
  name: "Caixa",
  short_name: "Caixa",
  description: "Finanças pessoais: entradas, contas, dívidas e assistente de voz.",
  id: "/",
  start_url: "/",
  scope: "/",
  display: "standalone",
  orientation: "portrait",
  background_color: "#ebebe9",
  theme_color: "#ebebe9",
  lang: "pt-BR",
  icons: [
    { src: "/icone-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: "/icone-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
  ],
});
// Sem cache offline de proposito: os numeros sempre vem do servidor.
const SW = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});`;
const PUBLICOS: Record<string, [BodyInit, string]> = {
  "/manifest.webmanifest": [MANIFESTO, "application/manifest+json"],
  "/sw.js": [SW, "text/javascript; charset=utf-8"],
  "/icone-192.png": [ICONE_192, "image/png"],
  "/icone-512.png": [ICONE_512, "image/png"],
  "/apple-touch-icon.png": [ICONE_APPLE, "image/png"],
};

export interface Env {
  DB: D1Database;
  NOME?: string;           // seu nome (wrangler.toml [vars])
  CAIXA_SENHA: string;     // senha para entrar
  SESSAO_SEGREDO: string;  // assina o cookie de sessao
  INGEST_TOKEN?: string;   // opcional: header x-ingest-token para importar extrato (POST /api/importar)
  ANTHROPIC_API_KEY: string; // assistente (POST /api/assistente)
  AI: Ai;                  // Workers AI: audio do assistente vira texto
  PLUGGY_CLIENT_ID?: string;     // opcional: seu banco via Meu Pluggy (Open Finance)
  PLUGGY_CLIENT_SECRET?: string;
  PLUGGY_ITEM_ID?: string;
}

const MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const COOKIE = "caixa_sessao";
const SESSAO_DIAS = 180;

async function igual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const va = new Uint8Array(x), vb = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < va.length; i++) d |= va[i] ^ vb[i];
  return d === 0;
}

async function assinar(segredo: string, texto: string): Promise<string> {
  const chave = await crypto.subtle.importKey("raw", new TextEncoder().encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", chave, new TextEncoder().encode(texto));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]!);
}

async function sessaoValida(req: Request, env: Env): Promise<boolean> {
  const m = (req.headers.get("cookie") || "").match(new RegExp(`${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [exp, sig] = decodeURIComponent(m[1]).split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return igual(sig, await assinar(env.SESSAO_SEGREDO, exp));
}

const json = (dado: unknown, status = 200) =>
  new Response(JSON.stringify(dado), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const html = (corpo: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(corpo, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...extra } });
const erro = (msg: string, status = 400) => json({ erro: msg }, status);

function mesesAntes(mes: string, n: number): string[] {
  const [y, m] = mes.split("-").map(Number);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

async function resumo(env: Env, mes: string) {
  const [custos, pagos, avulsos, entradas, parcs, pagosParc, sync] = await Promise.all([
    env.DB.prepare("SELECT * FROM custos ORDER BY COALESCE(dia, 99), item").all<Custo>(),
    env.DB.prepare("SELECT custo_id FROM pagos WHERE mes = ?").bind(mes).all<{ custo_id: number }>(),
    env.DB.prepare("SELECT * FROM avulsos WHERE substr(data, 1, 7) = ? ORDER BY data DESC, id DESC").bind(mes).all<Avulso>(),
    env.DB.prepare("SELECT * FROM entradas WHERE substr(data, 1, 7) = ? ORDER BY data DESC, id DESC").bind(mes).all<Entrada>(),
    env.DB.prepare("SELECT * FROM parcelamentos ORDER BY inicio IS NULL, inicio, COALESCE(dia, 99), descricao").all<Parcelamento>(),
    env.DB.prepare("SELECT mes, parc_id FROM pagos_parc").all<{ mes: string; parc_id: number }>(),
    env.DB.prepare("SELECT valor FROM config WHERE chave = 'pluggy_sync'").first<{ valor: string }>().catch(() => null),
  ]);
  const pagosSet = new Set(pagos.results.map((p) => p.custo_id));
  // Conta fixa com `inicio` so entra a partir daquele mes.
  const ativa = (c: Custo, m: string) => !c.inicio || c.inicio <= m;
  const custosTodos = custos.results.map((c) => ({ ...c, pago: pagosSet.has(c.id) }));
  const listaCustos = custosTodos.filter((c) => ativa(c, mes));
  const pagasDe = (id: number) => pagosParc.results.filter((x) => x.parc_id === id);
  const parcelasMes = parcs.results
    .map((p) => parcelaDoMes(p, mes))
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .map((x) => ({ ...x, pago: pagasDe(x.id).some((k) => k.mes === mes) }));
  // Lista de dividas: quantas parcelas ja foram marcadas pagas e quanto falta.
  const dividas = parcs.results.map((p) => {
    const pagas = pagasDe(p.id).filter((k) => p.inicio && mesesEntre(p.inicio, k.mes) >= 0 && mesesEntre(p.inicio, k.mes) < p.parcelas).length;
    return { ...p, pagas, falta: restante(p, pagas) };
  });
  // Sem categoria escolhida, a categoria sai da descricao (regra melhora = vale pro passado).
  const listaAvulsos = avulsos.results.map((a) => ({ ...a, categoria: categoriaValida(a.categoria) ?? categorizar(a.descricao, a.grupo) }));
  const caixa = calcular(listaCustos, listaAvulsos, entradas.results, parcelasMes);

  // Ultimos 4 meses: entradas e avulsos de cada mes, fixas de hoje, parcelas daquele mes.
  const meses = mesesAntes(mes, 4);
  const ph = meses.map(() => "?").join(",");
  const [ha, he] = await Promise.all([
    env.DB.prepare(`SELECT * FROM avulsos WHERE substr(data, 1, 7) IN (${ph})`).bind(...meses).all<Avulso>(),
    env.DB.prepare(`SELECT * FROM entradas WHERE substr(data, 1, 7) IN (${ph})`).bind(...meses).all<Entrada>(),
  ]);
  const historico = meses.map((m) => {
    const pm = parcs.results.map((p) => parcelaDoMes(p, m)).filter((x): x is NonNullable<typeof x> => x !== null);
    const es = he.results.filter((e) => e.data.startsWith(m));
    const c = calcular(custosTodos.filter((k) => ativa(k, m)), ha.results.filter((a) => a.data.startsWith(m)), es, pm);
    return { mes: m, temDados: es.length > 0, entrou: c.entrou, saiu: c.saiu, sobra: c.sobra };
  });

  const banco = { conectado: !!(env.PLUGGY_CLIENT_ID && env.PLUGGY_CLIENT_SECRET && env.PLUGGY_ITEM_ID), ultima: sync ? JSON.parse(sync.valor) : null };
  return { mes, caixa, banco, categorias: CATEGORIAS, custos: listaCustos, custosTodos, avulsos: listaAvulsos, entradas: entradas.results, historico, parcelas: parcelasMes, dividas };
}

async function corpo(req: Request): Promise<Record<string, unknown>> {
  try { return (await req.json()) as Record<string, unknown>; } catch { return {}; }
}

function validarCusto(b: Record<string, unknown>) {
  const grupo = b.grupo === "operacao" || b.grupo === "pessoal" ? b.grupo : null;
  const item = typeof b.item === "string" ? b.item.trim().slice(0, 80) : "";
  const valor = Number(b.valor);
  const dia = b.dia === null || b.dia === "" || b.dia === undefined ? null : Number(b.dia);
  if (!grupo || !item || !Number.isFinite(valor) || valor < 0 || valor > 1e7) return null;
  if (dia !== null && (!Number.isInteger(dia) || dia < 1 || dia > 31)) return null;
  const inicio = typeof b.inicio === "string" && MES.test(b.inicio) ? b.inicio : null;
  return { grupo, item, valor, dia, inicio };
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const p = url.pathname;
  const metodo = req.method;

  if (p === "/api/resumo" && metodo === "GET") {
    const mes = url.searchParams.get("mes") || "";
    if (!MES.test(mes)) return erro("Mês inválido. Use AAAA-MM.");
    return json(await resumo(env, mes));
  }

  if (p === "/api/sincronizar" && metodo === "POST") return json(await sincronizar(env));

  if (p === "/api/custos" && metodo === "POST") {
    const b = await corpo(req);
    const c = validarCusto(b);
    if (!c) return erro("Preencha nome, grupo e um valor válido. Dia de vencimento vai de 1 a 31.");
    if (b.id) {
      await env.DB.prepare("UPDATE custos SET grupo = ?, item = ?, valor = ?, dia = ?, inicio = ?, exemplo = 0 WHERE id = ?").bind(c.grupo, c.item, c.valor, c.dia, c.inicio, Number(b.id)).run();
    } else {
      await env.DB.prepare("INSERT INTO custos (grupo, item, valor, dia, inicio) VALUES (?, ?, ?, ?, ?)").bind(c.grupo, c.item, c.valor, c.dia, c.inicio).run();
    }
    return json({ ok: true });
  }

  const delCusto = p.match(/^\/api\/custos\/(\d+)$/);
  if (delCusto && metodo === "DELETE") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM pagos WHERE custo_id = ?").bind(Number(delCusto[1])),
      env.DB.prepare("DELETE FROM custos WHERE id = ?").bind(Number(delCusto[1])),
    ]);
    return json({ ok: true });
  }

  if (p === "/api/custos/exemplos" && metodo === "DELETE") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM pagos WHERE custo_id IN (SELECT id FROM custos WHERE exemplo = 1)"),
      env.DB.prepare("DELETE FROM custos WHERE exemplo = 1"),
    ]);
    return json({ ok: true });
  }

  if (p === "/api/pago" && metodo === "POST") {
    const b = await corpo(req);
    if (!MES.test(String(b.mes)) || !Number.isInteger(Number(b.custo_id))) return erro("Pedido inválido.");
    const q = b.pago
      ? "INSERT OR IGNORE INTO pagos (mes, custo_id) VALUES (?, ?)"
      : "DELETE FROM pagos WHERE mes = ? AND custo_id = ?";
    await env.DB.prepare(q).bind(String(b.mes), Number(b.custo_id)).run();
    return json({ ok: true });
  }

  if (p === "/api/parcelamentos" && metodo === "POST") {
    const b = await corpo(req);
    const descricao = typeof b.descricao === "string" ? b.descricao.trim().slice(0, 80) : "";
    const valor = Number(b.valor_parcela);
    const primeira = b.valor_primeira === null || b.valor_primeira === "" || b.valor_primeira === undefined ? null : Number(b.valor_primeira);
    const parcelas = Number(b.parcelas ?? 1);
    const inicio = b.inicio === null || b.inicio === "" || b.inicio === undefined ? null : String(b.inicio);
    const dia = b.dia === null || b.dia === "" || b.dia === undefined ? null : Number(b.dia);
    const nota = typeof b.nota === "string" && b.nota.trim() ? b.nota.trim().slice(0, 300) : null;
    if (!descricao || !Number.isFinite(valor) || valor < 0 || valor > 1e7) return erro("Preencha o nome e o valor da parcela.");
    if (primeira !== null && (!Number.isFinite(primeira) || primeira < 0 || primeira > 1e7)) return erro("Valor da 1ª parcela inválido.");
    if (!Number.isInteger(parcelas) || parcelas < 1 || parcelas > 240) return erro("Número de parcelas vai de 1 a 240.");
    if (inicio !== null && !MES.test(inicio)) return erro("Mês da 1ª parcela inválido.");
    if (dia !== null && (!Number.isInteger(dia) || dia < 1 || dia > 31)) return erro("Dia de vencimento vai de 1 a 31.");
    if (b.id) {
      await env.DB.prepare("UPDATE parcelamentos SET descricao = ?, valor_parcela = ?, valor_primeira = ?, parcelas = ?, inicio = ?, dia = ?, nota = ? WHERE id = ?")
        .bind(descricao, valor, primeira, parcelas, inicio, dia, nota, Number(b.id)).run();
    } else {
      await env.DB.prepare("INSERT INTO parcelamentos (descricao, valor_parcela, valor_primeira, parcelas, inicio, dia, nota) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(descricao, valor, primeira, parcelas, inicio, dia, nota).run();
    }
    return json({ ok: true });
  }

  const delParc = p.match(/^\/api\/parcelamentos\/(\d+)$/);
  if (delParc && metodo === "DELETE") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM pagos_parc WHERE parc_id = ?").bind(Number(delParc[1])),
      env.DB.prepare("DELETE FROM parcelamentos WHERE id = ?").bind(Number(delParc[1])),
    ]);
    return json({ ok: true });
  }

  if (p === "/api/pago-parcela" && metodo === "POST") {
    const b = await corpo(req);
    if (!MES.test(String(b.mes)) || !Number.isInteger(Number(b.parc_id))) return erro("Pedido inválido.");
    const q = b.pago
      ? "INSERT OR IGNORE INTO pagos_parc (mes, parc_id) VALUES (?, ?)"
      : "DELETE FROM pagos_parc WHERE mes = ? AND parc_id = ?";
    await env.DB.prepare(q).bind(String(b.mes), Number(b.parc_id)).run();
    return json({ ok: true });
  }

  if (p === "/api/avulsos" && metodo === "POST") {
    const b = await corpo(req);
    const descricao = typeof b.descricao === "string" ? b.descricao.trim().slice(0, 80) : "";
    const valor = Number(b.valor);
    if (!descricao || !DATA.test(String(b.data)) || !Number.isFinite(valor) || valor <= 0 || valor > 1e7) {
      return erro("Preencha data, descrição e um valor maior que zero.");
    }
    const cat = categoriaValida(b.categoria) ?? categorizar(descricao, String(b.grupo || ""));
    await env.DB.prepare("INSERT INTO avulsos (data, grupo, descricao, valor, categoria) VALUES (?, ?, ?, ?, ?)").bind(String(b.data), grupoDa(cat), descricao, valor, cat).run();
    return json({ ok: true });
  }

  // Trocar a categoria de um gasto (o grupo vem junto).
  const catAvulso = p.match(/^\/api\/avulsos\/(\d+)$/);
  if (catAvulso && metodo === "PUT") {
    const cat = categoriaValida((await corpo(req)).categoria);
    if (!cat) return erro("Categoria inválida.");
    await env.DB.prepare("UPDATE avulsos SET categoria = ?, grupo = ? WHERE id = ?").bind(cat, grupoDa(cat), Number(catAvulso[1])).run();
    return json({ ok: true });
  }

  const delAvulso = p.match(/^\/api\/avulsos\/(\d+)$/);
  if (delAvulso && metodo === "DELETE") {
    await env.DB.prepare("DELETE FROM avulsos WHERE id = ?").bind(Number(delAvulso[1])).run();
    return json({ ok: true });
  }

  if (p === "/api/entradas" && metodo === "POST") {
    const b = await corpo(req);
    const descricao = typeof b.descricao === "string" ? b.descricao.trim().slice(0, 80) : "";
    const valor = Number(b.valor);
    if (!descricao || !DATA.test(String(b.data)) || !Number.isFinite(valor) || valor <= 0 || valor > 1e7) {
      return erro("Preencha data, descrição e um valor maior que zero.");
    }
    await env.DB.prepare("INSERT INTO entradas (data, descricao, valor) VALUES (?, ?, ?)").bind(String(b.data), descricao, valor).run();
    return json({ ok: true });
  }

  const delEntrada = p.match(/^\/api\/entradas\/(\d+)$/);
  if (delEntrada && metodo === "DELETE") {
    await env.DB.prepare("DELETE FROM entradas WHERE id = ?").bind(Number(delEntrada[1])).run();
    return json({ ok: true });
  }

  return erro("Não encontrado.", 404);
}

// Importa um extrato: um script (ou o Claude) le o extrato do banco e manda as linhas aqui.
// {entradas:[{data,descricao,valor}], gastos:[{data,descricao,valor,categoria?}]} (sem categoria: regra pela descricao)
async function importar(req: Request, env: Env): Promise<Response> {
  const token = req.headers.get("x-ingest-token") || "";
  if (!env.INGEST_TOKEN || !(await igual(token, env.INGEST_TOKEN))) return erro("Token inválido.", 401);
  const b = await corpo(req);
  const ent = Array.isArray(b.entradas) ? (b.entradas as Record<string, unknown>[]) : [];
  const gas = Array.isArray(b.gastos) ? (b.gastos as Record<string, unknown>[]) : [];
  if (!ent.length && !gas.length) return erro("Mande entradas ou gastos.");
  if (ent.length + gas.length > 500) return erro("No máximo 500 linhas por vez.");
  const stmts = [];
  for (const [lista, tabela] of [[ent, "entradas"], [gas, "avulsos"]] as const) {
    for (const l of lista) {
      const descricao = typeof l.descricao === "string" ? l.descricao.trim().slice(0, 80) : "";
      const valor = Number(l.valor);
      if (!descricao || !DATA.test(String(l.data)) || !Number.isFinite(valor) || valor <= 0 || valor > 1e7) return erro(`Linha inválida: ${JSON.stringify(l).slice(0, 120)}`);
      if (tabela === "entradas") {
        stmts.push(env.DB.prepare("INSERT INTO entradas (data, descricao, valor) VALUES (?, ?, ?)").bind(String(l.data), descricao, valor));
      } else {
        const cat = categoriaValida(l.categoria) ?? categorizar(descricao, String(l.grupo || ""));
        stmts.push(env.DB.prepare("INSERT INTO avulsos (data, grupo, descricao, valor, categoria) VALUES (?, ?, ?, ?, ?)").bind(String(l.data), grupoDa(cat), descricao, valor, cat));
      }
    }
  }
  await env.DB.batch(stmts);
  return json({ ok: true, gravados: stmts.length });
}

// Conversa com o assistente: {historico:[{role,content}], texto?} ou {historico, audio: base64}.
async function assistente(req: Request, env: Env): Promise<Response> {
  if (!env.ANTHROPIC_API_KEY) return erro("Assistente sem chave configurada.", 500);
  const b = await corpo(req);
  const historico = (Array.isArray(b.historico) ? b.historico : [])
    .filter((t: any) => (t?.role === "user" || t?.role === "assistant") && typeof t.content === "string" && t.content.trim())
    .map((t: any) => ({ role: t.role as "user" | "assistant", content: String(t.content).slice(0, 2000) }));
  let texto = typeof b.texto === "string" ? b.texto.trim().slice(0, 2000) : "";
  let ouvido = "";
  if (!texto && typeof b.audio === "string" && b.audio) {
    if (b.audio.length > 6_000_000) return erro("Áudio muito longo. Fale em partes.");
    try { ouvido = texto = await transcrever(env, b.audio); } catch { return erro("Não consegui ouvir o áudio. Tente de novo."); }
    if (!texto) return erro("Não entendi o áudio. Tente de novo, mais perto do microfone.");
  }
  if (!texto) return erro("Fale ou escreva alguma coisa.");
  try {
    const r = await conversar(env, (mes) => resumo(env, mes), historico, texto);
    return json({ ouvido, ...r });
  } catch (e) {
    console.error("assistente", e);
    return erro("O assistente não respondeu agora. Tente de novo em instantes.", 502);
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    const pub = PUBLICOS[url.pathname];
    if (pub && req.method === "GET") return new Response(pub[0], { headers: { "content-type": pub[1], "cache-control": "public, max-age=86400" } });

    if (url.pathname === "/api/importar" && req.method === "POST") return importar(req, env);
    // Sincronizar o banco e assistente: sessao ou token de ingestao (para testar por curl).
    if (url.pathname === "/api/sincronizar" && req.method === "POST") {
      const tok = req.headers.get("x-ingest-token") || "";
      const ok = (tok && env.INGEST_TOKEN && (await igual(tok, env.INGEST_TOKEN))) || (await sessaoValida(req, env));
      if (!ok) return erro("Sessão expirada. Entre de novo.", 401);
      const de = url.searchParams.get("previa_de") || undefined, ate = url.searchParams.get("previa_ate") || undefined;
      return json(await sincronizar(env, de && DATA.test(de) ? { previaDe: de, previaAte: ate && DATA.test(ate) ? ate : undefined } : {}));
    }
    if (url.pathname === "/api/assistente" && req.method === "POST") {
      const tok = req.headers.get("x-ingest-token") || "";
      const ok = (tok && env.INGEST_TOKEN && (await igual(tok, env.INGEST_TOKEN))) || (await sessaoValida(req, env));
      if (!ok) return erro("Sessão expirada. Entre de novo.", 401);
      return assistente(req, env);
    }

    if (url.pathname === "/entrar") {
      if (req.method === "POST") {
        const form = await req.formData();
        const senha = String(form.get("senha") || "");
        if (!env.CAIXA_SENHA || !(await igual(senha, env.CAIXA_SENHA))) return html(ENTRAR(true), 401);
        const exp = String(Date.now() + SESSAO_DIAS * 864e5);
        const valor = encodeURIComponent(`${exp}.${await assinar(env.SESSAO_SEGREDO, exp)}`);
        return new Response(null, {
          status: 303,
          headers: { location: "/", "set-cookie": `${COOKIE}=${valor}; Path=/; Max-Age=${SESSAO_DIAS * 86400}; HttpOnly; Secure; SameSite=Lax` },
        });
      }
      return html(ENTRAR(false));
    }

    if (url.pathname === "/sair") {
      return new Response(null, { status: 303, headers: { location: "/entrar", "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
    }

    if (!(await sessaoValida(req, env))) {
      if (url.pathname.startsWith("/api/")) return erro("Sessão expirada. Entre de novo.", 401);
      return Response.redirect(new URL("/entrar", url).toString(), 303);
    }

    if (url.pathname.startsWith("/api/")) return api(req, env, url);
    if (url.pathname === "/" || url.pathname === "/index.html") return html(pagina(env.NOME));
    return erro("Não encontrado.", 404);
  },

  // Cron (wrangler.toml): puxa as transacoes novas do banco.
  async scheduled(_evento: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(sincronizar(env));
  },
};
