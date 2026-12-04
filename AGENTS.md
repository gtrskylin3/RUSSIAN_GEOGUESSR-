# AGENTS.md

## Project

Static, no-build browser game «ГеоРоссия» (Russian-language UI). Vanilla ES modules plus vendored Leaflet. There is no `package.json`, bundler, framework, test suite, linter, or typechecker. Do not introduce npm tooling unless asked.

## Run / verify

- Must be served over HTTP; `file://` breaks ES modules and JSON fetches: `python3 -m http.server 8000`, then open http://localhost:8000.
- Quick checks: `node --check js/*.js` and `python3 -m json.tool data/locations.json >/dev/null`.
- No automated tests. Verify in-browser: settings → 5 rounds → summary, then reload to confirm localStorage persistence.
- Map tiles come from OpenStreetMap; when unavailable, `assets/map/world.geojson` is used as a fallback outline.

## Architecture

- `index.html` loads `assets/vendor/leaflet/leaflet.js`, then `js/main.js` as a module. All screens are sections in this single page, switched by hash routing.
- `js/main.js` — hash router (`#home`, `#settings`, `#game`, `#summary`, `#atlas`, `#records`, `#about`), DOM rendering, event wiring. It looks up elements by hardcoded IDs; keep IDs in sync when editing HTML.
- `js/game.js` — round selection/eligibility, timer, hints, phase transitions; `ROUND_COUNT = 5`.
- `js/map.js` — Leaflet guess map, markers, fallback GeoJSON, antimeridian handling.
- `js/score.js` — haversine distance and scoring formula.
- `js/storage.js` — localStorage under key `georussia.v1` (records + unlocked places).
- `data/locations.json` — 50 places; its field shape is consumed directly by the modules.
- `sources.html` and `SOURCES.md` are separate hand-maintained files; there is no generator.

## Content changes

- Add images as `assets/images/NNN.webp` (currently `001`–`050`; the hero image is `hero.webp`).
- Each location needs a unique numeric `id`, `category` in `cities|culture|nature`, `difficulty` in `easy|medium|hard`, optional tags `siberia|archive|peoples`, two hints, `latitude`/`longitude`, a reference `sourceUrl`, and image credit fields (`imageAuthor`, `imageLicense`, `imageLicenseUrl`, `imageSource`).
- Update both `sources.html` and `SOURCES.md` when adding or removing a place.
- Keep all user-facing text and place content in Russian (`<html lang="ru">`).