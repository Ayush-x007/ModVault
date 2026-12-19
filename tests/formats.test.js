// Run with:  node --test tests/formats.test.js
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const F = require('../js/formats.js');

const enc = s => new TextEncoder().encode(s);
function le32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; }
function le16(n) { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }

// ----- build test files -----
function makeZip(files) { // files: [{name, data, deflate}]
    const locals = [], central = []; let offset = 0;
    files.forEach(f => {
        const name = Buffer.from(f.name), raw = Buffer.from(f.data);
        const body = f.deflate ? zlib.deflateRawSync(raw) : raw, method = f.deflate ? 8 : 0;
        const crc = F.crc32(new Uint8Array(raw));
        const lh = Buffer.concat([le32(0x04034B50), le16(20), le16(0), le16(method), le16(0), le16(0), le32(crc), le32(body.length), le32(raw.length), le16(name.length), le16(0), name, body]);
        central.push(Buffer.concat([le32(0x02014B50), le16(20), le16(20), le16(0), le16(method), le16(0), le16(0), le32(crc), le32(body.length), le32(raw.length), le16(name.length), le16(0), le16(0), le16(0), le16(0), le32(0), le32(offset), name]));
        locals.push(lh); offset += lh.length;
    });
    const cd = Buffer.concat(central);
    const eocd = Buffer.concat([le32(0x06054B50), le16(0), le16(0), le16(files.length), le16(files.length), le32(cd.length), le32(offset), le16(0)]);
    return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}
function makePak(files) {
    const datas = files.map(f => Buffer.from(f.data)); let off = 12; const offs = [];
    datas.forEach(d => { offs.push(off); off += d.length; });
    const dir = Buffer.concat(files.map((f, i) => { const n = Buffer.alloc(56); n.write(f.name); return Buffer.concat([n, le32(offs[i]), le32(datas[i].length)]); }));
    return new Uint8Array(Buffer.concat([Buffer.from('PACK'), le32(off), le32(dir.length), ...datas, dir]));
}
function makeWad(files) {
    const datas = files.map(f => Buffer.from(f.data)); let off = 12; const offs = [];
    datas.forEach(d => { offs.push(off); off += d.length; });
    const dir = Buffer.concat(files.map((f, i) => { const n = Buffer.alloc(8); n.write(f.name); return Buffer.concat([le32(offs[i]), le32(datas[i].length), n]); }));
    return new Uint8Array(Buffer.concat([Buffer.from('PWAD'), le32(files.length), le32(off), ...datas, dir]));
}

const FILES = [{ name: 'config/game.ini', data: 'speed=5\n', deflate: true }, { name: 'textures/a.bin', data: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA' }, { name: 'readme.txt', data: 'hello hello hello hello', deflate: true }];

test('crc32 matches the standard test value', () => {
    assert.equal(F.crc32(enc('123456789')), 0xCBF43926);
});

test('detects ZIP, PAK, WAD and common types', () => {
    assert.equal(F.detectType(makeZip(FILES), 'x.zip').id, 'zip');
    assert.match(F.detectType(makeZip(FILES), 'mod.pk3').label, /PK3/);
    assert.equal(F.detectType(makePak([{ name: 'a', data: 'x' }]), 'pak0.pak').id, 'quakepak');
    assert.equal(F.detectType(makeWad([{ name: 'MAP01', data: 'x' }]), 'x.wad').id, 'wad');
    assert.equal(F.detectType(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 1, 2]), 'a.bin').id, 'png');
    assert.equal(F.detectType(new Uint8Array([1, 2, 3, 4]), 'blob.bin').label, 'Binary data');
    assert.equal(F.detectType(new Uint8Array([1, 2, 3, 4]), 'slot.sav').group, 'save');
    assert.equal(F.detectType(new Uint8Array([1, 2, 3, 4]), 'weird.pak').label, 'PAK file (game archive)');
});

test('a PACK header with a nonsense directory is not treated as a pak', () => {
    const bad = new Uint8Array(Buffer.concat([Buffer.from('PACK'), le32(99999), le32(64), Buffer.alloc(20)]));
    assert.notEqual(F.detectType(bad, 'a.pak').id, 'quakepak');
});

test('detects an Unreal Engine pak footer and its version', () => {
    const body = Buffer.alloc(500, 7);
    const footer = Buffer.concat([Buffer.alloc(17), le32(0x5A6F12E1), le32(8), Buffer.alloc(60)]);
    const t = F.detectType(new Uint8Array(Buffer.concat([body, footer])), 'game-WindowsNoEditor.pak');
    assert.equal(t.id, 'unrealpak'); assert.match(t.label, /v8/);
});

test('reads ZIP entries', () => {
    const r = F.readContainer(makeZip(FILES), 'zip');
    assert.equal(r.error, null);
    assert.deepEqual(r.entries.map(e => e.name), FILES.map(f => f.name));
    assert.equal(r.entries[1].size, 28);
});

