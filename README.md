# Armazém 3D Sistema

Sistema público com login, sinótico 3D, KPIs BI, checklists e anomalias persistentes multiusuário. API JSON do Armazém 3D Sistema: empresas com isolamento total, perfis
**gestor / operador / responsavel**, materiais em racks, equipamentos,
checklists, anomalias com tempos de aceite/resolução, movimentações,
notificações internas e KPIs calculados.

- **Produção:** Netlify Functions + Neon Postgres (`DATABASE_URL`)
- **Local/testes:** arquivo JSON (`DATA_FILE`, padrão `./data.json`)
- **Dependências:** só `pg` (carregado apenas quando `DATABASE_URL` existe)
- O frontend fica em `public/` (HTML/CSS/JS sem CDN, Canvas 3D próprio);
  o backend serve esses estáticos localmente e o `netlify.toml` copia
  `public/` para `dist/` no build. Atualização de KPIs/anomalias/notificações
  por polling de 5 segundos; sem push/WhatsApp/e-mail automático.

## Como rodar

```bash
npm install
npm start          # http://localhost:3000  (API em /api/*, health em /api/health)
npm test           # suíte completa (node:test, sem rede)
```

## Variáveis de ambiente

| Variável | Uso |
|---|---|
| `DATABASE_URL` | Neon Postgres. Se definida, é a persistência (obrigatória na Netlify). Cole só a connection string `postgresql://...`, sem `psql`, aspas ou espaços; o servidor também sanitiza esses formatos comuns sem logar o valor. |
| `DATA_FILE` | Arquivo JSON local quando não há `DATABASE_URL` (padrão `./data.json`). |
| `PORT` | Porta do servidor local (padrão `3000`). |
| `DEFAULT_CAPACITY_ADDRESSES` | Capacidade de endereços padrão da empresa p/ ocupação (padrão `1000`; ajustável por empresa no cadastro ou `PATCH /api/company`). |
| `ALLOWED_ORIGINS` | Origens extras aceitas no CSRF, separadas por vírgula. |
| `COOKIE_SECURE=1` / `NODE_ENV=production` | Marca o cookie de sessão como `Secure` (na Netlify, HTTPS já ativa via `x-forwarded-proto`). |
| `TZ_NAME` | Fuso para "movimentações hoje" nos KPIs (padrão `America/Boa_Vista`). |

## Deploy (Netlify + Neon)

