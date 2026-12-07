# Kronos — Backend

[![CI](https://github.com/biafranco/kronos_back/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/biafranco/kronos_back/actions/workflows/ci.yml)
[![Coverage](https://codecov.io/gh/biafranco/kronos_back/branch/master/graph/badge.svg)](https://codecov.io/gh/biafranco/kronos_back)
[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=biafranco_kronos_back&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=biafranco_kronos_back)

API do Kronos, construída com NestJS, Fastify, TypeScript, Prisma e PostgreSQL. Módulos de tarefas, agenda, hábitos, metas, IA (Free-LLM Router), Keycloak e WhatsApp Cloud API oficial em modo de teste.

## Arquitetura e execução local

O NestJS expõe a API sob `/api`; serviços de domínio usam Prisma e PostgreSQL. O Keycloak autentica por OIDC. A IA encaminha chamadas ao Router configurado; o WhatsApp usa a Cloud API de teste e permanece desativado quando `WHATSAPP_ENABLED=false`.

Requisitos: Node `22.23.5`, pnpm `12.23.0` e PostgreSQL para executar a aplicação. Copie `.env.example` para `.env`, configure somente valores locais e instale:

```bash
pnpm install --frozen-lockfile
pnpm exec prisma validate
pnpm exec prisma generate
pnpm start:dev
```

O build também executa `prisma generate` antes do NestJS. O `prisma.config.ts` aponta para o diretório versionado `prisma/schema`; não versione `node_modules/.prisma` nem dependa do postinstall para gerar o client.

## Testes e qualidade

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm test:cov
pnpm build
```

Os testes HTTP substituem PostgreSQL, Keycloak, provedores de IA e Meta por doubles locais; não precisam de credenciais externas. Para validar Prisma, use um `DATABASE_URL` local/de teste. O relatório LCOV está em `coverage/lcov.info`; a cobertura inicial é registrada na primeira execução do CI/Codecov, sem thresholds artificiais.

## CI/CD e release

GitHub Actions verifica pushes e PRs para `master` com instalação congelada, Prisma, lint, tipagem, testes unitários e HTTP, LCOV e build. Codecov e SonarCloud usam secrets em execuções confiáveis. PRs externos e do Dependabot exercitam os checks locais; toda promoção executa as verificações completas e aguarda o Quality Gate. A cobertura deve progredir por domínio e código novo.

Mantenha `autoDeployTrigger: off` no Render. No GitHub, configure o ambiente `production` com reviewers e restrição a `master`, a variável `RENDER_SERVICE_ID` e o secret `RENDER_API_KEY`. Mantenha credenciais de produção indisponíveis até configurar a aprovação. Se o plano ou a visibilidade impedir reviewers, deixe a promoção desabilitada até existir aprovação equivalente. Dispare manualmente em `master` com o SHA revisado. Após CI e aprovação, o job aguarda o deploy Render ficar live e confere o commit retornado. Render usa o Node versionado e Corepack para selecionar o pnpm do manifesto. Configure `CORS_ORIGIN` com origens exatas. `/api` permanece um check de liveness HTTP.

O workflow de migrations é manual, separado, usa `master`, entrada `APPLY` e ambiente protegido `production-migrations`. Deploy e migration compartilham o grupo de concorrência no GitHub. Confira o estado do Render antes de iniciar uma migration, especialmente após timeout, jobs cancelados ou intervenção no painel. Compare schema e histórico do alvo, revise SQL, valide backup e execute somente após aprovação. Para rollback aprovado, selecione o último SHA conhecido que ainda seja compatível com o schema e confirme o resultado no Render. Reversão de aplicação e de banco têm riscos e procedimentos distintos.

Versão SemVer inicial do pacote: `0.1.0`. Atualize o `version` e publique uma tag `vX.Y.Z` em um processo de release aprovado.

<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

```bash
$ pnpm install
```

## Compile and run the project

```bash
# development
$ pnpm run start

# watch mode
$ pnpm run start:dev

# production mode
$ pnpm run start:prod
```

## Run tests

```bash
# unit tests
$ pnpm run test

# e2e tests
$ pnpm run test:e2e

# test coverage
$ pnpm run test:cov
```

## WhatsApp Cloud API de teste

O Kronos usa o número de teste emitido pela Meta. Configure apenas os destinatários de teste e mantenha a conta de teste sem forma de pagamento. O módulo responde a mensagens recebidas dentro da janela de 24 horas, usando texto e botões interativos. O backend reserva até 1.000 tentativas de envio por mês, por número de teste, como proteção adicional. Esse contador mede somente os envios do Kronos. Consulte a [configuração oficial da Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started) e as [regras de cobrança e janela de atendimento](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).

### Configuração local

1. No painel de desenvolvedores da Meta, abra o app com o caso de uso de WhatsApp. Na configuração da API, selecione o número de teste emitido pela Meta e cadastre o seu telefone pessoal como destinatário de teste. Anote o ID da conta de mensagens (WABA), o ID do número, o telefone exibido e a versão da Graph API.
2. Complete o `.env` local com as variáveis do [exemplo](.env.example). Use somente dígitos internacionais em `WHATSAPP_TEST_NUMBER` e nos números de `WHATSAPP_TEST_RECIPIENTS`, separados por vírgulas. Use o fuso da WABA em `WHATSAPP_BILLING_TIMEZONE`. Obtenha o token de acesso da configuração da API e o App Secret das configurações do app. Crie um valor aleatório próprio para o token de verificação do webhook. Guarde os três valores somente no backend e mantenha `WHATSAPP_ENABLED=false` até concluir as verificações.
3. Confira o destino de desenvolvimento e o histórico com `pnpm exec prisma migrate status`. Revise a [migração pendente](prisma/migrations/20261202180000_add_whatsapp_integration/migration.sql) e compare-a com o schema de destino antes de aplicá-la. Ela adiciona a fila e campos de vinculação, preserva os registros existentes e torna opcional o telefone até a verificação. As tabelas precisam estar atualizadas para habilitar o canal.
4. Com a configuração completa, habilite o canal e inicie o backend com `pnpm start:dev`. O caminho do webhook é `/api/whatsapp/webhook`, na porta local 3001 por padrão. Para testar com a Meta, encaminhe somente esse caminho por um endpoint HTTPS público de desenvolvimento disponível. Preserve o corpo original e o cabeçalho `X-Hub-Signature-256`. Evite registrar cabeçalhos, corpos e query strings do webhook no proxy.
5. Em Webhooks, informe a URL HTTPS completa e o mesmo token de verificação do backend. Assine o campo `messages` para a WABA de teste. O GET deve devolver o desafio como texto puro. Os POSTs precisam da assinatura HMAC SHA-256 emitida pela Meta. Veja a [configuração oficial de webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/).

### Validação

- **Local sem credenciais** — execute `pnpm test` e `pnpm test:e2e` no backend. Os testes exercitam assinatura sobre os bytes originais, redelivery, expiração, tentativas, conta não vinculada, isolamento e confirmação idempotente. No frontend, execute `pnpm test` para verificar a aba.
- **Com o número de teste** — entre no app, abra a aba WhatsApp, informe o telefone autorizado e gere um código. Envie `vincular <código>` ao número de teste a partir desse telefone. O código dura dez minutos, permite até cinco tentativas e fica indisponível após o uso. Envie `agenda hoje`, depois `tarefa: Revisar roteiro` e confira a mensagem de cadastro. Peça explicitamente um hábito ou evento com dados completos e confira o registro. Em seguida, peça sugestões de planejamento e rejeite uma pelo botão. Confira a origem `WHATSAPP` na atividade criada e atualize o histórico no app.
- **Desvinculação e falhas** — desvincule no app e confirme que um botão anterior deixou de executar ações e que a conta mantém seu histórico. A fila descarta o conteúdo temporário ao finalizar. Se uma interrupção ocorrer durante o processamento, a mensagem fica sem reenvio automático para evitar efeitos duplicados. Envie uma nova mensagem para repetir a solicitação. Use os [botões de resposta da Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages) como referência do formato.

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ pnpm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Observability

In production applications, observability is essential for understanding how your system behaves, detecting issues early, and maintaining reliable performance.

[NestJS Observe](https://observe.nestjs.com) automatically instruments your NestJS application, giving you deep visibility into your system with minimal setup:

- **Distributed tracing:** Follow requests across services and understand how they flow through your system.
- **Waterfall analysis:** Visualize request execution and identify slow operations, bottlenecks, and unexpected delays.
- **Performance analysis:** Analyze application performance in real time and quickly pinpoint areas that need optimization.
- **Metrics:** Track key application and infrastructure metrics to understand system health and performance trends.
- **Logging:** Centralize and correlate logs with traces and other telemetry to make debugging easier.
- **Error tracking:** Detect errors quickly and investigate their root causes with the surrounding context.
- **SLA monitoring:** Track service-level objectives and identify when your application is approaching or exceeding defined thresholds.
- **Alarms and alerts:** Set up alerts for critical errors, performance degradation, SLA violations, and other anomalies so your team can react quickly.

To add it to this project, run this and approve the code it prints at [observe.nestjs.com/link](https://observe.nestjs.com/link) - signing up for free if you have no account:

```bash
$ npx @nestjs/observe link
```

It installs `@nestjs/observe`, wires it into `AppModule` and `main.ts`, and writes the app key and secret into `.env`, which every `nest start` script (`start`, `start:dev`, `start:debug`) then loads. In production, set `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` in the environment instead.

Or do it by hand:

```bash
$ pnpm install @nestjs/observe
```

Then follow the [setup guide](https://docs.nestjs.com/observability/sdk) - it takes a single import and an app key.

The free plan needs no payment details and covers 300,000 events a month. You can also browse the [live demo](https://www.observe-demo.nestjs.com/dashboard) first - the whole dashboard over a busy service's data, with nothing to install.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Auto-instrument your application with [NestJS Observe](https://observe.nestjs.com). Distributed tracing, metrics, and logging made easy. Error tracking and performance monitoring for your NestJS applications.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
# Autenticação e tema Kronos no Keycloak

O frontend usa `keycloak-js@26.2.5` e preserva OIDC Authorization Code com PKCE S256. A configuração do servidor Keycloak não está versionada neste workspace; por isso, a versão do servidor em execução e os ajustes do realm ainda precisam ser confirmados no ambiente. O tema versionado usa `keycloak.v2` (Keycloak 26+) e está em `keycloak/themes/kronos`.

Crie `kronos_front/.env.local` a partir do exemplo `kronos_front/.env.example`. O ID do cliente público deve ser o cliente OIDC do frontend, sem client secret.

## Incorporar o tema à imagem

No diretório `kronos_back`, construa a imagem quando for preparar o ambiente (esta etapa não faz deploy):

```bash
docker build --build-arg KEYCLOAK_VERSION=26.2.5 \
  -f keycloak/Dockerfile -t kronos-keycloak .
```

O Dockerfile parte da imagem oficial, copia o tema para `/opt/keycloak/themes/kronos` e executa `kc.sh build`. A imagem deve ser iniciada com a configuração de banco, hostname e administração já adotada pelo ambiente. Não coloque senhas de bootstrap ou credenciais no Dockerfile nem no repositório.

## Ativar no realm

No Admin Console do realm utilizado pela API (`KEYCLOAK_ISSUER`, atualmente documentado no exemplo como `kronos`):

1. Em **Realm settings → Login**, habilite **User registration**, **Login with email** e **Forgot password**. Mantenha `Email as username` desligado se o login também deve aceitar nome de usuário.
2. Habilite a internacionalização do realm, defina `pt-BR` como idioma padrão e idioma suportado.
3. Em **Realm settings → Themes**, selecione `kronos` como **Login theme**.
4. Em **Realm settings → User profile → Attributes**, configure `firstName` com o rótulo **Nome completo** e obrigatório; `username` e `email` obrigatórios; `lastName` oculto no cadastro ou opcional. O formulário herdado do Keycloak mantém confirmação de senha e exibe as regras configuradas no password policy.
5. Defina a política de senha do realm. O tema apresenta os validadores que o Keycloak aplicar durante o cadastro; não há validação paralela no frontend.
6. Configure SMTP real em **Realm settings → Email** antes de prometer recuperação por e-mail. A tela utiliza o fluxo real `reset-credentials` do Keycloak; sem SMTP, o Kronos não simula envio e o Keycloak exibirá o resultado da configuração.
7. No cliente web, mantenha **Standard flow** ativo, tipo público conforme a configuração atual do frontend, PKCE `S256`, e cadastre como redirect URIs apenas as origens e caminhos de callback necessários. Preserve os web origins restritos ao frontend. Habilite os scopes OIDC `profile` e `email` para emitir `preferred_username`, `name` e `email`, e configure um mapper de audience para incluir `kronos-api` no access token: o NestJS valida esse audience distinto em `AuthService`.

O frontend mostra a entrada Kronos após `check-sso`; **Entrar** inicia o login OIDC, **Criar conta** abre a tela `register.ftl` do tema Kronos no Keycloak e **Esqueci minha senha** abre o login seguro, onde o link de recuperação do Keycloak inicia a solicitação. O formulário de cadastro renderiza os atributos do User Profile do realm, com nome completo, usuário e email; os campos de senha, confirmação, validadores, erros e envio permanecem sob controle do Keycloak, sem coleta de senha em componentes React e sem Resource Owner Password flow.

Depois do primeiro login, `AuthProvider` chama `GET /users/me`. `UsersService.syncUser` cria a linha da aplicação por `keycloakId` único com `upsert`; chamadas seguintes atualizam a mesma conta, sem duplicação. O frontend lê `onboardedAt` e abre o onboarding quando ainda não concluído. Email ou username em conflito com outra conta é recusado pela restrição única existente, sem associar contas automaticamente.

Logout usa o endpoint OIDC do Keycloak. A renovação do token continua passando por `keycloak-js`; em expiração/erro de renovação, o frontend retorna ao login. Confirme logout, expiração e callback no realm de desenvolvimento após ativar a configuração acima. Nenhuma configuração remota de realm foi alterada durante a implementação.

### Integração com PostgreSQL descartável

Com Docker em execução e dependências instaladas, rode `pnpm test:integration` no backend. Para cobertura, use `pnpm test:integration --coverage`. Os relatórios da integração ficam em `coverage/integration`, separados dos unitários. Para uma suíte específica, passe o nome após `test:integration`, por exemplo `pnpm test:integration focus.integration`.

O runner cria um contêiner PostgreSQL 16 efêmero, sem volume persistente, com porta aleatória publicada em loopback, banco e credencial sintéticos por execução. Ele constrói a URL a partir do contêiner que acabou de iniciar, aplica as migrations versionadas e encerra o contêiner ao terminar. A suíte recusa URLs que não correspondam a esse formato e confere o banco conectado. Cada teste usa contas próprias e remove somente suas fixtures. No GitHub Actions, o mesmo comando pode rodar após a instalação congelada em um runner Linux com Docker, sem secrets ou serviços remotos.

### Pré-verificação do índice de sessões ativas

A migration `20261206010000_unique_active_focus_session` cria um índice único parcial por usuário para sessões `RUNNING` e `PAUSED`. A unicidade pertence ao SQL da migration na versão Prisma usada neste projeto. Um índice único simples no schema restringiria também sessões encerradas.

Antes de uma aplicação remota autorizada, verifique o destino, o histórico e o SQL. Execute a consulta somente leitura abaixo no destino aprovado. Se retornar linhas, interrompa a aplicação e revise cada caso com a responsável pelo produto. A migration não atualiza nem remove sessões. A criação do índice também falha se houver duplicatas no momento da execução.

```sql
SELECT "userId", COUNT(*) AS "activeCount"
FROM "FocusSession"
WHERE "status" IN ('RUNNING', 'PAUSED')
GROUP BY "userId"
HAVING COUNT(*) > 1;
```


### OIDC isolado com Chromium

O realm sanitizado está em `keycloak/realm/kronos.template.json`. Edite origens, redirects exatos e prazo somente em uma cópia preparada. Configure um segredo de cliente confidencial fora do Git. A audiência da API é `kronos-api`. Configure `KEYCLOAK_AUTHORIZED_CLIENTS=kronos-web-bff`, incluindo o futuro cliente Android somente quando aprovado. O realm de teste usa o tema Kronos, pt-BR, cadastro aberto, proteção contra tentativas repetidas e recuperação desabilitada até configurar SMTP real.

Com os dois repositórios lado a lado e dependências congeladas, prepare o Chromium com `pnpm exec playwright install chromium --only-shell` no frontend. No backend, rode `pnpm test:integration --oidc`. O runner usa Keycloak efêmero, PostgreSQL descartável e duas contas sintéticas criadas pelo fluxo de cadastro. A imagem de teste é fixada no runner. Use somente um daemon Docker local. No CI, `pnpm test:integration` é bloqueante; o navegador multi-repositório exige checkouts coordenados e permanece uma verificação reproduzível local.

O BFF usa um role PostgreSQL restrito a `WebSession` e `WebAuthLimit`. Em produção, passe URL pooled com TLS. As janelas de abuso por identidade da API usam a tabela de contadores existente com prefixo distinto. IA e WhatsApp mantêm seus limites de domínio.


### CI de OIDC isolado

O workflow manual oidc-isolated.yml recebe o SHA completo do frontend, instala ambos os lockfiles, prepara Chromium e executa a mesma suíte local com Keycloak e PostgreSQL descartáveis. Em caso de repositório frontend privado, configure OIDC_FRONTEND_READ_TOKEN com leitura apenas daquele repositório. O job permanece independente da promoção e usa credenciais descartáveis. Para reproduzir localmente, instale ambas as aplicações e o Chromium, e execute pnpm test:integration --oidc no backend. KRONOS_TEST_FRONTEND permite indicar outro checkout local.
