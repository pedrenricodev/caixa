// Assistente do Caixa: a pessoa fala (audio vira texto no Workers AI) ou digita,
// o Claude conversa, tira duvida com os numeros do app e lanca/marca coisas via ferramentas.
import Anthropic from "@anthropic-ai/sdk";
import { CATEGORIAS, categoriaValida, categorizar, grupoDa } from "./calc";

export type AssistEnv = {
  DB: D1Database;
  AI: Ai;
  ANTHROPIC_API_KEY: string;
};

// Resumo do mes ja calculado pelo worker (mesma conta da tela).
export type Resumidor = (mes: string) => Promise<any>;

type Feito = { tipo: "gasto" | "entrada" | "pago" | "apagado"; id?: number; texto: string };

const MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MODELO = "claude-opus-5-5";

function hojeSP(): string {
  // Data de Sao Paulo (o Worker roda em UTC).
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

const SISTEMA = `Você é o assistente do Caixa, um app de finanças pessoais. Fale com a pessoa por "você". Fala português do Brasil, como um parceiro de confiança: direto, leve, sem enrolação.

As respostas são lidas em voz alta. Então:
- Responda em 1 a 3 frases curtas. Sem markdown, sem listas, sem emojis.
- Escreva valores como "R$ 80" ou "R$ 1.250,50".

O que você faz:
- Lança gastos e entradas quando a pessoa conta ("gastei 80 no posto", "caiu o salário de 3 mil").
- Marca contas fixas e parcelas como pagas ("paguei o condomínio").
- Responde dúvidas com os números reais do app (quanto sobrou, onde mais gastou, o que vence, se dá pra gastar X).
- Dá opinião honesta quando a pessoa pergunta se vale gastar algo, olhando o que entrou, o que falta pagar e a sobra.

Regras:
- Se o valor ou o que foi comprado não estiver claro, pergunte antes de lançar. Não invente valor, data nem descrição.
- Se estiver claro, lance direto e confirme em uma frase o que fez (valor, descrição e categoria).
- Data: sem data dita, use hoje. "Ontem", "sexta" etc.: calcule a partir de hoje.
- Categoria: escolha a que melhor encaixa; anúncios (Meta, TikTok) são trabalho. Na dúvida, deixe em branco que o app decide pela descrição.
- Descrição curta e clara, como num extrato: "Posto", "iFood", "Mercado".
- Para responder com números, use as ferramentas. Nunca chute número.
- "Desfaz" ou "apaga o último": use apagar_lancamento com o id que você acabou de lançar.
- Pix pendente não conta como entrada.`;

const FERRAMENTAS: Anthropic.Beta.BetaTool[] = [
  {
    name: "resumo_mes",
    description: "Números do mês: quanto entrou, saiu, sobra, falta pagar; gastos por categoria; contas fixas e parcelas (pagas ou não, dia de vencimento); dívidas em aberto. Use para qualquer pergunta sobre a situação do mês.",
    input_schema: {
      type: "object",
      properties: { mes: { type: "string", description: "AAAA-MM. Mês atual se não for dito." } },
      required: ["mes"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "listar_gastos",
    description: "Lista os gastos avulsos de um mês (id, data, descrição, valor, categoria), do mais novo pro mais antigo. Filtre por categoria ou por um trecho da descrição.",
    input_schema: {
      type: "object",
      properties: {
        mes: { type: "string", description: "AAAA-MM" },
        categoria: { anyOf: [{ type: "string", enum: CATEGORIAS.map((c) => c.id) }, { type: "null" }], description: "Filtro opcional" },
        busca: { type: ["string", "null"], description: "Trecho da descrição, opcional (ex.: ifood)" },
      },
      required: ["mes", "categoria", "busca"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "lancar_gasto",
    description: "Lança um gasto avulso que já aconteceu.",
    input_schema: {
      type: "object",
      properties: {
        descricao: { type: "string", description: "Curta, estilo extrato" },
        valor: { type: "number", description: "Em reais, maior que zero" },
        data: { type: "string", description: "AAAA-MM-DD" },
        categoria: { anyOf: [{ type: "string", enum: CATEGORIAS.map((c) => c.id) }, { type: "null" }], description: "null = o app escolhe pela descrição" },
      },
      required: ["descricao", "valor", "data", "categoria"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "lancar_entrada",
    description: "Lança dinheiro que entrou (venda, Pix recebido, salário).",
    input_schema: {
      type: "object",
      properties: {
        descricao: { type: "string" },
        valor: { type: "number", description: "Em reais, maior que zero" },
        data: { type: "string", description: "AAAA-MM-DD" },
      },
      required: ["descricao", "valor", "data"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "marcar_conta",
    description: "Marca (ou desmarca) uma conta fixa ou parcela de dívida como paga num mês. Busca pelo nome.",
    input_schema: {
      type: "object",
      properties: {
        nome: { type: "string", description: "Nome ou parte do nome da conta (ex.: condomínio, aluguel, empréstimo)" },
        mes: { type: "string", description: "AAAA-MM" },
        pago: { type: "boolean" },
      },
      required: ["nome", "mes", "pago"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "apagar_lancamento",
    description: "Apaga um gasto ou entrada pelo id (para desfazer um lançamento errado).",
    input_schema: {
      type: "object",
      properties: { tipo: { type: "string", enum: ["gasto", "entrada"] }, id: { type: "integer" } },
      required: ["tipo", "id"],
      additionalProperties: false,
    },
    strict: true,
  },
];

const brl = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
const sem = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

async function executar(nome: string, input: any, env: AssistEnv, resumir: Resumidor, feitos: Feito[]): Promise<string> {
  if (nome === "resumo_mes") {
    if (!MES.test(input.mes)) return "Mês inválido.";
    const d = await resumir(input.mes);
    const porCat: Record<string, number> = {};
    for (const a of d.avulsos) porCat[a.categoria] = (porCat[a.categoria] || 0) + a.valor;
    return JSON.stringify({
      mes: d.mes,
      caixa: d.caixa,
      gastos_por_categoria: Object.entries(porCat).map(([k, v]) => ({ categoria: CATEGORIAS.find((c) => c.id === k)?.nome ?? k, total: Math.round(v * 100) / 100 })).sort((a, b) => b.total - a.total),
      contas_fixas: d.custos.map((c: any) => ({ nome: c.item, valor: c.valor, dia: c.dia, paga: c.pago, trabalho: c.grupo === "operacao" })),
      parcelas_do_mes: d.parcelas.map((p: any) => ({ nome: p.descricao, valor: p.valor, dia: p.dia, paga: p.pago, parcela: `${p.n}/${p.parcelas}` })),
      dividas_em_aberto: d.dividas.filter((x: any) => x.falta > 0).map((x: any) => ({ nome: x.descricao, falta: x.falta, plano: x.inicio ? `${x.parcelas}x desde ${x.inicio}` : "sem plano" })),
      entradas: d.entradas.length,
    });
  }

  if (nome === "listar_gastos") {
    if (!MES.test(input.mes)) return "Mês inválido.";
    const d = await resumir(input.mes);
    const b = input.busca ? sem(input.busca) : "";
    const lista = d.avulsos.filter((a: any) => (!input.categoria || a.categoria === input.categoria) && (!b || sem(a.descricao).includes(b)));
    const total = lista.reduce((s: number, a: any) => s + a.valor, 0);
    return JSON.stringify({ quantidade: lista.length, total: Math.round(total * 100) / 100, gastos: lista.slice(0, 40).map((a: any) => ({ id: a.id, data: a.data, descricao: a.descricao, valor: a.valor, categoria: a.categoria })) });
  }

  if (nome === "lancar_gasto" || nome === "lancar_entrada") {
    const descricao = String(input.descricao || "").trim().slice(0, 80);
    const valor = Number(input.valor);
    if (!descricao || !DATA.test(String(input.data)) || !Number.isFinite(valor) || valor <= 0 || valor > 1e7) return "Dados inválidos: preciso de descrição, valor maior que zero e data AAAA-MM-DD.";
    if (nome === "lancar_entrada") {
      const r = await env.DB.prepare("INSERT INTO entradas (data, descricao, valor) VALUES (?, ?, ?)").bind(input.data, descricao, valor).run();
      const id = Number(r.meta.last_row_id);
      feitos.push({ tipo: "entrada", id, texto: `Entrada ${descricao} ${brl(valor)}` });
      return `Entrada lançada (id ${id}).`;
    }
    const cat = categoriaValida(input.categoria) ?? categorizar(descricao);
    const r = await env.DB.prepare("INSERT INTO avulsos (data, grupo, descricao, valor, categoria) VALUES (?, ?, ?, ?, ?)").bind(input.data, grupoDa(cat), descricao, valor, cat).run();
    const id = Number(r.meta.last_row_id);
    const nomeCat = CATEGORIAS.find((c) => c.id === cat)!.nome;
    feitos.push({ tipo: "gasto", id, texto: `Gasto ${descricao} ${brl(valor)} · ${nomeCat}` });
    return `Gasto lançado (id ${id}) em ${nomeCat}.`;
  }

  if (nome === "marcar_conta") {
    if (!MES.test(input.mes)) return "Mês inválido.";
    const d = await resumir(input.mes);
    const alvo = sem(String(input.nome));
    const fixas = d.custos.filter((c: any) => sem(c.item).includes(alvo));
    const parcs = d.parcelas.filter((p: any) => sem(p.descricao).includes(alvo));
    const achados = [...fixas.map((c: any) => ({ t: "fixo", id: c.id, nome: c.item })), ...parcs.map((p: any) => ({ t: "parc", id: p.id, nome: p.descricao }))];
    if (!achados.length) return `Nenhuma conta com "${input.nome}" em ${input.mes}. Contas do mês: ${[...d.custos.map((c: any) => c.item), ...d.parcelas.map((p: any) => p.descricao)].join(", ")}.`;
    if (achados.length > 1) return `Mais de uma conta bate: ${achados.map((a) => a.nome).join(", ")}. Pergunte qual.`;
    const a = achados[0];
    const q = a.t === "fixo"
      ? (input.pago ? "INSERT OR IGNORE INTO pagos (mes, custo_id) VALUES (?, ?)" : "DELETE FROM pagos WHERE mes = ? AND custo_id = ?")
      : (input.pago ? "INSERT OR IGNORE INTO pagos_parc (mes, parc_id) VALUES (?, ?)" : "DELETE FROM pagos_parc WHERE mes = ? AND parc_id = ?");
    await env.DB.prepare(q).bind(input.mes, a.id).run();
    feitos.push({ tipo: "pago", texto: `${a.nome} ${input.pago ? "marcada como paga" : "voltou pra a pagar"}` });
    return `${a.nome}: ${input.pago ? "paga" : "a pagar"} em ${input.mes}.`;
  }

  if (nome === "apagar_lancamento") {
    const tabela = input.tipo === "entrada" ? "entradas" : "avulsos";
    const r = await env.DB.prepare(`DELETE FROM ${tabela} WHERE id = ?`).bind(Number(input.id)).run();
    if (!r.meta.changes) return "Não achei esse lançamento.";
    feitos.push({ tipo: "apagado", texto: `${input.tipo === "entrada" ? "Entrada" : "Gasto"} apagado` });
    return "Apagado.";
  }

  return "Ferramenta desconhecida.";
}

// Audio (base64) -> texto, Whisper no Workers AI.
export async function transcrever(env: AssistEnv, audioB64: string): Promise<string> {
  const r = (await env.AI.run("@cf/openai/whisper-large-v3-turbo" as any, { audio: audioB64, language: "pt", vad_filter: true } as any)) as { text?: string };
  return (r.text || "").trim();
}

type Turno = { role: "user" | "assistant"; content: string };

export async function conversar(env: AssistEnv, resumir: Resumidor, historico: Turno[], texto: string): Promise<{ resposta: string; feitos: Feito[] }> {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const hoje = hojeSP();
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...historico.slice(-20).map((t) => ({ role: t.role, content: t.content })),
    { role: "user", content: texto },
  ];
  const feitos: Feito[] = [];
  const system = `${SISTEMA}\n\nHoje é ${hoje} (mês ${hoje.slice(0, 7)}). Categorias: ${CATEGORIAS.map((c) => `${c.id} = ${c.nome}`).join("; ")}.`;

  for (let volta = 0; volta < 8; volta++) {
    const r = await client.beta.messages.create({
      model: MODELO,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      system,
      tools: FERRAMENTAS,
      messages,
    } as any);
    if (r.stop_reason === "refusal") return { resposta: "Não consegui responder isso. Tenta falar de outro jeito?", feitos };
    if (r.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: r.content as any }); continue; }
    const usos = r.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (r.stop_reason !== "tool_use" || !usos.length) {
      const resposta = r.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join(" ").trim();
      return { resposta: resposta || "Feito.", feitos };
    }
    messages.push({ role: "assistant", content: r.content as any });
    const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of usos) {
      try {
        resultados.push({ type: "tool_result", tool_use_id: u.id, content: await executar(u.name, u.input, env, resumir, feitos) });
      } catch (e) {
        resultados.push({ type: "tool_result", tool_use_id: u.id, content: `Erro: ${(e as Error).message}`, is_error: true });
      }
    }
    messages.push({ role: "user", content: resultados });
  }
  return { resposta: "Me perdi aqui. Pode repetir?", feitos };
}
