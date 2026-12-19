/* =========================================================
   ModVault storage. Everything is saved in the browser itself
   (IndexedDB), so files never leave the user's computer.
   If the browser blocks storage, it falls back to memory and the
   app tells the user that history will not be kept.
   ========================================================= */
(function (root) {
    'use strict';

    var STORES = { games: null, files: 'gameId', versions: 'fileId' };

    function uid() {
        if (root.crypto && crypto.randomUUID) return crypto.randomUUID();
        return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }

    /* ----- memory fallback (same methods as the real one) ----- */
    function MemoryDB() {
        var data = { games: new Map(), files: new Map(), versions: new Map() };
        this.all = function (s) { return Promise.resolve(Array.from(data[s].values())); };
        this.get = function (s, id) { return Promise.resolve(data[s].get(id)); };
        this.put = function (s, o) { data[s].set(o.id, o); return Promise.resolve(o); };
        this.remove = function (s, id) { data[s].delete(id); return Promise.resolve(); };
        this.byIndex = function (s, idx, v) {
            return Promise.resolve(Array.from(data[s].values()).filter(function (o) { return o[idx] === v; }));
        };
    }

    /* ----- IndexedDB ----- */
    function IdbDB(db) {
        function run(store, mode, fn) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(store, mode), result;
                var req = fn(tx.objectStore(store));
                if (req) req.onsuccess = function () { result = req.result; };
                tx.oncomplete = function () { resolve(result); };
                tx.onerror = tx.onabort = function () { reject(tx.error); };
            });
        }
        this.all = function (s) { return run(s, 'readonly', function (st) { return st.getAll(); }); };
        this.get = function (s, id) { return run(s, 'readonly', function (st) { return st.get(id); }); };
        this.put = function (s, o) { return run(s, 'readwrite', function (st) { return st.put(o); }).then(function () { return o; }); };
        this.remove = function (s, id) { return run(s, 'readwrite', function (st) { return st.delete(id); }); };
        this.byIndex = function (s, idx, v) { return run(s, 'readonly', function (st) { return st.index(idx).getAll(v); }); };
    }

    function open() {
        return new Promise(function (resolve) {
            var fallback = function () { resolve({ db: new MemoryDB(), persistent: false }); };
            if (!root.indexedDB) return fallback();
            var timer = setTimeout(fallback, 4000);
            try {
                var req = indexedDB.open('modvault', 1);
                req.onupgradeneeded = function () {
                    var db = req.result;
                    Object.keys(STORES).forEach(function (name) {
                        var st = db.createObjectStore(name, { keyPath: 'id' });
                        if (STORES[name]) st.createIndex(STORES[name], STORES[name]);
                    });
                };
                req.onsuccess = function () { clearTimeout(timer); resolve({ db: new IdbDB(req.result), persistent: true }); };
                req.onerror = req.onblocked = function () { clearTimeout(timer); fallback(); };
            } catch (e) { clearTimeout(timer); fallback(); }
        });
    }

    root.MVDB = { open: open, uid: uid };
})(window);
