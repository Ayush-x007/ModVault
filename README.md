# ModVault: a mod editor with built-in version control

Open any game file, edit it, see exactly what changed, and go back to a working version in one click.
Settings, configs, scripts, `.bin` / `.dat` / `.sav` files, `.pak` archives, ZIP-style mod packs. Everything runs in your browser, nothing is uploaded.

## Run it
- Double-click `index.html`, **or** put the folder on GitHub Pages / Netlify / Vercel (no build step).
- Click **Add files** and pick any game file to start. Each file starts at version 1.

## What kinds of files work
| File | What you get |
|---|---|
| `.json`, `.ini`, `.cfg`, `.conf`, `.properties`, key=value files | **Properties** editor (switches, number boxes, notes, safe ranges, risk warnings) plus a **Text** editor with line numbers |
| Any other text (`.lua`, `.xml`, `.txt`, scripts, ...) | **Text** editor with line numbers, versions, compare, restore |
| Any binary file (`.bin`, `.dat`, `.sav`, `.pak`, ...) | **Hex** editor with search, go-to and a value **Inspector**; **Strings** finder; versions, byte-level compare, restore |
| ZIP, PK3, PK4, JAR | Hex + **Archive** browser: list, preview and extract files; compare which files changed between two versions |
| Quake PAK, Doom WAD | The same Archive browser |
| Unreal Engine `.pak` | Detected and labelled with its version. The inside is usually encrypted or compressed, so files are not listed, but hex, history and compare work |
| Other archives (VPK, BSA, BA2, RPF, 7z, RAR, ...) | Detected by name or signature; hex, history and compare work (no file list yet) |

You can add many files at once and tag them with a game name.

## The hex editor
Click a byte, then type two hex digits to change it (changed bytes turn amber). Arrow keys, PageUp/PageDown, Home/End move around.
**Go to** takes `0x1F40` or a decimal. **Find** searches for hex bytes (`DE AD BE EF`) or text. The **Inspector** shows the bytes at the cursor as 8/16/32-bit
numbers (little and big endian), floats and text, which is how modders find values like gold, health or coordinates.
The **Strings** tab lists readable text hidden inside a binary (ASCII and UTF-16) and jumps to it in the hex editor.

## Files
```
index.html              the page
css/style.css           editor look: dark slate, amber accent
js/core.js              text logic: parse, edit, diff (LCS), risk warnings
js/formats.js           binary logic: file types, ZIP/PAK/WAD readers, CRC32, hex tools, byte diff
js/db.js                saving in the browser (IndexedDB, memory fallback)
js/ui.js                small shared helpers (safe element builder, dialogs, toasts)
js/hex.js               hex editor, strings finder, archive browser
js/app.js               screens, versions, history, compare, backup
tests/core.test.js      22 unit tests      ->  npm test
tests/formats.test.js   17 unit tests      (builds real ZIP / PAK / WAD files to test the readers)
tests/e2e.py            82 browser checks  (Playwright: clicks through the real app)
```

## The ideas inside (explained simply)
1. **The diff (LCS).** To see what changed, find the longest set of lines that appear in both versions in the same order; everything else was added or removed. It is the *Longest Common Subsequence* problem solved with dynamic programming (practice: LeetCode 1143). Identical lines at the start and end are trimmed first, which makes normal edits fast.
2. **Fingerprints (SHA-256, CRC32).** Each version has a SHA-256 fingerprint, so "nothing changed" is instant. ZIP files already store a CRC32 checksum for every file inside, so ModVault can tell which files in a mod pack changed without unpacking them. For PAK and WAD it computes CRC32 itself.
3. **Reading file formats from their bytes.** A Quake PAK starts with `PACK`, then points to a directory of 64-byte records (name, offset, size). A WAD has a 16-byte record per lump. A ZIP keeps its directory at the *end* of the file. ModVault reads those headers directly. This is how real tools like 7-Zip and mod managers work.
4. **Parsing without breaking the file.** In an `.ini` file only the value part of one line is replaced, so comments and layout stay the same. JSON is changed by path (like `graphics.fov`).
5. **Byte ranges.** Compare scans two binaries and merges nearby differing bytes into ranges (offset, length, old bytes, new bytes).

## 2-minute walkthrough (for interviews)
Use real files from a game you mod, so the demo feels real.
1. "Mod files are easy to break and hard to undo, so I built a mod editor with version control." Add a **settings file** (JSON or INI).
2. Set a value to something extreme and press Save. Show the warning (for example *jumped from 6.5 to 650*). Save anyway, open **Compare**, then **Restore** the first version.
3. Add a **.pak or .zip mod pack**. Open the **Archive** tab, preview a script, extract a file. Then use **Add version from file** with a changed copy and show **Compare** listing the files that were added, removed or changed inside.
4. Add a **.sav or .bin** file. In **Hex**, click a byte and type new digits (check the Inspector), save, then show the changed byte range in Compare and restore.
5. "It detects formats from their bytes, so it works on any game's files."

## Questions you may be asked (and simple answers)
- **Why in the browser?** Game files can be private and large; nothing to host or secure, and it works offline. Trade-off: history lives in one browser, so I added Backup/Import and a storage-protection request.
- **How does compare work?** Text: LCS dynamic programming, O(n x m), with trimming and a safe fallback for huge changes. Binary: a byte scan that merges nearby differences into ranges. Archives: compare the file lists by name, size and CRC32.
- **How do you know a file is a PAK or ZIP?** By its first bytes ("magic numbers") and by checking the header makes sense (for example the directory must fit inside the file), not just by the extension.
- **Can it edit inside archives?** Not yet. It browses and extracts; you edit the extracted file, keep versions of it here, and repack with your usual tool. Writing archives is the next step.
- **Why restore as a new version?** So nothing is ever lost.
- **Security?** All names and contents are inserted as text, never as HTML, and there is a test with a file named like an HTML tag.
- **How did you test it?** 39 unit tests (including hand-built ZIP/PAK/WAD files) and 82 end-to-end browser checks.
- **What would you improve?** Write support for archives, more formats (VPK, BSA, Unreal with keys), a data-type-aware value finder (search for "500" as a number), and a desktop version that watches a game folder.

## Honest limits
- Each file can be up to 100 MB. Many game archives are bigger, and every saved version is a full copy in browser storage. For very large files a desktop app would be the right tool.
- Browsers can clear storage in rare low-space cases; "Storage: protected" in the status bar means the browser agreed to keep it. Use Backup anyway.
- ZIP64, encrypted or unusual-compression archives open in hex only.
- Easy editing covers JSON and key/value files. JSON numbers above 2^53 lose precision (a JavaScript limit) and JSON is re-indented after an edit.
- Use it on files you are allowed to change. Editing values to gain an unfair advantage in online games breaks most games' rules and can get accounts banned.

## Resume line
> Built **ModVault**, a browser-based mod editor with version control (JavaScript, IndexedDB): property and text editors, a hex editor with value inspector, a binary-format reader for ZIP/PAK/WAD archives, LCS-based diff, risk warnings, one-click rollback and backup/import; covered by 39 unit tests and 82 end-to-end browser tests.
