/* ModVault UI helpers: small tools used by every screen. */
(function (root) {
    'use strict';

    var $ = function (s, r) { return (r || document).querySelector(s); };

    // h('div', {class:'x', onclick: fn}, child, 'text')  ->  a real DOM element.
    // Text is always added as text (never as HTML), which keeps file names and
    // file contents from running as code.
    function h(tag, attrs) {
        var el = document.createElement(tag);
        if (attrs) Object.keys(attrs).forEach(function (k) {
            var v = attrs[k];
            if (v === false || v == null) return;
            if (k === 'class') el.className = v;
            else if (k === 'text') el.textContent = v;
            else if (k === 'value' || k === 'checked' || k === 'hidden') el[k] = v;
            else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
            else el.setAttribute(k, v === true ? '' : v);
        });
        for (var i = 2; i < arguments.length; i++) {
            [].concat(arguments[i]).forEach(function (c) {
                if (c == null || c === false) return;
                el.append(c.nodeType ? c : document.createTextNode(String(c)));
            });
        }
        return el;
    }

    function toast(msg, kind) {
        var t = h('div', { class: 'toast' + (kind === 'err' ? ' err' : ''), text: msg });
        $('#toasts').append(t);
        setTimeout(function () { t.remove(); }, 4500);
    }

    function openModal(title, body, buttons, wide) {
        return new Promise(function (resolve) {
            var dlg = $('#modal'), result = null;
            dlg.classList.toggle('wide', !!wide);
            $('#modalTitle').textContent = title;
            $('#modalBody').replaceChildren(body);
            var foot = $('#modalFoot'); foot.replaceChildren();
            buttons.forEach(function (b) {
                foot.append(h('button', {
                    type: 'button', class: 'btn ' + (b.cls || ''), 'data-primary': b.cls && b.cls.indexOf('primary') > -1 ? '1' : false,
                    onclick: function () {
                        if (b.onClick && b.onClick() === false) return;
                        result = b.value; dlg.close();
                    }
                }, b.label));
            });
            dlg.onclose = function () { resolve(result); };
            dlg.showModal();
        });
    }

    function confirmBox(title, text, okLabel, danger) {
        return openModal(title, h('p', { text: text }), [
            { label: 'Cancel', value: false },
            { label: okLabel || 'OK', cls: danger ? 'danger' : 'primary', value: true }
        ]).then(function (v) { return v === true; });
    }

    function fmtDate(ts) { return new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); }
    function fmtSize(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB'; }
    function hex2(n) { return ('0' + n.toString(16)).slice(-2).toUpperCase(); }
    function download(name, bytes) {
        var url = URL.createObjectURL(new Blob([bytes]));
        var a = h('a', { href: url, download: name });
        document.body.append(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    }

    root.MV = root.MV || {};
    root.MV.ui = { $: $, h: h, toast: toast, openModal: openModal, confirmBox: confirmBox, fmtDate: fmtDate, fmtSize: fmtSize, hex2: hex2, download: download };

    // dialog plumbing (close button, Enter key)
    document.addEventListener('DOMContentLoaded', function () {
        $('#modalClose').addEventListener('click', function () { $('#modal').close(); });
        $('#modalBox').addEventListener('submit', function (e) {
            e.preventDefault();
            var p = $('#modalFoot [data-primary]'); if (p) p.click();
        });
    });
})(window);
