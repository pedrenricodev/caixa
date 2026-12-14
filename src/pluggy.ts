// Sincroniza sua conta do banco via Open Finance (Meu Pluggy, plano pessoal gratuito).
// Puxa as transacoes da conta corrente e lanca como entradas/gastos, sem duplicar (coluna `externo`).
import { categorizar, grupoDa } from "./calc";

export type PluggyEnv = {
  DB: D1Database;
  PLUGGY_CLIENT_ID?: string;
  PLUGGY_CLIENT_SECRET?: string;
  PLUGGY_ITEM_ID?: string;
};

const API = "https://api.pluggy.ai";
type Tx = { id: string; date: string; description: string; descriptionRaw?: string | null; amount: number; type: "DEBIT" | "CREDIT"; status?: string };

const titulo = (t: string) => t.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()).trim();

// O que fazer com cada linha do extrato. Ajuste as regras para o jeito que o seu banco escreve.
export function classificar(tx: Pick<Tx, "description" | "amount" | "type">):
  | { acao: "ignorar"; motivo: string }
  | { acao: "entrada"; descricao: string }
  | { acao: "gasto"; descricao: string }
  | { acao: "pagar-fixa"; busca: RegExp } {
  const D = tx.description.toUpperCase();
  const valor = Math.abs(tx.amount);
  if (/\bCDB\b|APLICA[CÇ]|RESGATE|POUPAN/.test(D)) return { acao: "ignorar", motivo: "aplicação" };
  if (tx.type === "CREDIT") {
    if (/SALARIO|SALÁRIO|PAGTO SAL/.test(D)) return { acao: "entrada", descricao: "Salário" };
    const m = tx.description.match(/recebido de\s+(?:[\d.]+\s+)?(.+)/i);
    return { acao: "entrada", descricao: m ? `Pix de ${titulo(m[1])}`.slice(0, 80) : titulo(tx.description).slice(0, 80) };
  }
  // Débito que paga uma conta fixa: marca a conta como paga em vez de lançar gasto novo.
  if (/CONDOMINIO/.test(D)) return { acao: "pagar-fixa", busca: /condom/i };
  if (/ALUGUEL/.test(D)) return { acao: "pagar-fixa", busca: /aluguel/i };
  const regras: [RegExp, string][] = [
    [/FACEBOOK/, "Anúncios Meta"],
    [/BYTEDANCE|TIKTOK/, "Anúncios TikTok"],
    [/FAT(URA)? CART/, "Fatura do cartão"],
    [/IFOOD/, "iFood"],
    [/AMAZON/, "Amazon"],
    [/PIX MARKETPLACE/, "Pix Marketplace"],
    [/PIX AUT/, "Pix automático (assinatura)"],
    [/POSTO/, "Combustível"],
    [/RECARGA/, "Recarga celular"],
    [/DARF|TRIBUTOS FEDERAIS/, "Imposto (DARF)"],
  ];
  for (const [re, nome] of regras) if (re.test(D)) return { acao: "gasto", descricao: nome };
  const pix = tx.description.match(/enviado para\s+(?:[\d.]+\s+)?(.+)/i);
  if (pix) return { acao: "gasto", descricao: `Pix ${titulo(pix[1].replace(/\s+(LTDA|S\.?\s?A)\.?$/i, ""))}`.slice(0, 80) };
  // Compra no cartao de debito: "LOJA CIDADE BRA. Cartão 1234" vira "Loja".
  const loja = tx.description.replace(/\s+\S+\s+BRA\..*$/i, "").replace(/\s+Cart[aã]o\s+\d+.*$/i, "");
  return { acao: "gasto", descricao: titulo(loja || tx.description).slice(0, 80) };
}