1. Crie um banco no [Neon](https://neon.tech) (plano free) e copie a
   connection string (`postgresql://...?sslmode=require`).
2. Na Netlify, crie o site a partir deste repositório. O `netlify.toml` já
   define build (copia `public/` → `dist/`), functions e redirects
   (`/api/*` → função, resto → SPA).
3. Em **Site settings → Environment variables**, defina `DATABASE_URL` com a
   connection string do Neon. **Sem ela a função usaria arquivo local, que é
   efêmero na Netlify — os dados sumiriam.**
4. Deploy. A tabela `armazem_state` é criada sozinha no primeiro acesso.
5. Abra o site, cadastre a empresa (primeiro usuário = gestor) e, se quiser
   dados de demonstração, chame `POST /api/seed` logado como gestor.

## Modelo de dados

O estado é um **documento JSON versionado** (`version`, `rev`) persistido
como JSONB em uma linha da tabela `armazem_state` no Postgres — cada
requisição roda numa transação com `SELECT ... FOR UPDATE`, então instâncias
concorrentes da função não perdem escrita uma da outra. Localmente o mesmo
documento vai para o arquivo `DATA_FILE` (escrita atômica via rename).

Cada coleção do documento é uma tabela lógica relacional:

| Coleção | Chaves / campos principais |
|---|---|
| `companies` | `id`, `name`, `capacityAddresses`, `demoSeededAt` |
| `users` | `id`, `companyId` (FK), `name`, `email` (único global), `role`, `active`, `passwordHash` (scrypt), `recoveryCodes[]` (só hash) |
| `sessions` | `id`, `userId`, `companyId`, `tokenHash` (sha256), `expiresAt` |
| `invites` | `id`, `companyId`, `role`, `email?`, `codeHash`, `expiresAt` (7 dias), `usedAt/usedBy` |
| `materials` | `id`, `companyId`, `code` (único/empresa), `name`, `lot`, `quantity`, `unit`, `unitWeightKg`, `address` (objeto ou string), `position{x,y,z}`, `status`, `expiresAt`, `demo`, `updatedAt` |
| `equipment` | `id`, `companyId`, `type`, `code` (único/empresa), `name`, `status`, `area`, `demo` |
| `checklists` | `id`, `companyId`, `equipmentId`, `title`, `items[]`, `assignedTo`, `dueAt`, `status`, `answers[]`, `nonConformities[]`, `submittedBy/At`, `demo` |
| `anomalies` | `id`, `companyId`, `title`, `type`, `area`, `equipmentId?`, `materialId?`, `lot`, `priority`, `status`, `responsibleId`, `acceptedBy/At`, `acceptSeconds`, `startedBy/At`, `resolvedBy/At`, `resolveSeconds`, `cause`, `action`, `events[]`, `demo` |
| `movements` | `id`, `companyId`, `materialId`, `type`, `quantity`, `from`, `to`, `note`, `balanceAfter`, `by`, `demo` |
| `notifications` | `id`, `companyId`, `userId`, `type`, `title`, `message`, `entityType/Id`, `readAt` |
| `rateLimits` | `key`, `count`, `windowStart` |

Toda leitura/escrita filtra por `companyId` da sessão — id de outra empresa
responde `404`, sem vazar existência.

## API

Erros: `{ "error": "mensagem", "code": "validation|unauthorized|forbidden|not_found|conflict|rate_limited|..." }`.
Autenticação por cookie `armazem_session` (HttpOnly, SameSite=Lax, 7 dias).

### Auth e usuários
| Rota | Quem | Descrição |
|---|---|---|
| `GET /api/health` | público | Faz ping real no banco (`SELECT 1` no Postgres). Sucesso: 200 `{ok:true,database:"ok",storage,...}`. Falha: 503 `{ok:false,database:"error",code:"database_unavailable"}` sem segredo. |
| `POST /api/auth/register` | público | `{companyName,name,email,password,capacityAddresses?}` → `201 {user,company,recoveryCodes[8]}` + sessão |
| `POST /api/auth/login` | público | `{email,password}` → `{user,company}` + sessão |
| `POST /api/auth/logout` | sessão | encerra a sessão |
| `GET /api/auth/me` | sessão | `{user,company}` |
| `POST /api/auth/recovery-codes` | sessão | `{password}` → 8 códigos novos (invalida os antigos) |
| `POST /api/auth/reset` | público | `{email,code,newPassword}` — erro genérico, derruba todas as sessões |
| `POST /api/invites` | gestor | `{role,email?}` → `{code,invite}` (código exibido uma vez, expira em 7 dias) |
| `GET /api/invites` | gestor | lista sem código/hash, com `status: ativo|usado|expirado` |
| `POST /api/auth/register-invite` | público | `{code,name,email,password}` → `{user,company,recoveryCodes}` + sessão |
| `GET /api/users` | gestor | usuários da empresa |
| `PATCH /api/users/:id` | gestor | `{role?,active?}` (não rebaixa/desativa o último gestor; desativar derruba sessões) |
| `PATCH /api/company` | gestor | `{name?,capacityAddresses?}` |

### Operação
| Rota | Quem | Descrição |
|---|---|---|
| `GET /api/bootstrap` | sessão | `{user,company,materials,equipment,checklists,anomalies,kpis,notifications,movements}` |
| `GET /api/materials?q=` | sessão | busca em id/código/nome/lote/endereço |
| `POST/PATCH/DELETE /api/materials[/:id]` | gestor | `totalWeightKg` calculado; `address` objeto `{aisle,module,level,bay}` ou string (+`addressText`) |
| `POST /api/materials/import` | gestor | `{csv}` cabeçalho `code,name,lot,quantity,unit,unitWeightKg,address,status` → `{imported,skipped,errors[],materials}` |
| `GET /api/equipment` | sessão | lista |
| `POST/PATCH/DELETE /api/equipment[/:id]` | gestor | `type: empilhadeira|esteira|shuttle|ferramenta` |
| `GET /api/checklists` | sessão | lista |
| `POST /api/checklists` | gestor | `{equipmentId,title,items:[strings|{label}],assignedTo?,dueAt?}` |
| `POST /api/checklists/:id/submit` | qualquer perfil | `{answers:[{itemId,ok,note}],notes}` — registra `submittedBy/At` e não conformidades |
| `GET /api/checklists/reports` | gestor/responsavel | totais, por equipamento, não conformidades recentes |
| `GET /api/anomalies` | sessão | lista |
| `POST /api/anomalies` | qualquer perfil | `{title,type,area,equipmentId?,materialId?,lot?,description,priority,responsibleId?}` — notifica gestor/responsável |
| `POST /api/anomalies/:id/accept` | responsavel/gestor | registra `acceptedBy/At` e `acceptSeconds`; notifica quem criou |
| `POST /api/anomalies/:id/start` | responsavel/gestor | `aceita → em_andamento` |
| `POST /api/anomalies/:id/resolve` | responsavel/gestor | `{cause,action}` — `resolveSeconds`; notifica quem criou |
| `GET /api/movements` | sessão | lista |
| `POST /api/movements` | sessão | `{materialId,type:entrada|saida|transferencia|ajuste,quantity,from,to,note}` — entrada/saída ajustam saldo (saída valida saldo), transferência troca o endereço p/ `to`, ajuste define o saldo |
| `GET /api/kpis` | sessão | ocupação (endereços ocupados/capacidade), materiais/caixas/peso, movimentações hoje/total, equipamentos por status/tipo, checklists pendentes/concluídos/atrasados/não conformidades, anomalias por status/prioridade, tempos médios de aceite/resolução (s) |
| `POST /api/seed` | gestor | dados de demonstração `demo:true` (12 materiais, 6 equipamentos, 2 checklists, 1 anomalia); idempotente por empresa |
| `GET /api/notifications` | sessão | `{notifications,unread}` do usuário |
| `POST /api/notifications/read` | sessão | `{ids?}` — sem ids marca todas |

## Segurança

- Senha com **scrypt** (salt por usuário); comparação em tempo constante.
- Sessão: token aleatório de 32 bytes, **só o hash sha256** fica guardado;
  cookie `HttpOnly; SameSite=Lax; Path=/` (+`Secure` em HTTPS/produção).
- Códigos de recuperação e convites: exibidos uma vez, **só hash** guardado,
  uso único; recuperação regenera os 8 e invalida os anteriores.
- **CSRF:** mutações exigem `Content-Type: application/json` e, com cookie de
  sessão, `Origin` do mesmo host (ou em `ALLOWED_ORIGINS`).
- **Rate limit** (10/15 min por IP+identificador) em login, reset e convite.
- Respostas nunca incluem `passwordHash`, `tokenHash`, `codeHash` ou códigos
  além do momento da criação.
- Isolamento por empresa em todas as rotas; perfis validados no servidor.

## Estrutura

```
server.js                  servidor local (API + estáticos de public/)
lib/app.js                 núcleo da API (rotas, regras, KPIs, seed)
lib/store.js               persistência: Postgres JSONB / arquivo / memória
lib/security.js            scrypt, tokens, códigos de uso único
netlify/functions/api.js   adaptador Netlify Functions
netlify.toml               build (public/ → dist/), redirects /api/*
public/                    frontend (login, sinótico 3D, KPIs, checklists, anomalias, gestão)
test/                      auth, domínio, isolamento, infra (pg fake, Netlify, server)
upload/                    cópia pronta para GitHub/Netlify (sem node_modules)
```
