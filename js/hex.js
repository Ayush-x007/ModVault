/* =========================================================
   ModVault binary views: Hex editor, Strings finder, Archive browser.
   These are used for files that are not plain text (.bin, .pak, .dat,
   save files, ...). app.js passes in a small "ctx" object.
   ========================================================= */
(function (root) {
    'use strict';
    var F = root.MVFormats, ui = root.MV.ui, h = ui.h, hex2 = ui.hex2;
    var ROW = 16, ROWS = 32, PAGE = ROW * ROWS;

    function hex8(n) { return F.hex(n, 8); }
    function printable(b) { return b >= 32 && b < 127 ? String.fromCharCode(b) : '.'; }

    /* ================= HEX EDITOR ================= */
    function hexView(ctx) {
        var S = ctx.S, u = S.bin;
        if (!S.hex) S.hex = { page: 0, sel: 0, pending: null, matchStart: -1, matchLen: 0 };
        var hx = S.hex;
        var pages = Math.max(1, Math.ceil(u.length / PAGE));
        hx.sel = Math.min(hx.sel, Math.max(0, u.length - 1));
        hx.page = Math.min(hx.page, pages - 1);

        var gotoIn = h('input', { type: 'text', class: 'inp mono', placeholder: '0x1F40', size: 10, 'aria-label': 'Go to offset' });
        var findIn = h('input', { type: 'text', class: 'inp mono', placeholder: 'DE AD BE EF', 'aria-label': 'Find' });
        var modeSel = h('select', { class: 'inp', 'aria-label': 'Find as' }, h('option', { value: 'hex', text: 'Hex bytes' }), h('option', { value: 'text', text: 'Text' }));
        var slider = h('input', { type: 'range', min: 0, max: pages - 1, value: hx.page, class: 'slider', 'aria-label': 'Position in file' });
        var pageLabel = h('span', { class: 'muted mono' });
        var grid = h('div', { class: 'hgrid', tabindex: '0', role: 'application', 'aria-label': 'Hex editor. Arrow keys move, typing hex digits changes the selected byte.' });
        var insp = h('aside', { class: 'inspector', 'aria-label': 'Value inspector' });
        var info = h('span', { class: 'muted' });

        function isChanged(i) { return S.binEdits.has(i); }

        function renderPage() {
            var start = hx.page * PAGE, frag = document.createDocumentFragment();
            var head = h('div', { class: 'hrow hhead' }, h('span', { class: 'off', text: 'Offset' }));
            var hb = h('span', { class: 'bytes' });
            for (var c = 0; c < ROW; c++) hb.append(h('span', { class: 'b', text: hex2(c) }));
            head.append(hb, h('span', { class: 'asc', text: 'Text' }));
            frag.append(head);
            for (var r = 0; r < ROWS; r++) {
                var rs = start + r * ROW;
                if (rs >= u.length) break;
                var row = h('div', { class: 'hrow' }), bs = h('span', { class: 'bytes' }), as = h('span', { class: 'asc' });
                row.append(h('span', { class: 'off', text: hex8(rs) }));
                for (var k = 0; k < ROW; k++) {
                    var i = rs + k;
                    if (i >= u.length) { bs.append(h('span', { class: 'b none' })); continue; }
                    var cls = 'b' + (u[i] === 0 ? ' z' : '') + (isChanged(i) ? ' ch' : '') + (i === hx.sel ? ' sel' : '') + (i >= hx.matchStart && i < hx.matchStart + hx.matchLen ? ' mt' : '');
                    var b = h('span', { class: cls, 'data-i': i, text: hex2(u[i]) });
                    var a = h('span', { class: 'a' + (isChanged(i) ? ' ch' : '') + (i === hx.sel ? ' sel' : ''), 'data-i': i, text: printable(u[i]) });
                    bs.append(b); as.append(a);
                }
                row.append(bs, as); frag.append(row);
            }
            grid.replaceChildren(frag);
            slider.value = hx.page;
            pageLabel.textContent = 'Page ' + (hx.page + 1) + ' of ' + pages;
            paintInspector();
        }

        function paintByte(i) {
            grid.querySelectorAll('[data-i="' + i + '"]').forEach(function (el) {
                var isB = el.classList.contains('b');
                el.textContent = isB ? hex2(u[i]) : printable(u[i]);
                el.classList.toggle('ch', isChanged(i));
                if (isB) el.classList.toggle('z', u[i] === 0);
                el.classList.remove('pend');
            });
        }

        function markSel() {
            grid.querySelectorAll('.sel').forEach(function (el) { el.classList.remove('sel'); });
            grid.querySelectorAll('[data-i="' + hx.sel + '"]').forEach(function (el) { el.classList.add('sel'); });
            paintInspector();
        }

        function paintInspector() {
            var rows = F.inspectAt(u, hx.sel);
            insp.replaceChildren(
                h('h3', { text: 'Inspector' }),
                h('p', { class: 'mono sel-info', text: u.length ? 'Offset 0x' + hex8(hx.sel) + ' (' + hx.sel + ')' : 'Empty file' }),
                h('table', null, h('tbody', null, rows.map(function (r) { return h('tr', null, h('th', { text: r[0] }), h('td', { class: 'mono', text: r[1] })); }))),
                h('p', { class: 'muted small', text: 'LE = little-endian (most game files). BE = big-endian.' }));
            ctx.setCursor(u.length ? 'Offset 0x' + hex8(hx.sel) + '  =  0x' + hex2(u[hx.sel]) + '  (' + u[hx.sel] + ')' : '');
        }

        function select(i) {
            if (!u.length) return;
            i = Math.max(0, Math.min(u.length - 1, i));
            hx.pending = null; hx.sel = i;
            var p = Math.floor(i / PAGE);
            if (p !== hx.page) { hx.page = p; renderPage(); } else { markSel(); }
        }

        function setByte(i, v) {
            u[i] = v;
            if (v === S.binBase[i]) S.binEdits.delete(i); else S.binEdits.add(i);
            paintByte(i); ctx.onChange(); updateInfo();
        }

        function updateInfo() { info.textContent = S.binEdits.size ? S.binEdits.size + ' byte' + (S.binEdits.size > 1 ? 's' : '') + ' changed' : 'No changes'; }

        grid.addEventListener('mousedown', function (e) {
            var t = e.target.closest('[data-i]');
            if (t) { select(+t.dataset.i); grid.focus(); e.preventDefault(); }
        });
        grid.addEventListener('wheel', function (e) {
            if (pages < 2) return;
            e.preventDefault();
            hx.page = Math.max(0, Math.min(pages - 1, hx.page + (e.deltaY > 0 ? 1 : -1)));
            renderPage();
        }, { passive: false });
        grid.addEventListener('keydown', function (e) {
            if (!u.length) return;
            var k = e.key, step = null;
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (/^[0-9a-fA-F]$/.test(k)) {
                e.preventDefault();
                if (hx.pending == null) {
                    hx.pending = k;
                    grid.querySelectorAll('.b.sel').forEach(function (el) { el.textContent = k.toUpperCase() + '_'; el.classList.add('pend'); });
                } else {
                    var v = parseInt(hx.pending + k, 16); hx.pending = null;
                    setByte(hx.sel, v); select(hx.sel + 1);
                }
                return;
            }
            if (k === 'Escape' || k === 'Backspace') { if (hx.pending != null) { e.preventDefault(); hx.pending = null; paintByte(hx.sel); } return; }
            if (k === 'ArrowRight') step = hx.sel + 1; else if (k === 'ArrowLeft') step = hx.sel - 1;
            else if (k === 'ArrowDown') step = hx.sel + ROW; else if (k === 'ArrowUp') step = hx.sel - ROW;
            else if (k === 'PageDown') step = hx.sel + PAGE; else if (k === 'PageUp') step = hx.sel - PAGE;
            else if (k === 'Home') step = hx.sel - (hx.sel % ROW); else if (k === 'End') step = hx.sel - (hx.sel % ROW) + ROW - 1;
            if (step != null) { e.preventDefault(); select(step); }
        });

        function doGoto() {
            var o = F.parseOffset(gotoIn.value);
            if (isNaN(o) || o < 0 || o >= u.length) { ui.toast('That offset is outside the file (0 to ' + Math.max(0, u.length - 1) + ').', 'err'); return; }
            select(o); grid.focus();
        }
        function doFind() {
            var needle = modeSel.value === 'hex' ? F.parseHex(findIn.value) : new TextEncoder().encode(findIn.value);
            if (!needle || !needle.length) { ui.toast(modeSel.value === 'hex' ? 'Type bytes like DE AD BE EF.' : 'Type some text to find.', 'err'); return; }
            var i = F.findBytes(u, needle, hx.sel + 1);
            if (i < 0) i = F.findBytes(u, needle, 0);
            if (i < 0) { hx.matchStart = -1; hx.matchLen = 0; renderPage(); ui.toast('Not found.'); return; }
            hx.matchStart = i; hx.matchLen = needle.length; hx.pending = null; hx.sel = i; hx.page = Math.floor(i / PAGE);
            renderPage(); ui.toast('Found at 0x' + hex8(i) + '.');
        }
        gotoIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doGoto(); } });
        findIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doFind(); } });
        modeSel.addEventListener('change', function () { findIn.placeholder = modeSel.value === 'hex' ? 'DE AD BE EF' : 'PlayerName'; });
        slider.addEventListener('input', function () { hx.page = +slider.value; renderPage(); });

        var bar = h('div', { class: 'hbar' },
            h('label', { class: 'inline' }, 'Go to', gotoIn, h('button', { type: 'button', class: 'btn small', onclick: doGoto }, 'Go')),
            h('label', { class: 'inline' }, 'Find', modeSel, findIn, h('button', { type: 'button', class: 'btn small', onclick: doFind }, 'Find next')),
            info);
        var nav = h('div', { class: 'hnav' },
            h('button', { type: 'button', class: 'btn small', onclick: function () { hx.page = Math.max(0, hx.page - 1); renderPage(); } }, 'Previous'),
            slider, pageLabel,
            h('button', { type: 'button', class: 'btn small', onclick: function () { hx.page = Math.min(pages - 1, hx.page + 1); renderPage(); } }, 'Next'));

        updateInfo(); renderPage();
        return h('div', { class: 'hexlayout' },
            h('div', { class: 'hexmain' }, bar, grid, nav,
                h('p', { class: 'muted small', text: 'Click a byte, then type two hex digits to change it. Changed bytes turn amber. Press Save version to keep the edit, or Discard to undo it.' })),
            insp);
    }

    /* ================= STRINGS ================= */
    function stringsView(ctx) {
        var S = ctx.S, box = h('div', { class: 'stringsview' });
        var filter = h('input', { type: 'search', class: 'inp', placeholder: 'Filter text...', 'aria-label': 'Filter strings' });
        var minSel = h('select', { class: 'inp', 'aria-label': 'Minimum length' }, [4, 5, 8, 12].map(function (n) { return h('option', { value: n, text: 'At least ' + n + ' characters', selected: n === 4 }); }));
        var out = h('div', { class: 'tablewrap' }, h('p', { class: 'muted', text: 'Scanning...' }));
        var all = [];
        function paint() {
            var q = filter.value.trim().toLowerCase();
            var list = all.filter(function (s) { return !q || s.text.toLowerCase().indexOf(q) > -1; });
            var tb = h('tbody');
            list.slice(0, 1000).forEach(function (s) {
                tb.append(h('tr', { class: 'clickable', tabindex: '0', onclick: function () { ctx.gotoHex(s.offset); }, onkeydown: function (e) { if (e.key === 'Enter') ctx.gotoHex(s.offset); } },
                    h('td', { class: 'mono', text: '0x' + hex8(s.offset) }), h('td', { text: s.kind }), h('td', { class: 'mono', text: s.text })));
            });
            out.replaceChildren(
                h('p', { class: 'muted small', text: list.length + ' strings found' + (list.length > 1000 ? ' (showing the first 1000, use the filter)' : '') + '. Click a row to open it in the hex editor.' }),
                h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', { text: 'Offset' }), h('th', { text: 'Type' }), h('th', { text: 'Text' }))), tb));
        }
        function scan() { out.replaceChildren(h('p', { class: 'muted', text: 'Scanning...' })); setTimeout(function () { all = F.extractStrings(S.bin, +minSel.value, 5000); paint(); }, 20); }
        filter.addEventListener('input', paint); minSel.addEventListener('change', scan);
        box.append(h('div', { class: 'hbar' }, filter, minSel), out);
        scan();
        return box;
    }

    /* ================= ARCHIVE BROWSER ================= */
    function hexDump(u, max) {
        var lines = [];
        for (var i = 0; i < Math.min(u.length, max); i += 16) {
            var hx = '', tx = '';
            for (var k = 0; k < 16; k++) { if (i + k < u.length) { hx += hex2(u[i + k]) + ' '; tx += printable(u[i + k]); } else hx += '   '; }
            lines.push(hex8(i) + '  ' + hx + ' ' + tx);
        }
        return lines.join('\n');
    }
    function looksText(u) {
        var n = Math.min(u.length, 4000);
        for (var i = 0; i < n; i++) if (u[i] === 0) return false;
        try { new TextDecoder('utf-8', { fatal: true }).decode(u.subarray(0, n)); return true; } catch (e) { return false; }
    }

    async function previewEntry(ctx, e) {
        var data;
        try { data = await F.extractEntry(ctx.S.binBase, ctx.S.sig.id, e); }
        catch (err) { ui.toast('Could not read this entry: ' + err.message, 'err'); return; }
        var body;
        if (looksText(data) && data.length < 300000) body = h('pre', { class: 'preview', text: new TextDecoder().decode(data).slice(0, 40000) });
        else body = h('div', null, h('p', { class: 'muted small', text: 'Not a text file, so here are the first bytes (' + ui.fmtSize(data.length) + ' in total).' }), h('pre', { class: 'preview', text: hexDump(data, 512) }));
        ui.openModal(e.name, body, [
            { label: 'Download', value: false, onClick: function () { ui.download(e.name.split('/').pop(), data); return false; } },
            { label: 'Close', cls: 'primary', value: true }
        ], true);
    }

    function archiveView(ctx) {
        var S = ctx.S, c = S.container, box = h('div', { class: 'archive' });
        if (!c) { box.append(h('p', { class: 'muted', text: 'This file is not an archive ModVault can open.' })); return box; }
        if (c.error) box.append(h('div', { class: 'notice warn' }, h('b', { text: 'Problem: ' }), c.error));
        var files = c.entries.filter(function (e) { return !e.dir; });
        var filter = h('input', { type: 'search', class: 'inp', placeholder: 'Filter ' + files.length + ' files...', 'aria-label': 'Filter files' });
        var out = h('div', { class: 'tablewrap' });
        function paint() {
            var q = filter.value.trim().toLowerCase();
            var list = files.filter(function (e) { return !q || e.name.toLowerCase().indexOf(q) > -1; });
            var tb = h('tbody');
            list.slice(0, 2000).forEach(function (e) {
                tb.append(h('tr', null,
                    h('td', { class: 'mono', text: e.name }), h('td', { class: 'num', text: ui.fmtSize(e.size) }),
                    h('td', { class: 'act' },
                        h('button', { type: 'button', class: 'btn small', onclick: function () { previewEntry(ctx, e); } }, 'Preview'),
                        h('button', { type: 'button', class: 'btn small', onclick: async function () {
                            try { ui.download(e.name.split('/').pop() || 'file', await F.extractEntry(S.binBase, S.sig.id, e)); }
                            catch (err) { ui.toast('Could not extract: ' + err.message, 'err'); }
                        } }, 'Extract'))));
            });
            out.replaceChildren(
                h('p', { class: 'muted small', text: list.length + ' file' + (list.length === 1 ? '' : 's') + (list.length > 2000 ? ' (showing the first 2000, use the filter)' : '') }),
                h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', { text: 'File inside the archive' }), h('th', { class: 'num', text: 'Size' }), h('th', { text: '' }))), tb));
        }
        filter.addEventListener('input', paint);
        box.append(h('p', { class: 'muted small', text: 'Shows the latest saved version. Nothing is changed inside the archive: use Extract to pull a file out, edit it, and keep versions of that file here.' }),
            h('div', { class: 'hbar' }, filter), out);
        paint();
        return box;
    }

    root.MV.views = { hex: hexView, strings: stringsView, archive: archiveView, hexDump: hexDump };
})(window);
