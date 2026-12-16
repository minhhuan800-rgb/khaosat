/* app.js - Khảo sát địa hình
 * Phụ thuộc (nạp trong index.html): Leaflet (L), proj4, JSZip
 * Tùy chọn: window.CadGis.importFile(file, kind, {lon0}) -> [{name, lat, lon, Z?}] (cad-gis.js)
 */
(() => {
  'use strict';

  /* ---------- Hằng số, trạng thái, tiện ích ---------- */
  const KEY_POINTS = 'survey.points.v1';
  const KEY_PREFS = 'survey.prefs.v1';
  // Tham số Bursa-Wolf WGS84 -> VN-2000 (kiểm tra lại với điểm khống chế của dự án)
  const VN_TOWGS84 = '-191.90441429,-39.30318279,-111.45032835,-0.00928836,0.01975479,-0.00427372,0.252906278';
  const BTN_SM = 'min-height:44px;min-width:0;padding:0 10px;font-size:14px;';

  const $ = (id) => document.getElementById(id);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (v, d = 3) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(d));
  const loadJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };

  const prefs = loadJSON(KEY_PREFS, { datum: 'WGS84', lon0: 105 });
  const state = {
    points: loadJSON(KEY_POINTS, []),
    selectedId: null,
    lastAddedId: null,
    fix: null,            // {lat, lon, alt, acc, t}
    centered: false,
    tool: 'pan',
    vertices: [],         // đỉnh đang đo [[lat, lon], ...]
  };
  let toastOn = false, toastTimer = null;

  const selected = () => state.points.find((p) => p.id === state.selectedId) || null;
  const savePrefs = () => localStorage.setItem(KEY_PREFS, JSON.stringify(prefs));

  function persist() {
    try { localStorage.setItem(KEY_POINTS, JSON.stringify(state.points)); }
    catch { toast('Bộ nhớ đầy, chưa lưu được điểm'); }
    renderAll();
  }

  function toast(msg, ms = 2600) {
    const r = $('measureReadout');
    r.textContent = msg; r.hidden = false;
    toastOn = true;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastOn = false; updateMeasureReadout(); }, ms);
  }

  /* ---------- Chuyển hệ tọa độ WGS84 -> VN-2000 ---------- */
  let conv = null, convLon0 = null;
  function vnConverter() {
    if (conv && convLon0 === prefs.lon0) return conv;
    const def = `+proj=tmerc +lat_0=0 +lon_0=${prefs.lon0} +k=0.9999 +x_0=500000 +y_0=0 +ellps=GRS80 +towgs84=${VN_TOWGS84} +units=m +no_defs`;
    conv = proj4('EPSG:4326', def);
    convLon0 = prefs.lon0;
    return conv;
  }
  /** VN-2000 theo quy ước: X = Bắc (m), Y = Đông (m) */
  function toVN(lat, lon) {
    const [E, N] = vnConverter().forward([lon, lat]);
    return { X: N, Y: E };
  }
  const coords = (p, vn) => {
    if (!vn) return [fmt(p.lat, 7), fmt(p.lon, 7)];
    const v = toVN(p.lat, p.lon);
    return [fmt(v.X), fmt(v.Y)];
  };

  /* ---------- Bản đồ ---------- */
  const map = L.map('map', { zoomControl: true }).setView([21.028, 105.854], 16);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© OpenStreetMap',
  }).addTo(map);
  const pointLayer = L.layerGroup().addTo(map);
  const measureLayer = L.layerGroup().addTo(map);
  let gpsRing = null, gpsDot = null;

  /* ---------- GPS (Geolocation API) ---------- */
  function setGpsChip(on, text) {
    const c = $('gpsState');
    c.className = 'chip ' + (on ? 'chip-on' : 'chip-off');
    c.textContent = text;
  }

  function startGps() {
    if (!navigator.geolocation) return setGpsChip(false, 'Không có GPS');
    navigator.geolocation.watchPosition(onFix, onGpsError, {
      enableHighAccuracy: true, maximumAge: 0, timeout: 20000,
    });
  }

  function onFix({ coords: c, timestamp }) {
    state.fix = { lat: c.latitude, lon: c.longitude, alt: c.altitude, acc: c.accuracy, t: timestamp };
    setGpsChip(true, 'GPS bật');
    $('gpsAcc').textContent = `± ${c.accuracy.toFixed(1)} m`;
    const ll = [c.latitude, c.longitude];
    if (!gpsDot) {
      gpsRing = L.circle(ll, { radius: c.accuracy, color: '#3ddc84', weight: 1, fillOpacity: 0.08 }).addTo(map);
      gpsDot = L.circleMarker(ll, { radius: 8, color: '#000', weight: 3, fillColor: '#3ddc84', fillOpacity: 1 }).addTo(map);
    } else {
      gpsRing.setLatLng(ll).setRadius(c.accuracy);
      gpsDot.setLatLng(ll);
    }
    if (!state.centered) { map.setView(ll, 18); state.centered = true; }
  }

  function onGpsError(err) {
    setGpsChip(false, err.code === 1 ? 'Chưa cấp quyền vị trí'
      : err.code === 2 ? 'Không xác định được vị trí' : 'GPS hết thời gian chờ');
  }

  $('btnLocate').addEventListener('click', () => {
    if (!state.fix) return toast('Đang chờ tín hiệu GPS…');
    map.setView([state.fix.lat, state.fix.lon], Math.max(map.getZoom(), 18));
  });

  /* ---------- Điểm đo ---------- */
  function nextName() {
    const used = new Set(state.points.map((p) => p.name));
    let n = state.points.length + 1;
    while (used.has(`D${n}`)) n++;
    return `D${n}`;
  }

  /** Chỉ tạo đối tượng điểm; người gọi chịu trách nhiệm gọi persist() */
  function addPoint({ lat, lon, Z = null, name = null }) {
    const p = { id: uid(), name: name || nextName(), lat, lon, Z, t: Date.now(), photos: [] };
    state.points.push(p);
    state.selectedId = p.id;
    return p;
  }

  async function deletePoint(p, silent = false) {
    if (!silent && !confirm(`Xóa điểm ${p.name} và các ảnh của điểm này?`)) return;
    for (const id of p.photos || []) await DB.del(id).catch(() => {});
    state.points = state.points.filter((x) => x.id !== p.id);
    if (state.selectedId === p.id) state.selectedId = null;
    persist();
  }

  function editPoint(p) {
    const name = prompt('Tên điểm:', p.name);
    if (name === null) return;
    if (name.trim()) p.name = name.trim();
    const z = prompt('Cao độ Z (m), để trống nếu không có:', p.Z ?? '');
    if (z !== null) {
      const v = z.trim() === '' ? null : Number(z.replace(',', '.'));
      if (v === null || Number.isFinite(v)) p.Z = v;
    }
    persist();
  }

  function renderTable() {
    const vn = prefs.datum === 'VN2000';
    $('colX').textContent = vn ? 'X Bắc (m)' : 'Vĩ độ';
    $('colY').textContent = vn ? 'Y Đông (m)' : 'Kinh độ';
    const headRow = $('colY').closest('tr');
    if (!headRow.querySelector('.th-act')) {
      const th = document.createElement('th');
      th.className = 'th-act'; th.scope = 'col'; th.textContent = 'Thao tác';
      headRow.appendChild(th);
    }
    const body = $('coordBody');
    if (!state.points.length) {
      body.innerHTML = '<tr><td colspan="5">Chưa có điểm nào được lưu.</td></tr>';
      return;
    }
    body.innerHTML = state.points.map((p) => {
      const [a, b] = coords(p, vn);
      const sel = p.id === state.selectedId ? 'background:#3a3a1f;' : '';
      return `<tr data-id="${p.id}" style="${sel}">
        <td>${esc(p.name)}</td><td>${a}</td><td>${b}</td><td>${fmt(p.Z)}</td>
        <td><button class="btn" style="${BTN_SM}" data-act="edit">Sửa</button>
            <button class="btn btn-danger" style="${BTN_SM}" data-act="del">Xóa</button></td>
      </tr>`;
    }).join('');
  }

  function renderMarkers() {
    pointLayer.clearLayers();
    for (const p of state.points) {
      const sel = p.id === state.selectedId;
      L.circleMarker([p.lat, p.lon], {
        radius: sel ? 10 : 7, color: '#000', weight: 2,
        fillColor: sel ? '#ffffff' : '#f2c400', fillOpacity: 1,
      })
        .bindTooltip(esc(p.name), { permanent: true, direction: 'top', offset: [0, -10] })
        .on('click', () => { state.selectedId = p.id; renderAll(); })
        .addTo(pointLayer);
    }
  }

  $('coordBody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const p = state.points.find((x) => x.id === tr.dataset.id);
    if (!p) return;
    const act = e.target.closest('button[data-act]')?.dataset.act;
    if (act === 'edit') return editPoint(p);
    if (act === 'del') return deletePoint(p);
    state.selectedId = p.id;
    map.setView([p.lat, p.lon], Math.max(map.getZoom(), 17));
    renderAll();
  });

  $('btnSavePoint').addEventListener('click', () => {
    const f = state.fix;
    if (!f) return toast('Chưa có tín hiệu GPS');
    if (f.acc > 10 && !confirm(`Độ chính xác hiện tại ±${f.acc.toFixed(1)} m. Vẫn lưu điểm?`)) return;
    const p = addPoint({ lat: f.lat, lon: f.lon, Z: f.alt ?? null });
    persist();
    toast(`Đã lưu ${p.name}`);
  });

  $('btnClearPoints').addEventListener('click', async () => {
    if (!state.points.length || !confirm('Xóa toàn bộ điểm và ảnh đã lưu?')) return;
    await DB.clear().catch(() => {});
    state.points = [];
    state.selectedId = null;
    state.lastAddedId = null;
    persist();
    toast('Đã xóa toàn bộ điểm');
  });

  $('btnExportCsv').addEventListener('click', () => {
    if (!state.points.length) return toast('Chưa có điểm để xuất');
    const head = ['Tên điểm', 'X Bắc VN2000 (m)', 'Y Đông VN2000 (m)', 'Z (m)',
      'Vĩ độ WGS84', 'Kinh độ WGS84', 'KTT (độ)', 'Thời gian', 'Số ảnh'];
    const rows = state.points.map((p) => {
      const v = toVN(p.lat, p.lon);
      return [p.name, v.X.toFixed(3), v.Y.toFixed(3), p.Z ?? '', p.lat.toFixed(8), p.lon.toFixed(8),
        prefs.lon0, new Date(p.t).toLocaleString('vi-VN'), (p.photos || []).length];
    });
    const csv = '\uFEFF' + [head, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), {
      href: url, download: `diem-do_${new Date().toISOString().slice(0, 10)}.csv`,
    });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $('btnSheet').addEventListener('click', () => {
    const open = $('coordSheet').classList.toggle('is-open');
    $('btnSheet').setAttribute('aria-expanded', String(open));
  });

  /* ---------- IndexedDB: lưu ảnh (blob lớn, không đặt trong localStorage) ---------- */
  const DB = (() => {
    let dbp = null;
    const open = () => (dbp ||= new Promise((res, rej) => {
      const r = indexedDB.open('survey-photos', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('photos');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction('photos', mode);
        const req = fn(t.objectStore('photos'));
        t.oncomplete = () => res(req ? req.result : undefined);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      });
    };
    return {
      put: (k, v) => run('readwrite', (s) => s.put(v, k)),
      get: (k) => run('readonly', (s) => s.get(k)),
      del: (k) => run('readwrite', (s) => s.delete(k)),
      clear: () => run('readwrite', (s) => s.clear()),
    };
  })();

  /* ---------- Chụp ảnh gắn tọa độ ---------- */
  function stampLines(p, fix) {
    const v = toVN(p.lat, p.lon);
    const lines = [
      `Điểm: ${p.name}`,
      `X (Bắc): ${v.X.toFixed(3)} m    Y (Đông): ${v.Y.toFixed(3)} m`,
      `Z: ${p.Z == null ? 'chưa có' : p.Z.toFixed(3) + ' m'}`,
    ];
    if (fix) {
      const f = toVN(fix.lat, fix.lon);
      lines.push(`Lệch GPS: ${Math.hypot(f.X - v.X, f.Y - v.Y).toFixed(2)} m · độ chính xác ±${fix.acc.toFixed(1)} m`);
    }
    lines.push(`VN-2000, KTT ${prefs.lon0}° · ${new Date().toLocaleString('vi-VN')}`);
    return lines;
  }

  function drawStamp(ctx, w, h, lines) {
    const fs = Math.max(16, Math.round(w / 36));
    const pad = Math.round(fs * 0.7), lh = Math.round(fs * 1.4), margin = Math.round(w * 0.02);
    ctx.font = `700 ${fs}px system-ui, -apple-system, Roboto, sans-serif`;
    ctx.textBaseline = 'top';
    const tw = Math.max(...lines.map((t) => ctx.measureText(t).width));
    const bw = tw + pad * 2, bh = lines.length * lh + pad * 2;
    const x = margin, y = h - bh - margin;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.fillRect(x, y, bw, bh);
    lines.forEach((t, i) => {
      ctx.fillStyle = i === 0 ? '#f2c400' : '#ffffff';
      ctx.fillText(t, x + pad, y + pad + i * lh);
    });
  }

  async function capturePhoto(file) {
    const fix = state.fix;
    let p = selected();
    if (!p) {
      if (!fix) { toast('Chọn một điểm hoặc đợi GPS trước khi chụp'); return false; }
      p = addPoint({ lat: fix.lat, lon: fix.lon, Z: fix.alt ?? null });
    }
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    drawStamp(ctx, w, h, stampLines(p, fix));
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
    if (!blob) throw new Error('toBlob failed');
    const id = 'ph_' + uid();
    await DB.put(id, blob);
    p.photos = [...(p.photos || []), id];
    persist();
    return true;
  }

  let photoUrls = [], photoToken = 0;
  async function renderPhotos() {
    const token = ++photoToken;
    photoUrls.forEach((u) => URL.revokeObjectURL(u));
    photoUrls = [];
    const box = $('photoList');
    box.innerHTML = '';
    const p = selected();
    if (!p) return;
    for (const id of p.photos || []) {
      const blob = await DB.get(id).catch(() => null);
      if (token !== photoToken || !blob) continue;
      const url = URL.createObjectURL(blob);
      photoUrls.push(url);
      const a = Object.assign(document.createElement('a'), { href: url, download: `${p.name}_${id}.jpg` });
      const img = new Image();
      img.src = url;
      img.alt = `Ảnh điểm ${p.name} (chạm để tải về)`;
      a.appendChild(img);
      box.appendChild(a);
    }
  }

  $('btnPhoto').addEventListener('click', () => {
    $('filePhoto').value = '';
    $('filePhoto').click();
  });

  $('filePhoto').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      toast('Đang đóng dấu ảnh…');
      if (await capturePhoto(file)) toast(`Đã lưu ảnh vào điểm ${selected().name}`);
    } catch (err) {
      console.error(err);
      toast('Lỗi xử lý ảnh, thử lại');
    }
  });

  /* ---------- Đo đạc trên mặt phẳng VN-2000 ---------- */
  const dist = (a, b) => Math.hypot(a.X - b.X, a.Y - b.Y);

  function angleAt(a, b, c) {
    let d = Math.abs(Math.atan2(c.Y - b.Y, c.X - b.X) - Math.atan2(a.Y - b.Y, a.X - b.X));
    if (d > Math.PI) d = 2 * Math.PI - d;
    return d * 180 / Math.PI;
  }

  function updateMeasureReadout() {
    if (toastOn) return;
    const r = $('measureReadout');
    const p = state.vertices.map(([la, lo]) => toVN(la, lo));
    let text = '';
    switch (state.tool) {
      case 'distance': {
        if (p.length < 2) { text = 'Chạm để chọn các điểm'; break; }
        let len = 0;
        for (let i = 1; i < p.length; i++) len += dist(p[i - 1], p[i]);
        text = `Dài ${len.toFixed(3)} m`;
        break;
      }
      case 'area': {
        if (p.length < 3) { text = 'Chọn tối thiểu 3 đỉnh'; break; }
        let s = 0, per = 0;
        p.forEach((a, i) => {
          const b = p[(i + 1) % p.length];
          s += a.Y * b.X - b.Y * a.X;
          per += dist(a, b);
        });
        text = `Diện tích ${(Math.abs(s) / 2).toFixed(2)} m² · Chu vi ${per.toFixed(2)} m`;
        break;
      }
      case 'angle': {
        if (p.length < 3) { text = `Chọn điểm ${p.length + 1}/3: ${['đầu', 'đỉnh góc', 'cuối'][p.length]}`; break; }
        text = `Góc ${angleAt(p[0], p[1], p[2]).toFixed(4)}°`;
        break;
      }
    }
    r.hidden = !text;
    r.textContent = text;
  }

  function redrawMeasure() {
    measureLayer.clearLayers();
    const v = state.vertices;
    if (state.tool === 'area' && v.length > 2) {
      L.polygon(v, { color: '#f2c400', weight: 3, fillOpacity: 0.2 }).addTo(measureLayer);
    } else if (v.length > 1) {
      L.polyline(v, { color: '#f2c400', weight: 4 }).addTo(measureLayer);
    }
    v.forEach((ll) => L.circleMarker(ll, {
      radius: 6, color: '#000', weight: 2, fillColor: '#f2c400', fillOpacity: 1,
    }).addTo(measureLayer));
    updateMeasureReadout();
  }

  function setTool(t) {
    state.tool = t;
    state.vertices = [];
    document.querySelectorAll('.tool[data-tool]').forEach((b) => {
      const on = b.dataset.tool === t;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    map.getContainer().style.cursor = t === 'pan' ? '' : 'crosshair';
    redrawMeasure();
  }

  document.querySelectorAll('.tool[data-tool]').forEach((b) =>
    b.addEventListener('click', () => setTool(b.dataset.tool)));

  $('btnClearMeasure').addEventListener('click', () => { state.vertices = []; redrawMeasure(); });

  $('btnUndo').addEventListener('click', () => {
    if (state.vertices.length) { state.vertices.pop(); return redrawMeasure(); }
    const p = state.points.find((x) => x.id === state.lastAddedId);
    state.lastAddedId = null;
    if (p) { deletePoint(p, true); toast(`Đã hoàn tác ${p.name}`); }
  });

  map.on('click', (e) => {
    const { lat, lng } = e.latlng;
    if (state.tool === 'point') {
      const p = addPoint({ lat, lon: lng, Z: null });
      state.lastAddedId = p.id;
      persist();
      toast(`Đã thêm ${p.name}`);
    } else if (state.tool !== 'pan') {
      if (state.tool === 'angle' && state.vertices.length === 3) state.vertices = [];
      state.vertices.push([lat, lng]);
      redrawMeasure();
    }
  });

  /* ---------- Nhập tệp CAD / KML (cad-gis.js) ---------- */
  function bindImport(btn, input, kind) {
    btn.addEventListener('click', () => { input.value = ''; input.click(); });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      if (!window.CadGis?.importFile) return toast('Chưa nạp cad-gis.js');
      try {
        const list = await window.CadGis.importFile(f, kind, { lon0: prefs.lon0 });
        list.forEach((it) => addPoint({ lat: it.lat, lon: it.lon, Z: it.Z ?? null, name: it.name || null }));
        persist();
        toast(`Đã nhập ${list.length} điểm từ ${f.name}`);
      } catch (err) {
        console.error(err);
        toast('Không đọc được tệp');
      }
    });
  }
  bindImport($('btnImportCad'), $('fileCad'), 'cad');
  bindImport($('btnImportKml'), $('fileKml'), 'kml');

  /* ---------- Khối lượng đào đắp ---------- */
  const num = (id) => { const v = parseFloat($(id).value); return Number.isFinite(v) && v > 0 ? v : 0; };

  function calcVolume() {
    const Vc = num('volCutArea') * num('volCutDepth');     // đào, nguyên thổ
    const Vf = num('volFillArea') * num('volFillDepth');   // đắp, sau đầm
    const Kt = num('volSwell') || 1;                        // tơi xốp
    const Kdn = num('volCompact') || 1;                     // sau đầm / nguyên thổ
    const VfNat = Vf / Kdn;                                 // đất nguyên thổ cần để đắp
    const diff = Vc - VfNat;
    const note = Math.abs(diff) < 0.005 ? 'Cân bằng đất.'
      : diff > 0 ? `Thừa ${diff.toFixed(2)} m³ nguyên thổ, cần vận chuyển đi khoảng ${(diff * Kt).toFixed(2)} m³ đất rời.`
      : `Thiếu ${(-diff).toFixed(2)} m³ nguyên thổ, cần lấy thêm đất từ mỏ vay.`;
    const rows = [
      ['Đào (nguyên thổ)', Vc],
      ['Đào sau tơi xốp (rời)', Vc * Kt],
      ['Đắp cần (nguyên thổ)', VfNat],
      ['Chênh lệch (+ thừa, − thiếu)', diff],
    ];
    $('volResult').innerHTML = rows.map(([k, v]) => `<div>${k}: <b>${v.toFixed(2)}</b> m<sup>3</sup></div>`).join('')
      + `<div>${note}</div>`;
  }

  $('btnVolume').addEventListener('click', () => { $('volModal').hidden = false; });
  $('btnVolClose').addEventListener('click', () => { $('volModal').hidden = true; });
  $('volModal').addEventListener('click', (e) => { if (e.target === $('volModal')) $('volModal').hidden = true; });
  $('btnVolCalc').addEventListener('click', calcVolume);
  $('btnVolReset').addEventListener('click', () => {
    ['volCutArea', 'volCutDepth', 'volFillArea', 'volFillDepth'].forEach((id) => { $(id).value = ''; });
    $('volResult').innerHTML = '';
  });

  /* ---------- Thiết lập hệ tọa độ và múi chiếu ---------- */
  function applySeg() {
    document.querySelectorAll('.seg-btn').forEach((b) => {
      const on = b.dataset.datum === prefs.datum;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function initPrefsUI() {
    document.querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => {
      prefs.datum = b.dataset.datum;
      savePrefs();
      applySeg();
      renderTable();
    }));
    applySeg();

    const ktt = $('vnCentral');
    ktt.value = prefs.lon0;
    const label = ktt.closest('label');
    const wrap = document.createElement('label');
    wrap.className = 'field';
    wrap.append('Múi chiếu VN-2000');
    const sel = document.createElement('select');
    sel.id = 'vnPreset';
    sel.setAttribute('aria-label', 'Múi chiếu VN-2000');
    [['Tùy chỉnh (nhập bên dưới)', ''], ['Múi 3°, kinh tuyến trục 105°', '105'],
      ['Múi 3°, kinh tuyến trục 108°', '108'], ['Múi 3°, kinh tuyến trục 111°', '111']]
      .forEach(([t, v]) => sel.add(new Option(t, v)));
    sel.value = ['105', '108', '111'].includes(String(prefs.lon0)) ? String(prefs.lon0) : '';
    wrap.appendChild(sel);
    label.before(wrap);

    const applyLon0 = () => {
      const v = parseFloat(ktt.value);
      if (!Number.isFinite(v) || v < 100 || v > 112) {
        ktt.value = prefs.lon0;
        return toast('Kinh tuyến trục phải từ 100° đến 112°');
      }
      prefs.lon0 = v;
      savePrefs();
      sel.value = ['105', '108', '111'].includes(String(v)) ? String(v) : '';
      renderAll();
      redrawMeasure();
    };
    sel.addEventListener('change', () => { if (sel.value) { ktt.value = sel.value; applyLon0(); } });
    ktt.addEventListener('change', applyLon0);
  }

  /* ---------- Hiển thị tổng hợp ---------- */
  function renderAll() {
    renderTable();
    renderMarkers();
    renderPhotos();
  }

  /* ---------- Khởi tạo ---------- */
  function init() {
    initPrefsUI();
    if (state.points.length) {
      state.centered = true;
      map.fitBounds(L.latLngBounds(state.points.map((p) => [p.lat, p.lon])).pad(0.2), { maxZoom: 17 });
    }
    setTool('pan');
    renderAll();
    startGps();
  }

  init();
})();

/* Đăng ký service worker để chạy ngoại tuyến */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(console.warn));
}
