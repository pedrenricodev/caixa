// Conta do mes, tudo lancado na mao (ou importado do extrato):
// o que entrou menos contas fixas, parcelas de dividas e gastos avulsos. Em reais.

export type Custo = { id: number; grupo: "operacao" | "pessoal"; item: string; valor: number; dia: number | null; exemplo: number; inicio?: string | null; pago?: boolean };
export type Avulso = { id: number; data: string; grupo: "operacao" | "pessoal"; descricao: string; valor: number; categoria?: string | null };
export type Entrada = { id: number; data: string; descricao: string; valor: number };

// Divida ou parcelamento: N parcelas mensais a partir de `inicio` (AAAA-MM).
// inicio null = ainda sem plano (aparece so na lista de dividas, nao no mes).
export type Parcelamento = {
  id: number; descricao: string; valor_parcela: number; valor_primeira: number | null;
  parcelas: number; inicio: string | null; dia: number | null; nota: string | null;
};
export type ParcelaMes = { id: number; descricao: string; valor: number; n: number; parcelas: number; dia: number | null; pago?: boolean };

export type Caixa = {
  entrou: number;
  fixas: number;
  dividas: number;
  avulsos: number;
  saiu: number;
  sobra: number;
  pago: number;      // contas fixas e parcelas ja marcadas pagas + avulsos (avulso ja e gasto feito)
  aPagar: number;    // contas fixas e parcelas ainda abertas
};

export function mesesEntre(de: string, ate: string): number {
  const [y1, m1] = de.split("-").map(Number);
  const [y2, m2] = ate.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

export function somarMeses(mes: string, n: number): string {
  const [y, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// Qual parcela cai neste mes (1..N), ou null se nenhuma.
export function parcelaDoMes(p: Parcelamento, mes: string): ParcelaMes | null {
  if (!p.inicio) return null;
  const i = mesesEntre(p.inicio, mes);
  if (i < 0 || i >= p.parcelas) return null;
  const valor = i === 0 && p.valor_primeira != null ? p.valor_primeira : p.valor_parcela;
  return { id: p.id, descricao: p.descricao, valor, n: i + 1, parcelas: p.parcelas, dia: p.dia };
}

// Quanto ainda falta pagar depois de `pagas` parcelas.
export function restante(p: Parcelamento, pagas: number): number {
  const primeira = p.valor_primeira ?? p.valor_parcela;
  const total = primeira + p.valor_parcela * (p.parcelas - 1);
  const pagoAte = pagas === 0 ? 0 : primeira + p.valor_parcela * (pagas - 1);
  return Math.max(total - pagoAte, 0);
}

export function calcular(custos: Custo[], avulsos: Avulso[], entradas: Entrada[], parcelas: ParcelaMes[]): Caixa {
  const soma = <T>(xs: T[], fn: (x: T) => number) => xs.reduce((s, x) => s + fn(x), 0);
  const entrou = soma(entradas, (e) => e.valor);
  const fixas = soma(custos, (c) => c.valor);
  const dividas = soma(parcelas, (p) => p.valor);
  const av = soma(avulsos, (a) => a.valor);
  const saiu = fixas + dividas + av;
  const pago = soma(custos.filter((c) => c.pago), (c) => c.valor) + soma(parcelas.filter((p) => p.pago), (p) => p.valor) + av;
  return { entrou, fixas, dividas, avulsos: av, saiu, sobra: entrou - saiu, pago, aPagar: saiu - pago };
}

// Categorias dos gastos avulsos. `evitavel` = entra no "dava pra economizar" do fechamento.
// O grupo (Trabalho / Casa e pessoal) sai da categoria.
export const CATEGORIAS = [
  { id: "anuncios", nome: "Anúncios", grupo: "operacao", cor: "#4f6bff", evitavel: false },
  { id: "ferramentas", nome: "Ferramentas e sistemas", grupo: "operacao", cor: "#06b6d4", evitavel: false },
  { id: "equipe", nome: "Equipe e freelas", grupo: "operacao", cor: "#0f8f80", evitavel: false },
  { id: "comida", nome: "Comida fora e delivery", grupo: "pessoal", cor: "#f5a524", evitavel: true },
  { id: "compras", nome: "Compras", grupo: "pessoal", cor: "#ff5c8a", evitavel: true },
  { id: "lazer", nome: "Lazer e assinaturas", grupo: "pessoal", cor: "#d36bf0", evitavel: true },
  { id: "mercado", nome: "Mercado", grupo: "pessoal", cor: "#7cc43f", evitavel: false },
  { id: "transporte", nome: "Transporte", grupo: "pessoal", cor: "#0ea5e9", evitavel: false },
  { id: "pessoas", nome: "Pix pra pessoas", grupo: "pessoal", cor: "#2cc4a8", evitavel: false },
  { id: "cartao", nome: "Fatura do cartão", grupo: "pessoal", cor: "#64748b", evitavel: false },
  { id: "dividas", nome: "Dívidas e impostos", grupo: "pessoal", cor: "#ef4a3f", evitavel: false },
  { id: "outros", nome: "Outros", grupo: "pessoal", cor: "#a1a1aa", evitavel: false },
] as const;
export type CategoriaId = (typeof CATEGORIAS)[number]["id"];
export const categoriaValida = (x: unknown): CategoriaId | null => (CATEGORIAS.some((c) => c.id === x) ? (x as CategoriaId) : null);
export const grupoDa = (id: CategoriaId) => CATEGORIAS.find((c) => c.id === id)!.grupo;

// Regras por palavra da descricao (a ordem importa: a primeira que casar vence).
const REGRAS: [CategoriaId, RegExp][] = [
  ["cartao", /fatura|cart[aã]o de cr[eé]dito/],
  ["dividas", /serasa|multa|darf|\bdas\b|imposto|acordo|protesto|parcela d|empr[eé]stimo/],
  ["anuncios", /an[uú]ncio|facebook|\bmeta\b|tiktok|bytedance|google ads/],
  ["ferramentas", /dom[ií]nio|registro\.br|hotmart|kiwify|claude|openai|chatgpt|cloudflare|vercel|canva|capcut|notion|google workspace/],
  ["comida", /ifood|restaurante|lanche|a[cç]a[ií]|padaria|caf[eé]|pizza|burger|sushi|delivery|rappi|lanchonete/],
  ["mercado", /mercado\b(?! ?livre)|supermerc|atacad|carrefour|assa[ií]|hortifruti/],
  ["compras", /amazon|decathlon|marketplace|shopee|mercado ?livre|shein|magalu|renner|loja/],
  ["lazer", /globoplay|netflix|spotify|disney|prime video|youtube|cinema|\bbar\b|show|ingresso/],
  ["transporte", /combust|posto|uber|\b99\b|estaciona|ped[aá]gio|gasolina|metr[oô]|[oô]nibus/],
  ["outros", /^pix (para )?banco /],
  ["pessoas", /^pix /],
];

export function categorizar(descricao: string, grupo?: string): CategoriaId {
  const d = descricao.toLowerCase();
  for (const [id, re] of REGRAS) if (re.test(d)) return id;
  return grupo === "operacao" ? "ferramentas" : "outros";
}
