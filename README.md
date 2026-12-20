# Vértice — plataforma de comércio e renda compartilhada

Aplicação web responsiva/PWA com vitrine pública, cadastro de vendedores, ofertas digitais e locais, pedidos de contato, checkout Mercado Pago, comissão da plataforma, destaque pago de ofertas e painel administrativo.

> **Estado do projeto:** o código-fonte e a estrutura de backend estão implementados. A aplicação ainda não está publicada na sua conta Cloudflare e não pode processar pagamentos reais até que você crie os recursos Cloudflare, configure as credenciais do Mercado Pago, conclua a habilitação do modelo marketplace e faça os testes de produção. Não há como fabricar credenciais, aprovar uma conta ou confirmar uma venda sem o provedor.

## 1. Fontes de receita

1. **Produtos próprios:** o administrador publica e vende e-books, arquivos, modelos, aplicativos e outros bens digitais. O arquivo é armazenado em bucket privado R2 e só é liberado após o webhook confirmar pagamento aprovado.
2. **Comissão de vendas de terceiros:** o vendedor conecta a própria conta Mercado Pago por OAuth. O checkout usa o token do vendedor e envia `marketplace_fee` com a comissão da Vértice. A configuração inicial é 8% (`PLATFORM_FEE_BPS=800`), com limite técnico de 20%.
3. **Impulsionamento:** vendedor pode pagar o preço configurado (inicialmente R$ 9,90) para destacar uma oferta por sete dias. O pagamento vai para a conta da plataforma. Destaque compra visibilidade, não promessa de venda.
4. **Comércio e serviços locais:** a pessoa publica um serviço ou produto físico com cidade, UF e WhatsApp. Compradores podem abrir conversa ou enviar um pedido de contato. Esses contatos ficam no painel do vendedor e **não são contados como vendas pagas**. A transação presencial é combinada e concluída entre as partes.

A aplicação não promete renda mínima, clientes, conversão ou lucro. Resultados dependem de oferta, preço, confiança, divulgação, atendimento e demanda real.

## 2. Arquitetura

- **Cloudflare Workers:** API/backend serverless e lógica do checkout/webhooks.
- **Cloudflare D1:** usuários, sessões, ofertas, contatos, pedidos, estados OAuth e limites de chamadas.
- **Cloudflare R2:** armazenamento privado dos arquivos digitais.
- **Cloudflare Static Assets:** entrega da interface web.
- **Mercado Pago Checkout Pro:** pagamento e split 1:1 para marketplace, condicionado à habilitação do aplicativo e das contas.
- **PWA:** instalável no celular; o cache guarda apenas a estrutura estática. Rotas `/api/*` nunca são cacheadas.

Não há servidor tradicional para manter ligado. Workers é o backend; D1 e R2 são serviços gerenciados separados da execução do Worker.

## 3. O que está implementado

- Cadastro e login; senhas derivadas com PBKDF2; cookie de sessão `HttpOnly`, `Secure` e `SameSite`.
- Papel de administrador reservado ao e-mail definido em `ADMIN_EMAIL` e protegido por código inicial `ADMIN_BOOTSTRAP_CODE`.
- Vitrine pública, busca por texto/cidade e filtros digital/local.
- Publicação de produtos digitais com upload privado; limite padrão 20 MB.
- Publicação de serviços e produtos locais com WhatsApp e formulário de contato.
- Painel de vendedor com pedidos, contatos, ofertas, pausa e reativação.
- Painel administrativo com moderação das ofertas de vendedores.
- Conexão Mercado Pago de cada vendedor por OAuth; tokens criptografados em D1 com AES-GCM e renovação automática quando aplicável.
- Checkout Pro com comissão configurável para ofertas de vendedores conectados.
- Webhook com verificação HMAC da assinatura e consulta do pagamento na API do Mercado Pago antes de marcar pedido como pago.
- Liberação do arquivo apenas depois da confirmação do pagamento.
- Pagamento separado para impulsionar ofertas; webhooks repetidos não renovam o período de destaque.
- Limites de chamadas, validação de origem, cabeçalhos de segurança e mensagens de erro.
- Página de pedido que consulta o backend; não confia apenas no retorno do navegador do checkout.

## 4. Criar os recursos Cloudflare

Instale Node.js LTS e npm em um ambiente compatível, depois abra esta pasta no terminal:

```bash
npm install
npx wrangler login
```

Crie o banco D1:

```bash
npx wrangler d1 create vertice-db
```

