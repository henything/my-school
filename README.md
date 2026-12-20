# Азбука движения

Internal operational web system for **Азбука движения**.

The product goal for MVP v1 is to replace scattered Excel/chat operations with one internal system for:

- branches, coaches, groups, children and parents;
- schedule and lessons;
- coach attendance workflow;
- subscriptions, lesson balances, makeups, debt and admission status;
- internal tasks and optional VK payment reminders;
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
- actual active-child counts without group capacity limits; legacy overflow tasks remain in history.

Group enrollment has no seat limit, including trial booking and after-trial registration. See [acceptance scenarios](docs/specs/remove-group-capacity.md).

Страницы Readiness, «Стабилизация» и Excel import удалены из административного интерфейса и навигации. Прежние адреса `/admin/readiness`, `/admin/stabilization` и `/admin/import` возвращают 404. Серверные проверки, API импорта и история загруженных данных сохранены.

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
| [Аналитика руководителя](16_ANALYTICS_REQUIREMENTS_RU.md) | Правила месячных показателей, детализация, фильтры и Excel |
| [Проверка оплаты перед напоминанием](docs/specs/notification-payment-refresh.md) | Сверка ЮKassa при обновлении уведомлений, защита отправки и критерии приёмки |
| [Регистрация после пробного](docs/features/after-trial-registration.md) | Персональная ссылка, согласованный старт, подпись и оплата |
| [Старт занятий и ежемесячные счета](docs/specs/trial-start-and-monthly-billing.md) | Правила платного старта, формирования счета и напоминаний |
| [Спецификация регистрации после пробного](docs/specs/after-trial-parent-registration.md) | Правила приглашения, привязки карточек, резерва места и критерии проверки |
| [Смена расписания и контроль начислений](docs/features/schedule-change-and-billing-control.md) | Пошаговая инструкция, финансовые сценарии и локальная проверка |
| [Сверка абонементов и счетов](docs/billing-reconciliation.md) | Ежедневный цикл, задачи администратору и работа со справками |
| [Тарифы садов](docs/garden-tariffs.md) | Цена занятия по филиалу и месяцу, предпросмотр и сохранность старых счетов |
| [Архивация ребёнка со счетами](docs/features/child-archive.md) | Аннулирование открытых счетов, сохранение полученных денег и отдельное завершение с перерасчётом |
| [Адаптивный список детей](docs/features/children-directory-layout.md) | Дни посещения и действия без горизонтальной прокрутки, проверка телефонов и компьютеров |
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
Active-child counts without capacity limits
Child transfer audit
Historical overflow tasks retained, new ones disabled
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

## Analytics

Administrators and school owners use `/admin/analytics` for monthly finances,
students, coaches, trials and attendance. Choose a month and optionally filter by
branch, group or coach; the same filters apply to cards, drilldowns, the 12-month
history and the Excel workbook. Click a card to inspect the students, invoices,
payments or attendance records behind it. The page loads fresh data when opened;
**Обновить** refreshes it without changing the filters. Existing attendance-report
and discrepancy pages remain available from the dashboard.

Cash receipts use the actual successful-payment date, including partial payments.
YooKassa's actual retained fee and the amount after deductions remain separate;
missing reliable provider income is shown as missing data, never a zero fee.
Coach salary is 25% of a fully settled subscription invoice, allocated to the
month of final payment even when the invoice covers earlier lessons. Partial
payments do not accrue salary until the invoice is settled.

Current-month flows run from the start of the month to the latest refresh; current
debt and active students are measured at that refresh. Past months show flows for
the month and balances/statuses at month end, using Moscow calendar boundaries.
New students use their first paid-lesson enrollment date, and departures use the
recorded status change. First payments after trials are counted in their payment
month; the separate conversion percentage describes trials in the selected month.
Group counts remain free of capacity limits.

Historical status, enrollment or payment dates cannot be invented for older
imported records. The dashboard and workbook display completeness warnings when
source history is missing. Separate recalculation reporting is outside this
analytics release; recorded amount changes still inform historical debt where
sufficient audit history exists.

## Payments

Invoice overdue state is calculated from the unpaid remainder and the due date,
including the whole due day in Europe/Moscow when no exact deadline is set.
`paymentDeadlineAt` takes precedence (including the 48-hour post-signing window);
invoices awaiting trial signatures cannot generate reminders. Partial payment remains visible
separately from overdue state in admin and parent invoice views.

