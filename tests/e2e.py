import asyncio, io, json, os, struct, sys, tempfile, zipfile
from playwright.async_api import async_playwright

URL = 'http://localhost:8124/index.html'
OUT = '/home/claude/modvault_shots'
os.makedirs(OUT, exist_ok=True)
results = []
def ok(name, cond, extra=''):
    results.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' | ' + str(extra)) if (extra and not cond) else ''))

def make_zip(entries):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z:
        for n, d in entries: z.writestr(n, d)
    return b.getvalue()

def make_wad(lumps):
    datas = [d for _, d in lumps]; off = 12; offs = []
    for d in datas: offs.append(off); off += len(d)
    dirb = b''.join(struct.pack('<ii8s', offs[i], len(datas[i]), lumps[i][0].encode()) for i in range(len(lumps)))
    return b'PWAD' + struct.pack('<ii', len(lumps), off) + b''.join(datas) + dirb


def sample_json():
    return (json.dumps({"graphics": {"resolution": "1920x1080", "fullscreen": True, "fov": 90, "shadowQuality": "high", "maxFps": 144},
        "gameplay": {"playerSpeed": 6.5, "jumpHeight": 1.2, "enemyHealth": 100, "damageMultiplier": 1, "difficulty": "normal"},
        "audio": {"master": 0.8, "music": 0.6, "effects": 0.9}}, indent=2) + "\n").encode()
SAMPLE_INI = b"; Sample key bindings\n[Keyboard]\nMoveForward=W\nMoveBack=S\nJump=Space\nSprint=LeftShift\n\n[Mouse]\nSensitivity=1.5\nInvertY=false\nSmoothing=0.3\n"
def sample_pak():
    files = [("config/difficulty.ini", b"EnemyHealth=100\nDamage=1.0\n"), ("scripts/boss.lua", b"-- script\nboss_hp = 5000\n"), ("readme.txt", b"Sample mod archive for ModVault.\n")]
    off = 12; offs = []
    for _, d in files: offs.append(off); off += len(d)
    dirb = b"".join(struct.pack("<56sII", n.encode(), offs[i], len(files[i][1])) for i, (n, _) in enumerate(files))
    return b"PACK" + struct.pack("<II", off, len(dirb)) + b"".join(d for _, d in files) + dirb
def sample_sav():
    return b"DEMOSAVE" + struct.pack("<IifHH", 1, 500, 100.0, 7, 0) + b"Hero".ljust(16, b"\0") + bytes([1, 3, 0, 0, 7, 2, 0, 0])

async def add_sample(pg, game='Test Game'):
    await pg.click('#addFileBtn'); await pg.wait_for_timeout(200)
    await pg.set_input_files('#modal input[type=file]', [
        {'name': 'settings.json', 'mimeType': 'application/json', 'buffer': sample_json()},
        {'name': 'controls.ini', 'mimeType': 'text/plain', 'buffer': SAMPLE_INI},
        {'name': 'pak0.pak', 'mimeType': 'application/octet-stream', 'buffer': sample_pak()},
        {'name': 'slot1.sav', 'mimeType': 'application/octet-stream', 'buffer': sample_sav()}])
    await pg.fill('#modal input[list]', game)
    await pg.click('#modalFoot .primary')
    await pg.wait_for_function("t => { const c=document.querySelector('.toolbar .chip'); return c && c.textContent.includes(t); }", arg='Version 1 saved', timeout=6000)

