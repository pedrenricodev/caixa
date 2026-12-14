-- Banco do Caixa. Rode uma vez: npx wrangler d1 execute caixa --remote --file schema.sql

-- Contas que se repetem todo mês (aluguel, internet, assinaturas).
CREATE TABLE IF NOT EXISTS custos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  grupo TEXT NOT NULL CHECK (grupo IN ('operacao', 'pessoal')),  -- operacao = trabalho
  item TEXT NOT NULL,
  valor REAL NOT NULL,
  dia INTEGER,                  -- dia de vencimento, 1 a 31
  exemplo INTEGER NOT NULL DEFAULT 0,
  inicio TEXT                   -- AAAA-MM: só conta a partir deste mês (NULL = sempre)
);

-- Conta fixa marcada como paga num mês.
CREATE TABLE IF NOT EXISTS pagos (
  mes TEXT NOT NULL,
  custo_id INTEGER NOT NULL,
  PRIMARY KEY (mes, custo_id)
);

-- Gasto que aconteceu uma vez.
CREATE TABLE IF NOT EXISTS avulsos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  data TEXT NOT NULL,           -- AAAA-MM-DD
  grupo TEXT NOT NULL CHECK (grupo IN ('operacao', 'pessoal')),
  descricao TEXT NOT NULL,
  valor REAL NOT NULL,
  categoria TEXT,               -- NULL = sai da descrição (src/calc.ts categorizar)
  externo TEXT                  -- id da transação no banco (Pluggy): evita lançar duas vezes
);

-- Dinheiro que entrou.
CREATE TABLE IF NOT EXISTS entradas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  data TEXT NOT NULL,           -- AAAA-MM-DD
  descricao TEXT NOT NULL,
  valor REAL NOT NULL,
  externo TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS avulsos_externo ON avulsos(externo);
CREATE UNIQUE INDEX IF NOT EXISTS entradas_externo ON entradas(externo);

-- Dívidas e parcelamentos: N parcelas mensais a partir de inicio (AAAA-MM).
-- inicio NULL = ainda sem plano. valor_primeira quando a 1ª parcela é diferente (ex.: entrada de acordo).
CREATE TABLE IF NOT EXISTS parcelamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  descricao TEXT NOT NULL,
  valor_parcela REAL NOT NULL,
  valor_primeira REAL,
  parcelas INTEGER NOT NULL DEFAULT 1,
  inicio TEXT,
  dia INTEGER,
  nota TEXT
);

-- Parcela marcada como paga num mês.
CREATE TABLE IF NOT EXISTS pagos_parc (
  mes TEXT NOT NULL,
  parc_id INTEGER NOT NULL,
  PRIMARY KEY (mes, parc_id)
);

-- Configurações soltas (ex.: resultado da última sincronização com o banco).
CREATE TABLE IF NOT EXISTS config (
  chave TEXT PRIMARY KEY,
  valor TEXT
);
