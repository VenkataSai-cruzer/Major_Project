# SecureAssess beta release — owner steps

This is the exact release order for **v0.1.0-beta**. Do the steps in order.
Do not publish the website download buttons as “ready” until the GitHub
release page shows both installer files.

## 1. Build the Windows installers

1. Open GitHub → **Major_Project** → **Actions**.
2. Open **Build installers**.
3. Click **Run workflow** → **Run workflow**.
4. Wait for the green tick. If it fails, open the failed step and fix that
   error first; do not upload an older artifact.
5. On the finished run, download the **SecureAssess-installers** artifact.
6. Unzip it and confirm these three files are present:
   - `SecureAssess-Server-Setup-0.1.0-beta.exe`
   - `SecureAssess-Student-Setup-0.1.0-beta.exe`
   - `release-manifest.json`

## 2. Create the GitHub beta release

1. Open GitHub → **Major_Project** → **Releases** → **Draft a new release**.
2. Tag: `v0.1.0-beta` (create the tag from `main` after this branch is merged).
3. Title: `SecureAssess v0.1.0-beta — Windows lab pilot`.
4. Copy the ready text from `docs/release-notes-v0.1.0-beta.md` into the
   release description.
5. Upload both `.exe` files and `release-manifest.json`.
6. Tick **Set as a pre-release**.
7. Click **Publish release**.
8. Open <https://github.com/VenkataSai-cruzer/Major_Project/releases/tag/v0.1.0-beta>
   and confirm both installers download.

> Why the website links to the tag page, not `/releases/latest`: GitHub's
> “latest” link skips pre-releases, so it would not reliably open this beta.
> The tag link always opens v0.1.0-beta.

## 3. Publish the website

The static site is in `website/`. It needs no build command.

### Option A — GitHub Pages (simplest)

GitHub Pages cannot publish an arbitrary `website/` folder directly from a
branch; it publishes the branch root or `/docs`. Use one of these:

- **Recommended:** use Cloudflare Pages below, pointing at `website/`; or
- copy the contents of `website/` to the root of a `gh-pages` branch, then in
  GitHub → **Settings → Pages** choose branch `gh-pages`, folder `/ (root)`.

### Option B — Cloudflare Pages

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** →
   **Connect to Git**.
2. Select `VenkataSai-cruzer/Major_Project`.
3. Build command: leave empty.
4. Build output directory: `website`.
5. Deploy, then open the generated `*.pages.dev` address.

## 4. Final check (do not skip)

- [ ] Website opens on phone and desktop; menu works on phone.
- [ ] **Download Server Setup** opens the v0.1.0-beta release page.
- [ ] **Download Student Setup** opens the same release page.
- [ ] Both `.exe` files and `release-manifest.json` are on the release.
- [ ] Pilot on one server PC and one student PC (see `docs/INSTALLERS.md`).
- [ ] Only after the pilot: install in one full lab and run a practice exam.

## Honest beta limits to keep in every announcement

- Windows only for these installers.
- Unsigned installers: SmartScreen may show **More info → Run anyway**.
- Safe Exam Browser is needed on student PCs for the strong lock.
- Pilot first; do not start with an important exam in a full lab.
