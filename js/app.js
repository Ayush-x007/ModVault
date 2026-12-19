/* =========================================================
   ModVault app: connects the logic (core.js, formats.js), the saving
   (db.js) and the screens (hex.js and this file).
   ========================================================= */
(function () {
    'use strict';

    var C = window.MVCore, F = window.MVFormats, DB = window.MVDB, V = window.MV.views, ui = window.MV.ui;
    var $ = ui.$, h = ui.h, toast = ui.toast, openModal = ui.openModal, confirmBox = ui.confirmBox;
    var fmtDate = ui.fmtDate, fmtSize = ui.fmtSize, download = ui.download, hex2 = ui.hex2;
    var MAX_BYTES = 100 * 1024 * 1024;
    var LABELS = { props: 'Properties', text: 'Text', hex: 'Hex', strings: 'Strings', archive: 'Archive', history: 'History', compare: 'Compare' };

    var S = {
        db: null, persistent: true, protectedStore: null,
        games: [], files: [], game: null, file: null, versions: [],
        working: '', parsed: { fields: [], error: null }, baseFields: [], baseMap: {},
        bin: null, binBase: null, binEdits: new Set(), sig: null, container: null, hex: null,
        view: 'props', filter: '', cmpFrom: null, cmpTo: null, cursor: '', ui: {}
    };

    /* ---------- small helpers ---------- */
    function latest() { return S.versions[S.versions.length - 1]; }
    function isText() { return !!S.file && S.file.enc === 'text'; }
    function dirty() {
        if (!S.file || !latest()) return false;
        return isText() ? S.working !== latest().content : S.binEdits.size > 0;
    }
    function isTruthy(v) { return /^(true|on|yes)$/i.test(v); }
    function versionBytes(v) {
        if (v.enc === 'text') return new TextEncoder().encode(v.content);
        if (v.enc === 'b64') return C.b64ToBytes(v.content);
        return v.content instanceof Uint8Array ? v.content : new Uint8Array(v.content);
    }
    function viewsFor() {
        if (isText()) return S.file.format === 'text' ? ['text', 'history', 'compare'] : ['props', 'text', 'history', 'compare'];
        var list = ['hex', 'strings'];
        if (S.sig && S.sig.entries) list.push('archive');
        return list.concat(['history', 'compare']);
    }
    function extOf(name) { var e = (name.split('.').pop() || '').toUpperCase(); return e.length > 5 || e === name.toUpperCase() ? 'FILE' : e; }

    /* ---------- loading ---------- */
    async function loadAll() {
        S.games = (await S.db.all('games')).sort(function (a, b) { return a.createdAt - b.createdAt; });
        S.files = (await S.db.all('files')).sort(function (a, b) { return a.createdAt - b.createdAt; });
    }

    function resetWorking() {
        if (isText()) {
            S.working = latest().content;
            S.parsed = C.parseFields(S.working, S.file.format);
            S.baseFields = S.parsed.fields.map(function (f) { return Object.assign({}, f); });
            S.baseMap = {}; S.baseFields.forEach(function (f) { S.baseMap[f.key] = f; });
            S.bin = S.binBase = S.sig = S.container = null; S.binEdits = new Set();
        } else {
            var b = versionBytes(latest());
            S.binBase = b; S.bin = new Uint8Array(b); S.binEdits = new Set();
            S.sig = F.detectType(b, S.file.name);
            S.container = S.sig.entries ? F.readContainer(b, S.sig.id) : null;
            S.working = ''; S.parsed = { fields: [], error: null }; S.baseFields = []; S.baseMap = {};
        }
    }

    async function selectFile(id) {
        if (dirty() && S.file && S.file.id !== id) {
            if (!await confirmBox('Unsaved changes', 'You have changes in "' + S.file.name + '" that are not saved as a version. Switch anyway and discard them?', 'Discard and switch', true)) return;
        }
        var f = S.files.find(function (x) { return x.id === id; });
        if (!f) { S.file = null; S.game = null; render(); return; }
        var vs = (await S.db.byIndex('versions', 'fileId', f.id)).sort(function (a, b) { return a.n - b.n; });
        S.file = f; S.versions = vs;   // set together, so nothing can see a file without its versions
        S.game = S.games.find(function (g) { return g.id === f.gameId; });
        S.filter = ''; S.hex = null; S.cursor = '';
        pointCompareAtLatest();
        resetWorking();
        var views = viewsFor();
        S.view = (isText() && S.file.format !== 'text' && S.parsed.error) ? 'text' : views[0];
        $('#side').classList.remove('open');
        render();
        $('#main').focus({ preventScroll: true });
    }

    function pointCompareAtLatest() {
        var n = S.versions.length;
        S.cmpTo = S.versions[n - 1].id;
        S.cmpFrom = (S.versions[n - 2] || S.versions[n - 1]).id;
    }

    /* ---------- creating files and versions ---------- */
    async function bytesInfo(bytes) {
        var binary = C.isBinaryBytes(bytes);
        return { binary: binary, text: binary ? null : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), bytes: binary ? new Uint8Array(bytes) : null, hash: await C.sha256Hex(bytes), size: bytes.length };
    }

    async function commit(file, info, message) {
        var n = (file.nv || 0) + 1;
        var v = {
            id: DB.uid(), fileId: file.id, n: n, message: message, createdAt: Date.now(),
            enc: info.binary ? 'bin' : 'text', content: info.binary ? info.bytes : info.text, size: info.size, hash: info.hash
        };
        await S.db.put('versions', v);
        file.nv = n; file.updatedAt = v.createdAt;
        await S.db.put('files', file);
        refreshStorage();
        return v;
    }

    async function addFileFromBytes(gameName, name, bytes) {
        if (bytes.length > MAX_BYTES) { toast('"' + name + '" is bigger than ' + fmtSize(MAX_BYTES) + ', which is too big for browser storage.', 'err'); return null; }
        var info = await bytesInfo(bytes);
        var game = S.games.find(function (g) { return g.name.toLowerCase() === gameName.toLowerCase(); });
        if (!game) { game = { id: DB.uid(), name: gameName, createdAt: Date.now() }; await S.db.put('games', game); }
        var file = {
            id: DB.uid(), gameId: game.id, name: name, createdAt: Date.now(), nv: 0, rules: {},
            enc: info.binary ? 'bin' : 'text', format: info.binary ? 'binary' : C.detectFormat(name, info.text)
        };
        await commit(file, info, 'Original file');
        await loadAll();
        if (navigator.storage && navigator.storage.persist && S.protectedStore === false) navigator.storage.persist().then(function (p) { S.protectedStore = p; renderStatus(); });
        return file;
    }

    async function saveVersion(message) {
        var info;
        if (isText()) {
            var tb = new TextEncoder().encode(S.working);
            info = { binary: false, text: S.working, size: tb.length, hash: await C.sha256Hex(tb) };
        } else {
            info = { binary: true, bytes: new Uint8Array(S.bin), size: S.bin.length, hash: await C.sha256Hex(S.bin) };
        }
        if (info.hash === latest().hash) { toast('Nothing has changed since the last version.'); return; }
        var v = await commit(S.file, info, message);
        S.versions.push(v);
        pointCompareAtLatest(); resetWorking(); render();
        toast('Saved as version ' + v.n + '.');
    }

    async function restoreVersion(v) {
        if (dirty() && !await confirmBox('Unsaved changes', 'Restoring will replace the unsaved changes in the editor. Continue?', 'Restore', true)) return;
        if (v.hash === latest().hash) { toast('Version ' + v.n + ' is already the latest one.'); return; }
        var bin = v.enc !== 'text';
        var info = { binary: bin, size: v.size, hash: v.hash };
        if (bin) info.bytes = new Uint8Array(versionBytes(v)); else info.text = v.content;
        var nv = await commit(S.file, info, 'Restored from version ' + v.n);
        S.versions.push(nv);
        pointCompareAtLatest(); resetWorking(); S.view = 'history'; render();
        toast('Restored. Your file is back to version ' + v.n + ' (saved as version ' + nv.n + ').');
    }

    async function updateFromFile(fileObj) {
        var bytes = new Uint8Array(await fileObj.arrayBuffer());
        if (bytes.length > MAX_BYTES) { toast('That file is bigger than ' + fmtSize(MAX_BYTES) + '.', 'err'); return; }
        var info = await bytesInfo(bytes);
        if (info.binary !== !isText()) { toast('This file is a different kind (' + (info.binary ? 'binary' : 'text') + ') than the one in your vault.', 'err'); return; }
        if (info.hash === latest().hash) { toast('That file is identical to the latest version.'); return; }
        var input = h('input', { type: 'text', class: 'inp', value: 'Updated from ' + fileObj.name, 'aria-label': 'Version note' });
        var res = await openModal('Save as a new version', h('div', { class: 'stack' }, h('p', { text: 'Add a short note so you remember what this version is.' }), input), [
            { label: 'Cancel', value: false }, { label: 'Save version', cls: 'primary', value: true }]);
        if (!res) return;
        var v = await commit(S.file, info, input.value.trim() || 'Updated from file');
        S.versions.push(v);
        pointCompareAtLatest(); resetWorking(); render();
        toast('Saved as version ' + v.n + '.');
    }

    function pickUpdateFile() {
        var inp = h('input', { type: 'file', onchange: function () { if (inp.files[0]) updateFromFile(inp.files[0]); } });
        inp.click();
    }
    function downloadCurrent() { download(S.file.name, isText() ? new TextEncoder().encode(S.working) : S.bin); }

    /* ---------- explorer (left) ---------- */
    function renderTree() {
        var tree = $('#tree'); tree.replaceChildren();
        if (!S.games.length) { tree.append(h('p', { class: 'empty-tree', text: 'No files yet. Click "Add files" to start.' })); return; }
        S.games.forEach(function (g) {
            tree.append(h('div', { class: 'game-name' }, h('span', { text: g.name }),
                h('button', { type: 'button', class: 'link', 'aria-label': 'Delete game ' + g.name, onclick: function () { deleteGame(g); } }, 'Delete')));
            S.files.filter(function (f) { return f.gameId === g.id; }).forEach(function (f) {
                var bin = f.enc !== 'text';
                tree.append(h('button', {
                    type: 'button', class: 'file-link', 'aria-current': S.file && S.file.id === f.id ? 'true' : 'false',
                    onclick: function () { selectFile(f.id); }
                }, h('span', { class: 'ext ' + (bin ? 'bin' : 'txt'), text: extOf(f.name) }), h('span', { class: 'fname', text: f.name }), h('small', { text: 'v' + f.nv })));
            });
        });
    }

    async function deleteGame(g) {
        if (!await confirmBox('Delete "' + g.name + '"?', 'This deletes the game and every file and version inside it from this browser. Download a backup first if you might need it.', 'Delete', true)) return;
        var files = S.files.filter(function (f) { return f.gameId === g.id; });
        for (var i = 0; i < files.length; i++) await removeFileData(files[i]);
        await S.db.remove('games', g.id);
        if (S.file && S.file.gameId === g.id) { S.file = null; S.game = null; S.versions = []; }
        await loadAll(); render();
    }
    async function removeFileData(f) {
        var vs = await S.db.byIndex('versions', 'fileId', f.id);
        for (var i = 0; i < vs.length; i++) await S.db.remove('versions', vs[i].id);
        await S.db.remove('files', f.id);
    }
    async function deleteFile() {
        var f = S.file;
        if (!await confirmBox('Delete "' + f.name + '"?', 'All ' + f.nv + ' versions of this file will be removed from this browser.', 'Delete', true)) return;
        await removeFileData(f);
        S.file = null; S.versions = [];
        await loadAll(); render(); toast('File deleted.');
    }

    /* ---------- status bar ---------- */
    function renderStatus() {
        var set = function (id, t) { var el = $('#' + id); if (el) el.textContent = t; };
        if (!S.file || !latest()) {
            set('stFile', 'No file open'); set('stType', ''); set('stSize', ''); set('stEnc', ''); set('stVer', ''); set('stState', '');
        } else {
            set('stFile', S.game.name + '  >  ' + S.file.name);
            var type = isText() ? ({ json: 'JSON', kv: 'INI / key-value', text: 'Plain text' })[S.file.format] : (S.sig ? S.sig.label : 'Binary');
            set('stType', type);
            set('stSize', fmtSize(isText() ? new TextEncoder().encode(S.working).length : S.bin.length));
            set('stEnc', isText() ? 'UTF-8, ' + (S.working.indexOf('\r\n') > -1 ? 'CRLF' : 'LF') : 'Binary');
            set('stVer', 'Version ' + latest().n + ' of ' + S.versions.length);
            set('stState', dirty() ? 'Unsaved changes' : 'Saved');
            var st = $('#stState'); if (st) st.className = dirty() ? 'dirty' : 'saved';
        }
        set('stCursor', S.cursor);
        set('stStore', !S.persistent ? 'Storage: temporary' : S.protectedStore ? 'Storage: protected' : 'Storage: browser');
    }
    function setCursor(t) { S.cursor = t; var el = $('#stCursor'); if (el) el.textContent = t; }

    var storageTimer;
    function refreshStorage() {
        clearTimeout(storageTimer);
        storageTimer = setTimeout(function () {
            if (!(navigator.storage && navigator.storage.estimate)) return;
            navigator.storage.estimate().then(function (e) {
                if (e && e.quota) $('#storageNote').textContent = 'Using ' + fmtSize(e.usage || 0) + ' of about ' + fmtSize(e.quota) + ' available in this browser.';
            });
        }, 300);
    }

    /* ---------- shell ---------- */
    function render() { renderTree(); renderMain(); renderStatus(); }

    function renderMain() {
        var main = $('#main'); main.replaceChildren(); S.ui = {};
        if (!S.file) { main.append(welcome()); return; }
        var views = viewsFor();
        if (views.indexOf(S.view) < 0) S.view = views[0];
        var tabs = h('div', { class: 'tabstrip', role: 'tablist' });
        views.forEach(function (v) {
            var label = LABELS[v] + (v === 'history' ? ' (' + S.versions.length + ')' : '');
            tabs.append(h('button', { type: 'button', role: 'tab', 'aria-selected': String(S.view === v), onclick: function () { setView(v); } }, label));
        });
        var save = h('button', { type: 'button', class: 'btn primary', title: 'Ctrl+S', onclick: openSave }, 'Save version');
        var disc = h('button', { type: 'button', class: 'btn', onclick: discard }, 'Discard changes');
        var chip = h('span', { class: 'chip' });
        S.ui.save = save; S.ui.discard = disc; S.ui.chip = chip;
        var bar = h('div', { class: 'toolbar' }, save, disc, chip, h('span', { class: 'sep' }),
            h('button', { type: 'button', class: 'btn', onclick: downloadCurrent }, 'Download'),
            h('button', { type: 'button', class: 'btn', onclick: pickUpdateFile }, 'Add version from file'),
            h('span', { class: 'grow' }),
            h('button', { type: 'button', class: 'btn danger', onclick: deleteFile }, 'Delete file'));
        main.append(
            h('div', { class: 'filebar' }, h('span', { class: 'ext big ' + (isText() ? 'txt' : 'bin'), text: extOf(S.file.name) }),
                h('div', null, h('h1', { text: S.file.name }), h('p', { class: 'crumb', text: S.game.name }))),
            tabs, bar, h('div', { class: 'viewpane', id: 'viewpane' }));
        renderView(); refreshChrome();
    }

    function refreshChrome() {
        var d = dirty();
        if (S.ui.save) { S.ui.save.disabled = !d; S.ui.discard.disabled = !d; }
        if (S.ui.chip) {
            var n = 0;
            if (d && isText() && S.parsed.fields.length) S.parsed.fields.forEach(function (f) { var b = S.baseMap[f.key]; if (!b || b.value !== f.value) n++; });
            if (d && !isText()) n = S.binEdits.size;
            S.ui.chip.className = 'chip ' + (d ? 'dirty' : 'ok');
            S.ui.chip.textContent = d ? 'Unsaved' + (n ? ': ' + n + (isText() ? ' value' : ' byte') + (n > 1 ? 's' : '') + ' changed' : '') : 'Version ' + latest().n + ' saved';
        }
        renderStatus();
    }

    function setView(v) {
        if (S.view === 'text' && v === 'props') {
            var p = C.parseFields(S.working, S.file.format);
            if (p.error) { toast('Fix the problem in the text first: ' + p.error, 'err'); return; }
            S.parsed = p;
        }
        S.view = v; S.cursor = ''; renderMain();
    }

    function discard() { resetWorking(); S.cursor = ''; renderMain(); toast('Changes discarded.'); }

    function renderView() {
        var pane = $('#viewpane'); pane.replaceChildren();
        var ctx = { S: S, onChange: refreshChrome, setCursor: setCursor, gotoHex: function (o) { if (!S.hex) S.hex = { page: 0, sel: 0, pending: null, matchStart: -1, matchLen: 0 }; S.hex.sel = o; S.hex.page = Math.floor(o / 512); S.view = 'hex'; renderMain(); } };
        var v = S.view;
        pane.append(v === 'props' ? propsView() : v === 'text' ? textView() : v === 'hex' ? V.hex(ctx) : v === 'strings' ? V.strings(ctx) : v === 'archive' ? V.archive(ctx) : v === 'history' ? historyView() : compareView());
    }

    function welcome() {
        return h('section', { class: 'welcome' },
            h('h1', { text: 'Edit game files without fear.' }),
            h('p', { text: 'ModVault is a mod editor with built-in version control. Open any game file: settings, configs, scripts, .pak archives, .bin data or save files. Edit it, see exactly what changed, and go back to a working version in one click. Everything stays on your computer.' }),
            h('div', { class: 'cta' },
                h('button', { class: 'btn primary', type: 'button', onclick: openAddFile }, 'Add files')),
            h('div', { class: 'cards' },
                h('div', { class: 'card' }, h('b', { text: 'Text and config files' }), h('span', { text: 'JSON, INI, CFG, LUA, XML and more. A property editor with warnings for risky values, plus a plain text editor.' })),
                h('div', { class: 'card' }, h('b', { text: 'Binary files' }), h('span', { text: 'A hex editor with a value inspector and search, for .bin, .dat, .sav and anything else.' })),
                h('div', { class: 'card' }, h('b', { text: 'Archives' }), h('span', { text: 'Browse and extract files inside ZIP, PK3, PK4, JAR, Quake PAK and Doom WAD. See which files changed between versions.' })),
                h('div', { class: 'card' }, h('b', { text: 'Version history' }), h('span', { text: 'Every save is a version. Compare any two side by side and restore with one click.' }))));
    }

    /* ---------- PROPERTIES view ---------- */
    function propsView() {
        var wrap = h('div', { class: 'propswrap' });
        if (S.parsed.error) wrap.append(h('div', { class: 'notice warn' }, h('b', { text: 'Problem in this file: ' }), S.parsed.error));
        var search = h('input', { class: 'inp search', type: 'search', placeholder: 'Search properties...', 'aria-label': 'Search properties', value: S.filter, oninput: function (e) { S.filter = e.target.value; filterRows(); } });
        wrap.append(h('div', { class: 'hbar' }, search, h('span', { class: 'muted small', text: S.parsed.fields.length + ' properties' })));
        var grid = h('div', { class: 'pg' }, h('div', { class: 'pg-head' }, h('span', { text: 'Name' }), h('span', { text: 'Value' }), h('span', { text: 'Type' }), h('span', { text: '' })));
        var bySection = {}, order = [];
        S.ui.rows = [];
        S.parsed.fields.forEach(function (f) { var s = f.section || 'General'; if (!bySection[s]) { bySection[s] = []; order.push(s); } bySection[s].push(f); });
        if (!order.length) grid.append(h('p', { class: 'empty-tree', text: 'No properties found. Use the Text tab.' }));
        order.forEach(function (s) {
            var title = h('div', { class: 'pg-sec', text: s });
            grid.append(title);
            bySection[s].forEach(function (f) { var row = fieldRow(f); grid.append(row); S.ui.rows.push({ f: f, row: row, title: title }); });
        });
        wrap.append(grid);
        setTimeout(filterRows, 0);
        return wrap;
    }

    function filterRows() {
        var q = S.filter.trim().toLowerCase(), visible = new Set();
        (S.ui.rows || []).forEach(function (r) {
            var hit = !q || r.f.path.toLowerCase().indexOf(q) > -1 || String(r.f.value).toLowerCase().indexOf(q) > -1;
            r.row.hidden = !hit; if (hit) visible.add(r.title);
        });
        (S.ui.rows || []).forEach(function (r) { r.title.hidden = !visible.has(r.title); });
    }

    function fieldRow(f) {
        var rule = S.file.rules[f.key] || {}, base = S.baseMap[f.key];
        var was = h('span', { class: 'was' }), hint = h('span', { class: 'hint', text: rule.note || '' }), input;
        function sync() {
            var changed = base ? base.value !== f.value : true;
            row.classList.toggle('changed', changed);
            was.textContent = changed && base ? 'was ' + base.value : '';
        }
        function edit(v) { f.value = v; S.working = C.applyEdit(S.working, S.file.format, f, v); sync(); refreshChrome(); }
        if (f.type === 'boolean') {
            input = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(isTruthy(f.value)), 'aria-label': f.path, onclick: function () {
                var next = S.file.format === 'json' ? String(!isTruthy(f.value)) : C.toggleWord(f.value);
                edit(next); input.setAttribute('aria-checked', String(isTruthy(next)));
            } });
        } else if (f.type === 'number') {
            input = h('input', { type: 'number', step: 'any', class: 'inp mono', value: f.value, 'aria-label': f.path, oninput: function (e) { if (e.target.value !== '') edit(e.target.value); } });
        } else {
            input = h('input', { type: 'text', class: 'inp mono', value: f.value, 'aria-label': f.path, oninput: function (e) { edit(e.target.value); } });
        }
        var hasRule = (rule.min != null && rule.min !== '') || (rule.max != null && rule.max !== '') || rule.note;
        var ruleBtn = h('button', { type: 'button', class: 'link rule-btn' + (hasRule ? ' has' : ''), onclick: function () { openRules(f, ruleBtn, hint); } }, f.type === 'number' ? 'Safe range' : 'Note');
        var tname = { number: 'num', boolean: 'bool', string: 'str', null: 'null' }[f.type];
        var row = h('div', { class: 'pg-row' }, h('div', { class: 'pg-name mono' }, f.label, hint, was), input, h('span', { class: 'type t-' + f.type, text: tname }), ruleBtn);
        sync();
        return row;
    }

    function openRules(f, btn, hintEl) {
        var cur = S.file.rules[f.key] || {};
        var min = h('input', { type: 'number', step: 'any', class: 'inp', value: cur.min != null ? cur.min : '' });
        var max = h('input', { type: 'number', step: 'any', class: 'inp', value: cur.max != null ? cur.max : '' });
        var note = h('input', { type: 'text', class: 'inp', value: cur.note || '', placeholder: 'Example: how fast the player runs' });
        var body = h('div', { class: 'stack' }, h('p', { class: 'mono', text: f.path }),
            f.type === 'number' ? h('div', { class: 'row2' }, h('label', null, 'Safe minimum', min, h('small', { text: 'You get a red warning below this.' })), h('label', null, 'Safe maximum', max, h('small', { text: 'You get a red warning above this.' }))) : null,
            h('label', null, 'Your note', note, h('small', { text: 'Shown under the name so you remember what it does.' })));
        openModal('Rules for this value', body, [{ label: 'Cancel', value: false }, { label: 'Save', cls: 'primary', value: true, onClick: function () {
            var r = { min: min.value, max: max.value, note: note.value.trim() };
            if (r.min === '' && r.max === '' && !r.note) delete S.file.rules[f.key]; else S.file.rules[f.key] = r;
            S.db.put('files', S.file);
            hintEl.textContent = r.note; btn.classList.toggle('has', !!S.file.rules[f.key]);
        } }]);
    }

    /* ---------- TEXT view (with line numbers) ---------- */
    function textView() {
        var wrap = h('div', { class: 'textwrap' });
        if (S.file.format === 'text') wrap.append(h('div', { class: 'notice' }, 'Plain text file: only the text editor is available. Versions, compare and restore all work normally.'));
        if (S.parsed.error) wrap.append(h('div', { class: 'notice warn' }, h('b', { text: 'Problem in this file: ' }), S.parsed.error));
        var gut = h('pre', { class: 'gutter', 'aria-hidden': 'true' });
        var ta = h('textarea', { class: 'code', spellcheck: 'false', wrap: 'off', 'aria-label': 'File contents', value: S.working });
        var lines = 0, timer;
        function gutter() {
            var n = ta.value.split('\n').length;
            if (n !== lines) { lines = n; var t = ''; for (var i = 1; i <= n; i++) t += i + '\n'; gut.textContent = t; }
        }
        function cur() {
            var p = ta.selectionStart, before = ta.value.slice(0, p);
            setCursor('Ln ' + before.split('\n').length + ', Col ' + (p - before.lastIndexOf('\n')));
        }
        ta.addEventListener('input', function () {
            S.working = ta.value; gutter(); cur();
            clearTimeout(timer); timer = setTimeout(function () { S.parsed = C.parseFields(S.working, S.file.format); refreshChrome(); }, 200);
            refreshChrome();
        });
        ta.addEventListener('scroll', function () { gut.scrollTop = ta.scrollTop; });
        ta.addEventListener('keyup', cur); ta.addEventListener('click', cur);
        ta.addEventListener('keydown', function (e) {
            if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); ta.setRangeText('    ', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
        });
        wrap.append(h('div', { class: 'codebox' }, gut, ta));
        gutter();
        return wrap;
    }

    /* ---------- save dialog with the risk check ---------- */
    function suggestMessage(d) {
        var all = d.changed.map(function (c) { return c.field.label; }).concat(d.added.map(function (f) { return f.label; }));
        if (all.length && all.length <= 3) return 'Changed ' + all.join(', ');
        return all.length ? all.length + ' values changed' : 'Edited text';
    }
    function riskList(list) {
        var box = h('div', { class: 'risks' });
        list.forEach(function (r) {
            box.append(h('div', { class: 'risk ' + r.level }, h('span', { class: 'tag', text: r.level === 'danger' ? 'Risky' : r.level === 'warn' ? 'Check' : 'Change' }),
                h('span', null, h('code', { text: r.label }), ' ', r.message)));
        });
        return box;
    }

    async function openSave() {
        if (!dirty()) return;
        var msg = h('input', { type: 'text', class: 'inp', 'aria-label': 'Version note' });
        var body = h('div', { class: 'stack' }), serious = [];
        if (isText()) {
            var parsed = C.parseFields(S.working, S.file.format);
            var d = C.diffFields(S.baseFields, parsed.fields);
            var risks = C.assess(S.baseFields, parsed.fields, S.file.rules, parsed.error);
            serious = risks.filter(function (r) { return r.level !== 'info'; });
            msg.value = suggestMessage(d);
            if (serious.length) body.append(h('div', { class: 'notice warn' }, h('b', { text: serious.length + ' thing' + (serious.length > 1 ? 's' : '') + ' to check before saving. ' }), 'You can still save, and you can always restore the old version later.'));
            if (risks.length) body.append(riskList(risks.slice(0, 14)));
        } else {
            var rg = F.diffRanges(S.binBase, S.bin);
            msg.value = S.binEdits.size + ' byte' + (S.binEdits.size > 1 ? 's' : '') + ' edited in hex';
            body.append(h('div', { class: 'notice' }, S.binEdits.size + ' byte' + (S.binEdits.size > 1 ? 's' : '') + ' changed in ' + rg.ranges.length + ' place' + (rg.ranges.length > 1 ? 's' : '') + '. A wrong byte can make a file unreadable by the game, but you can always restore the old version.'));
        }
        body.append(h('label', null, 'Note for this version', msg));
        var go = await openModal('Save a new version', body, [{ label: 'Keep editing', value: false }, { label: serious.length ? 'Save anyway' : 'Save version', cls: 'primary', value: true }]);
        if (go) await saveVersion(msg.value.trim() || 'Edited');
    }

    /* ---------- HISTORY view ---------- */
    function summaryOf(v, prev) {
        if (!prev) return 'First version';
        if (v.enc !== 'text') return 'Size ' + fmtSize(prev.size) + ' to ' + fmtSize(v.size);
        var fmt = S.file.format, d = C.diffFields(C.parseFields(prev.content, fmt).fields, C.parseFields(v.content, fmt).fields), text = C.describe(d);
        if (text) return 'Values: ' + text;
        var st = C.diffStats(C.diffLines(prev.content, v.content));
        return '+' + st.added + ' / -' + st.removed + ' lines';
    }

    function historyView() {
        var wrap = h('div', { class: 'historywrap' });
        wrap.append(h('div', { class: 'notice tip' }, 'Restoring never deletes anything. It saves the old content as a brand new version, so you can always go forward again.'));
        var list = h('div', { class: 'timeline' });
        S.versions.slice().reverse().forEach(function (v, idx) {
            var prev = S.versions[v.n - 2], isLatest = idx === 0, actions = h('div', { class: 'ver-actions' });
            if (prev) actions.append(h('button', { class: 'btn small', type: 'button', onclick: function () { S.cmpFrom = prev.id; S.cmpTo = v.id; setView('compare'); } }, 'What changed'));
            if (!isLatest) {
                actions.append(h('button', { class: 'btn small', type: 'button', onclick: function () { S.cmpFrom = v.id; S.cmpTo = latest().id; setView('compare'); } }, 'Compare with latest'));
                actions.append(h('button', { class: 'btn small primary', type: 'button', onclick: function () { restoreVersion(v); } }, 'Restore'));
            }
            actions.append(h('button', { class: 'btn small', type: 'button', onclick: function () { download(S.file.name, versionBytes(v)); } }, 'Download'));
            list.append(h('article', { class: 'ver' + (isLatest ? ' latest' : '') },
                h('div', { class: 'ver-top' }, h('b', { text: 'Version ' + v.n }), h('span', { class: 'msg', text: v.message }), isLatest ? h('span', { class: 'chip ok', text: 'Latest' }) : null),
                h('small', { text: fmtDate(v.createdAt) + '   |   ' + summaryOf(v, prev) + '   |   ' + fmtSize(v.size) }), actions));
        });
        wrap.append(list);
        return wrap;
    }

    /* ---------- COMPARE view ---------- */
    function pick(id) {
        if (id === '__work__') return isText() ? { id: id, label: 'Editor (unsaved)', content: S.working } : { id: id, label: 'Editor (unsaved)', bytes: S.bin };
        var v = S.versions.find(function (x) { return x.id === id; });
        return v ? Object.assign({ label: 'Version ' + v.n }, v) : null;
    }
    function bytesOf(x) { return x.bytes || versionBytes(x); }

    function compareView() {
        var wrap = h('div', { class: 'comparewrap' });
        var opts = S.versions.map(function (v) { return { id: v.id, label: 'Version ' + v.n + ' - ' + v.message }; });
        if (dirty()) opts.push({ id: '__work__', label: 'Current editor (unsaved)' });
        function sel(value, onchange, label) {
            var s = h('select', { class: 'inp', 'aria-label': label, onchange: function (e) { onchange(e.target.value); renderView(); } });
            opts.forEach(function (o) { s.append(h('option', { value: o.id, text: o.label, selected: o.id === value })); });
            return s;
        }
        if (S.cmpFrom === '__work__' && !dirty()) S.cmpFrom = latest().id;
        if (S.cmpTo === '__work__' && !dirty()) S.cmpTo = latest().id;
        wrap.append(h('div', { class: 'hbar' }, sel(S.cmpFrom, function (v) { S.cmpFrom = v; }, 'Compare from'), h('span', { class: 'arrow', text: 'to' }), sel(S.cmpTo, function (v) { S.cmpTo = v; }, 'Compare to')));
        var a = pick(S.cmpFrom), b = pick(S.cmpTo);
        if (!a || !b) { wrap.append(h('p', { class: 'muted', text: 'Pick two versions to compare.' })); return wrap; }
        wrap.append(isText() ? textCompare(a, b) : binaryCompare(a, b));
        return wrap;
    }

    function textCompare(a, b) {
        var box = h('div');
        if (a.content === b.content) { box.append(h('div', { class: 'notice tip', text: 'These two are identical. Nothing changed.' })); return box; }
        var fmt = S.file.format, pa = C.parseFields(a.content, fmt), pb = C.parseFields(b.content, fmt);
        var d = C.diffFields(pa.fields, pb.fields), ops = C.diffLines(a.content, b.content), st = C.diffStats(ops);
        var risks = C.assess(pa.fields, pb.fields, S.file.rules, pb.error);
        box.append(h('div', { class: 'stat-row' }, h('span', { class: 'chip ok', text: C.describe(d) ? 'Values: ' + C.describe(d) : 'No value changes' }),
            h('span', { class: 'chip', text: '+' + st.added + ' lines' }), h('span', { class: 'chip', text: '-' + st.removed + ' lines' })));
        if (risks.length) box.append(h('h3', { class: 'sub', text: 'What changed, in plain words' }), riskList(risks.slice(0, 40)));
        box.append(h('h3', { class: 'sub', text: 'Side by side' }));
        var rows = C.toRows(ops), lim = 3000, tbl = h('table');
        tbl.append(h('thead', null, h('tr', { class: 'head' }, h('td', { class: 'no', text: '#' }), h('td', { text: a.label }), h('td', { class: 'no', text: '#' }), h('td', { text: b.label }))));
        var tb = h('tbody');
        rows.slice(0, lim).forEach(function (r) {
            var lt = r.l ? r.l.text : '', rt = r.r ? r.r.text : '';
            var lc = h('td', { class: 'l ' + (r.kind === 'eq' ? '' : r.l ? 'del' : 'blank') }), rc = h('td', { class: 'r ' + (r.kind === 'eq' ? '' : r.r ? 'add' : 'blank') });
            if (r.kind === 'mod') {
                var m = C.markChange(lt, rt);
                lc.append(m.a.pre, m.a.mid ? h('mark', { text: m.a.mid }) : '', m.a.post);
                rc.append(m.b.pre, m.b.mid ? h('mark', { text: m.b.mid }) : '', m.b.post);
            } else { lc.textContent = lt || (r.l ? '\u00a0' : ''); rc.textContent = rt || (r.r ? '\u00a0' : ''); }
            tb.append(h('tr', null, h('td', { class: 'no', text: r.l ? (r.l.a || '') : '' }), lc, h('td', { class: 'no', text: r.r ? (r.r.b || '') : '' }), rc));
        });
        tbl.append(tb);
        box.append(h('div', { class: 'diff' }, tbl));
        if (rows.length > lim) box.append(h('p', { class: 'muted small', text: 'Showing the first ' + lim + ' rows of ' + rows.length + '.' }));
        return box;
    }

    function binaryCompare(a, b) {
        var box = h('div'), ua = bytesOf(a), ub = bytesOf(b);
        var d = F.diffRanges(ua, ub);
        if (!d.differing && !d.extra) { box.append(h('div', { class: 'notice tip', text: 'These two are identical. Nothing changed.' })); return box; }
        box.append(h('div', { class: 'meta' },
            h('div', null, h('small', { text: a.label + ' size' }), h('b', { text: fmtSize(d.sizeA) })),
            h('div', null, h('small', { text: b.label + ' size' }), h('b', { text: fmtSize(d.sizeB) })),
            h('div', null, h('small', { text: 'Bytes that differ' }), h('b', { text: String(d.differing) })),
            h('div', null, h('small', { text: 'Extra bytes' }), h('b', { text: String(d.extra) }))));

        var ta = F.detectType(ua, S.file.name), tb = F.detectType(ub, S.file.name);
        if (ta.entries && ta.id === tb.id) {
            var holder = h('div', null, h('p', { class: 'muted', text: 'Comparing the files inside...' }));
            box.append(h('h3', { class: 'sub', text: 'Files inside the archive' }), holder);
            setTimeout(function () {
                var ca = F.readContainer(ua, ta.id), cb = F.readContainer(ub, tb.id);
                var m = F.diffManifests(F.manifest(ua, ta.id, ca.entries), F.manifest(ub, tb.id, cb.entries));
                var rows = [];
                m.added.forEach(function (x) { rows.push(['add', 'Added', x.name, fmtSize(x.size)]); });
                m.removed.forEach(function (x) { rows.push(['del', 'Removed', x.name, fmtSize(x.size)]); });
                m.modified.forEach(function (x) { rows.push(['mod', 'Changed', x.name, fmtSize(x.from) + ' to ' + fmtSize(x.to)]); });
                holder.replaceChildren(h('div', { class: 'stat-row' }, h('span', { class: 'chip ok', text: m.added.length + ' added' }), h('span', { class: 'chip', text: m.removed.length + ' removed' }), h('span', { class: 'chip dirty', text: m.modified.length + ' changed' }), h('span', { class: 'chip', text: m.unchanged + ' unchanged' })),
                    rows.length ? h('table', { class: 'grid' }, h('tbody', null, rows.slice(0, 500).map(function (r) {
                        return h('tr', null, h('td', null, h('span', { class: 'tagpill ' + r[0], text: r[1] })), h('td', { class: 'mono', text: r[2] }), h('td', { class: 'num', text: r[3] }));
                    }))) : h('p', { class: 'muted', text: 'The files inside are identical (only the packing differs).' }));
            }, 20);
        }

        if (d.ranges.length) {
            var tbody = h('tbody');
            d.ranges.forEach(function (r) {
                var hexOf = function (u) { return Array.prototype.map.call(u, hex2).join(' ') + (r.length > 16 ? ' ...' : ''); };
                tbody.append(h('tr', null, h('td', { class: 'mono', text: '0x' + F.hex(r.start, 8) }), h('td', { class: 'num', text: String(r.length) }), h('td', { class: 'mono del', text: hexOf(r.a) }), h('td', { class: 'mono add', text: hexOf(r.b) })));
            });
            box.append(h('h3', { class: 'sub', text: 'Changed byte ranges' + (d.truncated ? ' (first ' + d.ranges.length + ')' : '') }),
                h('div', { class: 'tablewrap' }, h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', { text: 'Offset' }), h('th', { class: 'num', text: 'Bytes' }), h('th', { text: a.label }), h('th', { text: b.label }))), tbody)));
        }
        return box;
    }

    /* ---------- dialogs: add files, safety, backup ---------- */
    function openAddFile() {
        var chosen = [];
        var game = h('input', { type: 'text', class: 'inp', list: 'gameList', placeholder: 'Example: My favourite game', 'aria-label': 'Game name' });
        var dl = h('datalist', { id: 'gameList' }); S.games.forEach(function (g) { dl.append(h('option', { value: g.name })); });
        var label = h('b', { text: 'Choose files or drop them here' });
        var sub = h('span', { text: 'Any type: .json .ini .cfg .lua .pak .bin .dat .sav .zip .wad and more. Up to ' + fmtSize(MAX_BYTES) + ' each.' });
        var picker = h('input', { type: 'file', multiple: true, hidden: true });
        function setFiles(list) {
            chosen = Array.prototype.slice.call(list); if (!chosen.length) return;
            label.textContent = chosen.length === 1 ? chosen[0].name : chosen.length + ' files selected';
            sub.textContent = chosen.length === 1 ? fmtSize(chosen[0].size) : chosen.slice(0, 4).map(function (f) { return f.name; }).join(', ') + (chosen.length > 4 ? ', ...' : '');
            if (!game.value) game.focus();
        }
        picker.addEventListener('change', function () { setFiles(picker.files); });
        var drop = h('div', { class: 'drop', tabindex: '0', role: 'button', 'aria-label': 'Choose files', onclick: function () { picker.click(); },
            onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } },
            ondragover: function (e) { e.preventDefault(); drop.classList.add('over'); }, ondragleave: function () { drop.classList.remove('over'); },
            ondrop: function (e) { e.preventDefault(); drop.classList.remove('over'); setFiles(e.dataTransfer.files); } }, label, sub);
        var body = h('div', { class: 'stack' }, drop, picker, dl, h('label', null, 'Which game are they for?', game),
            h('p', { class: 'muted small', text: 'Files stay in your browser. Nothing is uploaded anywhere.' }));
        openModal('Add files', body, [{ label: 'Cancel', value: false }, { label: 'Add', cls: 'primary', value: true, onClick: function () {
            if (!chosen.length) { toast('Choose a file first.', 'err'); return false; }
            if (!game.value.trim()) { toast('Type the game name.', 'err'); game.focus(); return false; }
        } }]).then(async function (ok) {
            if (!ok) return;
            var first = null, count = 0;
            for (var i = 0; i < chosen.length; i++) {
                var f = await addFileFromBytes(game.value.trim(), chosen[i].name, new Uint8Array(await chosen[i].arrayBuffer()));
                if (f) { count++; if (!first) first = f; }
            }
            if (first) { await selectFile(first.id); toast('Added ' + count + ' file' + (count > 1 ? 's' : '') + '. Each starts at version 1.'); }
        });
    }

    function openSafety() {
        openModal('Using ModVault safely', h('div', { class: 'stack' },
            h('p', { text: 'ModVault only works with files on your own computer. It never touches a running game, and nothing is uploaded.' }),
            h('ul', { class: 'plain' },
                h('li', null, h('b', { text: 'Good uses: ' }), 'settings, key bindings, UI layouts, configs, scripts, add-ons and mods that the game allows, and backups of your save files.'),
                h('li', null, h('b', { text: 'Online games: ' }), 'most ban accounts for changing game values to get an advantage over other players. Only edit files the game and its rules allow.'),
                h('li', null, h('b', { text: 'Hex editing: ' }), 'one wrong byte can make a file unreadable by the game. That is what versions are for: restore a working one any time.'),
                h('li', null, h('b', { text: 'Keep a copy: ' }), 'history lives in this browser. Use Backup now and then, because clearing browser data deletes it.')),
            h('p', { text: 'Restoring a version never deletes anything. It saves the old content as a new version.' })), [{ label: 'Got it', cls: 'primary', value: true }]);
    }

    async function exportBackup() {
        var versions = await S.db.all('versions'), total = 0;
        versions.forEach(function (v) { total += v.size || 0; });
        var games = await S.db.all('games'), files = await S.db.all('files');
        if (!games.length) { toast('There is nothing to back up yet.', 'err'); return; }
        if (total > 300 * 1024 * 1024) { toast('Your history is ' + fmtSize(total) + ', too big for one backup file. Delete old files or versions first.', 'err'); return; }
        var out = versions.map(function (v) { return v.enc === 'bin' ? Object.assign({}, v, { enc: 'b64', content: C.bytesToB64(versionBytes(v)) }) : v; });
        var data = { app: 'ModVault', format: 1, exportedAt: new Date().toISOString(), games: games, files: files, versions: out };
        download('modvault-backup-' + new Date().toISOString().slice(0, 10) + '.json', new TextEncoder().encode(JSON.stringify(data)));
        toast('Backup downloaded (' + out.length + ' versions, ' + fmtSize(total) + ').');
    }

    async function importBackup(file) {
        var data;
        try { data = JSON.parse(await file.text()); } catch (e) { toast('That is not a valid backup file.', 'err'); return; }
        if (!data || data.app !== 'ModVault' || !Array.isArray(data.games) || !Array.isArray(data.files) || !Array.isArray(data.versions)) { toast('That file is not a ModVault backup.', 'err'); return; }
        var i;
        for (i = 0; i < data.games.length; i++) await S.db.put('games', data.games[i]);
        for (i = 0; i < data.files.length; i++) await S.db.put('files', data.files[i]);
        for (i = 0; i < data.versions.length; i++) await S.db.put('versions', data.versions[i]);
        await loadAll(); S.file = null; render();
        toast('Imported ' + data.games.length + ' game(s) and ' + data.versions.length + ' versions.');
    }

    /* ---------- start ---------- */
    async function init() {
        var o = await DB.open();
        S.db = o.db; S.persistent = o.persistent;
        if (navigator.storage && navigator.storage.persisted) S.protectedStore = await navigator.storage.persisted(); else S.protectedStore = false;
        await loadAll(); render(); refreshStorage();

        $('#addFileBtn').addEventListener('click', openAddFile);
        $('#safetyBtn').addEventListener('click', openSafety);
        $('#backupBtn').addEventListener('click', exportBackup);
        $('#importBtn').addEventListener('click', function () { $('#backupInput').click(); });
        $('#backupInput').addEventListener('change', function (e) { if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ''; });
        $('#menuBtn').addEventListener('click', function () { var open = $('#side').classList.toggle('open'); $('#menuBtn').setAttribute('aria-expanded', String(open)); });
        addEventListener('keydown', function (e) {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && S.file) { e.preventDefault(); if (dirty() && !$('#modal').open) openSave(); }
        });
        addEventListener('beforeunload', function (e) { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
        if (!S.persistent) toast('Your browser blocked storage, so history will not be kept after you close this tab.', 'err');
    }
    document.addEventListener('DOMContentLoaded', init);
})();