async function pluggy<T>(caminho: string, apiKey: string): Promise<T> {
  const r = await fetch(`${API}${caminho}`, { headers: { "X-API-KEY": apiKey } });
  if (!r.ok) throw new Error(`Pluggy ${caminho.split("?")[0]} respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json() as Promise<T>;
}

function diaSP(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
}

export type Resultado = { ok: boolean; novos: number; ignorados: number; erro?: string; quando: string; previa?: unknown[] };
// Previa: le um periodo e devolve como cada linha seria lancada, sem gravar (conferencia contra o extrato).
export type Opcoes = { previaDe?: string; previaAte?: string };

export async function sincronizar(env: PluggyEnv, op: Opcoes = {}): Promise<Resultado> {
  const quando = new Date().toISOString();
  const previa = op.previaDe ? [] as unknown[] : null;
  const fim = async (r: Resultado) => {
    if (previa) return { ...r, previa };
    await env.DB.prepare("INSERT OR REPLACE INTO config (chave, valor) VALUES ('pluggy_sync', ?)").bind(JSON.stringify(r)).run();
    return r;
  };
  if (!env.PLUGGY_CLIENT_ID || !env.PLUGGY_CLIENT_SECRET || !env.PLUGGY_ITEM_ID) {
    return fim({ ok: false, novos: 0, ignorados: 0, erro: "Banco ainda não conectado (faltam as chaves da Pluggy).", quando });
  }
  try {
    const auth = await fetch(`${API}/auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: env.PLUGGY_CLIENT_ID, clientSecret: env.PLUGGY_CLIENT_SECRET }) });
    if (!auth.ok) throw new Error(`Pluggy recusou as chaves (${auth.status}).`);
    const { apiKey } = (await auth.json()) as { apiKey: string };

    const contas = await pluggy<{ results: { id: string; type: string }[] }>(`/accounts?itemId=${encodeURIComponent(env.PLUGGY_ITEM_ID)}`, apiKey);
    // So a conta corrente: as compras do cartao de credito ja aparecem como "fatura" na conta.
    const banco = contas.results.filter((c) => c.type === "BANK");

    // Janela de 15 dias (o Open Finance chega com atraso); o id externo evita duplicar.
    const de = new Date(Date.now() - 15 * 864e5);
    const dateFrom = op.previaDe || diaSP(de);
    const dateTo = op.previaAte || diaSP();
    if (dateFrom > dateTo) return fim({ ok: true, novos: 0, ignorados: 0, quando });

    const custos = (await env.DB.prepare("SELECT id, item, inicio FROM custos").all<{ id: number; item: string; inicio: string | null }>()).results;
    let novos = 0, ignorados = 0;
    for (const conta of banco) {
      let q: string | null = `?accountId=${conta.id}&dateFrom=${dateFrom}&dateTo=${dateTo}`;
      for (let pagina = 0; q && pagina < 30; pagina++) {
        const r: { results: Tx[]; next: string | null } = await pluggy(`/v2/transactions${q}`, apiKey);
        const stmts: D1PreparedStatement[] = [];
        for (const tx of r.results) {
          if (tx.status && tx.status !== "POSTED") { ignorados++; continue; } // pendente nao conta
          const data = tx.date.slice(0, 10);
          const valor = Math.round(Math.abs(tx.amount) * 100) / 100;
          if (!valor) continue;
          const c = classificar(tx);
          if (previa) { previa.push({ data, valor, original: tx.description, ...c, busca: undefined }); continue; }
          if (c.acao === "ignorar") { ignorados++; continue; }
          if (c.acao === "entrada") {
            stmts.push(env.DB.prepare("INSERT OR IGNORE INTO entradas (data, descricao, valor, externo) VALUES (?, ?, ?, ?)").bind(data, c.descricao, valor, tx.id));
          } else if (c.acao === "gasto") {
            const cat = categorizar(c.descricao);
            stmts.push(env.DB.prepare("INSERT OR IGNORE INTO avulsos (data, grupo, descricao, valor, categoria, externo) VALUES (?, ?, ?, ?, ?, ?)").bind(data, grupoDa(cat), c.descricao, valor, cat, tx.id));
          } else {
            const mes = data.slice(0, 7);
            const custo = custos.find((k) => c.busca.test(k.item) && (!k.inicio || k.inicio <= mes));
            if (custo) stmts.push(env.DB.prepare("INSERT OR IGNORE INTO pagos (mes, custo_id) VALUES (?, ?)").bind(mes, custo.id));
            else ignorados++;
          }
        }
        if (stmts.length) {
          const res = await env.DB.batch(stmts);
          novos += res.reduce((s, x) => s + (x.meta.changes || 0), 0);
        }
        q = r.next;
      }
    }
    return fim({ ok: true, novos, ignorados, quando });
  } catch (e) {
    return fim({ ok: false, novos: 0, ignorados: 0, erro: (e as Error).message.slice(0, 300), quando });
  }
}
