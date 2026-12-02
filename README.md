# Conduit API

A TypeScript [RealWorld](https://github.com/gothinkster/realworld) blogging API built with NestJS, Express, Prisma, and SQLite. It supports users, profiles, follows, articles, favorites, comments, and tags.

## Requirements

- Node.js **24 LTS**, with npm (the version is declared in `.nvmrc` and `package.json`).
- No Docker, PostgreSQL, external services, seed data, or pre-existing account is needed.
- If native SQLite/Argon2 prebuilt binaries are unavailable, npm needs your platform's C/C++ build tools.

## Fresh-clone setup

From the repository root, using Node 24:

```sh
nvm install
nvm use
npm ci
cp .env.example .env
node -e "const fs = require('node:fs'); const crypto = require('node:crypto'); const p = '.env'; fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^JWT_SECRET=.*$/m, 'JWT_SECRET=' + crypto.randomBytes(32).toString('hex')))"
npm run setup
npm run start:dev
```

`nvm` is optional if Node 24 is already installed. Copy the environment template only on first setup; do not overwrite an existing `.env`. The secret-generation command replaces the local secret, so run it only during initial setup or intentional key rotation. Rotation invalidates existing tokens.

`npm run setup` generates the Prisma client and creates/updates the local SQLite schema. **`prisma db push` is a development convenience, not a production migration strategy. Never point it at valuable data or add `--accept-data-loss` to bypass a warning.**

The API listens on port 3000 by default. Routes are under `/api`.

| Variable       | Purpose                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` | Required SQLite URL, e.g. `file:./prisma/dev.db`; use an absolute path for scratch databases.                    |
| `JWT_SECRET`   | Required signing/verification key, at least 32 non-padding characters. Generate a random value; never commit it. |
| `PORT`         | Listen port, default `3000`.                                                                                     |

The server fails at startup if configuration is invalid. No default JWT key is supplied. Prisma CLI generation alone uses a local development URL when no environment is loaded; this does not bypass server configuration validation.

### Build and run

```sh
npm run build
npm run start:prod
```

Both require the same `.env` used during setup. `npm run start:debug` is also available for local debugging. The server binds to all network interfaces; use local firewall/network controls and do not expose a development instance publicly.

## Interactive API QA

First complete setup and leave `npm run start:dev` running in one terminal. Swagger UI is at **http://localhost:3000/api** and generated OpenAPI JSON is at **http://localhost:3000/api-json**, not `/docs`.

In another terminal, run this Node 24 snippet from the repository root. It checks a public route, registers a unique disposable user, logs in, reads the authenticated user, and creates/reads/deletes an article. It prints no tokens or passwords.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
const base = 'http://127.0.0.1:3000/api';
async function request(path, method = 'GET', body, token) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Token ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, 200, `${method} ${path}: ${response.status}`);
  return response.json();
}
assert.ok(Array.isArray((await request('/tags')).tags));
const suffix = randomBytes(8).toString('hex');
const credentials = { email: `qa-${suffix}@example.test`, password: randomBytes(16).toString('hex') };
await request('/users', 'POST', { user: { ...credentials, username: `qa-${suffix}` } });
const { user } = await request('/users/login', 'POST', { user: credentials });
assert.equal((await request('/user', 'GET', undefined, user.token)).user.email, credentials.email);
const { article } = await request('/articles', 'POST', {
  article: { title: `QA ${suffix}`, description: 'Smoke check', body: 'Disposable article', tagList: ['qa'] },
}, user.token);
assert.equal((await request(`/articles/${article.slug}`)).article.slug, article.slug);
await request(`/articles/${article.slug}`, 'DELETE', undefined, user.token);
console.log('PASS: public route, registration, login, current user, article create/read/delete');
JS
```

Authentication uses **`Authorization: Token <JWT>`**, not `Bearer` and not sessions. In Swagger's Authorize dialog, enter the complete `Token <JWT>` value. Registration and login are public, so no shared test credentials or auth bypass are needed.

The manual check leaves its disposable user and `qa` tag in the chosen database. For a completely disposable manual session, use a unique scratch directory and an absolute `DATABASE_URL` in **both** the setup and server terminals. Stop the server before deleting only that scratch directory. Automated integration tests do this isolation and cleanup for you.

## Checks and tests

After `npm ci`, generate the Prisma client, then run:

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

Tests need no local `.env`, running server, shared account, or development database. Each integration suite creates a unique `.test-db-*` directory under the root, initializes its own SQLite database, injects a random JWT secret, and removes only its own directory after closing the application. Tests clear only that isolated database between cases.

- Unit tests: `src/**/*.spec.ts`.
- API integration tests: `test/**/*.e2e-spec.ts`, using the same application factory, Express adapter, body parsing, guards, global validation, Swagger setup, and error filter as production.
- Collection only: `npm test -- --listTests`.
- Coverage: `coverage/`, enforcing 70% statements/lines/functions and 60% branches across handwritten source, including uncovered files. Generated Prisma code is excluded.
- Test duration reports: `reports/junit.xml`. CI retains this report and coverage artifacts.
- Format files intentionally with `npm run format`. Pre-commit hooks format and lint staged files; CI independently runs the checks.

## Architecture and conventions

- `src/main.ts` starts the server; `src/app.ts` creates the shared Express/Nest application.
- `src/http/` holds request body parsing, the supported content type guard, and Express adjustments that keep the API's HTTP behavior unchanged.
- `src/config/environment.ts` validates configuration. JWT signing and verification share the same secret validation.
- `src/app.module.ts` imports feature modules and global configuration/database providers.
- `src/{articles,profiles,tags,user,users,auth}/` contain controllers, services, DTOs, and guards. `users` handles registration/login; `user` handles the authenticated user's profile.
- `src/prisma/` owns database lifecycle; `prisma/schema.prisma` is the SQLite data model.
- `src/generated/prisma/` is generated and ignored. Regenerate it, never edit it.
- Controllers handle HTTP mapping, services handle business/database operations, and DTOs describe responses and validation. Request authentication uses Passport local/JWT strategies; passwords are Argon2 hashes.

See [AGENTS.md](AGENTS.md) for agent workflow, naming conventions, and safe-change instructions.

## Repository safeguards and remaining work

GitHub Actions runs clean installation, generation, lint/format/type checks, build, and the complete coverage suite on pushes and pull requests. Issue and PR templates describe expected context and verification.

Live GitHub settings are not managed by this branch. Before relying on CI as a merge gate, protect `main`: require PRs, at least one approval, and the **Checks** status; block force-pushes/deletion and direct pushes (including administrator bypass where appropriate). Assign CODEOWNERS only after maintainers agree on ownership.

Production deployment, monitoring/alerting, privacy/data-retention policy, release automation, and dependency-security upgrades remain separate work. Do not treat this example API as production-hardened.
