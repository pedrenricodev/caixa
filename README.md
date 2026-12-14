# Caixa: seu app de finanças pessoais

Um app simples pra saber, todo mês, **quanto entrou, quanto saiu e quanto sobrou**.
Roda de graça na sua própria conta da Cloudflare, abre no celular como um app de verdade
e só você entra (tem senha).

![Tela do Caixa](docs/tela.jpg)

- **Visão do mês:** entrou, saiu, sobra e quanto ainda falta pagar.
- **Contas fixas:** aluguel, internet, assinaturas. Você marca como paga e o app avisa o que está atrasado.
- **Gastos e entradas:** lança na mão, em segundos, pelo botão **+**.
- **Categorias:** o app adivinha a categoria pela descrição (iFood vira "Comida fora", Uber vira "Transporte"). Dá pra trocar.
- **Dívidas e parcelamentos:** quantas parcelas faltam e quanto falta pagar no total.
- **Fechamento:** quanto foi trabalho, quanto foi custo de vida, onde dava pra economizar e os gastos "formiguinha".
- **Assistente de voz (opcional):** você fala "gastei 80 no posto" e ele lança. Pergunta "quanto sobrou esse mês?" e ele responde.
- **Banco automático (opcional):** puxa as transações da sua conta via Open Finance (Meu Pluggy, grátis pra uso pessoal).
- Tema claro e escuro.

Seus dados ficam **no seu banco de dados, na sua conta**. Ninguém mais vê, nem quem fez o app.

---

## Do que você precisa

1. Um computador (Mac, Windows ou Linux).
2. O **Node.js** instalado: baixe a versão LTS em https://nodejs.org e instale como qualquer programa.
3. Uma conta grátis na **Cloudflare**: https://dash.cloudflare.com/sign-up

Não precisa saber programar. São uns 10 comandos copiados e colados, uns 15 minutos.

> **Atalho:** se você usa o Claude Code, abra ele dentro da pasta do projeto e diga:
> *"Leia o README e instale esse app na minha conta da Cloudflare, me guiando nos passos que precisam de mim."*

---

## Instalação, passo a passo

Abra o **Terminal** (no Mac: Cmd + Espaço, digite "Terminal"; no Windows: "PowerShell").
Cada bloco abaixo é um comando: copie, cole no Terminal e aperte Enter.

### 1. Baixe o projeto

Clique no botão verde **Code** aqui no GitHub e depois em **Download ZIP**. Descompacte e entre na pasta pelo Terminal:

```bash
cd ~/Downloads/caixa-main
```

(Se você usa git: `git clone` deste repositório e `cd` na pasta.)

### 2. Instale as dependências

```bash
npm install
```

### 3. Entre na sua conta da Cloudflare

```bash
npx wrangler login
```

Vai abrir o navegador. Clique em **Allow** e volte pro Terminal.

### 4. Crie o banco de dados

```bash
npx wrangler d1 create caixa
```

O comando mostra um bloco com `database_id = "..."`. Copie esse código (um monte de letras e números com traços),
abra o arquivo **wrangler.toml** num editor de texto e cole no lugar de `COLE-AQUI-O-ID-DO-SEU-BANCO`.
Se o comando perguntar se pode adicionar sozinho ao arquivo de configuração, pode dizer que sim, mas confira
se ficou só um bloco `[[d1_databases]]` com o id certo.

Aproveite que o arquivo está aberto e troque `NOME = "Você"` pelo seu nome. Salve.

### 5. Monte as tabelas (e, se quiser, algumas contas de exemplo)

```bash
npx wrangler d1 execute caixa --remote --file schema.sql
```

Opcional, pra tela não abrir vazia (dá pra apagar tudo depois com um botão no app):

```bash
npx wrangler d1 execute caixa --remote --file seed-exemplo.sql
```

### 6. Publique

```bash
npx wrangler deploy
```

No fim aparece o endereço do seu app, algo como `https://caixa.SEU-USUARIO.workers.dev`. Guarde.

### 7. Crie sua senha

```bash
npx wrangler secret put CAIXA_SENHA
```

Digite a senha que você quer usar pra entrar no app (ela não aparece na tela enquanto digita) e aperte Enter.

Agora a chave que protege o login. Gere um texto aleatório:

```bash
openssl rand -hex 32
```

(No Windows, se não tiver `openssl`, invente um texto longo e aleatório, tipo 40 letras e números misturados.)

E grave:

```bash
npx wrangler secret put SESSAO_SEGREDO
```

Cole o texto gerado e aperte Enter.

### 8. Pronto

Abra o endereço do passo 6, entre com sua senha e comece:

1. Se carregou os exemplos, apague no aviso "Ainda tem contas de exemplo" (botão **Apagar exemplos**).
2. Cadastre suas contas fixas (aluguel, internet...).
3. Lance o que entrou no mês e os gastos.

