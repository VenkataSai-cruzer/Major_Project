# Code health — dependencies, lint, formatting

Easy-English policy for keeping SecureAssess maintainable. Last cleanup:
`chore/package-health` (multer 2.x, unused packages removed, ESLint and
Prettier added).

## Commands

```bash
npm run lint          # ESLint across backend, frontend, agent, e2e
npm run lint:fix      # apply safe auto-fixes only
npm run format        # Prettier write (config/docs/README scope, see below)
npm run format:check  # Prettier check, same scope
npm run test:all      # typecheck + backend + frontend + agent + build
npm run test:e2e      # Playwright end-to-end
```

## Lint policy

- ESLint 9 flat config (`eslint.config.js`): recommended JS + TypeScript
  rules, React Hooks rules for the frontend, Node globals for
  backend/agent, browser globals for the frontend.
- **Errors fail.** Real-bug rules stay at error level.
- Legacy noise is warn-level so it stays visible without hiding real
  bugs: `@typescript-eslint/no-explicit-any` (271 at first run) and
  unused vars. Tighten folder by folder as counts come down; do not
  silence a rule repo-wide to make the number look good.
- The Lab Agent is plain CommonJS on purpose (zero dependencies), so
  `require()` rules are off there. Lazy `require()` in backend
  health/test setup is warn-level with the reason in the config.
- Idempotent migration rollbacks may swallow "already gone" errors
  (`no-empty` with `allowEmptyCatch`).

## Formatting policy

Prettier config is in `.prettierrc.json` (single quotes, semicolons,
100-column, trailing commas). The repo was not written with Prettier,
so formatting everything at once would be one giant unreviewable diff.
`format`/`format:check` therefore cover the config files, this doc and
the README for now. Rule for new work: format files you create or
substantially rewrite; expand the checked scope folder by folder.

## Dependency policy

- Patch/minor updates inside the declared semver range: apply with
  `npm update`, then run `test:all` + `test:e2e`.
- Major upgrades are separate, reviewed changes with their own tests —
  never bundled into a cleanup. Known future majors (not done in the
  package-health pass): React 19, Express 5, Vite 6+/plugin-react 6,
  Tailwind 4, react-router 7, framer-motion 11+, lucide-react 1.x,
  openai 5+, pdf-parse 2, bcryptjs 3, better-sqlite3 13, dotenv 17+,
  date-fns 4, ESLint 10.
- Remove a package only with grep proof it is unused, and keep the
  lockfile committed so `npm ci` reproduces the install.
- `npm audit` needs registry audit access; if the registry policy
  blocks it, say so honestly instead of claiming a clean audit.

## CI snippet (owner adds manually)

The GitHub App used for pushes has no Workflows permission, so the
owner adds these steps to `.github/workflows/ci.yml` by hand:

```yaml
- name: Lint
  run: npm run lint
- name: Format check
  run: npm run format:check
```

Place them after `npm ci` and before the test steps. Lint warnings do
not fail the job; lint errors do.
