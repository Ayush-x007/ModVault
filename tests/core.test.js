// Run with:  node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const C = require('../js/core.js');

const INI = '; sample\n[Player]\nSpeed = 6.5\nGodMode=false\nName=Hero\n\n[Mouse]\nSensitivity: 1.5\nInvertY=ON\n';
const JSON_TEXT = '{\n  "graphics": { "fov": 90, "fullscreen": true, "mode": "high" },\n  "list": [1, 2],\n  "none": null\n}\n';

test('detects formats', () => {
    assert.equal(C.detectFormat('a.json', JSON_TEXT), 'json');
    assert.equal(C.detectFormat('settings', JSON_TEXT), 'json');
    assert.equal(C.detectFormat('x.ini', INI), 'kv');
    assert.equal(C.detectFormat('notes.txt', 'just some words\nand more words'), 'text');
    assert.equal(C.detectFormat('empty.cfg', ''), 'text');
});

test('parses ini/kv fields with sections, types and comments ignored', () => {
    const { fields } = C.parseFields(INI, 'kv');
    assert.deepEqual(fields.map(f => f.path), ['Player / Speed', 'Player / GodMode', 'Player / Name', 'Mouse / Sensitivity', 'Mouse / InvertY']);
    assert.equal(fields[0].type, 'number');
    assert.equal(fields[1].type, 'boolean');
    assert.equal(fields[2].type, 'string');
    assert.equal(fields[3].value, '1.5');
});

test('editing a kv value keeps every other character of the file', () => {
    const { fields } = C.parseFields(INI, 'kv');
    const out = C.applyEdit(INI, 'kv', fields[0], '9');
    assert.equal(out, INI.replace('Speed = 6.5', 'Speed = 9'));
    const out2 = C.applyEdit(INI, 'kv', fields[3], '2');
    assert.equal(out2, INI.replace('Sensitivity: 1.5', 'Sensitivity: 2'));
});

test('keeps Windows line endings', () => {
    const crlf = INI.replace(/\n/g, '\r\n');
    const { fields } = C.parseFields(crlf, 'kv');
    const out = C.applyEdit(crlf, 'kv', fields[0], '7');
    assert.equal(out, crlf.replace('6.5', '7'));
});

test('duplicate keys in one section stay separate', () => {
    const t = '[A]\nx=1\nx=2\n';
    const { fields } = C.parseFields(t, 'kv');
    assert.equal(fields.length, 2);
    assert.notEqual(fields[0].key, fields[1].key);
});

test('boolean word toggling keeps the style', () => {
    assert.equal(C.toggleWord('true'), 'false');
    assert.equal(C.toggleWord('ON'), 'OFF');
    assert.equal(C.toggleWord('Yes'), 'No');
});

test('parses and edits JSON with the right types', () => {
    const { fields, error } = C.parseFields(JSON_TEXT, 'json');
    assert.equal(error, null);
    assert.deepEqual(fields.map(f => f.path), ['graphics.fov', 'graphics.fullscreen', 'graphics.mode', 'list[0]', 'list[1]', 'none']);
    const fov = fields[0];
    const out = JSON.parse(C.applyEdit(JSON_TEXT, 'json', fov, '120'));
    assert.strictEqual(out.graphics.fov, 120);
    const fs = fields[1];
    assert.strictEqual(JSON.parse(C.applyEdit(JSON_TEXT, 'json', fs, 'false')).graphics.fullscreen, false);
    const arr = fields[4];
    assert.deepEqual(JSON.parse(C.applyEdit(JSON_TEXT, 'json', arr, '5')).list, [1, 5]);
    assert.ok(C.applyEdit(JSON_TEXT, 'json', fov, '120').endsWith('\n'));
});

test('invalid JSON is reported, not thrown', () => {
    const r = C.parseFields('{ "a": ', 'json');
    assert.ok(r.error);
    assert.deepEqual(r.fields, []);
});

test('line diff finds added, removed and unchanged lines', () => {
    const ops = C.diffLines('a\nb\nc\nd', 'a\nc\nd\ne');
    assert.deepEqual(ops.map(o => o.t + ':' + o.text), ['eq:a', 'del:b', 'eq:c', 'eq:d', 'add:e']);
    assert.deepEqual(C.diffStats(ops), { added: 1, removed: 1 });
});

test('line diff of identical text has no changes', () => {
    const ops = C.diffLines(INI, INI);
    assert.equal(C.diffStats(ops).added + C.diffStats(ops).removed, 0);
});