O comando mostrará um `database_id`. Abra `wrangler.jsonc` e substitua o valor de exemplo `00000000-0000-4000-8000-000000000001` pelo ID real retornado.

Crie o bucket R2:

```bash
npx wrangler r2 bucket create vertice-files
```

O `bucket_name` já está definido em `wrangler.jsonc` como `vertice-files`. Se você escolher outro nome, altere-o no arquivo.

Aplique a estrutura do banco remoto:

```bash
npx wrangler d1 migrations apply DB --remote
```

Faça o primeiro deploy:

```bash
npm run deploy
```

O Cloudflare mostrará a URL pública do Worker, normalmente terminando em `.workers.dev`. Abra-a uma vez e confirme que a página carrega. O endpoint `/api/health` deve responder com `{"ok":true,...}`.

## 5. Configurar segredos do Worker

**Não coloque tokens ou senhas no `wrangler.jsonc`, no frontend, no GitHub ou no README.** Configure-os como secrets do Worker.

Gere duas chaves fortes localmente:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Use uma saída para `SESSION_SECRET` e outra para `TOKEN_ENCRYPTION_KEY`. A chave `TOKEN_ENCRYPTION_KEY` deve ter exatamente 32 bytes antes da codificação base64url.

Cadastre os segredos (o terminal pedirá o valor de cada um):

```bash
npx wrangler secret put ADMIN_EMAIL
npx wrangler secret put ADMIN_BOOTSTRAP_CODE
npx wrangler secret put SESSION_SECRET
npx wrangler secret put TOKEN_ENCRYPTION_KEY
npx wrangler secret put PUBLIC_APP_URL
```

Em `PUBLIC_APP_URL`, informe a URL HTTPS exata do seu Worker, sem barra no final, por exemplo `https://vertice-plataforma.SUA-CONTA.workers.dev`.

Depois configure as credenciais do aplicativo Mercado Pago:

```bash
npx wrangler secret put MP_CLIENT_ID
npx wrangler secret put MP_CLIENT_SECRET
npx wrangler secret put MP_WEBHOOK_SECRET
```

Alternativamente, o administrador pode informar `MP_ACCESS_TOKEN` e `MP_USER_ID` como secrets para usar uma credencial própria estática. O fluxo recomendado é OAuth, que permite conectar e renovar a autorização da conta do administrador e dos vendedores.

Faça deploy novamente após alterar segredos ou variáveis:

```bash
npm run deploy
```

### Criar a conta de administrador

1. Abra a aplicação publicada.
2. Cadastre-se usando exatamente o endereço salvo em `ADMIN_EMAIL`.
3. Informe o valor de `ADMIN_BOOTSTRAP_CODE` no campo de código do proprietário.
4. Acesse o painel e conecte a conta Mercado Pago do administrador.
5. Depois que a conta de administrador estiver criada, remova o segredo de bootstrap do ambiente:

```bash
npx wrangler secret delete ADMIN_BOOTSTRAP_CODE
```

A conta criada continua sendo administradora; a remoção do código impede que ele seja reutilizado.

## 6. Configurar Mercado Pago para marketplace

A plataforma usa o modelo **Split de Pagamentos 1:1 / Marketplace** do Mercado Pago. Não basta criar um token de checkout comum: a aplicação e a conta precisam estar aptas a operar esse modelo.

1. Entre no painel de desenvolvedores do Mercado Pago e crie/configure uma aplicação do tipo marketplace com Checkout Pro e Split 1:1.
2. Cadastre como URL de redirecionamento exatamente:

   `https://SEU-DOMINIO/api/mp/callback`

3. Configure o webhook de pagamentos para:

   `https://SEU-DOMINIO/api/webhooks/mercadopago`

4. Copie a chave secreta de assinatura do webhook para `MP_WEBHOOK_SECRET`.
5. Configure `MP_CLIENT_ID` e `MP_CLIENT_SECRET` como secrets do Worker.
6. Faça login como administrador, abra o painel e conecte a conta recebedora.
7. Peça a cada vendedor que conecte a própria conta Mercado Pago antes de habilitar checkout online.
8. Faça compras de teste com contas e credenciais de teste, valide confirmação, cancelamento, reembolso e entrega de arquivo; só depois mude para produção.

O retorno do comprador ao site não confirma o pagamento. A Vértice espera o webhook assinado e consulta a API de pagamentos para verificar o estado real antes de liberar o arquivo.

