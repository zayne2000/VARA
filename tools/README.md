# tools

## screenshot-site.mjs

Crawls a site and captures full-page screenshots of every page it finds, then
writes a contact sheet for review.

```
NODE_PATH=/opt/node22/lib/node_modules \
  node tools/screenshot-site.mjs https://anthonymarshallprugel.com/ --out screenshots
```

- Page discovery: `sitemap.xml` (following a sitemap index) plus a same-origin
  link crawl from the start URL. Assets and cross-origin links are skipped.
- Per page: desktop (1440x900 @2x) and mobile (iPhone 13) full-page PNGs. Each
  page is scrolled to the bottom first so lazy-loaded images render.
- Output: `<out>/index.html` (side-by-side contact sheet), `<out>/pages.json`
  (url, title, HTTP status, any error), and the PNGs.

Flags: `--out <dir>`, `--max <n>` (default 100), `--no-mobile`,
`--include-hash` (treat `#anchor` links as separate pages — useful for
single-page sites whose sections are anchors).

Requires Playwright with Chromium. `NODE_PATH` only matters when Playwright is
installed globally rather than in this repo.