test('extracts stored and deflated ZIP entries', async () => {
    const z = makeZip(FILES), r = F.readContainer(z, 'zip');
    const a = await F.extractEntry(z, 'zip', r.entries[0]);
    const b = await F.extractEntry(z, 'zip', r.entries[1]);
    assert.equal(new TextDecoder().decode(a), 'speed=5\n');
    assert.equal(new TextDecoder().decode(b), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA');
});

test('a damaged ZIP gives a message instead of crashing', () => {
    const r = F.readContainer(new Uint8Array([0x50, 0x4B, 3, 4, 1, 2, 3]), 'zip');
    assert.ok(r.error);
});

test('reads and extracts Quake PAK entries', async () => {
    const p = makePak([{ name: 'maps/e1m1.bsp', data: 'MAPDATA' }, { name: 'progs.dat', data: '12345' }]);
    const r = F.readContainer(p, 'quakepak');
    assert.equal(r.error, null);
    assert.deepEqual(r.entries.map(e => [e.name, e.size]), [['maps/e1m1.bsp', 7], ['progs.dat', 5]]);
    assert.equal(new TextDecoder().decode(await F.extractEntry(p, 'quakepak', r.entries[1])), '12345');
});

test('reads Doom WAD lumps', async () => {
    const w = makeWad([{ name: 'PLAYPAL', data: 'abc' }, { name: 'E1M1', data: 'level' }]);
    const r = F.readContainer(w, 'wad');
    assert.equal(r.error, null);
    assert.deepEqual(r.entries.map(e => e.name), ['PLAYPAL', 'E1M1']);
    assert.equal(new TextDecoder().decode(await F.extractEntry(w, 'wad', r.entries[1])), 'level');
});

test('archive compare finds added, removed and modified files', () => {
    const a = makePak([{ name: 'a.txt', data: 'one' }, { name: 'b.txt', data: 'two' }, { name: 'c.txt', data: 'same' }]);
    const b = makePak([{ name: 'a.txt', data: 'ONE!' }, { name: 'c.txt', data: 'same' }, { name: 'd.txt', data: 'new' }]);
    const ma = F.manifest(a, 'quakepak', F.readContainer(a, 'quakepak').entries);
    const mb = F.manifest(b, 'quakepak', F.readContainer(b, 'quakepak').entries);
    const d = F.diffManifests(ma, mb);
    assert.deepEqual(d.added.map(x => x.name), ['d.txt']);
    assert.deepEqual(d.removed.map(x => x.name), ['b.txt']);
    assert.deepEqual(d.modified.map(x => x.name), ['a.txt']);
    assert.equal(d.unchanged, 1);
});

test('ZIP compare uses the stored checksums', () => {
    const a = makeZip([{ name: 'x', data: 'AAAA' }]), b = makeZip([{ name: 'x', data: 'AAAB' }]);
    const d = F.diffManifests(F.manifest(a, 'zip', F.readContainer(a, 'zip').entries), F.manifest(b, 'zip', F.readContainer(b, 'zip').entries));
    assert.equal(d.modified.length, 1);
});

test('parseHex accepts spaces, commas and 0x', () => {
    assert.deepEqual(Array.from(F.parseHex('DE AD be ef')), [0xDE, 0xAD, 0xBE, 0xEF]);
    assert.deepEqual(Array.from(F.parseHex('0x01,0x02')), [1, 2]);
    assert.equal(F.parseHex('ABC'), null);
    assert.equal(F.parseHex('zz'), null);
    assert.equal(F.parseHex(''), null);
});

test('findBytes finds the next match and returns -1 when missing', () => {
    const h = new Uint8Array([1, 2, 3, 1, 2, 3, 4]);
    assert.equal(F.findBytes(h, new Uint8Array([1, 2, 3]), 0), 0);
    assert.equal(F.findBytes(h, new Uint8Array([1, 2, 3]), 1), 3);
    assert.equal(F.findBytes(h, new Uint8Array([3, 4]), 0), 5);
    assert.equal(F.findBytes(h, new Uint8Array([9]), 0), -1);
});

test('parseOffset handles 0x, decimal and bare hex', () => {
    assert.equal(F.parseOffset('0x10'), 16); assert.equal(F.parseOffset('255'), 255); assert.equal(F.parseOffset('ff'), 255);
    assert.ok(Number.isNaN(F.parseOffset('hello')));
});

test('inspectAt reads numbers in several ways', () => {
    const u = new Uint8Array(8); new DataView(u.buffer).setFloat32(0, 1.5, true);
    const m = Object.fromEntries(F.inspectAt(u, 0));
    assert.equal(m['Float 32 (LE)'], '1.5');
    const v = new Uint8Array([0x10, 0x27, 0, 0]);
    assert.equal(Object.fromEntries(F.inspectAt(v, 0))['32-bit unsigned (LE)'], '10000');
    assert.deepEqual(F.inspectAt(v, 99), []);
});

test('extractStrings finds ASCII and UTF-16 text', () => {
    const u = new Uint8Array(Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('PlayerName'), Buffer.from([0, 0]), Buffer.from('Hi', 'utf16le'), Buffer.from([0, 0]), Buffer.from('Level_One', 'utf16le')]));
    const s = F.extractStrings(u, 5);
    assert.ok(s.some(x => x.text === 'PlayerName' && x.kind === 'ASCII' && x.offset === 3));
    assert.ok(s.some(x => x.text === 'Level_One' && x.kind === 'UTF-16'));
});

test('diffRanges merges nearby bytes and reports extra size', () => {
    const a = new Uint8Array(100), b = new Uint8Array(105);
    b[10] = 1; b[12] = 1; b[50] = 9;
    const d = F.diffRanges(a, b);
    assert.equal(d.ranges.length, 2);
    assert.deepEqual([d.ranges[0].start, d.ranges[0].end], [10, 13]);
    assert.equal(d.differing, 3); assert.equal(d.extra, 5);
});
