# Азбука движения

Internal operational web system for **Азбука движения**.

The product goal for MVP v1 is to replace scattered Excel/chat operations with one internal system for:

- branches, coaches, groups, children and parents;
- schedule and lessons;
- coach attendance workflow;
- subscriptions, lesson balances, makeups, debt and admission status;
- internal tasks instead of external notifications;
- audit log for critical actions;
- safe initial Excel import.

## Current Status

`DEV-00` is the first implementation block:

- Next.js App Router project foundation;
- PostgreSQL + Prisma schema;
- custom login/password auth with Argon2id hashes and opaque httpOnly session cookie;
- roles `SUPER_ADMIN`, `ADMIN`, `COACH`;
- admin and coach shell layouts;
- seed `SUPER_ADMIN`;
- base audit log service and backend guards.

`DEV-01` adds the first operational directories:

- branches;
- coach profiles and coach user creation;
- parent contacts without parent login;
- children with medical notes and comments;
- groups with branch and main coach;
- child attach/transfer through `current_group_id`;
- group occupancy and `GROUP_OVER_CAPACITY` internal tasks.

## Key Documents

| File | Purpose |
|---|---|
| `00_PROJECT_BRIEF_RU.md` | Product brief and v1 scope |
| `01_PRD_V1_RU.md` | PRD v1 |
| `02_BUSINESS_RULES_RU.md` | Business rules |
| `03_DOMAIN_MODEL_RU.md` | Domain model and invariants |
| `04_ROLES_AND_PERMISSIONS_RU.md` | RBAC and visibility rules |
| `05_USER_FLOWS_RU.md` | User flows |
| `06_DATA_MODEL_RU.md` | PostgreSQL/Prisma-oriented data model |
| `07_UI_SPEC_RU.md` | Admin and coach UI spec |
| `08_TASKS_AND_NOTIFICATIONS_RU.md` | Internal task system |
| `09_EXCEL_IMPORT_SPEC_RU.md` | Excel import spec |
| `10_ACCEPTANCE_CRITERIA_RU.md` | Acceptance criteria |
| `11_ROADMAP_RU.md` | Roadmap and release gates |
| `12_DEVELOPMENT_SPECS_RU.md` | Backlog-ready development specs |
| `13_TECH_STACK_DECISIONS_RU.md` | Accepted tech stack decision |
| `14_PRD_MVP2_PARENT_PORTAL_AND_PAYMENTS_RU.md` | MVP-2 spec for parent cabinet and payments |
| [Регистрация после пробного](docs/features/after-trial-registration.md) | Персональная ссылка, согласованный старт, подпись и оплата |
| [Старт занятий и ежемесячные счета](docs/specs/trial-start-and-monthly-billing.md) | Правила платного старта, формирования счета и напоминаний |
| [Спецификация регистрации после пробного](docs/specs/after-trial-parent-registration.md) | Правила приглашения, привязки карточек, резерва места и критерии проверки |
| [Смена расписания и контроль начислений](docs/features/schedule-change-and-billing-control.md) | Пошаговая инструкция, финансовые сценарии и локальная проверка |
| [Сверка абонементов и счетов](docs/billing-reconciliation.md) | Ежедневный цикл, задачи администратору и работа со справками |
| [Тарифы садов](docs/garden-tariffs.md) | Цена занятия по филиалу и месяцу, предпросмотр и сохранность старых счетов |
| [Архивация ребёнка со счетами](docs/features/child-archive.md) | Отмена неоплаченных счетов, сохранение реальных оплат и проверка расчёта |
| [Ручные изменения занятий и счёта](docs/features/manual-billing-corrections.md) | Изменение неоплаченного счёта или остатка занятий, предварительный расчёт, история и отмена |
| [Спецификация ручных корректировок](docs/specs/manual-billing-and-lesson-corrections.md) | Денежные поправки, защита платежей, конкуренция и критерии приёмки |
| [Справки за весь период](docs/features/certificate-periods.md) | Одобрение, повторное применение и восстановление недостающего счёта |
| [Спецификация применения справок](docs/specs/certificate-period-reconciliation.md) | Границы периода, сохранение счетов, ежедневное восстановление и критерии приёмки |
| [Спецификация смены расписания](docs/specs/schedule-change-and-billing-control.md) | Периоды шаблонов, безопасный пересчёт, ограничения и критерии приёмки |