Admins can save school reminder settings at `/admin/notifications`.
Defaults: disabled, first overdue day, 11:00 Moscow, a three-day repeat interval,
two reminders, then an admin task. Manual previews, confirmed VK bindings, a
PostgreSQL delivery queue, delivery history and a parent notification page are included.
See `15_NOTIFICATION_REQUIREMENTS_RU.md`.
Every notification overview or parent-card refresh reconciles locally known pending
YooKassa payments before reading invoice balances. Fully paid invoices lose their
reminder action; partial payments leave only the remaining balance. Preview,
confirmation and queue processing repeat the check. If payment cannot be verified,
that family's reminder is blocked; queued checks retry after five minutes without
consuming a VK send attempt. See the [acceptance scenarios](docs/specs/notification-payment-refresh.md).
The disposable-database integration runner below also checks reminder settings.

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

## VK reminder worker

Configure `VK_ACCESS_TOKEN`, `VK_GROUP_ID`, `VK_SCHOOL_ID` and `APP_BASE_URL` on the server.
Delivery stays off unless `NOTIFICATIONS_DELIVERY_ENABLED=true`. School automation is a
separate setting; existing debts dated before enabling it require a manual preview.
Do not enable real delivery before local acceptance and a test to an approved recipient.

Deployment installs and enables `azbuka-notifications.timer`. Its non-overlapping
oneshot worker runs `pnpm notifications:work` 60 seconds after the previous run
finishes. Existing delivery flags are preserved. Each pass plans reminders and
processes up to two deliveries. Alternatively, POST to
`/api/jobs/notifications` with `Authorization: Bearer <CRON_SECRET>` from a trusted scheduler.
Use only one scheduler entry point.

Admin controls: `/admin/notifications`; parents: `/parent/notifications`.
Retries preserve the message and VK random_id. Provider acceptance is recorded as
«Отправлено», not proof of receipt or reading. The worker requires active parent access
because its payment link leads to the authenticated parent portal.

## Local notification demo data

Run `pnpm db:seed:notifications` against local PostgreSQL with real notification
delivery disabled. It creates a separate demo school, test logins, six families,
ten invoices and seven clearly marked simulated delivery records. Credentials
and scenario IDs are saved privately in `.local-backups/notification-demo.json`.
Existing application data is preserved; rerunning the command reuses the demo
without resetting changes made during acceptance testing. No VK messages are sent.

## Synchronizing existing VK links

`Parent.vkProfileUrl` is the shared source for contact directories and reminder recipients.
Saved links are shown immediately in notification cards, even before permanent
IDs are resolved. No copying or second entry is needed for existing or new parents.
The parent card has one **Изменить ссылку** dialog with one field and Save/Cancel.
Saving updates the shared parent URL, resolves its permanent ID and refreshes the
permission; numeric/manual binding forms are hidden from the UI. Explicit saves
can replace legacy manual recipients, while unattended refreshes retain their
conflict checks. Duplicate active owners remain blocked.
The deploy script runs `pnpm notifications:sync-contacts` after migrations and
before restart to process every saved source for the configured VK school. It
never plans or sends messages and runs with delivery disabled. Per-profile errors
stay visible on parents and do not stop deployment; database failures do.

Notification pages automatically process new/stale sources on opening, when their
source list changes, and once per minute while open. Automatic requests use pages
of 3; checked sources are cached for 10 minutes. The worker also syncs up to 10
stale/new sources per pass, including parents without overdue invoices. The
permission check is available in each parent card; the overview has no bulk-check button. Parents with overdue unpaid invoices appear first, with alphabetical ordering within each group.

Numeric IDs are cached with a normalized source key; unchanged vanity addresses
keep their original permanent ID. Changed/removed links invalidate pending sends.
Conflicts, duplicates and invalid/non-user URLs are displayed for review.
VK send permission remains a separate requirement. See `15_NOTIFICATION_REQUIREMENTS_RU.md`.

Archived and merged parents are excluded from synchronization and delivery.
Synchronization releases their VK bindings and cancels pending messages, allowing
an active parent card to use the same profile after a merge.

### Notification controls and delivery log

At `/admin/notifications`, **Настройка → Настроить уведомления** opens the school
rules in a modal. Admins choose whether the initial delay counts from issuance
(`Invoice.issuedAt`) or the payment deadline, as well as Moscow send time,
repeat interval, invoice reminder limit and the follow-up admin task. Reminders
always require an overdue unpaid balance, even when counting from issuance.
Changing rules cancels waiting automatic messages and replans using a new rules
version. Manual messages are retained.

The delivery log is a table of the latest 50 records with parent/invoice search,
status filtering, send times, channel, system/admin origin, attempts and failure/cancellation
reasons. Successful rows show a dash for the reason; unsuccessful rows are highlighted
red. Message text and creation timestamps are omitted. VK permission failures explain
that admins should check the parent's profile link and permission for community messages.
Blocked automatic planning is logged as `SKIPPED` once per family/day;
fixing a contact can resume planning that day. Invoice tables no longer expose
reminder controls or overdue row highlighting.
