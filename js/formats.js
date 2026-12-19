/* =========================================================
   ModVault formats: understanding binary files.
   - detectType      : what is this file? (by its first bytes, then its name)
   - readContainer   : list what is inside ZIP, Quake PAK and Doom WAD archives
   - extractEntry    : get one file out of an archive
   - manifest / diffManifests : which files inside changed between two archives
   - hex tools       : parse hex, find bytes, read values, find text strings
   - diffRanges      : which byte ranges differ between two files
   ========================================================= */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MVFormats = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /* ---------- tiny readers ---------- */
    function u16(u, o) { return u[o] | (u[o + 1] << 8); }
    function u32(u, o) { return (u[o] | (u[o + 1] << 8) | (u[o + 2] << 16) | (u[o + 3] << 24)) >>> 0; }
    function i32(u, o) { return u[o] | (u[o + 1] << 8) | (u[o + 2] << 16) | (u[o + 3] << 24); }
    function ascii(u, s, e) { var t = ''; for (var i = s; i < e && i < u.length; i++) t += String.fromCharCode(u[i]); return t; }
    function cstr(u, s, max) { var e = s; while (e < s + max && e < u.length && u[e] !== 0) e++; return ascii(u, s, e); }
    function starts(u, sig) { if (u.length < sig.length) return false; for (var i = 0; i < sig.length; i++) if (u[i] !== sig[i]) return false; return true; }
    function hex(n, w) { var s = n.toString(16).toUpperCase(); while (s.length < w) s = '0' + s; return s; }

    /* ---------- CRC32 (a checksum used by ZIP) ---------- */
    var CRC_TABLE = (function () {
        var t = new Uint32Array(256);
        for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
        return t;
    })();
    function crc32(u8) {
        var c = 0xFFFFFFFF;
        for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
    }

    /* ---------- containers ---------- */
    function pakValid(u) {
        if (!starts(u, [0x50, 0x41, 0x43, 0x4B]) || u.length < 12) return false;
        var off = u32(u, 4), len = u32(u, 8);
        return len > 0 && len % 64 === 0 && off >= 12 && off + len <= u.length;
    }
    function wadValid(u) {
        if (u.length < 12 || !(starts(u, [0x49, 0x57, 0x41, 0x44]) || starts(u, [0x50, 0x57, 0x41, 0x44]))) return false;
        var n = i32(u, 4), off = i32(u, 8);
        return n >= 0 && off >= 12 && off + n * 16 <= u.length;
    }
    function findUnrealMagic(u) {
        var from = Math.max(0, u.length - 300);
        for (var i = u.length - 8; i >= from; i--) {
            if (u[i] === 0xE1 && u[i + 1] === 0x12 && u[i + 2] === 0x6F && u[i + 3] === 0x5A) return i;
        }
        return -1;
    }

    /* ---------- what kind of file is it? ---------- */
    var BY_EXT = {
        pak: 'PAK file (game archive)', bin: 'Binary data', dat: 'Data file', sav: 'Save file', save: 'Save file', vpk: 'Valve package (VPK)',
        bsa: 'Bethesda archive (BSA)', ba2: 'Bethesda archive (BA2)', big: 'BIG archive', rpf: 'RAGE package (RPF)', wad: 'WAD archive',
        pk3: 'ZIP-based archive (PK3)', pk4: 'ZIP-based archive (PK4)', jar: 'Java archive (JAR)', mod: 'Mod file', asset: 'Asset file',
        assets: 'Unity assets', unity3d: 'Unity bundle', uasset: 'Unreal asset', umap: 'Unreal map', dll: 'Windows library (DLL)', exe: 'Windows program',
        so: 'Shared library', ogg: 'OGG audio', wav: 'WAV audio', mp3: 'MP3 audio', dds: 'DDS texture', png: 'PNG image', jpg: 'JPEG image',
        bik: 'Bink video', fbx: 'FBX model', obj: 'OBJ model', lua: 'Lua script', xml: 'XML', ini: 'INI settings', cfg: 'Config file'
    };
    function detectType(u8, name) {
        var ext = ((name || '').split('.').pop() || '').toLowerCase();
        var t;
        if (pakValid(u8)) return { id: 'quakepak', label: 'Quake-style PAK archive', group: 'archive', entries: true };
        if (wadValid(u8)) return { id: 'wad', label: 'Doom-style WAD archive', group: 'archive', entries: true };
        if (starts(u8, [0x50, 0x4B, 3, 4]) || starts(u8, [0x50, 0x4B, 5, 6])) return { id: 'zip', label: 'ZIP archive' + (ext && ext !== 'zip' ? ' (' + ext.toUpperCase() + ')' : ''), group: 'archive', entries: true };
        var um = findUnrealMagic(u8);
        if (um > -1 && (ext === 'pak' || um > u8.length - 300)) return { id: 'unrealpak', label: 'Unreal Engine PAK (v' + u32(u8, um + 4) + ')', group: 'archive', entries: false,
            note: 'The inside of Unreal Engine pak files is often encrypted or compressed, so ModVault cannot list the files. History, hex editing and compare all still work.' };
        if (starts(u8, [0x47, 0x56, 0x41, 0x53])) return { id: 'gvas', label: 'Unreal Engine save (GVAS)', group: 'save' };
        var sigs = [
            [[0x89, 0x50, 0x4E, 0x47], 'png', 'PNG image', 'image'], [[0x47, 0x49, 0x46, 0x38], 'gif', 'GIF image', 'image'],
            [[0xFF, 0xD8, 0xFF], 'jpg', 'JPEG image', 'image'], [[0x44, 0x44, 0x53, 0x20], 'dds', 'DDS texture', 'image'],
            [[0x4F, 0x67, 0x67, 0x53], 'ogg', 'OGG audio', 'audio'], [[0x66, 0x4C, 0x61, 0x43], 'flac', 'FLAC audio', 'audio'],
            [[0x49, 0x44, 0x33], 'mp3', 'MP3 audio', 'audio'], [[0x4D, 0x54, 0x68, 0x64], 'midi', 'MIDI music', 'audio'],
            [[0x4D, 0x5A], 'exe', 'Windows program or library (EXE/DLL)', 'program'], [[0x7F, 0x45, 0x4C, 0x46], 'elf', 'Linux program (ELF)', 'program'],
            [[0x1F, 0x8B], 'gzip', 'GZIP compressed data', 'archive'], [[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C], '7z', '7-Zip archive', 'archive'],
            [[0x52, 0x61, 0x72, 0x21], 'rar', 'RAR archive', 'archive'], [[0x25, 0x50, 0x44, 0x46], 'pdf', 'PDF document', 'doc'],
            [[0x53, 0x51, 0x4C, 0x69, 0x74, 0x65], 'sqlite', 'SQLite database', 'data'], [[0x42, 0x49, 0x4B], 'bink', 'Bink video', 'video']
        ];
        for (var i = 0; i < sigs.length; i++) if (starts(u8, sigs[i][0])) return { id: sigs[i][1], label: sigs[i][2], group: sigs[i][3] };
        if (starts(u8, [0x52, 0x49, 0x46, 0x46]) && ascii(u8, 8, 12) === 'WAVE') return { id: 'wav', label: 'WAV audio', group: 'audio' };
        if (starts(u8, [0x42, 0x4D])) return { id: 'bmp', label: 'BMP image', group: 'image' };
        t = BY_EXT[ext];
        return { id: 'unknown', label: t || 'Binary data', group: ext === 'sav' || ext === 'save' ? 'save' : 'data' };
    }

    /* ---------- ZIP (also .pk3, .pk4, .jar and many mod packs) ---------- */
    function readZip(u) {
        var eocd = -1, min = Math.max(0, u.length - 65557);
        for (var i = u.length - 22; i >= min; i--) {
            if (u[i] === 0x50 && u[i + 1] === 0x4B && u[i + 2] === 5 && u[i + 3] === 6) { eocd = i; break; }
        }
        if (eocd < 0) return { entries: [], error: 'The ZIP directory was not found. The file may be damaged.' };
        var count = u16(u, eocd + 10), size = u32(u, eocd + 12), off = u32(u, eocd + 16);
        if (count === 0xFFFF || off === 0xFFFFFFFF) return { entries: [], error: 'This ZIP uses the ZIP64 extension, which is not supported yet.' };
        var entries = [], p = off;
        for (var n = 0; n < count; n++) {
            if (p + 46 > u.length || u32(u, p) !== 0x02014B50) return { entries: entries, error: 'The ZIP directory is damaged after ' + entries.length + ' entries.' };
            var nameLen = u16(u, p + 28), extraLen = u16(u, p + 30), cmtLen = u16(u, p + 32);
            var name = new TextDecoder('utf-8').decode(u.subarray(p + 46, p + 46 + nameLen));
            entries.push({
                name: name, dir: /\/$/.test(name), method: u16(u, p + 10), crc: u32(u, p + 16),
                csize: u32(u, p + 20), size: u32(u, p + 24), offset: u32(u, p + 42)
            });
            p += 46 + nameLen + extraLen + cmtLen;
        }
        return { entries: entries, error: null };
    }

    async function inflateRaw(data) {
        var ds = new DecompressionStream('deflate-raw');
        var w = ds.writable.getWriter(); w.write(data); w.close();
        return new Uint8Array(await new Response(ds.readable).arrayBuffer());
    }

    /* ---------- Quake PAK ---------- */
    function readPak(u) {
        var off = u32(u, 4), len = u32(u, 8), entries = [];
        for (var p = off; p < off + len; p += 64) {
            var o = u32(u, p + 56), s = u32(u, p + 60);
            if (o + s > u.length) return { entries: entries, error: 'An entry points outside the file.' };
            entries.push({ name: cstr(u, p, 56), offset: o, size: s, dir: false });
        }
        return { entries: entries, error: null };
    }

    /* ---------- Doom WAD ---------- */
    function readWad(u) {
        var n = i32(u, 4), off = i32(u, 8), entries = [];
        for (var i = 0; i < n; i++) {
            var p = off + i * 16, o = i32(u, p), s = i32(u, p + 4);
            if (o < 0 || s < 0 || o + s > u.length) { if (s === 0) { entries.push({ name: cstr(u, p + 8, 8), offset: 0, size: 0, dir: false }); continue; } return { entries: entries, error: 'A lump points outside the file.' }; }
            entries.push({ name: cstr(u, p + 8, 8), offset: o, size: s, dir: false });
        }
        return { entries: entries, error: null };
    }

    function readContainer(u8, typeId) {
        if (typeId === 'zip') return readZip(u8);
        if (typeId === 'quakepak') return readPak(u8);
        if (typeId === 'wad') return readWad(u8);
        return { entries: [], error: 'No file list for this format.' };
    }

    async function extractEntry(u8, typeId, e) {
        if (typeId === 'zip') {
            var p = e.offset;
            if (u32(u8, p) !== 0x04034B50) throw new Error('Local header not found.');
            var start = p + 30 + u16(u8, p + 26) + u16(u8, p + 28);
            var raw = u8.subarray(start, start + e.csize);
            if (e.method === 0) return new Uint8Array(raw);
            if (e.method === 8) return inflateRaw(raw);
            throw new Error('Compression method ' + e.method + ' is not supported.');
        }
        return new Uint8Array(u8.subarray(e.offset, e.offset + e.size));
    }

    // name -> {size, crc}. ZIP already stores the checksum, PAK and WAD are computed.
    function manifest(u8, typeId, entries) {
        var out = {}, seen = {};
        entries.forEach(function (e) {
            if (e.dir) return;
            var key = e.name; seen[key] = (seen[key] || 0) + 1; if (seen[key] > 1) key += '#' + seen[key];
            out[key] = { size: e.size, crc: typeId === 'zip' ? e.crc : crc32(u8.subarray(e.offset, e.offset + e.size)) };
        });
        return out;
    }
    function diffManifests(a, b) {
        var added = [], removed = [], modified = [], same = 0;
        Object.keys(b).forEach(function (k) {
            if (!a[k]) added.push({ name: k, size: b[k].size });
            else if (a[k].crc !== b[k].crc || a[k].size !== b[k].size) modified.push({ name: k, from: a[k].size, to: b[k].size });
            else same++;
        });
        Object.keys(a).forEach(function (k) { if (!b[k]) removed.push({ name: k, size: a[k].size }); });
        return { added: added, removed: removed, modified: modified, unchanged: same };
    }

    /* ---------- hex tools ---------- */
    function parseHex(s) {
        var t = String(s).replace(/0x/gi, '').replace(/[\s,]/g, '');
        if (!t || t.length % 2 || /[^0-9a-f]/i.test(t)) return null;
        var out = new Uint8Array(t.length / 2);
        for (var i = 0; i < out.length; i++) out[i] = parseInt(t.substr(i * 2, 2), 16);
        return out;
    }
    function findBytes(hay, needle, from) {
        if (!needle.length) return -1;
        var last = hay.length - needle.length, first = needle[0];
        for (var i = Math.max(0, from); i <= last; i++) {
            if (hay[i] !== first) continue;
            var j = 1; while (j < needle.length && hay[i + j] === needle[j]) j++;
            if (j === needle.length) return i;
        }
        return -1;
    }
    function parseOffset(s) {
        s = String(s).trim();
        if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
        if (/^\d+$/.test(s)) return parseInt(s, 10);
        if (/^[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
        return NaN;
    }
    // Read the bytes at one position as different kinds of numbers
    function inspectAt(u, o) {
        var out = [];
        if (o < 0 || o >= u.length) return out;
        var dv = new DataView(u.buffer, u.byteOffset, u.byteLength), left = u.length - o;
        out.push(['Byte (unsigned)', String(u[o])], ['Byte (signed)', String(dv.getInt8(o))], ['Binary', ('00000000' + u[o].toString(2)).slice(-8)]);
        if (left >= 2) out.push(['16-bit unsigned (LE)', String(dv.getUint16(o, true))], ['16-bit signed (LE)', String(dv.getInt16(o, true))], ['16-bit unsigned (BE)', String(dv.getUint16(o, false))]);
        if (left >= 4) out.push(['32-bit unsigned (LE)', String(dv.getUint32(o, true))], ['32-bit signed (LE)', String(dv.getInt32(o, true))], ['32-bit unsigned (BE)', String(dv.getUint32(o, false))], ['Float 32 (LE)', String(+dv.getFloat32(o, true).toPrecision(8))]);
        if (left >= 8) out.push(['Float 64 (LE)', String(+dv.getFloat64(o, true).toPrecision(15))]);
        var s = ''; for (var i = o; i < Math.min(u.length, o + 16); i++) s += u[i] >= 32 && u[i] < 127 ? String.fromCharCode(u[i]) : '.';
        out.push(['Text (16 bytes)', s]);
        return out;
    }
    // Readable text hidden inside binary files (names, messages, paths)
    function extractStrings(u, min, limit) {
        min = min || 5; limit = limit || 5000;
        var out = [], i = 0, n = u.length, start, s;
        function printable(b) { return b >= 32 && b < 127; }
        while (i < n && out.length < limit) {
            if (printable(u[i])) {
                start = i; while (i < n && printable(u[i])) i++;
                if (i - start >= min) out.push({ offset: start, kind: 'ASCII', text: ascii(u, start, Math.min(i, start + 300)) });
            } else i++;
        }
        i = 0;
        while (i + 1 < n && out.length < limit) {
            if (printable(u[i]) && u[i + 1] === 0) {
                start = i; s = '';
                while (i + 1 < n && printable(u[i]) && u[i + 1] === 0 && s.length < 300) { s += String.fromCharCode(u[i]); i += 2; }
                if (s.length >= min) out.push({ offset: start, kind: 'UTF-16', text: s });
            } else i++;
        }
        out.sort(function (a, b) { return a.offset - b.offset; });
        return out;
    }

    /* ---------- which byte ranges are different? ---------- */
    function diffRanges(a, b, opts) {
        opts = opts || {};
        var gap = opts.gap == null ? 8 : opts.gap, max = opts.max || 300;
        var min = Math.min(a.length, b.length), ranges = [], cur = null, total = 0, truncated = false;
        for (var i = 0; i < min; i++) {
            if (a[i] !== b[i]) {
                total++;
                if (cur && i - cur.end <= gap) cur.end = i + 1;
                else { if (ranges.length >= max) { truncated = true; cur = null; break; } cur = { start: i, end: i + 1 }; ranges.push(cur); }
            }
        }
        ranges.forEach(function (r) {
            r.length = r.end - r.start;
            r.a = a.subarray(r.start, Math.min(r.end, r.start + 16));
            r.b = b.subarray(r.start, Math.min(r.end, r.start + 16));
        });
        return { ranges: ranges, differing: total, sizeA: a.length, sizeB: b.length, extra: Math.abs(a.length - b.length), truncated: truncated };
    }

    return {
        crc32: crc32, detectType: detectType, readContainer: readContainer, extractEntry: extractEntry,
        manifest: manifest, diffManifests: diffManifests, parseHex: parseHex, findBytes: findBytes,
        parseOffset: parseOffset, inspectAt: inspectAt, extractStrings: extractStrings, diffRanges: diffRanges, hex: hex
    };
});
