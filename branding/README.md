# Branding (deployment-local)

Everything in this folder except this README is ignored by git: it holds one
deployment's logo, colours and fonts, which are not part of the open-source
code. Caddy serves files from here in place of the neutral defaults in
`www/theme/`. Recognised files:

- `logo.png`: shown in the page header (about 64x64 px on screen; supply ~256 px square).
  Without it, the header shows ORG_NAME (or the page title) as a text wordmark.
- `theme.css`: overrides the CSS variables `--brand`, `--accent`, `--text`,
  `--bg`, `--font`, and may add `@font-face` rules for self-hosted fonts.
  Paths in it are relative to this folder (e.g. `url("fonts/x.woff2")`).
- any other files `theme.css` refers to (fonts, images).

Organisation name and page texts come from `.env` (ORG_NAME, PAGE_TITLE, ...).
See the main README, "Branding".