async def wait_chip(pg, text, timeout=5000):
    await pg.wait_for_function("t => { const c=document.querySelector('.toolbar .chip'); return c && c.textContent.includes(t); }", arg=text, timeout=timeout)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text else None)
        await pg.goto(URL); await pg.wait_for_timeout(500)
        await pg.screenshot(path=f'{OUT}/1_welcome.png')
        ok('welcome shows', await pg.locator('.welcome h1').is_visible())
        ok('no demo button anywhere', await pg.locator('text=demo').count() == 0 and await pg.locator('#demoBtn').count() == 0)
        ok('status bar present', 'No file open' in await pg.locator('#stFile').inner_text())

        # ---------- text: demo settings.json
        await add_sample(pg)
        ok('first added file opens (settings.json)', 'settings.json' in await pg.locator('.filebar h1').inner_text())
        ok('four files in explorer', await pg.locator('.file-link').count() == 4)
        ok('property rows listed', await pg.locator('.pg-row').count() >= 10)
        ok('status shows JSON + saved', 'JSON' in await pg.locator('#stType').inner_text() and 'Saved' in await pg.locator('#stState').inner_text())
        ok('tabs for text file', [t.strip() for t in await pg.locator('.tabstrip button').all_inner_texts()] == ['Properties', 'Text', 'History (1)', 'Compare'], await pg.locator('.tabstrip button').all_inner_texts())
        await pg.locator('.pg-row', has_text='playerSpeed').locator('input').fill('650'); await pg.wait_for_timeout(150)
        ok('chip says unsaved', 'Unsaved' in await pg.locator('.toolbar .chip').inner_text())
        ok('status bar highlights unsaved', 'Unsaved' in await pg.locator('#stState').inner_text())
        ok('row marked changed + was', await pg.locator('.pg-row.changed').count() == 1 and 'was 6.5' in await pg.locator('.pg-row.changed').inner_text())
        await pg.locator('.pg-row', has_text='fullscreen').locator('.switch').click()
        ok('toggle works', await pg.locator('.pg-row', has_text='fullscreen').locator('.switch').get_attribute('aria-checked') == 'false')
        await pg.locator('.pg-row', has_text='fov').locator('.rule-btn').click()
        nums = pg.locator('#modal input[type=number]')
        await nums.nth(0).fill('60'); await nums.nth(1).fill('110')
        await pg.locator('#modal input[type=text]').fill('Field of view in degrees')
        await pg.click('#modalFoot .primary'); await pg.wait_for_timeout(200)
        ok('note shows under name', 'Field of view in degrees' in await pg.locator('.pg-row', has_text='fov').inner_text())
        await pg.locator('.pg-row', has_text='fov').locator('input').fill('150')
        await pg.click('.toolbar .btn.primary'); await pg.wait_for_timeout(300)
        mt = await pg.locator('#modal').inner_text()
        ok('save dialog: big jump', 'playerSpeed' in mt and 'times bigger' in mt)
        ok('save dialog: safe range', 'safe maximum of 110' in mt)
        ok('save dialog: save anyway', 'Save anyway' in mt)
        await pg.screenshot(path=f'{OUT}/2_save_dialog.png')
        await pg.fill('#modal input[type=text]', 'Crazy test edit')
        await pg.click('#modalFoot .primary'); await wait_chip(pg, 'Version 2 saved')
        ok('version 2 saved', True)
        await pg.click('.tabstrip button:has-text("History")'); await pg.wait_for_timeout(200)
        ok('history 2 versions', await pg.locator('.ver').count() == 2)
        ok('history summary', 'Values: ' in await pg.locator('.ver').first.inner_text())
        await pg.locator('.ver').first.locator('button:has-text("What changed")').click(); await pg.wait_for_timeout(300)
        ok('diff table', await pg.locator('.diff table').is_visible() and await pg.locator('.diff mark').count() >= 1)
        ok('diff old+new values', '6.5' in await pg.locator('.diff').inner_text() and '650' in await pg.locator('.diff').inner_text())
        ok('plain-words risks', await pg.locator('.risk').count() >= 3)
        await pg.screenshot(path=f'{OUT}/3_compare.png')
        await pg.click('.tabstrip button:has-text("History")')
        await pg.locator('.ver').nth(1).locator('button:has-text("Restore")').click(); await pg.wait_for_timeout(500)
        ok('restore -> version 3', await pg.locator('.ver').count() == 3 and 'Restored from version 1' in await pg.locator('.ver').first.inner_text())
        await pg.click('.tabstrip button:has-text("Properties")'); await pg.wait_for_timeout(200)
        ok('restored value is 6.5', await pg.locator('.pg-row', has_text='playerSpeed').locator('input').input_value() == '6.5')
        await pg.screenshot(path=f'{OUT}/4_props.png')

        # ---------- text editor with line numbers
        await pg.locator('.file-link', has_text='controls.ini').click(); await pg.wait_for_timeout(400)
        await pg.click('.tabstrip button:has-text("Text")'); await pg.wait_for_timeout(200)
        ok('line numbers shown', (await pg.locator('.gutter').inner_text()).startswith('1\n2'))
        ta = pg.locator('textarea.code'); txt = await ta.input_value()
        await ta.fill(txt.replace('Sensitivity=1.5', 'Sensitivity=2.5')); await pg.wait_for_timeout(300)
        ok('text edit -> unsaved', 'Unsaved' in await pg.locator('#stState').inner_text())
        await pg.keyboard.press('Control+s'); await pg.wait_for_timeout(300)
        ok('ctrl+s opens save', await pg.locator('#modal').is_visible())
        await pg.click('#modalFoot .primary'); await wait_chip(pg, 'Version 2 saved')
        ok('text saved', True)

        # ---------- archive: demo pak
        await pg.locator('.file-link', has_text='pak0.pak').click(); await pg.wait_for_timeout(400)
        ok('pak detected', 'Quake-style PAK' in await pg.locator('#stType').inner_text(), await pg.locator('#stType').inner_text())
        tabs = [t.strip() for t in await pg.locator('.tabstrip button').all_inner_texts()]
        ok('binary tabs include Hex/Strings/Archive', tabs[:3] == ['Hex', 'Strings', 'Archive'], tabs)
        await pg.click('.tabstrip button:has-text("Archive")'); await pg.wait_for_timeout(300)
        ok('archive lists 3 files', await pg.locator('.archive table.grid tbody tr').count() == 3)
        await pg.locator('.archive tr', has_text='boss.lua').locator('button:has-text("Preview")').click(); await pg.wait_for_timeout(500)
        ok('preview shows file text', 'boss_hp = 5000' in await pg.locator('#modal .preview').inner_text())
        await pg.screenshot(path=f'{OUT}/5_archive.png')
        await pg.click('#modalFoot .primary'); await pg.wait_for_timeout(200)
        async with pg.expect_download() as dl0:
            await pg.locator('.archive tr', has_text='readme.txt').locator('button:has-text("Extract")').click()
        d0 = await dl0.value; p0 = os.path.join(tempfile.gettempdir(), 'readme_x.txt'); await d0.save_as(p0)
        ok('extracted entry content', 'Sample mod archive' in open(p0).read())

        # ---------- hex editing on the demo save
        await pg.locator('.file-link', has_text='slot1.sav').click(); await pg.wait_for_timeout(400)
        ok('hex view is the default for binary', await pg.locator('.hgrid').is_visible())
        ok('save file labelled', 'Binary data' in await pg.locator('#stType').inner_text() or 'Save' in await pg.locator('#stType').inner_text(), await pg.locator('#stType').inner_text())
        await pg.locator('.hgrid .b[data-i="12"]').click()
        ok('selected byte info', 'Offset 0x0000000C' in await pg.locator('.sel-info').inner_text())
        ok('inspector shows 500', '500' in await pg.locator('.inspector').inner_text())
        for k in ['1', '0', '2', '7']: await pg.keyboard.press(k)
        await pg.wait_for_timeout(150)
        ok('bytes edited to 10 27', await pg.locator('.hgrid .b[data-i="12"]').inner_text() == '10' and await pg.locator('.hgrid .b[data-i="13"]').inner_text() == '27')
        ok('changed bytes highlighted', await pg.locator('.hgrid .b.ch').count() == 2)
        ok('chip counts bytes', 'Unsaved: 2 bytes changed' in await pg.locator('.toolbar .chip').inner_text(), await pg.locator('.toolbar .chip').inner_text())
        await pg.locator('.hgrid .b[data-i="12"]').click()
        ok('inspector now shows 10000', '10000' in await pg.locator('.inspector').inner_text())
        await pg.screenshot(path=f'{OUT}/6_hex.png')
        # go to + find
        await pg.fill('input[aria-label="Go to offset"]', '0x28'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(150)
        ok('go to offset', 'Offset 0x00000028' in await pg.locator('.sel-info').inner_text())
        await pg.select_option('select[aria-label="Find as"]', 'text')
        await pg.fill('input[aria-label="Find"]', 'Hero'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(200)
        ok('find text', 'Offset 0x00000018' in await pg.locator('.sel-info').inner_text(), await pg.locator('.sel-info').inner_text())
        ok('match highlighted', await pg.locator('.hgrid .b.mt').count() == 4)
        await pg.fill('input[aria-label="Find"]', 'ZZZ'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(200)
        ok('find miss toast', 'Not found' in await pg.locator('#toasts').inner_text())
        await pg.click('.toolbar .btn.primary'); await pg.wait_for_timeout(300)
        ok('binary save dialog', '2 bytes changed' in await pg.locator('#modal').inner_text())
        await pg.click('#modalFoot .primary'); await wait_chip(pg, 'Version 2 saved')
        ok('binary version 2 saved', True)
        await pg.click('.tabstrip button:has-text("Compare")'); await pg.wait_for_timeout(300)
        body = await pg.locator('.viewpane').inner_text()
        ok('binary compare shows range at 0x0000000C', 'changed byte ranges' in body.lower() and '0x0000000C' in body and '10 27' in body, body[:300])
        await pg.screenshot(path=f'{OUT}/7_bincompare.png')
        # strings
        await pg.click('.tabstrip button:has-text("Strings")'); await pg.wait_for_timeout(400)
        st = await pg.locator('.stringsview').inner_text()
        ok('strings found', 'DEMOSAVE' in st and 'Hero' in st)
        await pg.locator('.stringsview tr', has_text='Hero').click(); await pg.wait_for_timeout(300)
        ok('string click jumps to hex', await pg.locator('.hgrid').is_visible() and 'Offset 0x00000018' in await pg.locator('.sel-info').inner_text())
        # restore binary
        await pg.click('.tabstrip button:has-text("History")'); await pg.wait_for_timeout(200)
        await pg.locator('.ver').nth(1).locator('button:has-text("Restore")').click(); await pg.wait_for_timeout(500)
        await pg.click('.tabstrip button:has-text("Hex")'); await pg.wait_for_timeout(200)
        ok('binary restore brings back 500', await pg.locator('.hgrid .b[data-i="12"]').inner_text() == 'F4')
        # discard
        await pg.locator('.hgrid .b[data-i="0"]').click(); await pg.keyboard.press('f'); await pg.keyboard.press('f'); await pg.wait_for_timeout(100)
        await pg.click('.toolbar .btn:has-text("Discard")'); await pg.wait_for_timeout(300)
        ok('discard undoes byte edit', await pg.locator('.hgrid .b[data-i="0"]').inner_text() == '44')

        # ---------- add several files of different kinds at once
        await pg.click('#addFileBtn'); await pg.wait_for_timeout(200)
        zip1 = make_zip([('config/game.ini', 'speed=5\nhp=100\n'), ('data/info.txt', 'hello hello hello hello hello'), ('bin/blob.dat', bytes(range(200)))])
        wad = make_wad([('PLAYPAL', b'abc'), ('E1M1', b'levelbytes')])
        png = b'\x89PNG\r\n\x1a\n' + bytes(80)
        rnd = bytes((i * 37) % 256 for i in range(3000))
        await pg.set_input_files('#modal input[type=file]', [
            {'name': 'mod_pack.pk3', 'mimeType': 'application/octet-stream', 'buffer': zip1},
            {'name': 'doom2.wad', 'mimeType': 'application/octet-stream', 'buffer': wad},
            {'name': 'icon.bin', 'mimeType': 'application/octet-stream', 'buffer': png},
            {'name': 'unknown.dat', 'mimeType': 'application/octet-stream', 'buffer': rnd},
            {'name': 'notes.txt', 'mimeType': 'text/plain', 'buffer': b'just some notes\nmore notes\n'}])
        ok('multi-file label', '5 files selected' in await pg.locator('#modal .drop').inner_text())
        await pg.fill('#modal input[list]', 'Another Game')
        await pg.click('#modalFoot .primary'); await pg.wait_for_timeout(1200)
        ok('five files added', await pg.locator('.file-link').count() == 9, await pg.locator('.file-link').count())
        ok('first added file opened', 'mod_pack.pk3' in await pg.locator('.filebar h1').inner_text())
        ok('pk3 detected as zip', 'ZIP archive (PK3)' in await pg.locator('#stType').inner_text(), await pg.locator('#stType').inner_text())
        await pg.click('.tabstrip button:has-text("Archive")'); await pg.wait_for_timeout(300)
        ok('zip lists 3 entries', await pg.locator('.archive table.grid tbody tr').count() == 3)
        await pg.locator('.archive tr', has_text='info.txt').locator('button:has-text("Preview")').click(); await pg.wait_for_timeout(700)
        ok('deflated zip entry readable', 'hello hello hello' in await pg.locator('#modal .preview').inner_text())
        await pg.click('#modalFoot .primary'); await pg.wait_for_timeout(200)
        await pg.locator('.file-link', has_text='doom2.wad').click(); await pg.wait_for_timeout(300)
        ok('wad detected', 'Doom-style WAD' in await pg.locator('#stType').inner_text())
        await pg.click('.tabstrip button:has-text("Archive")'); await pg.wait_for_timeout(200)
        ok('wad lists lumps', 'PLAYPAL' in await pg.locator('.archive').inner_text() and 'E1M1' in await pg.locator('.archive').inner_text())
        await pg.locator('.file-link', has_text='icon.bin').click(); await pg.wait_for_timeout(300)
        ok('png signature detected in a .bin', 'PNG image' in await pg.locator('#stType').inner_text())
        ok('non-archive has no Archive tab', 'Archive' not in await pg.locator('.tabstrip').inner_text())
        await pg.locator('.file-link', has_text='unknown.dat').click(); await pg.wait_for_timeout(300)
        ok('unknown binary opens in hex', await pg.locator('.hgrid').is_visible())
        await pg.locator('.file-link', has_text='notes.txt').click(); await pg.wait_for_timeout(300)
        ok('txt is plain text editor', 'Plain text' in await pg.locator('#stType').inner_text() and await pg.locator('textarea.code').is_visible())

        # ---------- archive vs archive compare (update the pk3 with a changed entry)
        await pg.locator('.file-link', has_text='mod_pack.pk3').click(); await pg.wait_for_timeout(300)
        zip2 = make_zip([('config/game.ini', 'speed=99\nhp=100\n'), ('data/info.txt', 'hello hello hello hello hello'), ('extra/new.lua', 'print(1)')])
        async with pg.expect_file_chooser() as fc:
            await pg.click('.toolbar button:has-text("Add version from file")')
        await (await fc.value).set_files({'name': 'mod_pack.pk3', 'mimeType': 'application/octet-stream', 'buffer': zip2})
        await pg.wait_for_timeout(300)
        await pg.click('#modalFoot .primary'); await wait_chip(pg, 'Version 2 saved')
        await pg.click('.tabstrip button:has-text("Compare")'); await pg.wait_for_timeout(800)
        body = await pg.locator('.viewpane').inner_text()
        ok('archive compare: added/removed/changed', 'files inside the archive' in body.lower() and '1 added' in body and '1 removed' in body and '1 changed' in body and 'new.lua' in body and 'blob.dat' in body, body[:500])
        await pg.screenshot(path=f'{OUT}/8_archive_compare.png')

        # ---------- backup + download
        async with pg.expect_download() as dl:
            await pg.click('#backupBtn')
        dwn = await dl.value
        path = os.path.join(tempfile.gettempdir(), 'bk2.json'); await dwn.save_as(path)
        bk = json.load(open(path))
        ok('backup has games/files/versions', bk['app'] == 'ModVault' and len(bk['games']) == 2 and len(bk['files']) == 9 and len(bk['versions']) == 15, (len(bk['games']), len(bk['files']), len(bk['versions'])))
        ok('binary versions exported as base64', all(isinstance(v['content'], str) for v in bk['versions']))
        await pg.locator('.file-link', has_text='settings.json').click(); await pg.wait_for_timeout(300)
        async with pg.expect_download() as dl2:
            await pg.click('.toolbar button:has-text("Download")')
        d = await dl2.value; p2 = os.path.join(tempfile.gettempdir(), 'settings_dl.json'); await d.save_as(p2)
        ok('downloaded JSON valid, restored speed', json.load(open(p2))['gameplay']['playerSpeed'] == 6.5)

        # ---------- persistence + import in a fresh profile
        await pg.reload(); await pg.wait_for_timeout(700)
        ok('data survives reload', await pg.locator('.file-link').count() == 9)
        await pg.locator('.file-link', has_text='slot1.sav').click(); await pg.wait_for_timeout(300)
        ok('binary data survives reload', await pg.locator('.hgrid .b[data-i="12"]').inner_text() == 'F4')
        ctx2 = await b.new_context(viewport={'width': 1440, 'height': 900}); pg2 = await ctx2.new_page(); await pg2.goto(URL); await pg2.wait_for_timeout(400)
        ok('fresh profile empty', await pg2.locator('.file-link').count() == 0)
        await pg2.set_input_files('#backupInput', path); await pg2.wait_for_timeout(900)
        ok('import restores all files', await pg2.locator('.file-link').count() == 9)
        await pg2.locator('.file-link', has_text='slot1.sav').click(); await pg2.wait_for_timeout(400)
        await pg2.click('.tabstrip button:has-text("History")')
        ok('imported binary history intact', await pg2.locator('.ver').count() == 3)
        await pg2.locator('.ver').nth(1).locator('button:has-text("Restore")').click(); await pg2.wait_for_timeout(500)
        await pg2.click('.tabstrip button:has-text("Hex")'); await pg2.wait_for_timeout(200)
        ok('imported base64 version restores to bytes', await pg2.locator('.hgrid .b[data-i="12"]').inner_text() == '10' and await pg2.locator('.hgrid .b[data-i="13"]').inner_text() == '27')
        await ctx2.close()

        # ---------- delete + safety + xss
        await pg.locator('.file-link', has_text='notes.txt').click(); await pg.wait_for_timeout(300)
        await pg.click('.toolbar button:has-text("Delete file")'); await pg.wait_for_timeout(200)
        await pg.click('#modalFoot button:has-text("Delete")'); await pg.wait_for_timeout(400)
        ok('file deleted', await pg.locator('.file-link').count() == 8)
        await pg.click('#safetyBtn'); await pg.wait_for_timeout(200)
        ok('safety dialog', 'Online games' in await pg.locator('#modal').inner_text() and 'Hex editing' in await pg.locator('#modal').inner_text())
        await pg.keyboard.press('Escape')
        await pg.click('#addFileBtn'); await pg.wait_for_timeout(200)
        await pg.set_input_files('#modal input[type=file]', [{'name': '<img src=x onerror=window.__xss=1>.ini', 'mimeType': 'text/plain', 'buffer': b'a=1\n'}])
        await pg.fill('#modal input[list]', '<b>bold</b>'); await pg.click('#modalFoot .primary'); await pg.wait_for_timeout(600)
        ok('html in names is text only', await pg.evaluate('window.__xss') is None and await pg.locator('#tree img').count() == 0 and await pg.locator('#tree b').count() == 0)
        await pg.locator('.file-link', has_text='settings.json').click(); await pg.wait_for_timeout(500)
        await pg.screenshot(path=f'{OUT}/9_final.png')
        ok('no overflow (desktop)', not await pg.evaluate('document.documentElement.scrollWidth > innerWidth'))

        # ---------- mobile
        m = await b.new_context(viewport={'width': 390, 'height': 844}); pm = await m.new_page(); await pm.goto(URL); await pm.wait_for_timeout(400)
        await pm.screenshot(path=f'{OUT}/10_mobile_welcome.png')
        await add_sample(pm); await pm.wait_for_timeout(500)
        await pm.screenshot(path=f'{OUT}/11_mobile_props.png')
        ok('no overflow (mobile)', not await pm.evaluate('document.documentElement.scrollWidth > innerWidth'))
        await pm.click('#menuBtn'); await pm.wait_for_timeout(200)
        ok('mobile explorer opens', await pm.locator('#side').is_visible())
        await pm.locator('.file-link', has_text='slot1.sav').click(); await pm.wait_for_timeout(500)
        await pm.screenshot(path=f'{OUT}/12_mobile_hex.png')
        ok('no overflow (mobile hex)', not await pm.evaluate('document.documentElement.scrollWidth > innerWidth'))
        await m.close()

        ok('no page errors', not errs, errs[:3])
        await b.close()
    bad = [n for n, c in results if not c]
    print(f'\n{len(results)-len(bad)}/{len(results)} checks passed')
    sys.exit(1 if bad else 0)
asyncio.run(main())
