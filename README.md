# yeying-tester

End-to-end Playwright + Chromium test suite for the YeYing community products.

The per-product E2E scope is tracked in [`docs/test-cases/`](docs/test-cases/).
Those documents describe expected coverage; they do not represent the latest
runtime results. See [`docs/README.md`](docs/README.md) for the documentation
map and [Tester core concepts](docs/architecture/核心概念.md) for shared terms.

## What this repo covers

| product      | frontend / dev port  | backend port            | what is tested                                              |
| ------------ | -------------------- | ----------------------- | ----------------------------------------------------------- |
| warehouse    | 5125 (Vite)          | 6065 WebDAV, 6066 admin | admin login, WebDAV PROPFIND/PUT/GET, bucket UI             |
| node         | 8991                 | 8100                    | home, navigation, publish-app view                          |
| router       | 5181 (Vite)          | 3011 (Go API)           | admin root page, sidebar items                              |
| chat         | 3020                 | embedded Next.js API    | home, new-chat dialog; LLM conversation tests gated on keys |
| social       | 8053                 | 8888 (via /api)         | login, nav after auth                                       |
| wallet       | extension UI         | embedded extension APIs | account, network, dApp connection and signing flows         |
| project      | 20833 (APP_DEV_PORT) | same                    | login, dashboard sidebar                                    |
| knowledge    | 5113                 | 8000 FastAPI            | home, search box, /health                                   |
| marketplace  | none (static)        | none                    | index.json schema and shape                                 |
| book        | none (docs)          | none                    | SUMMARY.md links                                            |
| orchestrator | 5174                 | 3900 uvicorn            | wallet login, cookie session, protected console routes      |

## Layout

```
tester/
├── playwright.config.ts          # 11 projects, one per product
├── shared/                       # env, auth, api, fixtures, reporters
├── scripts/                      # check-env, list-projects, reset-state
└── products/<name>/              # one directory per product
    ├── playwright.config.ts      # product-specific overrides
    ├── tsconfig.json
    ├── fixtures.ts
    ├── pages/                    # optional Page Objects
    └── tests/*.spec.ts
```

## Prerequisites

- Node.js ≥ 24.18 (a `.nvmrc` is provided)
- npm (bundled with Node.js)
- Playwright browsers (`npm run browsers:install`)
- Each product running on the documented ports

## First-time setup

```bash
npm install --package-lock=false
npm run browsers:install
cp tester.env.template .env.local   # tweak BASE_URL / path values to match your local setup
```

Linux 打包会复用 `~/.cache/yeying/tester/playwright` 中的 Playwright 浏览器
revision，并使用完整 Chromium channel 跳过不需要的 headless shell 下载。npm 和
Playwright 默认使用国内镜像；可用 `NPM_CONFIG_REGISTRY`、`PLAYWRIGHT_DOWNLOAD_HOST`
和 `TESTER_BUILD_BROWSER_CACHE` 覆盖。缓存只用于构建，浏览器仍会完整复制进发布包，
运行机不依赖打包机目录。

## Environment selection (local / test / prod)

Config is loaded from a single `.env.<env>` file chosen by the `TEST_ENV`
variable (see `shared/env.ts`):

- `TEST_ENV=local|test|prod` — load exactly `.env.<env>`; a missing file is a
  hard error (so you never silently run against the wrong config).
- `TEST_ENV` unset — cascade: the first of `.env.local` → `.env.test` →
  `.env.prod` that exists wins. None existing is fine (CI sets vars directly).

Only one file is ever loaded — it's a selection model, not layering. Compose
the environment as an inline prefix on any existing script; no `--` needed:

```bash
npm run test:wallet                  # default → .env.local
TEST_ENV=test npm run test:wallet    # → .env.test
TEST_ENV=prod npm run test:wallet    # → .env.prod
TEST_ENV=test npm run test:chat      # works for every product
```

(`npm run test:wallet` / `TEST_ENV=test npx playwright test --project=wallet`
work identically.) The `.env.local` / `.env.test` / `.env.prod` files are all
gitignored.

## Common commands

| Command                           | What it does                                         |
| --------------------------------- | ---------------------------------------------------- |
| `npm test`                        | run every project's tests                            |
| `npm run test:<product>`          | run a single product (e.g. `npm run test:warehouse`) |
| `npm run list`                    | enumerate every test without executing               |
| `npm run env:check`               | verify each `*_BASE_URL` is reachable                |
| `npm run env:list`                | print per-product env-var matrix                     |
| `npm run typecheck`               | `tsc -b` across every project                        |
| `npm run lint` / `npm run format` | eslint / prettier                                    |
| `npm run report`                  | open the last HTML report                            |
| `npm run clean`                   | remove reports, results, tsbuildinfo                 |

On a Linux test machine, use the isolated browser entrypoint for safe runs:

```bash
bash scripts/browser-runtime.sh node node_modules/@playwright/test/cli.js test \
  --config=playwright.safe.config.ts --project=router --workers=1
```

This requires Bubblewrap and Xvfb (when `DISPLAY` is unset). It masks host
sysfs and GPU devices and uses software rendering. `scripts/test.sh` integration
and E2E suites and the scheduled report runner already use this entrypoint.
Direct Linux safe-config execution without isolation is rejected before tests
start; `--list` still works without launching a browser. Regular local
`playwright.config.ts` runs retain their existing development behavior.

> Prefix any of the above with `TEST_ENV=local|test|prod` to pick the config
> file — see [Environment selection](#environment-selection-local--test--prod).

## Verifying the scaffold without real services

The framework is decoupled from the products. You can verify the harness with
three steps that do not require any product running:

1. `npm install --package-lock=false`
2. `npx playwright install chromium`
3. `npm run list` — you should see every project's tests enumerated.

For a smoke run, start a Python static server:

```bash
python3 -m http.server 5125 --directory /tmp/stub &
WAREHOUSE_BASE_URL=http://localhost:5125 npm test -- --project=warehouse
```

The first `smoke` spec in each product only asserts a 2xx response, so it will
pass against any HTTP server.

## Bring-up recipes

Artifact-mode E2E connects to prestarted product services and does not start
shared middleware. The test-machine readiness procedure is maintained in
[`docs/operations/test-environment.md`](docs/operations/test-environment.md).
Local-source mode can start a selected product dependency closure after
preflight; see [`docs/operations/local-source-mode.md`](docs/operations/local-source-mode.md).

## Conventions

- Selectors: prefer `getByRole`, `getByLabel`, `getByText`. Hard-coded strings
  only when no semantic hook exists.
- Specs start with a comment naming the env vars they consume.
- Optional vars (LLM keys, wallet keys) cause a `test.skip()` with a clear
  reason when missing.
- All auth helpers live in `shared/auth.ts` as signatures; each product
  implements the strategies it needs in its `pages/`.

## Scheduled test-machine reports

Daily execution, reports, and Feishu notifications are documented in
[docs/operations/reports.md](docs/operations/reports.md). Protected manual runs
and main-update triggers are described in [docs/business/batches.md](docs/business/batches.md).
To preview a published single-product result against a Project task, see
[Project evidence delivery](docs/integrations/project-evidence.md). Sending requires an explicit command.

## License

MIT — see `LICENSE`.

## Deployment and operations

See [Tester deployment](docs/operations/deployment.md) for packaged deployment, runtime configuration, Nginx integration, verification and rollback. The community artifact contract is maintained in `book/yeying/specification/PACKAGING.md`.