## Accepted Stack

See `13_TECH_STACK_DECISIONS_RU.md` for the full decision.

Short version:

```text
Next.js App Router + React + TypeScript
PostgreSQL + Prisma
Custom DB-backed auth with Argon2id and opaque sessions
Tailwind CSS 3 + shadcn/ui-compatible components + Radix + lucide-react
Vitest + Playwright
Docker Compose local infra
Docker-compatible deployment + managed PostgreSQL
```

## First Implementation Block

Start with `DEV-00` in `12_DEVELOPMENT_SPECS_RU.md`:

```text
Project foundation
Auth
Roles
Admin/coach shell UI
Seed SUPER_ADMIN
AuditLogService
Backend guards
```

Do not implement the full MVP in one pass.

Continue with `DEV-01`:

```text
Branches
Coaches
Parents as contacts
Children
Groups
Group occupancy
Child transfer audit
GROUP_OVER_CAPACITY task
```

## MVP-2 Planning

Parent-facing functionality and online payments remain outside MVP v1. The first detailed MVP-2 scope is documented in `14_PRD_MVP2_PARENT_PORTAL_AND_PAYMENTS_RU.md`.

Use that document when starting parent cabinet, invoices, payment provider integration, webhook reconciliation, and parent-specific RBAC work.

## Local Setup

Requirements:

```text
Node.js 24 LTS
pnpm 11.x
Docker Desktop or another local PostgreSQL 16+ instance
```

Install dependencies:

```bash
pnpm install
```

Create local env:

```bash
cp .env.example .env
```

Start local PostgreSQL:

```bash
docker compose up -d postgres
```

Generate Prisma client, apply schema and seed the first owner:

```bash
pnpm db:generate
pnpm db:push
pnpm db:seed
```

Run the app:

```bash
pnpm dev
```

`pnpm dev` and `pnpm build` use Next.js Webpack mode in DEV-00 because this local macOS workspace rejects some downloaded native bindings by code signature. The app remains a standard Next.js App Router application.

Default local seed credentials:

```text
login: owner
password: ChangeMe-DEV-00!
```

## Quality Commands

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

## Payments

New online invoice payments use SBP through YooKassa (`payment_method_data.type = sbp`).
Enable SBP for the shop and configure the existing YooKassa credentials before launch.
Previously issued checkout links continue to be processed normally.

Checkout submits the remaining amount displayed to the parent. The server checks it
against the locked invoice before creating a payment attempt; changed amounts return
HTTP 409 and require reviewing the refreshed invoice and clicking again. Clients
without a displayed amount must reload before paying. The payments page refreshes
when visible on focus/return and every 30 seconds.

Admins can record an exceptional manual payment with an amount and a required reason.
Paid and partially paid statuses follow recorded payments or an automatic makeup credit settlement.
Direct manual status changes cannot set these statuses or reset a subscription that already has payment evidence.
Existing payment history is preserved.

Run the payment service integration checks with:

```bash
pnpm test:payments:integration
```

The runner requires a local PostgreSQL connection in `DATABASE_URL` and permission to create a database.
It creates and removes its own temporary database, applies project migrations there, and mocks the external payment API.
The regular `pnpm test` command runs unit and UI tests; these database integration checks run separately.

## Production Deploy

After local acceptance and a clean push to `origin/main`, deploy production with:

```bash
pnpm deploy:prod
```

For a quick check without deploying:

```bash
pnpm prod:status
pnpm prod:health
```

`pnpm db:push` and the login flow require a reachable PostgreSQL database.
