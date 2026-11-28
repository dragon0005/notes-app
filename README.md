# Notes

A Markdown note-taking app that runs in the browser (no server) and backs every note up, with full version history, to a **private GitHub repository**.

- **Visual editor:** select text and press a toolbar button to apply bold, italic, underline, cross-out, highlight, headings, bulleted/numbered lists, checklists, quotes, code or links. **Tab** and **Shift+Tab** change a list item's level. Notes are still saved as Markdown, and a **Markdown** mode shows the raw text.
- **Folders:** the left panel shows Recent notes on top and a folder tree below. Folders can be nested; move notes by drag and drop or with the 📁 button in a note. They're real folders in the notes repo.
- **Instant local saves:** notes live in the browser's IndexedDB, so the app works offline.
- **Batched GitHub commits:** a commit is made ~10s after you stop typing, when you press `Ctrl/Cmd+S` or Sync, or when you leave the tab. Each sync is one commit containing all changed notes.
- **Undo anything:**
  - **History** shows every GitHub version of a note, plus snapshots kept on this device. You can view a diff and restore any version; a restore is a new commit, so nothing is rewritten.
  - **Delete** moves a note to **Trash** (`trash/` in the repo).
  - **Delete forever** removes the file, but the **Recover** tab finds it in git history and brings it back.
- **Multiple devices:** the app pulls on open, on focus and every 60s. If the same note was edited on two devices, both versions are kept: the other device's version stays in place and yours is saved as a `(conflict …)` copy.
- **Token security:** the GitHub token is encrypted with your passphrase (PBKDF2 + AES-GCM) and only decrypted in memory. You enter the passphrase each time you open the app.
- **Add a device:** set up another phone or computer by scanning a QR code and typing a one-time code, with no token to paste.

## Setup

### 1. Publish the app (this repo) with GitHub Pages
1. Create a repo, e.g. `notes-app`, and push this code to its `main` branch.
2. In the repo, open **Settings → Pages → Build and deployment**, choose **Deploy from a branch**, then `main` / `(root)`.
3. The app will be at `https://<your-user>.github.io/notes-app/`.

### 2. Create the notes repo
Create a **private** repo, e.g. `notes-data`. It can be empty; the app initializes it.

### 3. Create a fine-grained token
In GitHub, go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**:
- **Repository access:** *Only select repositories*, then choose `notes-data`.
- **Permissions:** *Contents*, set to **Read and write** (Metadata read-only is added automatically).
- **Expiration:** your choice. When it expires, use *Settings → Replace token* in the app.

### 4. Connect
Open the app and enter your username, `notes-data`, the token and a passphrase.

### 5. Add your other devices
On a device that's already connected, press **📱 Add a device** (bottom left). On the new device, scan the QR code or open the link, type the one-time code shown, and choose a passphrase for that device. After that it unlocks with just the passphrase.
- The link holds the token encrypted with the one-time code (PBKDF2 + AES-GCM). It's useless without the code, and it stops working after 30 minutes.
- The link's data sits after `#`, so it never reaches GitHub Pages or any server.
- If a link and its code both leak, replace the token on GitHub (*Settings → Replace token* in the app).

## Notes repo layout
```
notes/<id>.md                 notes with no folder (YAML front matter + Markdown body)
notes/Work/Projects/<id>.md   a note in the folder Work › Projects
notes/Work/.keep              marks a folder, so empty folders exist too
trash/Work/<id>.md            a note in Trash (it remembers its folder for Restore)
README.md
```
Files are named by a stable ID, so renaming a note doesn't break its history. Moving a note or renaming a folder moves its files in one commit, and the app's History follows a note across moves. You can also read and edit notes directly on github.com; the app picks up the changes.

## Good to know
- Only the token is encrypted. Notes cached in the browser are stored as plain text, like any web app's data, so use the app on devices you trust.
- *Reset device* (Settings) clears the local cache and token. Notes on GitHub are untouched.
- After changing the app's files, bump `CACHE` in `sw.js` so installed copies update promptly.

## Development
No build step. Serve the folder locally and open it:
```
python3 -m http.server 8000
# http://localhost:8000
```

### Tests
The `tests/` folder has automated tests. Browser tests drive your installed Google Chrome (set `CHROME_PATH` if it's somewhere unusual) and start their own local server.
```
cd tests && npm install
npm test                                            # everything
npm run test:sync                                   # sync engine (two simulated devices) + crypto
npm run test:editor                                 # visual editor, laptop and phone widths
npm run test:folders                                # folders, split sidebar, drag and drop (fake GitHub)
npm run test:guide                                  # Guide panel
npm run test:device                                 # Add a device (two browser profiles)
node run.mjs https://dragon0005.github.io/notes-app/  # browser tests against the live site
```
Screenshots go to `tests/screenshots/` (not committed). Browser tests never touch GitHub: they use local data only, or a stubbed GitHub API.

### Editor bundle
The visual editor ([Tiptap](https://tiptap.dev) + `tiptap-markdown`) is pre-bundled into `vendor/editor.min.js`. Rebuild it only after changing `tools/editor-entry.js` or upgrading the editor:
```
cd tools && npm install && npm run build
```
