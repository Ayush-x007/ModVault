/* =========================================================
   ModVault core: the "brain" of the app. No buttons or pages here,
   just plain functions, so they can be tested on their own.

   1. detectFormat   - what kind of file is this?
   2. parseFields    - turn a file into a list of editable values
   3. applyEdit      - change one value and keep the rest of the file intact
   4. diffLines      - find what changed between two versions (LCS algorithm)
   5. diffFields     - the same, but as "speed: 5 -> 50"
   6. assess         - warn about risky changes
   7. binary helpers - for save files and other non-text files
   ========================================================= */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MVCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /* ---------- small helpers ---------- */
    function splitLines(text) {
        if (text === '') return [];
        var lines = text.split(/\r?\n/);
        if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
        return lines;
    }
    function detectEol(text) { return text.indexOf('\r\n') !== -1 ? '\r\n' : '\n'; }
    function isJsonText(t) { try { JSON.parse(t); return true; } catch (e) { return false; } }

    var NUM_RE = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
    var BOOL_RE = /^(true|false|on|off|yes|no)$/i;
    function guessType(v) {
        if (NUM_RE.test(v)) return 'number';
        if (BOOL_RE.test(v)) return 'boolean';
        return 'string';
    }

    /* ---------- 1. format detection ---------- */
    var KV_RE = /^(\s*)([^\s=:#;<>{}\[\/][^=:<>]*?)(\s*)([=:])(\s*)(.*)$/;
    var SECTION_RE = /^\s*\[([^\]]+)\]\s*$/;
    function isComment(l) { return /^\s*(#|;|\/\/)/.test(l); }

    function looksKeyValue(text) {
        var lines = splitLines(text).filter(function (l) { return l.trim() && !isComment(l) && !SECTION_RE.test(l); });
        if (!lines.length) return false;
        var hits = lines.filter(function (l) { return KV_RE.test(l); }).length;
        return hits >= 1 && hits / lines.length >= 0.6;
    }

    function detectFormat(name, text) {
        var ext = (name.split('.').pop() || '').toLowerCase();
        var t = text.trim();
        if (!t) return 'text';
        if (ext === 'json') return 'json';
        if ((t.charAt(0) === '{' || t.charAt(0) === '[') && isJsonText(t)) return 'json';
        if (looksKeyValue(text)) return 'kv';
        return 'text';
    }

    /* ---------- 2. parsing into editable fields ---------- */
    function pathLabel(tokens) {
        if (!tokens.length) return '(value)';
        return tokens.map(function (t, i) { return typeof t === 'number' ? '[' + t + ']' : (i ? '.' : '') + t; }).join('');
    }

    function parseJsonFields(text) {
        var obj;
        try { obj = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { return { fields: [], error: e.message }; }
        var fields = [];
        (function walk(v, tokens) {
            if (v !== null && typeof v === 'object') {
                var keys = Array.isArray(v) ? v.map(function (_, i) { return i; }) : Object.keys(v);
                keys.forEach(function (k) { walk(v[k], tokens.concat([k])); });
                return;
            }
            var type = v === null ? 'null' : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string';
            var last = tokens.length ? tokens[tokens.length - 1] : '';
            fields.push({
                key: JSON.stringify(tokens),
                tokens: tokens,
                section: pathLabel(tokens.slice(0, -1)).replace('(value)', ''),
                label: typeof last === 'number' ? '[' + last + ']' : String(last || '(value)'),
                path: pathLabel(tokens),
                value: v === null ? 'null' : String(v),
                type: type
            });
        })(obj, []);
        return { fields: fields, error: null };
    }

    function parseKvFields(text) {
        var lines = splitLines(text), fields = [], section = '', seen = {};
        for (var i = 0; i < lines.length; i++) {
            var l = lines[i];
            if (!l.trim() || isComment(l)) continue;
            var sm = SECTION_RE.exec(l);
            if (sm) { section = sm[1].trim(); continue; }
            var m = KV_RE.exec(l);
            if (!m) continue;
            var key = m[2].trim();
            var base = section + '\u0001' + key;
            seen[base] = (seen[base] || 0) + 1;
            var value = m[6].replace(/\s+$/, '');
            fields.push({
                key: seen[base] > 1 ? base + '#' + seen[base] : base,
                section: section,
                label: key,
                path: (section ? section + ' / ' : '') + key,
                value: value,
                type: guessType(value),
                line: i
            });
        }
        return { fields: fields, error: null };
    }

    function parseFields(text, format) {
        if (format === 'json') return parseJsonFields(text);
        if (format === 'kv') return parseKvFields(text);
        return { fields: [], error: null };
    }

    /* ---------- 3. changing one value ---------- */
    function detectIndent(text) {
        var m = /\n([ \t]+)\S/.exec(text);
        if (!m) return 2;
        return m[1].charAt(0) === '\t' ? '\t' : Math.min(m[1].length, 8);
    }

    function coerce(type, v) {
        if (type === 'number') { var n = Number(v); return (String(v).trim() !== '' && isFinite(n)) ? n : v; }
        if (type === 'boolean') return v === true || v === 'true';
        if (type === 'null') return v === 'null' ? null : v;
        return String(v);
    }

    function toggleWord(v) {
        var map = { true: 'false', false: 'true', on: 'off', off: 'on', yes: 'no', no: 'yes' };
        var out = map[v.toLowerCase()] || v;
        if (v === v.toUpperCase()) return out.toUpperCase();
        if (v.charAt(0) === v.charAt(0).toUpperCase()) return out.charAt(0).toUpperCase() + out.slice(1);
        return out;
    }

    function applyEdit(text, format, field, newValue) {
        if (format === 'kv') {
            var eol = detectEol(text);
            var lines = text.split(/\r?\n/);
            var m = KV_RE.exec(lines[field.line] || '');
            if (!m) return text;
            lines[field.line] = m[1] + m[2] + m[3] + m[4] + m[5] + String(newValue);
            return lines.join(eol);
        }
        if (format === 'json') {
            var bom = text.charAt(0) === '\uFEFF' ? '\uFEFF' : '';
            text = text.slice(bom.length);
            var obj = JSON.parse(text);
            var typed = coerce(field.type, newValue);
            var tail = /\n$/.test(text) ? detectEol(text) : '';
            if (!field.tokens.length) return bom + JSON.stringify(typed) + tail;
            var node = obj;
            for (var i = 0; i < field.tokens.length - 1; i++) node = node[field.tokens[i]];
            node[field.tokens[field.tokens.length - 1]] = typed;
            return bom + JSON.stringify(obj, null, detectIndent(text)) + tail;
        }
        return text;
    }

    /* ---------- 4. line diff (Longest Common Subsequence) ---------- */
    // Idea: find the biggest set of lines that appear in BOTH versions, in the
    // same order. Everything else was deleted (old side) or added (new side).
    function diffLines(aText, bText) {
        var a = splitLines(aText), b = splitLines(bText);
        var s = 0;
        while (s < a.length && s < b.length && a[s] === b[s]) s++;
        var ea = a.length, eb = b.length;
        while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
        var A = a.slice(s, ea), B = b.slice(s, eb);
        var ops = [], i, j;
        for (i = 0; i < s; i++) ops.push({ t: 'eq', text: a[i], a: i + 1, b: i + 1 });

        var n = A.length, m = B.length;
        if (n * m > 4000000) {                       // too big for the table: fall back to "all changed"
            for (i = 0; i < n; i++) ops.push({ t: 'del', text: A[i], a: s + i + 1 });
            for (j = 0; j < m; j++) ops.push({ t: 'add', text: B[j], b: s + j + 1 });
        } else {
            var w = m + 1, dp = new Uint32Array((n + 1) * w);
            for (i = n - 1; i >= 0; i--) {
                for (j = m - 1; j >= 0; j--) {
                    dp[i * w + j] = A[i] === B[j] ? dp[(i + 1) * w + j + 1] + 1
                        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
                }
            }
            i = 0; j = 0;
            while (i < n && j < m) {
                if (A[i] === B[j]) { ops.push({ t: 'eq', text: A[i], a: s + i + 1, b: s + j + 1 }); i++; j++; }
                else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { ops.push({ t: 'del', text: A[i], a: s + i + 1 }); i++; }
                else { ops.push({ t: 'add', text: B[j], b: s + j + 1 }); j++; }
            }
            while (i < n) { ops.push({ t: 'del', text: A[i], a: s + i + 1 }); i++; }
            while (j < m) { ops.push({ t: 'add', text: B[j], b: s + j + 1 }); j++; }
        }
        for (i = 0; i < a.length - ea; i++) ops.push({ t: 'eq', text: a[ea + i], a: ea + i + 1, b: eb + i + 1 });
        return ops;
    }

    // Turn the list of operations into side-by-side rows
    function toRows(ops) {
        var rows = [], i = 0;
        while (i < ops.length) {
            if (ops[i].t === 'eq') { rows.push({ l: ops[i], r: ops[i], kind: 'eq' }); i++; continue; }
            var dels = [], adds = [];
            while (i < ops.length && ops[i].t !== 'eq') { (ops[i].t === 'del' ? dels : adds).push(ops[i]); i++; }
            var k = Math.max(dels.length, adds.length);
            for (var x = 0; x < k; x++) {
                rows.push({ l: dels[x] || null, r: adds[x] || null, kind: dels[x] && adds[x] ? 'mod' : dels[x] ? 'del' : 'add' });
            }
        }
        return rows;
    }

    function diffStats(ops) {
        var add = 0, del = 0;
        ops.forEach(function (o) { if (o.t === 'add') add++; else if (o.t === 'del') del++; });
        return { added: add, removed: del };
    }

    // Highlight only the part of a changed line that really changed
    function markChange(a, b) {
        var p = 0;
        while (p < a.length && p < b.length && a.charAt(p) === b.charAt(p)) p++;
        var s = 0;
        while (s < a.length - p && s < b.length - p && a.charAt(a.length - 1 - s) === b.charAt(b.length - 1 - s)) s++;
        function cut(x) { return { pre: x.slice(0, p), mid: x.slice(p, x.length - s), post: x.slice(x.length - s) }; }
        return { a: cut(a), b: cut(b) };
    }

    /* ---------- 5. change list as values ---------- */
    function diffFields(oldF, newF) {
        var o = {}, n = {}, changed = [], added = [], removed = [];
        oldF.forEach(function (f) { o[f.key] = f; });
        newF.forEach(function (f) { n[f.key] = f; });
        newF.forEach(function (f) {
            if (!o[f.key]) added.push(f);
            else if (o[f.key].value !== f.value) changed.push({ key: f.key, path: f.path, type: f.type, from: o[f.key].value, to: f.value, field: f, oldField: o[f.key] });
        });
        oldF.forEach(function (f) { if (!n[f.key]) removed.push(f); });
        return { changed: changed, added: added, removed: removed };
    }

    function describe(d) {
        var parts = [];
        if (d.changed.length) parts.push(d.changed.length + ' changed');
        if (d.added.length) parts.push(d.added.length + ' added');
        if (d.removed.length) parts.push(d.removed.length + ' removed');
        return parts.join(', ');
    }

    /* ---------- 6. risk warnings ---------- */
    var ORDER = { danger: 0, warn: 1, info: 2 };
    function assess(oldF, newF, rules, parseError) {
        var out = [];
        rules = rules || {};
        if (parseError) out.push({ level: 'danger', label: 'File', message: 'The file is not valid any more (' + parseError + '). The game may refuse to load it.' });
        var d = diffFields(oldF, newF);

        newF.forEach(function (f) {
            var r = rules[f.key];
            if (!r || f.type !== 'number') return;
            var n = Number(f.value);
            if (r.min !== '' && r.min != null && n < Number(r.min)) out.push({ level: 'danger', label: f.path, message: 'is ' + f.value + ', below your safe minimum of ' + r.min + '.' });
            if (r.max !== '' && r.max != null && n > Number(r.max)) out.push({ level: 'danger', label: f.path, message: 'is ' + f.value + ', above your safe maximum of ' + r.max + '.' });
        });

        d.changed.forEach(function (c) {
            var a = Number(c.from), b = Number(c.to);
            var oldNum = c.oldField.type === 'number', newNum = c.field.type === 'number';
            if (oldNum && !newNum) { out.push({ level: 'danger', label: c.path, message: 'was a number (' + c.from + ') and is now text ("' + c.to + '"). This often breaks the game.' }); return; }
            if (oldNum && newNum) {
                if (b === 0 && a !== 0) out.push({ level: 'warn', label: c.path, message: 'was ' + c.from + ' and is now 0.' });
                else if (a !== 0 && a * b < 0) out.push({ level: 'warn', label: c.path, message: 'changed sign: ' + c.from + ' to ' + c.to + '.' });
                else if (a !== 0 && Math.abs(b / a) >= 10) out.push({ level: 'warn', label: c.path, message: 'jumped from ' + c.from + ' to ' + c.to + ' (about ' + Math.round(Math.abs(b / a)) + ' times bigger).' });
                else if (a !== 0 && b !== 0 && Math.abs(b / a) <= 0.1) out.push({ level: 'warn', label: c.path, message: 'dropped from ' + c.from + ' to ' + c.to + ' (about ' + Math.round(Math.abs(a / b)) + ' times smaller).' });
                else out.push({ level: 'info', label: c.path, message: 'changed from ' + c.from + ' to ' + c.to + '.' });
                return;
            }
            out.push({ level: 'info', label: c.path, message: 'changed from "' + c.from + '" to "' + c.to + '".' });
        });
        d.removed.forEach(function (f) { out.push({ level: 'warn', label: f.path, message: 'was removed. The game may expect it to exist.' }); });
        d.added.forEach(function (f) { out.push({ level: 'info', label: f.path, message: 'was added with value "' + f.value + '".' }); });

        out.sort(function (x, y) { return ORDER[x.level] - ORDER[y.level]; });
        return out;
    }

    /* ---------- 7. binary files (save files etc.) ---------- */
    function isBinaryBytes(u8) {
        var n = Math.min(u8.length, 8000);
        for (var i = 0; i < n; i++) if (u8[i] === 0) return true;
        try { new TextDecoder('utf-8', { fatal: true }).decode(u8); return false; } catch (e) { return true; }
    }

    function bytesToB64(u8) {
        if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
        var s = '', chunk = 0x8000;
        for (var i = 0; i < u8.length; i += chunk) s += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
        return btoa(s);
    }
    function b64ToBytes(b64) {
        if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
        var s = atob(b64), u8 = new Uint8Array(s.length);
        for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
        return u8;
    }

    // Hash = a short "fingerprint" of the content. Same content gives the same fingerprint.
    function sha256Hex(u8) {
        return crypto.subtle.digest('SHA-256', u8).then(function (buf) {
            return Array.prototype.map.call(new Uint8Array(buf), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
        });
    }

    function diffBytes(a, b) {
        var min = Math.min(a.length, b.length), count = 0, first = [];
        for (var i = 0; i < min; i++) {
            if (a[i] !== b[i]) { count++; if (first.length < 24) first.push({ offset: i, a: a[i], b: b[i] }); }
        }
        return { sizeA: a.length, sizeB: b.length, differing: count, extra: Math.abs(a.length - b.length), first: first };
    }

    return {
        splitLines: splitLines, detectFormat: detectFormat, parseFields: parseFields, applyEdit: applyEdit,
        toggleWord: toggleWord, diffLines: diffLines, toRows: toRows, diffStats: diffStats, markChange: markChange,
        diffFields: diffFields, describe: describe, assess: assess, guessType: guessType,
        isBinaryBytes: isBinaryBytes, bytesToB64: bytesToB64, b64ToBytes: b64ToBytes, sha256Hex: sha256Hex, diffBytes: diffBytes
    };
});
