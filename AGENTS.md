# Agent instructions

## Stack and boundaries

This is one deployable TypeScript/NestJS API at the repository root. It uses Express 5 (through `@nestjs/platform-express`), Prisma 7 with the better-sqlite3 adapter, SQLite, Passport JWT/local authentication, and Argon2. It does **not** use Fastify, TypeORM, PostgreSQL, sessions, Docker, or a seed script.

Use Node 24 LTS (`nvm use`) and `npm ci`. Dependencies are locked by `package-lock.json`; update it whenever package declarations change. Do not hand-edit generated files or make broad upgrades as part of unrelated changes.

## Setup and run

Follow the fresh-clone commands in README. Copy `.env.example` only if no `.env` exists, generate a random JWT key, then run `npm run setup` and `npm run start:dev`. Setup creates/updates SQLite schema using `prisma db push`; never point it at valuable or production data. No external services or pre-existing accounts are required.

Environment: `DATABASE_URL` must be a non-empty `file:` URL; `JWT_SECRET` must have at least 32 non-padding characters; `PORT` defaults to 3000. No JWT fallback is allowed. Never print environment contents, passwords, or tokens in logs or responses.

Build: `npm run build`. Production-style local start: `npm run start:prod`. Swagger UI is `/api`; OpenAPI JSON is `/api-json`. The process binds all interfaces, so keep local development behind appropriate network controls.

## Validate every change

```sh
npx --no-install prisma generate
npm run lint
npm run format:check
npm run typecheck
npm run build
npm test
npm run test:e2e
npm run test:cov
```

Use `npm run format` to fix formatting. The pre-commit hook formats/lints staged files. Do not bypass failing hooks or weaken lint, strict typing, tests, or coverage gates to make a change pass.

Tests can be collected without executing them with `npm test -- --listTests`. Test naming is enforced by Jest: unit files end `.spec.ts` inside `src`; API tests end `.e2e-spec.ts` inside `test`. Coverage thresholds are 70% statements, lines, and functions; 60% branches. Coverage includes untested handwritten source. JUnit timing results go to `reports/junit.xml`.

Integration tests initialize unique temporary SQLite databases and random JWT secrets. They must never read/write a developer's database, reuse `.env.testing`, or depend on test ordering. Close the app/database before removing only the test-owned directory. Keep failure-path, authorization, idempotency, and regression tests alongside successful flows.

## Interactive QA

Use README's complete API QA snippet after launching the app. It exercises public tags, registration, login, authenticated user retrieval, and article create/read/delete. It generates disposable credentials; no login bypass is needed. The header is `Authorization: Token <JWT>`, not `Bearer`. Do not print the token. Use an absolute scratch database URL in both setup and launch environments if avoiding all changes to development data.

## Code conventions

- Keep feature controllers/services/DTOs in their current modules. Controllers handle HTTP; services own business logic/database access.
- Use `PascalCase` for classes/types, `camelCase` for functions/variables, and kebab-case filenames with Nest suffixes (`*.controller.ts`, `*.service.ts`, `*.module.ts`, `*.dto.ts`).
- Type HTTP requests with `AuthenticatedRequest` or `GuestRequest`; do not add `any` to silence strict errors. DTO definite-assignment assertions represent framework-populated fields, not optional fields.
- Keep authorization guards and `Token` authentication semantics intact. Test both authorized and denied paths when changing behavior.
- `src/app.ts` is the application factory shared by startup and API tests. Put global HTTP configuration there so tests exercise the real configuration.
- `src/http/` reads and parses request bodies, rejects unsupported content types, and adjusts Express defaults so HTTP behavior stays as pinned by `test/api.e2e-spec.ts` (body limits, error shapes, CORS preflights, routing). Change it only together with those tests.
- Edit `prisma/schema.prisma` for model changes, regenerate the client, and test against a disposable database. Do not edit or commit `src/generated/prisma`, SQLite files, coverage, reports, secrets, or `dist`.
- Keep README commands, environment requirements, and these instructions consistent with implementation. CI executes the validation commands above; manually verify documented API interactions when changing startup/auth/routes.

## Delivery

Work on a separate branch, preserve existing user changes, and review the diff before handoff. Report exactly which checks passed, failed, or could not run. Do not push, publish, change live repository settings, or assign CODEOWNERS without explicit authorization.
