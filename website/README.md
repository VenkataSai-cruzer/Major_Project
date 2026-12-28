# SecureAssess beta website

Static website, no build step. Publish this `website/` folder with Cloudflare
Pages (output directory: `website`) or copy its contents to a `gh-pages`
branch root for GitHub Pages. Full owner steps: `../docs/RELEASE-BETA.md`.

Download buttons link to the v0.1.0-beta GitHub release tag page because
GitHub's `/releases/latest` skips pre-releases.

Product screenshots are optimized WebP images embedded as base64 data URIs in
`index.html`. This keeps the published site fully static and offline-capable
while keeping every file in this folder UTF-8 text.