test('line diff handles empty sides', () => {
    assert.deepEqual(C.diffLines('', 'x').map(o => o.t), ['add']);
    assert.deepEqual(C.diffLines('x', '').map(o => o.t), ['del']);
});

test('line diff line numbers point at the right lines', () => {
    const ops = C.diffLines('1\n2\n3\n4\n5', '1\n2\nX\n4\n5');
    const del = ops.find(o => o.t === 'del'), add = ops.find(o => o.t === 'add');
    assert.equal(del.a, 3); assert.equal(add.b, 3);
});

test('side-by-side rows pair a removed and an added line', () => {
    const rows = C.toRows(C.diffLines('a\nb\nc', 'a\nB\nc'));
    assert.deepEqual(rows.map(r => r.kind), ['eq', 'mod', 'eq']);
    assert.equal(rows[1].l.text, 'b'); assert.equal(rows[1].r.text, 'B');
});

test('inline highlight finds the changed middle', () => {
    const m = C.markChange('Speed = 6.5', 'Speed = 65');
    assert.equal(m.a.mid, '.'); assert.equal(m.b.mid, '');
    const m2 = C.markChange('fov: 90', 'fov: 120');
    assert.equal(m2.a.mid, '9'); assert.equal(m2.b.mid, '12');
});

test('field diff lists changed, added, removed values', () => {
    const a = C.parseFields('[S]\nx=1\ny=2\n', 'kv').fields;
    const b = C.parseFields('[S]\nx=5\nz=3\n', 'kv').fields;
    const d = C.diffFields(a, b);
    assert.equal(d.changed.length, 1); assert.equal(d.changed[0].from, '1'); assert.equal(d.changed[0].to, '5');
    assert.equal(d.added.length, 1); assert.equal(d.removed.length, 1);
    assert.equal(C.describe(d), '1 changed, 1 added, 1 removed');
});

test('risk: big jump, sign flip, zero, type change, removal', () => {
    const a = C.parseFields('speed=5\nhp=100\nmana=10\nname=7\nold=1\n', 'kv').fields;
    const b = C.parseFields('speed=500\nhp=-100\nmana=0\nname=abc\n', 'kv').fields;
    const r = C.assess(a, b, {}, null);
    const text = r.map(x => x.level + ' ' + x.label).join('|');
    assert.match(text, /danger name/);
    assert.match(text, /warn speed/);
    assert.match(text, /warn hp/);
    assert.match(text, /warn mana/);
    assert.match(text, /warn old/);
    assert.equal(r[0].level, 'danger');
});

test('risk: user-defined safe range', () => {
    const f = C.parseFields('speed=50\n', 'kv').fields;
    const rules = {}; rules[f[0].key] = { min: 1, max: 20 };
    const r = C.assess(f, f, rules, null);
    assert.equal(r.length, 1); assert.equal(r[0].level, 'danger');
});

test('risk: invalid file is a danger', () => {
    const r = C.assess([], [], {}, 'Unexpected end');
    assert.equal(r[0].level, 'danger');
});

test('binary detection and base64 round trip', () => {
    const bin = new Uint8Array([1, 2, 0, 255, 10]);
    assert.equal(C.isBinaryBytes(bin), true);
    assert.equal(C.isBinaryBytes(new TextEncoder().encode('hello\nworld')), false);
    assert.deepEqual(Array.from(C.b64ToBytes(C.bytesToB64(bin))), Array.from(bin));
});

test('byte diff counts differences and extra bytes', () => {
    const d = C.diffBytes(new Uint8Array([1, 2, 3, 4]), new Uint8Array([1, 9, 3, 4, 5, 6]));
    assert.equal(d.differing, 1); assert.equal(d.extra, 2); assert.equal(d.first[0].offset, 1);
});

test('hash is the same for same content and different otherwise', async () => {
    const h1 = await C.sha256Hex(new TextEncoder().encode('abc'));
    const h2 = await C.sha256Hex(new TextEncoder().encode('abc'));
    const h3 = await C.sha256Hex(new TextEncoder().encode('abd'));
    assert.equal(h1, h2); assert.notEqual(h1, h3); assert.equal(h1.length, 64);
});

test('JSON with a BOM (common from Windows editors) still works and keeps the BOM', () => {
    const t = '\uFEFF{"a":1}';
    const { fields, error } = C.parseFields(t, 'json');
    assert.equal(error, null);
    const out = C.applyEdit(t, 'json', fields[0], '2');
    assert.ok(out.startsWith('\uFEFF'));
    assert.strictEqual(JSON.parse(out.slice(1)).a, 2);
});
