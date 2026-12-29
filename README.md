# Relook website

Static site for Relook: home fixes and insurance for Utah homeowners.

- `index.html`: the whole page (styles and scripts included)
- `assess/index.html`: homeowner self-assessment at /assess. Prices, findings, timelines and photo steps are in the `RELOOK` object at the top of the file. It prints two PDFs: the homeowner's report and the agent's proof pack. Address suggestions come from Google when `GOOGLE_MAPS_API_KEY` (same place) is set, otherwise from ArcGIS
- `assess/agents/index.html`: page at /assess/agents where agents make their client link (not linked from the site)
- `relook-logo.png`: logo
- `img/`: photos (hero, before/after pairs, Home Care, closing)

Hosted on Netlify: no build step, publish directory is the repository root.

## Shared reports

When a homeowner chooses "Send my photos to Relook" in the self-assessment, their report and photos are stored in Netlify Blobs and opened with a private link (`/assess/#r=...`).

- `netlify/functions/reports.mjs`: saves, shows and deletes reports
  Finished work: open the report link, tap "Relook crew sign-in" and add after photos. Needs the environment variable `RELOOK_PASSCODE` (12 characters or more) in Netlify
- `netlify/functions/cleanup-reports.mjs`: deletes expired reports once a day
- `netlify/lib/reports.mjs`: `KEEP_DAYS`, how long reports are kept (also change `keepDays` in `assess/index.html`), and `KEEP_DONE_DAYS` once finished work is added
- `package.json`: the storage library these use. Netlify installs it on deploy