**Instalar no celular:** abra o endereço no celular e entre.
- iPhone (Safari): botão de compartilhar, **Adicionar à Tela de Início**.
- Android (Chrome): menu de três pontinhos, **Instalar app** ou **Adicionar à tela inicial**.

---

## Extras (opcionais)

### Assistente de voz

Usa o Claude (da Anthropic) pra conversar e o Workers AI da Cloudflare pra entender o áudio.

1. Crie uma chave em https://console.anthropic.com (é pago por uso, precisa colocar crédito).
2. Grave no app:

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

Pronto: o botão **Assistente** começa a funcionar. Ele lança gastos e entradas, marca contas como pagas
e responde dúvidas com os números do app. Cada lançamento tem **Desfazer**.

O modelo fica no começo de `src/assistente.ts` (`const MODELO = ...`). O padrão é o mais capaz; se quiser gastar menos,
troque por um modelo menor da Anthropic e rode `npx wrangler deploy` de novo.

### Banco automático (Open Finance, via Meu Pluggy)

Puxa as transações da sua conta corrente às 8h e às 19h, sem lançar nada duas vezes.

1. Crie uma conta em https://meu.pluggy.ai e conecte o seu banco.
2. Em https://dashboard.pluggy.ai, crie uma aplicação e pegue o **Client ID**, o **Client Secret**
   e o **Item ID** da conexão do seu banco.
3. Grave os três:

```bash
npx wrangler secret put PLUGGY_CLIENT_ID
npx wrangler secret put PLUGGY_CLIENT_SECRET
npx wrangler secret put PLUGGY_ITEM_ID
```

Em **Ajustes** aparece o status e o botão **Sincronizar agora**. A primeira vez puxa os últimos 15 dias.

Cada banco escreve o extrato de um jeito. As regras que transformam "PIX ENVIADO PARA FULANO LTDA" em
"Pix Fulano" ficam em `src/pluggy.ts` (função `classificar`) e as categorias em `src/calc.ts` (`REGRAS`).
Ajuste do seu jeito.

### Importar extrato de uma vez

Pra jogar um mês inteiro de uma vez (por exemplo, a partir de um extrato que você pediu pro Claude organizar):

```bash
npx wrangler secret put INGEST_TOKEN
```

Invente um token e mande um POST:

```bash
curl -X POST https://SEU-APP.workers.dev/api/importar \
  -H "content-type: application/json" -H "x-ingest-token: SEU-TOKEN" \
  -d '{"entradas":[{"data":"2026-12-05","descricao":"Salário","valor":5000}],
       "gastos":[{"data":"2026-12-06","descricao":"Mercado","valor":230,"categoria":"mercado"}]}'
```

Até 500 linhas por vez. Não confere repetidos: não mande o mesmo mês duas vezes.
Categorias válidas: `anuncios`, `ferramentas`, `equipe`, `comida`, `compras`, `lazer`, `mercado`,
`transporte`, `pessoas`, `cartao`, `dividas`, `outros`.

### Domínio próprio

Se você tem um domínio na Cloudflare, adicione no `wrangler.toml`:

```toml
routes = [
  { pattern = "financas.seudominio.com.br", custom_domain = true }
]
```

E rode `npx wrangler deploy` de novo.

---

## Atualizar e mexer

- Mudou algo? `npx wrangler deploy` publica de novo. Seus dados continuam no banco.
- Trocou de computador? Baixe o projeto de novo, rode `npm install` e `npx wrangler login`, e use o mesmo `wrangler.toml` (com o seu `database_id`).

**Rodar no seu computador, sem publicar:**

```bash
cp .dev.vars.exemplo .dev.vars
npx wrangler d1 execute caixa --local --file schema.sql
npx wrangler d1 execute caixa --local --file seed-exemplo.sql
npm run dev
```

Abra http://localhost:8787 e entre com a senha `local`. Esse banco local é separado do publicado.

**Testes:** `npm test`.

## Como é feito

- `src/worker.ts`: o servidor (Cloudflare Worker): login, API e as páginas.
- `src/app.html`: a tela inteira, num arquivo só (HTML, CSS e JavaScript, sem framework).
- `src/calc.ts`: a conta do mês, parcelas e categorias.
- `src/assistente.ts`: o assistente de voz.
- `src/pluggy.ts`: a sincronização com o banco.
- `schema.sql`: as tabelas do banco (Cloudflare D1, que é SQLite).

O plano grátis da Cloudflare dá e sobra pra uso pessoal. O assistente de voz é a única parte que custa
(os créditos da Anthropic).

## Segurança

- O app pede senha e guarda o login num cookie assinado por 180 dias. Use uma senha forte.
- Senhas e chaves ficam como *secrets* na Cloudflare, nunca no código. Não coloque nenhuma no `wrangler.toml`.
- O endereço `workers.dev` é público (protegido pela senha). Se quiser, desligue ele depois de pôr um domínio próprio
  (`workers_dev = false` no `wrangler.toml`).

## Licença

MIT. Use, mude e compartilhe à vontade.