**Limitações importantes do Split 1:1:** o Mercado Pago documenta que o modelo depende de saldo disponível entre contas Mercado Pago e não permite tratar a divisão como transferência para instituições financeiras externas. Tarifas do processador e reembolsos também afetam o resultado; em determinadas situações, a parte do vendedor no reembolso depende de haver saldo na conta dele. Confira as regras e habilitação aplicáveis à sua conta antes de operar.

### Testes e PKCE

- `MP_TEST_MODE` fica em `false` por padrão. Altere para `true` em `wrangler.jsonc` apenas durante o fluxo de credenciais de teste/sandbox; reverta para `false` antes de produção.
- `MP_PKCE_ENABLED` fica em `false`. Só altere para `true` se PKCE estiver habilitado/configurado na aplicação Mercado Pago. Depois faça deploy.
- A URL `redirect_uri` cadastrada no painel precisa corresponder exatamente à URL gerada pela aplicação.

## 7. Ajustar a monetização

As variáveis ficam em `wrangler.jsonc`:

```jsonc
"PLATFORM_FEE_BPS": "800",      // 800 pontos-base = 8%
"MAX_UPLOAD_MB": "20",          // limite do upload digital
"BOOST_PRICE_CENTS": "990",     // R$ 9,90
"BOOST_DAYS": "7",               // dias de destaque
"MP_TEST_MODE": "false",
"MP_PKCE_ENABLED": "false"
```

- A comissão incide em vendas elegíveis de vendedores conectados; o administrador não paga comissão para si próprio.
- O valor enviado em `marketplace_fee` é fixo por preferência, calculado pela Vértice a partir do preço anunciado e da porcentagem configurada.
- O destaque é uma cobrança separada recebida pela conta da plataforma; não é comissão de venda.
- Pedidos de contato para serviços locais são leads. O código não cobra comissão automática sobre uma venda presencial combinada fora do checkout.
- Não anuncie taxa, prazo ou benefício diferente do que estiver configurado e efetivamente oferecido.

## 8. Itens obrigatórios antes de abrir ao público

Os arquivos `public/termos.html` e `public/privacidade.html` são **modelos iniciais**, não aprovação jurídica. Antes de operar, revise e substitua todos os campos entre colchetes e o e-mail de suporte no rodapé de `public/index.html`.

Também faltam processos operacionais que não devem ser ignorados em uma operação comercial pública:

- verificação de e-mail e recuperação segura de senha;
- política operacional de reembolso, chargeback, fraude e atendimento;
- verificação de identidade/regularidade dos vendedores quando exigida pelo provedor ou pela legislação;
- canal para denúncia e remoção rápida de ofertas ilegais ou enganosas;
- regras de retenção/exclusão de dados, atendimento aos direitos LGPD e gestão de incidentes;
- revisão contábil/tributária do modelo de comissão e das receitas próprias;
- validação jurídica dos termos, privacidade, relação de consumo e responsabilidades do marketplace.

O painel atual permite moderação básica de anúncios. Ele não substitui uma equipe de atendimento, análise de fraude, contabilidade ou assessoria jurídica.

## 9. Testar localmente

Crie um arquivo `.dev.vars` na raiz (não o envie ao Git) com valores de desenvolvimento para as mesmas variáveis secretas. Para o D1 local:

```bash
npx wrangler d1 migrations apply DB --local
npm run dev
```

Abra a URL local mostrada pelo Wrangler. Para testar checkout, use as credenciais e contas de teste fornecidas pelo Mercado Pago. Não use token de produção em desenvolvimento.

## 10. Publicar atualizações

```bash
npm install
npx wrangler d1 migrations apply DB --remote
npm run deploy
```

Ao mudar o esquema, crie uma nova migração numerada em `migrations/`. Não edite uma migração já aplicada em produção.

## 11. Arquivos principais

```text
src/index.js                 API Worker e regras de negócio
migrations/0001_initial.sql  esquema inicial do D1
public/index.html            vitrine e interface principal
public/app.js                interação e painel
public/styles.css            identidade visual responsiva
public/pedido.html/js         consulta de pedido e entrega
public/termos.html           modelo inicial dos termos
public/privacidade.html      modelo inicial da privacidade
wrangler.jsonc               bindings e configuração Worker
```

## Documentação oficial consultada

- Cloudflare Workers / Wrangler: https://developers.cloudflare.com/workers/
- Cloudflare D1 migrations: https://developers.cloudflare.com/d1/reference/migrations/
- Mercado Pago Split 1:1: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace
- Mercado Pago OAuth: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/additional-content/security/oauth/creation
- Mercado Pago Webhooks: https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/additional-settings/optional-notifications
