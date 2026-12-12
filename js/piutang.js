/* piutang.js — Piutang (pelanggan berutang) dan Utang (toko berutang ke pemasok), dengan DP dan bayar sebagian.
   Data di Firestore koleksi pu_<id toko>: dokumen t:'p' = pelanggan/pemasok, t:'e' = catatan piutang/utang.
   Setiap uang yang benar-benar diterima/dibayar otomatis masuk ke Mutasi (pemasukan / pengeluaran). */
(function () {
  'use strict';
  var rows = [], unsub = null, started = false, note = '', ov = null;
  var tab = 'piutang', flt = 'berjalan', form = null, payF = null, detail = null, pform = null, partyDetail = null;
  var bpOv = null, bpAdd = false, bpQ = '', bpCb = null;
  function role() { return window.FM_PLANS ? FM_PLANS.pageRole() : 'manager'; }
  function canEdit() { return role() === 'kasir' || role() === 'manager'; }
  function canUtang() { return role() !== 'kasir'; }
  function canDel() { return role() === 'manager'; }
  function tn() { try { return typeof getActiveTenant === 'function' ? getActiveTenant() : null; } catch (e) { return null; } }
  function tid() { var t = tn(); return t && t.id ? t.id : 'default'; }
  function col() { return 'pu_' + tid(); }
  function hasDb() { return typeof db !== 'undefined' && db && tid() !== 'default'; }
  function lsKey() { return 'fm_pu_' + tid(); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function rp(n) { return 'Rp ' + new Intl.NumberFormat('id-ID').format(Math.round(n || 0)); }
  function num(v) { return parseInt(String(v || '').replace(/[^0-9]/g, ''), 10) || 0; }
  function iso(d) { d = d || new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function dmy(s) { var p = String(s || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : '-'; }
  function who() { return (window.user && user.title) || (role() === 'kasir' ? 'Admin' : 'Manager'); }
  function parties(r) { return rows.filter(function (x) { return x.t === 'p' && x.role === r; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }); }
  function entries(kind) { return rows.filter(function (x) { return x.t === 'e' && x.kind === kind; }); }
  function sisa(e) { return Math.max(0, (e.total || 0) - (e.paid || 0)); }
  function overdue(e) { return sisa(e) > 0 && e.dueISO && e.dueISO < iso(); }

  function start() {
    if (started) return; started = true;
    if (hasDb()) {
      try {
        unsub = db.collection(col()).onSnapshot(function (s) {
          rows = []; s.forEach(function (d) { var x = d.data(); x.id = x.id || d.id; rows.push(x); }); note = ''; render(); badge(); floatBtn();
        }, function (e) { note = 'Data belum bisa dibaca dari server (' + ((e && e.code) || 'ditolak') + '). Pastikan aturan Firestore terbaru sudah dipasang.'; render(); });
      } catch (e) { note = String(e.message || e); }
    } else { try { rows = JSON.parse(localStorage.getItem(lsKey()) || '[]'); } catch (e) { rows = []; } }
  }
  function persistLocal() { if (!hasDb()) { try { localStorage.setItem(lsKey(), JSON.stringify(rows)); } catch (e) {} } }
  function save(r) {
    if (hasDb()) return db.collection(col()).doc(r.id).set(r).catch(function (e) { alert('Gagal menyimpan: ' + (e && e.message)); });
    var i = rows.findIndex(function (x) { return x.id === r.id; }); if (i >= 0) rows[i] = r; else rows.push(r); persistLocal(); render(); badge(); return Promise.resolve();
  }
  function del(id) {
    if (hasDb()) return db.collection(col()).doc(id).delete().catch(function (e) { alert('Gagal menghapus: ' + (e && e.message)); });
    rows = rows.filter(function (x) { return x.id !== id; }); persistLocal(); render(); badge(); return Promise.resolve();
  }

  /* ---- uang masuk/keluar nyata -> Mutasi ---- */
  function coaOf(kind) {
    var c = (window.STORE && STORE.getCOA) ? STORE.getCOA() : [];
    return c.filter(function (a) { return kind === 'piutang' ? a.category === 'sales' : (a.category === 'cogs' || a.category === 'expense'); });
  }
  function postTx(e, amount, pay) {
    var acc = coaOf(e.kind).filter(function (a) { return String(a.code) === String(e.accCode); })[0] || coaOf(e.kind)[0];
    if (!acc) { alert('Belum ada akun COA yang cocok untuk dicatat. Tambahkan dulu di Kelola Akun (COA).'); return null; }
    if (typeof txList === 'undefined') return 'tanpa-mutasi';
    var now = new Date(), full = now.toLocaleDateString('id-ID'), t = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    var masuk = e.kind === 'piutang';
    var tx = { id: 'tx_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4), accountCode: acc.code, accountName: acc.name, category: acc.category, isProduct: false, qty: 1, unitPrice: amount, amount: amount,
      tax12: 0, dpp: amount, desc: (masuk ? 'Terima bayar piutang ' : 'Bayar utang ') + e.partyName + (e.desc ? ' — ' + e.desc : ''), staff: who(), isClosed: false, pay: pay || 'tunai', dateISO: iso(now), date: t, dateFull: full, timestamp: Date.now(), piutangId: e.id };
    try { if (window.FM_BIZ && FM_BIZ.enabled() && e.biz) tx.biz = e.biz; } catch (x) {}
    try { var cu = JSON.parse(localStorage.getItem('currentUser') || 'null'); if (cu && cu.role === 'staff' && cu.slot) { tx.adminSlot = cu.slot; if (cu.biz && !tx.biz) tx.biz = cu.biz; } } catch (x) {}
    txList.unshift(tx);
    try { persistData(); } catch (x) {}
    try { if (typeof db !== 'undefined' && db && typeof tenantFirestoreCol !== 'undefined') db.collection(tenantFirestoreCol).add(Object.assign({}, tx, { timestamp: firebase.firestore.FieldValue.serverTimestamp() })).catch(console.error); } catch (x) {}
    try { if (typeof renderAllReports === 'function') renderAllReports(); } catch (x) {}
    return tx.id;
  }
  function addPayment(e, amount, pay) {
    if (e.fromKasir) {
      /* Penjualan hutang dari Kasir: omzet sudah tercatat saat struk dibuat, jadi pembayaran tidak mencatat omzet kedua. Saat lunas, transaksi aslinya dipindah ke metode bayar yang dipakai. */
      var rk = Object.assign({}, e); rk.payments = (e.payments || []).concat([{ ms: Date.now(), amount: amount, pay: pay || 'tunai', by: who(), txId: '' }]);
      rk.paid = (e.paid || 0) + amount; rk.status = rk.paid >= rk.total ? 'lunas' : 'berjalan';
      if (rk.status === 'lunas') {
        try {
          var pm = pay || 'tunai', ids = e.saleTxIds || [];
          if (typeof txList !== 'undefined') txList.forEach(function (t) { if (ids.indexOf(t.id) >= 0) { t.pay = pm; try { if (typeof db !== 'undefined' && db && typeof tenantFirestoreCol !== 'undefined') db.collection(tenantFirestoreCol).where('id', '==', t.id).get().then(function (s) { s.forEach(function (d) { d.ref.update({ pay: pm }); }); }); } catch (x) {} } });
          try { persistData(); } catch (x) {}
          try { if (typeof renderAllReports === 'function') renderAllReports(); } catch (x) {}
        } catch (x) {}
      }
      save(rk); return true;
    }
    var id = postTx(e, amount, pay); if (id === null) return false;
    var r = Object.assign({}, e); r.payments = (e.payments || []).concat([{ ms: Date.now(), amount: amount, pay: pay || 'tunai', by: who(), txId: id === 'tanpa-mutasi' ? '' : id }]);
    r.paid = (e.paid || 0) + amount; r.status = r.paid >= r.total ? 'lunas' : 'berjalan';
    save(r); return true;
  }

  function badge() {
    var n = entries('piutang').filter(overdue).length + (canUtang() ? entries('utang').filter(overdue).length : 0);
    [].forEach.call(document.querySelectorAll('[data-piu-badge]'), function (b) { b.textContent = n ? ' · ' + n + ' jatuh tempo' : ''; });
  }

  var S = 'font-family:"Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif';
  var inp = 'width:100%;box-sizing:border-box;padding:9px 12px;border-radius:12px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;font-size:13px;font-weight:600;outline:none';
  var btn = 'padding:7px 14px;border-radius:999px;border:1px solid #cbd5e1;background:#f1f5f9;color:#0f172a;font-size:12px;font-weight:700;cursor:pointer';
  var green = ';background:#2563eb;color:#ffffff;border-color:#2563eb';
  function ensure() {
    if (ov) return;
    ov = document.createElement('div'); ov.id = 'fm-piu';
    ov.style.cssText = 'display:none;position:fixed;inset:0;z-index:2147482600;background:rgba(15,23,42,.45);align-items:center;justify-content:center;padding:14px;' + S;
    ov.addEventListener('click', function (e) {
      if (e.target === ov || e.target.hasAttribute('data-x')) { ov.style.display = 'none'; return; }
      var b = e.target.closest('[data-a]'); if (b) act(b.getAttribute('data-a'), b.getAttribute('data-id'));
    });
    ov.addEventListener('input', function (e) { if (e.target.hasAttribute('data-money')) { var d = num(e.target.value); e.target.value = d ? new Intl.NumberFormat('id-ID').format(d) : ''; } });
    document.body.appendChild(ov);
  }
  function lab(t, el) { return '<div><label style="display:block;font-size:11.5px;font-weight:700;color:#334155;margin:0 0 4px">' + t + '</label>' + el + '</div>'; }
  function field(id, t, v, extra) { return lab(t, '<input id="' + id + '" value="' + esc(v == null ? '' : v) + '" style="' + inp + '" ' + (extra || '') + '>'); }
  function shell(inner) {
    var useDarkBase = document.documentElement.getAttribute('data-fm-native') === 'dark';
    var inv = useDarkBase ? 'filter:invert(1) hue-rotate(180deg);' : '';
    return '<div style="width:100%;max-width:880px;max-height:92vh;overflow:auto;background:#ffffff;color:#0f172a;border:1px solid #e2e8f0;border-radius:22px;box-shadow:0 24px 60px rgba(15,23,42,.28);padding:20px;' + inv + '">' + inner + '</div>';
  }
  function head(sub) { return '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px"><div><div style="font-weight:800;font-size:17px">Piutang &amp; Utang</div><div style="font-size:12px;opacity:.65">' + sub + '</div></div><button data-x style="' + btn + '">Tutup</button></div>'; }

  function render() {
    if (!ov || ov.style.display === 'none') return;
    var ed = canEdit(), h = head(ed ? 'Catat, terima bayar, dan pantau jatuh tempo.' : 'Tampilan baca saja.');
    if (note) h += '<p style="margin:10px 0;padding:10px 12px;border-radius:12px;background:rgba(245,158,11,.14);color:#fbbf24;font-size:12px">' + esc(note) + '</p>';
    if (form) { ov.innerHTML = shell(h + formHtml()); return; }
    if (payF) { ov.innerHTML = shell(h + payHtml()); return; }
    if (detail) { ov.innerHTML = shell(h + detailHtml()); return; }
    if (partyDetail) { ov.innerHTML = shell(h + partyDetailHtml()); return; }
    if (pform) { ov.innerHTML = shell(h + partyFormHtml()); return; }
    var tabs = [['piutang', 'Piutang (buyer)']].concat(canUtang() ? [['utang', 'Utang (pemasok)']] : []).concat([['pihak', canUtang() ? 'Daftar Buyer & Pemasok' : 'Daftar Buyer'], ['rekap', 'Rekap Belanja']]);
    var pi = entries('piutang'), ut = entries('utang');
    var sumP = pi.reduce(function (a, e) { return a + sisa(e); }, 0), sumU = ut.reduce(function (a, e) { return a + sisa(e); }, 0);
    var od = pi.filter(overdue).length + (canUtang() ? ut.filter(overdue).length : 0);
    h += '<div style="display:grid;grid-template-columns:repeat(' + (canUtang() ? 3 : 2) + ',minmax(0,1fr));gap:8px;margin:14px 0">' +
      '<div style="padding:10px;border-radius:14px;background:rgba(34,197,94,.12)"><div style="font-size:10.5px;opacity:.7">Piutang belum dibayar</div><div style="font-weight:800;font-size:14px">' + rp(sumP) + '</div></div>' +
      (canUtang() ? '<div style="padding:10px;border-radius:14px;background:rgba(251,113,133,.12)"><div style="font-size:10.5px;opacity:.7">Utang belum dibayar</div><div style="font-weight:800;font-size:14px">' + rp(sumU) + '</div></div>' : '') +
      '<div style="padding:10px;border-radius:14px;background:rgba(255,255,255,.07)"><div style="font-size:10.5px;opacity:.7">Lewat jatuh tempo</div><div style="font-weight:800;font-size:14px;color:' + (od ? '#fbbf24' : 'inherit') + '">' + od + ' catatan</div></div></div>';
    h += '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">' + tabs.map(function (t) { return '<button data-a="tab" data-id="' + t[0] + '" style="' + btn + (tab === t[0] ? green : '') + '">' + t[1] + '</button>'; }).join('') + '</div>';
    if (tab === 'pihak') h += pihakHtml(ed); else if (tab === 'rekap') h += rekapHtml(); else h += listHtml(tab, ed);
    ov.innerHTML = shell(h);
  }
  function listHtml(kind, ed) {
    var all = entries(kind), list = all.filter(function (e) { return flt === 'semua' || (flt === 'lunas' ? e.status === 'lunas' : e.status !== 'lunas'); })
      .sort(function (a, b) { return (a.dueISO || '9999') < (b.dueISO || '9999') ? -1 : 1; });
    var h = '<div style="display:flex;gap:6px;align-items:center;margin-bottom:10px;flex-wrap:wrap">' + ['berjalan', 'lunas', 'semua'].map(function (f) { return '<button data-a="flt" data-id="' + f + '" style="' + btn + ';padding:5px 10px' + (flt === f ? green : '') + '">' + f[0].toUpperCase() + f.slice(1) + '</button>'; }).join('') +
      '<span style="flex:1"></span>' + (ed ? '<button data-a="new" data-id="' + kind + '" style="' + btn + green + '">+ Catat ' + (kind === 'piutang' ? 'piutang' : 'utang') + '</button>' : '') + '</div>';
    if (!list.length) return h + '<p style="font-size:13px;opacity:.75;padding:18px 0;text-align:center">Belum ada catatan ' + flt + '.</p>';
    h += '<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:12px;min-width:600px"><thead><tr style="text-align:left;opacity:.7"><th style="padding:7px 6px">' + (kind === 'piutang' ? 'Pelanggan' : 'Pemasok') + '</th><th style="text-align:right">Total</th><th style="text-align:right">Terbayar</th><th style="text-align:right">Sisa</th><th>Jatuh tempo</th><th></th></tr></thead><tbody>';
    list.forEach(function (e) {
      var od = overdue(e);
      h += '<tr style="border-top:1px solid rgba(255,255,255,.08)"><td style="padding:8px 6px"><b>' + esc(e.partyName) + '</b><br><span style="opacity:.6;font-size:11px">' + esc(e.desc || '') + '</span></td>' +
        '<td style="text-align:right">' + rp(e.total) + '</td><td style="text-align:right">' + rp(e.paid) + '</td><td style="text-align:right;font-weight:800">' + (e.status === 'lunas' ? '<span style="color:#4ade80">Lunas</span>' : rp(sisa(e))) + '</td>' +
        '<td style="color:' + (od ? '#fbbf24' : 'inherit') + ';font-weight:' + (od ? 800 : 500) + '">' + dmy(e.dueISO) + (od ? ' ⚠' : '') + '</td>' +
        '<td style="white-space:nowrap;text-align:right">' + (ed && e.status !== 'lunas' ? '<button data-a="pay" data-id="' + esc(e.id) + '" style="' + btn + ';padding:5px 10px' + green + '">' + (kind === 'piutang' ? 'Terima' : 'Bayar') + '</button> ' : '') +
        '<button data-a="det" data-id="' + esc(e.id) + '" style="' + btn + ';padding:5px 10px">Riwayat</button></td></tr>';
    });
    return h + '</tbody></table></div>';
  }
  function buyerStats(p) {
    var k = p.role === 'pelanggan' ? 'piutang' : 'utang';
    var invs = entries(k).filter(function (e) { return e.partyId === p.id; });
    var totalHutang = invs.reduce(function (a, e) { return a + (e.total || 0); }, 0);
    var totalBayar = invs.reduce(function (a, e) { return a + (e.paid || 0); }, 0);
    var owe = invs.reduce(function (a, e) { return a + sisa(e); }, 0);
    var blnIni = 0, thnIni = 0;
    try {
      if (p.role === 'pelanggan' && typeof txList !== 'undefined' && Array.isArray(txList)) {
        var now = new Date(), ym = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0'), y = String(now.getFullYear());
        var nmL = String(p.name || '').trim().toLowerCase();
        txList.forEach(function (t) {
          if (t && t.category === 'sales' && String(t.customerName || '').trim().toLowerCase() === nmL) {
            var amt = Number(t.amount) || 0, diso = String(t.dateISO || '');
            if (diso.slice(0, 7) === ym) blnIni += amt;
            if (diso.slice(0, 4) === y) thnIni += amt;
          }
        });
      }
    } catch (x) {}
    return { invs: invs, totalHutang: totalHutang, totalBayar: totalBayar, owe: owe, blnIni: blnIni, thnIni: thnIni };
  }
  function rekapRows() {
    return parties('pelanggan').map(function (p) {
      var st = buyerStats(p);
      return { p: p, st: st, thn: Math.max(st.thnIni, st.totalHutang), bln: st.blnIni };
    }).sort(function (a, b) { return b.thn - a.thn || b.bln - a.bln; });
  }
  function rekapHtml() {
    var list = rekapRows();
    var h = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
      '<div style="font-size:12px;opacity:.75">Ringkasan total belanja buyer bulan &amp; tahun ini (tunai + hutang) untuk acuan bonus / THR.</div>' +
      (list.length ? '<button data-a="rcopy" style="' + btn + '">Salin Ringkasan</button>' : '') + '</div>';
    if (!list.length) return h + '<p style="font-size:13px;opacity:.75;padding:18px 0;text-align:center">Belum ada buyer tersimpan di Daftar Buyer.</p>';
    h += '<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:12px;min-width:560px"><thead><tr style="text-align:left;opacity:.7"><th style="padding:7px 6px">#</th><th>Buyer</th><th style="text-align:right">Bulan Ini</th><th style="text-align:right">Tahun Ini</th><th style="text-align:right">Sisa Hutang</th><th></th></tr></thead><tbody>';
    list.forEach(function (r, idx) {
      h += '<tr style="border-top:1px solid rgba(148,163,184,.25)"><td style="padding:8px 6px;font-weight:800">#' + (idx + 1) + '</td>' +
        '<td><b>' + esc(r.p.name) + '</b><br><span style="opacity:.65;font-size:11px">' + esc(r.p.phone || '-') + '</span></td>' +
        '<td style="text-align:right;font-weight:700">' + rp(r.bln) + '</td>' +
        '<td style="text-align:right;font-weight:800;color:#2563eb">' + rp(r.thn) + '</td>' +
        '<td style="text-align:right;font-weight:700;color:' + (r.st.owe ? '#d97706' : '#16a34a') + '">' + (r.st.owe ? rp(r.st.owe) : 'Lunas') + '</td>' +
        '<td style="text-align:right"><button data-a="pdet" data-id="' + esc(r.p.id) + '" style="' + btn + ';padding:4px 9px">Kartu</button></td></tr>';
    });
    return h + '</tbody></table></div>';
  }
  function pihakHtml(ed) {
    var h = '<div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap">' + (ed ? '<button data-a="pnew" data-id="pelanggan" style="' + btn + green + '">+ Tambah Buyer</button>' + (canUtang() ? '<button data-a="pnew" data-id="pemasok" style="' + btn + '">+ Pemasok</button>' : '') : '') + '</div>';
    var list = parties('pelanggan').concat(canUtang() ? parties('pemasok') : []);
    if (!list.length) return h + '<p style="font-size:13px;opacity:.75;padding:18px 0;text-align:center">Belum ada data buyer. Klik <b>+ Tambah Buyer</b> untuk mengisi daftar buyer.</p>';
    h += '<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:12px;min-width:560px"><tbody>';
    list.forEach(function (p) {
      var st = buyerStats(p), k = p.role === 'pelanggan' ? 'piutang' : 'utang', owe = st.owe;
      h += '<tr style="border-top:1px solid rgba(148,163,184,.25)"><td style="padding:8px 6px"><b>' + esc(p.name) + '</b> <span style="opacity:.6;font-size:11px">' + (p.role === 'pelanggan' ? 'Buyer' : 'Pemasok') + '</span><br><span style="opacity:.65;font-size:11px">' + esc(p.phone || '') + (p.note ? ' · ' + esc(p.note) : '') + (st.thnIni > 0 ? ' · Belanja thn ini: ' + rp(st.thnIni) : '') + '</span></td>' +
        '<td style="text-align:right;font-weight:800;color:' + (owe ? '#d97706' : '#16a34a') + '">' + (owe ? 'Sisa ' + rp(owe) : (st.totalHutang > 0 ? 'Lunas' : '—')) + '</td><td style="text-align:right;white-space:nowrap">' +
        '<button data-a="pdet" data-id="' + esc(p.id) + '" style="' + btn + ';padding:5px 10px' + green + '">Daftar Piutang</button> ' +
        (owe && p.phone ? '<button data-a="wa" data-id="' + esc(p.id) + '" style="' + btn + ';padding:5px 10px">' + (k === 'piutang' ? 'Tagih WA' : 'Hubungi WA') + '</button> ' : '') +
        (ed ? '<button data-a="pedit" data-id="' + esc(p.id) + '" style="' + btn + ';padding:5px 10px">Ubah</button>' : '') + (canDel() && !owe ? ' <button data-a="pdel" data-id="' + esc(p.id) + '" style="' + btn + ';padding:5px 10px;color:#e11d48">Hapus</button>' : '') + '</td></tr>';
    });
    return h + '</tbody></table></div>';
  }
  function formHtml() {
    var f = form, k = f.kind, ps = parties(k === 'piutang' ? 'pelanggan' : 'pemasok'), ac = coaOf(k);
    return '<div style="margin-top:14px;font-weight:800">Catat ' + (k === 'piutang' ? 'piutang (pelanggan berutang)' : 'utang (toko berutang)') + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:10px">' +
      lab(k === 'piutang' ? 'Pelanggan' : 'Pemasok', '<input id="pu-party" list="pu-pl" autocomplete="off" placeholder="ketik nama atau pilih" style="' + inp + '"><datalist id="pu-pl">' + ps.map(function (p) { return '<option value="' + esc(p.name) + '">'; }).join('') + '</datalist>') +
      field('pu-desc', 'Keterangan', '', 'placeholder="mis. 2 bal kertas"') +
      field('pu-total', 'Total (Rp)', '', 'data-money inputmode="numeric"') + field('pu-dp', 'DP / dibayar sekarang (Rp, boleh kosong)', '', 'data-money inputmode="numeric"') +
      field('pu-due', 'Jatuh tempo', '', 'type="date"') +
      lab('Metode DP', '<select id="pu-pay" style="' + inp + '"><option value="tunai">Tunai</option><option value="qris">QRIS</option><option value="transfer">Transfer</option></select>') +
      lab('Dicatat ke akun ' + (k === 'piutang' ? 'pemasukan' : 'pengeluaran'), '<select id="pu-acc" style="' + inp + '">' + ac.map(function (a) { return '<option value="' + esc(a.code) + '">[' + esc(a.code) + '] ' + esc(a.name) + '</option>'; }).join('') + '</select>') +
      '</div><p style="font-size:11.5px;opacity:.65;margin:8px 0 0">Uang baru masuk ke Mutasi saat benar-benar ' + (k === 'piutang' ? 'diterima' : 'dibayar') + ' (DP dan tiap cicilan).</p>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button data-a="fsave" style="' + btn + green + '">Simpan</button><button data-a="cancel" style="' + btn + '">Batal</button></div>';
  }
  function payHtml() {
    var e = payF, masuk = e.kind === 'piutang';
    return '<div style="margin-top:14px;font-weight:800">' + (masuk ? 'Terima pembayaran' : 'Bayar utang') + ' · ' + esc(e.partyName) + '</div><div style="font-size:12px;opacity:.7">Sisa ' + rp(sisa(e)) + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:10px">' + field('pp-amt', 'Jumlah (Rp)', new Intl.NumberFormat('id-ID').format(sisa(e)), 'data-money inputmode="numeric"') +
      lab('Metode', '<select id="pp-pay" style="' + inp + '"><option value="tunai">Tunai</option><option value="qris">QRIS</option><option value="transfer">Transfer</option></select>') + '</div>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button data-a="psave" style="' + btn + green + '">Simpan pembayaran</button><button data-a="cancel" style="' + btn + '">Batal</button></div>';
  }
  function detailHtml() {
    var e = detail, h = '<div style="margin-top:14px;font-weight:800">' + esc(e.partyName) + ' · ' + esc(e.desc || '') + '</div><div style="font-size:12px;opacity:.7">Total ' + rp(e.total) + ' · terbayar ' + rp(e.paid) + ' · sisa ' + rp(sisa(e)) + ' · tempo ' + dmy(e.dueISO) + '</div>';
    h += (e.payments || []).length ? '<div style="margin-top:10px">' + e.payments.map(function (p) { return '<div style="display:flex;justify-content:space-between;padding:7px 0;border-top:1px solid rgba(255,255,255,.08);font-size:12.5px"><span>' + new Date(p.ms).toLocaleString('id-ID') + ' · ' + esc(p.pay) + ' · ' + esc(p.by || '') + '</span><b>' + rp(p.amount) + '</b></div>'; }).join('') + '</div>' : '<p style="opacity:.7;font-size:12.5px;margin-top:10px">Belum ada pembayaran.</p>';
    return h + '<div style="display:flex;gap:8px;margin-top:14px"><button data-a="cancel" style="' + btn + '">Kembali</button>' + (canDel() && !(e.payments || []).length ? '<button data-a="edel" data-id="' + esc(e.id) + '" style="' + btn + ';color:#fb7185">Hapus catatan</button>' : '') + '</div>';
  }
  function partyDetailHtml() {
    var p = partyDetail, st = buyerStats(p), ed = canEdit(), invs = st.invs.slice().sort(function (a, b) { return (b.createdMs || 0) - (a.createdMs || 0); });
    var pays = [];
    invs.forEach(function (e) {
      (e.payments || []).forEach(function (pm) {
        pays.push({ ms: pm.ms, amount: pm.amount, pay: pm.pay, by: pm.by, desc: e.desc || dmy(e.dateISO) });
      });
    });
    pays.sort(function (a, b) { return (b.ms || 0) - (a.ms || 0); });
    var h = '<div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<div><div style="font-weight:800;font-size:15px">Kartu Piutang · ' + esc(p.name) + '</div>' +
      '<div style="font-size:12px;opacity:.7">' + esc(p.phone || 'Tanpa No. WA') + (p.note ? ' · ' + esc(p.note) : '') + '</div></div>' +
      '<button data-a="cancel" style="' + btn + '">← Kembali ke Daftar</button></div>';
    h += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:12px 0">' +
      '<div style="padding:10px;border-radius:14px;background:#f8fafc;border:1px solid #e2e8f0"><div style="font-size:10.5px;opacity:.7">Total Beli Hutang</div><div style="font-weight:800;font-size:13.5px">' + rp(st.totalHutang) + '</div></div>' +
      '<div style="padding:10px;border-radius:14px;background:#ecfdf5;border:1px solid #a7f3d0"><div style="font-size:10.5px;color:#065f46">Total Pembayaran</div><div style="font-weight:800;font-size:13.5px;color:#047857">' + rp(st.totalBayar) + '</div></div>' +
      '<div style="padding:10px;border-radius:14px;background:#fffbeb;border:1px solid #fde68a"><div style="font-size:10.5px;color:#92400e">Sisa Hutang Buyer</div><div style="font-weight:800;font-size:13.5px;color:#b45309">' + rp(st.owe) + '</div></div>' +
      '<div style="padding:10px;border-radius:14px;background:#eef2ff;border:1px solid #c7d2fe"><div style="font-size:10.5px;color:#3730a3">Transaksi Bln / Thn Ini</div><div style="font-weight:800;font-size:12.5px;color:#312e81">' + rp(st.blnIni) + ' / ' + rp(st.thnIni) + '</div></div></div>';
    h += '<div style="font-weight:800;font-size:13px;margin:12px 0 6px">1. Transaksi Beli Secara Hutang (' + invs.length + ')</div>';
    if (!invs.length) h += '<p style="font-size:12.5px;opacity:.7;margin:6px 0 12px">Belum ada transaksi hutang.</p>';
    else {
      h += '<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:12px;min-width:560px"><thead><tr style="text-align:left;opacity:.7"><th style="padding:6px">Tanggal</th><th>Keterangan</th><th style="text-align:right">Total</th><th style="text-align:right">Terbayar</th><th style="text-align:right">Sisa</th><th>Tempo</th><th></th></tr></thead><tbody>';
      invs.forEach(function (e) {
        h += '<tr style="border-top:1px solid #e2e8f0"><td style="padding:7px 6px">' + dmy(e.dateISO) + '</td><td>' + esc(e.desc || '-') + '</td>' +
          '<td style="text-align:right">' + rp(e.total) + '</td><td style="text-align:right">' + rp(e.paid) + '</td>' +
          '<td style="text-align:right;font-weight:800">' + (e.status === 'lunas' ? '<span style="color:#16a34a">Lunas</span>' : rp(sisa(e))) + '</td>' +
          '<td>' + dmy(e.dueISO) + '</td><td style="text-align:right;white-space:nowrap">' +
          (ed && e.status !== 'lunas' ? '<button data-a="pay" data-id="' + esc(e.id) + '" style="' + btn + ';padding:4px 9px' + green + '">Terima Bayar</button> ' : '') +
          '<button data-a="det" data-id="' + esc(e.id) + '" style="' + btn + ';padding:4px 9px">Detail</button></td></tr>';
      });
      h += '</tbody></table></div>';
    }
    h += '<div style="font-weight:800;font-size:13px;margin:14px 0 6px">2. Riwayat Pembayaran Buyer (' + pays.length + ')</div>';
    if (!pays.length) h += '<p style="font-size:12.5px;opacity:.7;margin:6px 0">Belum ada pembayaran tercatat.</p>';
    else {
      h += '<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:12px;min-width:500px"><thead><tr style="text-align:left;opacity:.7"><th style="padding:6px">Waktu Bayar</th><th>Untuk Nota</th><th>Metode</th><th>Petugas</th><th style="text-align:right">Nominal</th></tr></thead><tbody>';
      pays.forEach(function (pm) {
        h += '<tr style="border-top:1px solid #e2e8f0"><td style="padding:7px 6px">' + new Date(pm.ms).toLocaleString('id-ID') + '</td><td>' + esc(pm.desc) + '</td><td>' + esc(pm.pay || '-') + '</td><td>' + esc(pm.by || '-') + '</td><td style="text-align:right;font-weight:800;color:#047857">' + rp(pm.amount) + '</td></tr>';
      });
      h += '</tbody></table></div>';
    }
    return h;
  }
  function partyFormHtml() {
    var p = pform;
    return '<div style="margin-top:14px;font-weight:800">' + (p.isNew ? 'Tambah ' : 'Ubah ') + p.role + '</div><div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:10px">' +
      field('pf-name', 'Nama', p.name) + field('pf-phone', 'No. WhatsApp (mis. 0812...)', p.phone || '', 'inputmode="tel"') + '<div style="grid-column:1/-1">' + field('pf-note', 'Catatan (opsional)', p.note || '') + '</div></div>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button data-a="pfsave" style="' + btn + green + '">Simpan</button><button data-a="cancel" style="' + btn + '">Batal</button></div>';
  }
  function g(id) { var e = document.getElementById(id); return e ? e.value : ''; }
  function ensureParty(role, name, phone) {
    var nm = name.trim(), ex = parties(role).filter(function (p) { return p.name.toLowerCase() === nm.toLowerCase(); })[0];
    if (ex) return ex;
    var p = { id: 'pp_' + Date.now() + '_' + Math.random().toString(36).substr(2, 3), t: 'p', tenantId: tid(), role: role, name: nm, phone: phone || '', note: '', createdMs: Date.now() };
    save(p); return p;
  }
  async function act(a, id) {
    var e = id ? rows.filter(function (x) { return x.id === id; })[0] : null;
    if (a === 'tab') { tab = id; partyDetail = null; render(); }
    else if (a === 'flt') { flt = id; render(); }
    else if (a === 'cancel') { form = payF = detail = pform = partyDetail = null; render(); }
    else if (a === 'new') { form = { kind: id }; render(); }
    else if (a === 'pay' && e) { payF = e; render(); }
    else if (a === 'det' && e) { detail = e; render(); }
    else if (a === 'pdet' && e) { partyDetail = e; render(); }
    else if (a === 'rcopy') {
      var lines = ['Rekap Belanja Buyer (' + new Date().getFullYear() + '):'];
      rekapRows().forEach(function (r, i) { lines.push((i + 1) + '. ' + r.p.name + ' — Bln Ini: ' + rp(r.bln) + ' | Thn Ini: ' + rp(r.thn) + ' | Sisa Hutang: ' + rp(r.st.owe)); });
      try { navigator.clipboard.writeText(lines.join('\n')); alert('Ringkasan belanja buyer disalin ke clipboard.'); } catch (x) { alert(lines.join('\n')); }
    }
    else if (a === 'pnew') { pform = { isNew: true, role: id, name: '' }; render(); }
    else if (a === 'pedit' && e) { pform = Object.assign({ isNew: false }, e); render(); }
    else if (a === 'pdel' && e) { if (await fmAsk('Hapus ' + e.name + ' dari daftar?')) del(e.id); }
    else if (a === 'edel' && e) { if (await fmAsk('Hapus catatan ini?')) { detail = null; del(e.id); } }
    else if (a === 'wa' && e) {
      var k = e.role === 'pelanggan' ? 'piutang' : 'utang', owe = entries(k).filter(function (x) { return x.partyId === e.id && sisa(x) > 0; });
      var tot = owe.reduce(function (s, x) { return s + sisa(x); }, 0), ph = String(e.phone).replace(/[^0-9]/g, ''); if (ph[0] === '0') ph = '62' + ph.slice(1);
      var tk = tn(), msg = k === 'piutang' ? 'Halo ' + e.name + ', kami dari ' + ((tk && tk.nama) || 'toko') + '. Mengingatkan sisa pembayaran ' + rp(tot) + '. Terima kasih.' : 'Halo ' + e.name + ', dari ' + ((tk && tk.nama) || 'toko') + '. Terkait tagihan kami sebesar ' + rp(tot) + '.';
      window.open('https://wa.me/' + ph + '?text=' + encodeURIComponent(msg), '_blank');
    }
    else if (a === 'pfsave') {
      var nm = g('pf-name').trim(); if (!nm) return alert('Nama wajib diisi.');
      var rec = Object.assign({}, pform); delete rec.isNew;
      if (pform.isNew) rec = { id: 'pp_' + Date.now(), t: 'p', tenantId: tid(), role: pform.role, createdMs: Date.now() };
      rec.name = nm; rec.phone = g('pf-phone').trim(); rec.note = g('pf-note').trim();
      pform = null; await save(rec); render();
    }
    else if (a === 'fsave') {
      var k2 = form.kind, party = g('pu-party').trim(), total = num(g('pu-total')), dp = num(g('pu-dp'));
      if (!party) return alert('Nama wajib diisi.'); if (total < 1) return alert('Total harus lebih dari 0.');
      if (dp > total) return alert('DP tidak boleh lebih besar dari total.');
      var pt = ensureParty(k2 === 'piutang' ? 'pelanggan' : 'pemasok', party);
      var ent = { id: 'pe_' + Date.now(), t: 'e', tenantId: tid(), kind: k2, partyId: pt.id, partyName: pt.name, desc: g('pu-desc').trim(), total: total, paid: 0, dueISO: g('pu-due') || '', dateISO: iso(), status: 'berjalan', accCode: g('pu-acc'), payments: [], createdMs: Date.now(), by: who() };
      form = null;
      if (dp > 0) { if (!addPayment(ent, dp, g('pu-pay'))) { form = { kind: k2 }; return; } } else await save(ent);
      render();
    }
    else if (a === 'psave') {
      var amt = num(g('pp-amt')); if (amt < 1) return alert('Jumlah tidak valid.'); if (amt > sisa(payF)) return alert('Melebihi sisa ' + rp(sisa(payF)) + '.');
      var ee = payF; if (addPayment(ee, amt, g('pp-pay'))) { payF = null; render(); }
    }
  }
  function open() { ensure(); start(); form = payF = detail = pform = partyDetail = null; if (tab === 'utang' && !canUtang()) tab = 'piutang'; ov.style.display = 'flex'; render(); }
  function renderBuyerPicker() {
    if (!bpOv) return;
    var list = parties('pelanggan'), q = String(bpQ || '').trim().toLowerCase();
    var filtered = list.filter(function (p) { return !q || String(p.name || '').toLowerCase().indexOf(q) >= 0 || String(p.phone || '').toLowerCase().indexOf(q) >= 0; });
    var h = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">' +
      '<div><div style="font-weight:800;font-size:16px">Pilih Buyer / Pelanggan</div><div style="font-size:11.5px;opacity:.65">Pilih dari daftar buyer tersimpan atau tambah baru</div></div>' +
      '<div style="display:flex;gap:6px"><button type="button" data-bp="toggleAdd" style="' + btn + green + '">' + (bpAdd ? 'Kembali' : '+ Tambah Buyer') + '</button><button type="button" data-bp="close" style="' + btn + '">Tutup</button></div></div>';
    if (bpAdd) {
      h += '<div style="margin-top:12px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">' +
        field('bp-name', 'Nama Buyer *', '', 'placeholder="mis. Toko Berkah"') +
        field('bp-phone', 'No. WhatsApp (opsional)', '', 'inputmode="tel" placeholder="0812..."') +
        '<div style="grid-column:1/-1">' + field('bp-note', 'Catatan (opsional)', '', 'placeholder="mis. Alamat / langganan"') + '</div></div>' +
        '<div style="display:flex;gap:8px;margin-top:12px"><button type="button" data-bp="saveNew" style="' + btn + green + '">Simpan &amp; Pilih Buyer</button><button type="button" data-bp="toggleAdd" style="' + btn + '">Batal</button></div>';
    } else {
      h += '<div style="margin-top:10px"><input id="bp-search" value="' + esc(bpQ) + '" placeholder="Cari nama buyer atau no. WA..." style="' + inp + '"></div>';
      h += '<div style="margin-top:10px;max-height:52vh;overflow:auto;display:flex;flex-direction:column;gap:6px">';
      h += '<button type="button" data-bp="pick" data-id="" style="text-align:left;padding:10px 12px;border-radius:12px;border:1px dashed #94a3b8;background:#f8fafc;cursor:pointer;display:flex;justify-content:space-between;align-items:center"><span><b>Pelanggan Umum</b> <span style="font-size:11px;opacity:.7">(pembeli sekali datang, tidak disimpan ke daftar)</span></span><span style="font-size:11px;font-weight:700;color:#475569">Pilih</span></button>';
      if (!filtered.length) h += '<p style="text-align:center;font-size:12.5px;opacity:.7;padding:14px 0">Belum ada buyer cocok. Klik <b>+ Tambah Buyer</b> di kanan atas.</p>';
      filtered.forEach(function (p) {
        var st = buyerStats(p);
        h += '<button type="button" data-bp="pick" data-id="' + esc(p.id) + '" style="text-align:left;padding:10px 12px;border-radius:12px;border:1px solid #e2e8f0;background:#ffffff;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:10px">' +
          '<div style="min-width:0"><div style="font-weight:800;font-size:13px;color:#0f172a">' + esc(p.name) + '</div><div style="font-size:11px;color:#64748b">' + esc(p.phone || 'Tanpa WA') + (p.note ? ' · ' + esc(p.note) : '') + (st.thnIni > 0 ? ' · Belanja thn ini ' + rp(st.thnIni) : '') + '</div></div>' +
          '<div style="text-align:right;white-space:nowrap">' + (st.owe > 0 ? '<span style="font-size:11px;font-weight:800;color:#b45309;background:#fef3c7;padding:3px 8px;border-radius:999px">Sisa ' + rp(st.owe) + '</span>' : '<span style="font-size:11px;font-weight:700;color:#2563eb">Pilih →</span>') + '</div></button>';
      });
      h += '</div>';
    }
    var useDarkBase = document.documentElement.getAttribute('data-fm-native') === 'dark';
    var inv = useDarkBase ? 'filter:invert(1) hue-rotate(180deg);' : '';
    bpOv.innerHTML = '<div style="width:100%;max-width:560px;max-height:88vh;overflow:auto;background:#ffffff;color:#0f172a;border:1px solid #e2e8f0;border-radius:20px;box-shadow:0 24px 60px rgba(15,23,42,.35);padding:18px;' + inv + '">' + h + '</div>';
    var sEl = document.getElementById('bp-search');
    if (sEl) { sEl.oninput = function () { bpQ = sEl.value; renderBuyerPicker(); var s2 = document.getElementById('bp-search'); if (s2) { s2.focus(); s2.setSelectionRange(bpQ.length, bpQ.length); } }; }
  }
  function openBuyerPicker(onPick) {
    start(); bpCb = typeof onPick === 'function' ? onPick : null; bpAdd = false; bpQ = '';
    if (!bpOv) {
      bpOv = document.createElement('div'); bpOv.id = 'fm-buyer-picker';
      bpOv.style.cssText = 'display:none;position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.5);align-items:center;justify-content:center;padding:14px;' + S;
      bpOv.addEventListener('click', function (e) {
        if (e.target === bpOv) { bpOv.style.display = 'none'; return; }
        var b = e.target.closest('[data-bp]'); if (!b) return;
        var actBp = b.getAttribute('data-bp');
        if (actBp === 'close') { bpOv.style.display = 'none'; }
        else if (actBp === 'toggleAdd') { bpAdd = !bpAdd; renderBuyerPicker(); }
        else if (actBp === 'pick') {
          var bid = b.getAttribute('data-id');
          var pt = bid ? parties('pelanggan').filter(function (x) { return x.id === bid; })[0] : null;
          bpOv.style.display = 'none';
          if (bpCb) bpCb(pt ? pt.name : '', pt || null);
        } else if (actBp === 'saveNew') {
          var nm = g('bp-name').trim(); if (!nm) return alert('Nama buyer wajib diisi.');
          var ptNew = ensureParty('pelanggan', nm, g('bp-phone').trim());
          var nt = g('bp-note').trim();
          if (nt) { ptNew.note = nt; save(ptNew); }
          bpOv.style.display = 'none';
          if (bpCb) bpCb(ptNew.name, ptNew);
        }
      });
      document.body.appendChild(bpOv);
    }
    bpOv.style.display = 'flex';
    renderBuyerPicker();
  }
  function createFromSale(o) {
    start();
    var pt = ensureParty('pelanggan', o.customer);
    var ent = { id: 'pe_' + Date.now(), t: 'e', tenantId: tid(), kind: 'piutang', partyId: pt.id, partyName: pt.name, desc: 'Penjualan hutang Kasir · TOP ' + o.top + ' hari', total: o.total, paid: 0, dueISO: o.dueISO, dateISO: iso(), status: 'berjalan', accCode: '', payments: [], createdMs: Date.now(), by: who(), fromKasir: true, saleTxIds: o.saleTxIds || [], top: o.top };
    return save(ent);
  }
  window.FM_PIU = { createFromSale: createFromSale, open: open, openBuyerPicker: openBuyerPicker, buyers: function () { start(); return parties('pelanggan'); }, mount: function () {}, start: start, all: function () { start(); return rows.slice(); },
    totals: function (biz) { start(); var a = 0, b = 0, ok = function (e) { if (!biz) return true; try { return FM_BIZ.canon(e.biz) === biz; } catch (x) { return true; } }; entries('piutang').filter(ok).forEach(function (e) { a += sisa(e); }); entries('utang').filter(ok).forEach(function (e) { b += sisa(e); }); return { piutang: a, utang: b, ready: rows.length > 0 || started }; } };
  function floatBtn() {
    start();
    /* Paket Basic: tombol Piutang tetap muncul bila ada penjualan hutang dari Kasir, supaya tagihannya bisa dipantau dan dilunasi */
    try { if (!(window.FM_PLANS && FM_PLANS.has('piutang')) && !rows.some(function (x) { return x.t === 'e' && x.fromKasir; })) return; } catch (e) { return; }
    if (document.querySelector('[onclick*="FM_PIU"]')) return;
    var b = document.createElement('button'); b.type = 'button'; b.className = 'fm-fab'; b.setAttribute('data-fc', 'piu'); b.setAttribute('onclick', 'FM_PIU.open()');
    b.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147482000;padding:11px 16px;border-radius:999px;background:#2f55d4;color:#fff;font:800 12.5px -apple-system,sans-serif;border:0;box-shadow:0 8px 24px rgba(0,0,0,.35)';
    b.innerHTML = 'Piutang<span data-piu-badge></span>'; document.body.appendChild(b); badge();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(floatBtn, 600); }); else setTimeout(floatBtn, 600);
})();
