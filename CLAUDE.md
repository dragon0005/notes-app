# Notes app — context for Claude

Browser-only Markdown notes app. This repo is the **app code** (public, served by GitHub Pages from `main` at https://dragon0005.github.io/notes-app/). Notes live in a **separate private repo**, `dragon0005/notes-data`, written by the app through the GitHub API with a fine-grained token.

## Architecture
- Plain ES modules, no build step for deploy. Entry: `index.html` → `js/app.js` (UI).
- `js/store.js` — IndexedDB (`notes`, `revisions`, `meta`); `updateNote(id, fn)` is an atomic read-modify-write.
- `js/sync.js` — pull then push; each note tracks `baseSha`/`basePath`. One batched commit per sync via the Git Data API (`js/github.js`); a 422 on the ref update means the branch moved → pull and retry (max 3). Edits on two devices → remote version stays, local becomes a `(conflict …)` copy.
- `js/crypto.js` — token encrypted with the passphrase (PBKDF2 310k → AES-GCM), stored in localStorage `notes-app:config`.
- `js/markdown.js` — YAML front matter + Markdown.
- `js/folders.js` — folder paths. A note's `dir` ("Work/Projects") is its folder; files live at `notes|trash/<dir>/<id>.md`, and `notes/<dir>/.keep` keeps empty folders. Pending folder adds/deletes are `meta.folderOps`, pushed in the same commit as note changes. History follows moves via GitHub's `previous_filename`.
- `js/editor.js` — visual editor + toolbar over `vendor/editor.min.js` (Tiptap 2.27.3 + tiptap-markdown 0.8.10). Notes are still saved as Markdown.
- `sw.js` — network-first service worker. **Bump `CACHE` whenever app files change.**

## Editing the visual editor
- Source is `tools/editor-entry.js` (Tab/Shift+Tab list indent, checklist tight lists, Markdown options). After changing it: `cd tools && npm install && npm run build`, and commit the rebuilt `vendor/editor.min.js`.
- All `@tiptap/*` packages must stay on the same version (pinned with `overrides` in `tools/package.json`); mixed versions break the bundle.
- Underline/highlight are saved as `<u>`/`<mark>`; Tab outside lists inserts two non-breaking spaces.

## Testing
- `cd tests && npm install && npm test` runs everything: `sync.test.mjs` (fake-indexeddb + in-memory GitHub mock, two devices), `editor.test.mjs`, `folders.test.mjs` (uses `tests/fake-github.mjs`, an in-memory GitHub API), `guide.test.mjs`, `device.test.mjs` (puppeteer-core with the local Chrome, at 1280px and 390px).
- Browser tests start their own static server (`tests/helpers.mjs`); pass a URL to test the live site instead: `node run.mjs https://dragon0005.github.io/notes-app/`.
- Add checks to the matching file when changing a feature, and run the whole suite before reporting work as done. Look at the screenshots in `tests/screenshots/`.
- To try the app by hand: `python3 -m http.server 8000` in the repo root.

## Workflow
- Only commit, push or merge when the user asks. For bigger features the user may ask for a separate branch first.
- After anything reaches `main`, wait for the Pages build and smoke-test the live site.
