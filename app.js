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
    points: [],
    lines: {},          // {id: {id, code, type}} đường/vùng của công trình
    activeLine: null,   // {id, code} đường/vùng đang nối điểm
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
    try { syncJob(); saveJobs(); }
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
  const pointLayer = L.layerGroup().addTo(map);
  const measureLayer = L.layerGroup().addTo(map);
  const lineLayer = L.layerGroup().addTo(map);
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
    updateStakeout();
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
  function addPoint({ lat, lon, Z = null, name = null, code = undefined }) {
    const c = code === undefined ? (prefs.activeCode || '') : code;
    const p = { id: uid(), name: name || nextName(), lat, lon, Z, t: Date.now(), photos: [], code: c, line: null };
    attachLine(p);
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
    if (!headRow.querySelector('.th-code')) {
      const tc = document.createElement('th');
      tc.className = 'th-code'; tc.scope = 'col'; tc.textContent = 'Mã';
      headRow.appendChild(tc);
    }
    if (!headRow.querySelector('.th-act')) {
      const th = document.createElement('th');
      th.className = 'th-act'; th.scope = 'col'; th.textContent = 'Thao tác';
      headRow.appendChild(th);
    }
    const body = $('coordBody');
    if (!state.points.length) {
      body.innerHTML = '<tr><td colspan="6">Chưa có điểm nào được lưu.</td></tr>';
      return;
    }
    body.innerHTML = state.points.map((p) => {
      const [a, b] = coords(p, vn);
      const sel = p.id === state.selectedId ? 'background:#3a3a1f;' : '';
      return `<tr data-id="${p.id}" style="${sel}">
        <td>${esc(p.name)}</td><td>${a}</td><td>${b}</td><td>${fmt(p.Z)}</td><td>${esc(p.code || '')}</td>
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
        .on('click', (ev) => {
          L.DomEvent.stop(ev);
          state.selectedId = p.id;
          renderAll();
          openInfoPopup(p.lat, p.lon, p.name, `<br>Z đã lưu: ${fmt(p.Z)} m`);
        })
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
      'Vĩ độ WGS84', 'Kinh độ WGS84', 'KTT (độ)', 'Thời gian', 'Số ảnh', 'Mã đối tượng'];
    const rows = state.points.map((p) => {
      const v = toVN(p.lat, p.lon);
      return [p.name, v.X.toFixed(3), v.Y.toFixed(3), p.Z ?? '', p.lat.toFixed(8), p.lon.toFixed(8),
        prefs.lon0, new Date(p.t).toLocaleString('vi-VN'), (p.photos || []).length, p.code || ''];
    });
    const csv = '\uFEFF' + [head, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), {
      href: url, download: `${jobSlug()}_diem-do_${new Date().toISOString().slice(0, 10)}.csv`,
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
    } else if (state.tool === 'pan') {
      openInfoPopup(lat, lng, 'Điểm trên bản đồ');
    } else {
      if (state.tool === 'angle' && state.vertices.length === 3) state.vertices = [];
      state.vertices.push([lat, lng]);
      redrawMeasure();
    }
  });

  /* ---------- Nhập tệp CAD / KML (cad-gis.js) ---------- */
  const CAD_MODES = {
    vn_en: { cadCoord: 'VN2000', cadAxis: 'EN' },
    vn_ne: { cadCoord: 'VN2000', cadAxis: 'NE' },
    wgs: { cadCoord: 'WGS84', cadAxis: 'EN' },
  };
  const cadOptions = () => ({ lon0: prefs.lon0, ...(CAD_MODES[prefs.cadMode] || CAD_MODES.vn_en) });

  function initCadUI() {
    const sel = $('cadMode');
    sel.value = CAD_MODES[prefs.cadMode] ? prefs.cadMode : 'vn_en';
    sel.addEventListener('change', () => { prefs.cadMode = sel.value; savePrefs(); });
  }

  function fitToList(list) {
    if (!list.length) return;
    state.centered = true;
    map.fitBounds(L.latLngBounds(list.map((p) => [p.lat, p.lon])).pad(0.2), { maxZoom: 17 });
  }

  function bindImport(btn, input, kind) {
    btn.addEventListener('click', () => { input.value = ''; input.click(); });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      if (!window.CadGis?.importFile) return toast('Thiếu cad-gis.js. Hãy cài lại ứng dụng.', 5000);
      toast(`Đang đọc ${f.name}…`, 15000);
      try {
        const list = await window.CadGis.importFile(f, kind, cadOptions());
        list.forEach((it) => addPoint({ lat: it.lat, lon: it.lon, Z: it.Z ?? null, name: it.name || null, code: '' }));
        persist();
        fitToList(list);
        toast(`Đã nhập ${list.length} điểm từ ${f.name}`);
      } catch (err) {
        console.error(err);
        toast(`Không nhập được: ${err.message || err}`, 9000);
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
    renderLines();
    renderPhotos();
  }

  /* ---------- Loại bản đồ: đường phố, địa hình, vệ tinh ---------- */
  const BASE = {
    street: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© OpenStreetMap',
    }),
    terrain: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, maxNativeZoom: 17, attribution: '© OpenTopoMap (CC-BY-SA)',
    }),
    satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, attribution: 'Ảnh vệ tinh © Esri, Maxar, Earthstar Geographics',
    }),
  };
  let currentBase = null;

  function setLayer(name) {
    const key = BASE[name] ? name : 'street';
    if (currentBase) map.removeLayer(currentBase);
    currentBase = BASE[key].addTo(map);
    prefs.layer = key;
    savePrefs();
    document.querySelectorAll('.layers .btn').forEach((b) => {
      const on = b.dataset.layer === key;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  document.querySelectorAll('.layers .btn').forEach((b) =>
    b.addEventListener('click', () => setLayer(b.dataset.layer)));

  /* ---------- Cao độ mặt đất khi chạm vào bản đồ ---------- */
  const ELEV_KEY = 'survey.elev.v1';
  const elevCache = loadJSON(ELEV_KEY, {});

  /** Cao độ mặt đất (m) theo mô hình số độ cao, cần Internet. Kết quả được lưu lại để dùng offline. */
  async function demElevation(lat, lon) {
    const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (key in elevCache) return elevCache[key];
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const v = Number((await res.json()).elevation?.[0]);
    if (!Number.isFinite(v)) throw new Error('Không có dữ liệu');
    elevCache[key] = v;
    try { localStorage.setItem(ELEV_KEY, JSON.stringify(elevCache)); } catch { /* bộ nhớ đầy: bỏ qua */ }
    return v;
  }

  function setDem(pop, html) {
    const el = pop.getElement()?.querySelector('.dem');
    if (el) el.innerHTML = html;
  }

  function openInfoPopup(lat, lon, title, extra = '') {
    const v = toVN(lat, lon);
    const pop = L.popup({ maxWidth: 300 })
      .setLatLng([lat, lon])
      .setContent(
        `<div class="pop"><b>${esc(title)}</b><br>` +
        `X Bắc: ${v.X.toFixed(3)} m · Y Đông: ${v.Y.toFixed(3)} m<br>` +
        `Vĩ độ ${lat.toFixed(7)} · Kinh độ ${lon.toFixed(7)}${extra}<br>` +
        `<span class="dem">Cao độ mặt đất: đang tra cứu…</span><br>` +
        `<small>Cao độ DEM ước tính, sai số vài mét. Cần cao độ chuẩn thì đo bằng máy thủy bình.</small></div>`
      )
      .openOn(map);
    demElevation(lat, lon)
      .then((h) => setDem(pop, `Cao độ mặt đất: <b>${h.toFixed(1)} m</b> so với mực nước biển`))
      .catch(() => setDem(pop, 'Cao độ mặt đất: chưa tra được (cần Internet)'));
  }

  /* ---------- 34 tỉnh, thành sau sáp nhập (từ 1/7/2025) ---------- */
  const PROVINCES = [
    ['Thành phố Hà Nội', 21.0285, 105.8542],
    ['Thành phố Huế', 16.4637, 107.5909],
    ['Thành phố Hải Phòng', 20.8449, 106.6881],
    ['Thành phố Đà Nẵng', 16.0544, 108.2022],
    ['Thành phố Cần Thơ', 10.0452, 105.7469],
    ['Thành phố Hồ Chí Minh', 10.7769, 106.7009],
    ['Tuyên Quang', 21.8237, 105.2180],
    ['Lào Cai', 22.4809, 103.9755],
    ['Thái Nguyên', 21.5928, 105.8442],
    ['Phú Thọ', 21.3223, 105.4019],
    ['Điện Biên', 21.3860, 103.0230],
    ['Lai Châu', 22.3964, 103.4586],
    ['Sơn La', 21.3256, 103.9188],
    ['Lạng Sơn', 21.8537, 106.7615],
    ['Quảng Ninh', 20.9561, 107.0738],
    ['Cao Bằng', 22.6657, 106.2578],
    ['Bắc Ninh', 21.1861, 106.0763],
    ['Hưng Yên', 20.6464, 106.0511],
    ['Ninh Bình', 20.2506, 105.9745],
    ['Thanh Hóa', 19.8067, 105.7852],
    ['Nghệ An', 18.6796, 105.6813],
    ['Hà Tĩnh', 18.3428, 105.9057],
    ['Quảng Trị', 16.8163, 107.1003],
    ['Quảng Ngãi', 15.1214, 108.8044],
    ['Gia Lai', 13.9830, 108.0000],
    ['Đắk Lắk', 12.6667, 108.0500],
    ['Khánh Hòa', 12.2388, 109.1967],
    ['Lâm Đồng', 11.9404, 108.4583],
    ['Đồng Nai', 10.9574, 106.8426],
    ['Tây Ninh', 11.3129, 106.0983],
    ['Vĩnh Long', 10.2537, 105.9722],
    ['Đồng Tháp', 10.4580, 105.6320],
    ['An Giang', 10.3760, 105.4180],
    ['Cà Mau', 9.1769, 105.1524],
  ];

  function initProvinceUI() {
    const sel = $('provinceSel');
    sel.add(new Option('Chọn tỉnh, thành phố…', ''));
    PROVINCES.forEach(([name], i) => sel.add(new Option(name, String(i))));
    const idx = PROVINCES.findIndex((p) => p[0] === prefs.province);
    if (idx >= 0) sel.value = String(idx);
    sel.addEventListener('change', () => {
      if (sel.value === '') return;
      const [name, lat, lon] = PROVINCES[Number(sel.value)];
      prefs.province = name;
      savePrefs();
      state.centered = true;
      map.setView([lat, lon], 9);
    });
  }

  /* ---------- Bố trí điểm (stakeout) ---------- */
  let stake = null;   // {name, X, Y, tol} điểm đang bố trí
  $('btnStakeout').addEventListener('click', () => { $('stakeModal').hidden = false; updateStakeout(); });
  $('btnStakeClose').addEventListener('click', () => { $('stakeModal').hidden = true; });
  $('stakeModal').addEventListener('click', (e) => { if (e.target === $('stakeModal')) $('stakeModal').hidden = true; });
  $('btnStakeGo').addEventListener('click', () => {
    const X = parseFloat($('stakeX').value);
    const Y = parseFloat($('stakeY').value);
    const tol = parseFloat($('stakeTol').value);
    if (!Number.isFinite(X) || !Number.isFinite(Y)) return setStakeResult('Nhập tọa độ X, Y thiết kế.');
    stake = { name: $('stakeName').value.trim() || 'Điểm bố trí', X, Y, tol: tol > 0 ? tol : 0.02 };
    updateStakeout();
  });
  $('btnStakeStop').addEventListener('click', () => { stake = null; setStakeResult('Đã dừng bố trí.'); });

  function setStakeResult(html) { $('stakeResult').innerHTML = html; }

  function updateStakeout() {
    if ($('stakeModal').hidden) return;
    if (!stake) return setStakeResult('Nhập tọa độ thiết kế rồi bấm Bắt đầu dẫn.');
    const f = state.fix;
    if (!f) return setStakeResult('Đang chờ tín hiệu GPS…');
    const g = window.Stakeout.guidance(toVN(f.lat, f.lon), stake);
    const warn = f.acc > stake.tol
      ? `<div class="warn">GPS điện thoại ±${f.acc.toFixed(1)} m lớn hơn dung sai ${stake.tol} m. ` +
        'Chỉ dẫn chỉ mang tính tham khảo. Muốn bố trí chính xác đến cm cần máy thu RTK.</div>'
      : '';
    setStakeResult(
      `<div><b>${esc(stake.name)}</b></div>` +
      `<div>${g.text}</div>` +
      `<div>Khoảng cách: <b>${g.dist.toFixed(3)} m</b> · Phương vị: ${g.az.toFixed(2)}°</div>` +
      `<div>${g.reached ? 'ĐẠT trong dung sai' : 'Chưa đạt'}</div>` + warn
    );
  }

  /* ---------- Mã đối tượng và đường nét ---------- */
  const DEFAULT_CODES = [
    { name: 'Cột', type: 'point' }, { name: 'Móng', type: 'point' }, { name: 'Cây', type: 'point' },
    { name: 'Mép đường', type: 'line' }, { name: 'Hàng rào', type: 'line' }, { name: 'Ranh đất', type: 'area' },
  ];
  const TYPE_TEXT = { point: 'điểm', line: 'đường', area: 'vùng' };
  const LINE_COLORS = ['#00e5ff', '#ff8a00', '#ff4d6d', '#7cfc00', '#c77dff', '#f2c400'];
  const codeOf = (name) => (prefs.codes || []).find((c) => c.name === name);

  function ensureCodes() {
    if (!Array.isArray(prefs.codes) || !prefs.codes.length) prefs.codes = DEFAULT_CODES.map((c) => ({ ...c }));
    if (!codeOf(prefs.activeCode)) prefs.activeCode = prefs.codes[0].name;
    savePrefs();
  }

  /** Gắn điểm vào đường/vùng đang nối. Mã kiểu đường hoặc vùng sẽ mở đường mới khi đổi mã. */
  function attachLine(p) {
    const c = codeOf(p.code);
    if (!c || c.type === 'point') { state.activeLine = null; return; }
    if (!state.activeLine || state.activeLine.code !== c.name) {
      const id = uid();
      state.lines[id] = { id, code: c.name, type: c.type };
      state.activeLine = { id, code: c.name };
    }
    p.line = state.activeLine.id;
  }

  function setActiveCode(name) {
    prefs.activeCode = name;
    savePrefs();
    if (state.activeLine && state.activeLine.code !== name) state.activeLine = null;
  }

  function renderLines() {
    lineLayer.clearLayers();
    for (const ln of Object.values(state.lines)) {
      const pts = state.points.filter((p) => p.line === ln.id).map((p) => [p.lat, p.lon]);
      if (pts.length < 2) continue;
      const idx = Math.max(0, (prefs.codes || []).findIndex((c) => c.name === ln.code));
      const color = LINE_COLORS[idx % LINE_COLORS.length];
      if (ln.type === 'area' && pts.length >= 3) L.polygon(pts, { color, weight: 3, fillOpacity: 0.15 }).addTo(lineLayer);
      else L.polyline(pts, { color, weight: 4 }).addTo(lineLayer);
    }
  }

  function fillCodeSel() {
    const sel = $('codeSel');
    sel.innerHTML = '';
    prefs.codes.forEach((c) => sel.add(new Option(`${c.name} (${TYPE_TEXT[c.type]})`, c.name)));
    sel.value = prefs.activeCode;
  }

  function renderCodeList() {
    $('codeList').innerHTML = prefs.codes.map((c, i) =>
      `<div class="code-row"><span>${esc(c.name)} <small>(${TYPE_TEXT[c.type]})</small></span>` +
      `<button class="btn btn-danger" style="${BTN_SM}" data-del="${i}">Xóa</button></div>`).join('');
  }

  function initCodes() {
    fillCodeSel();
    $('codeSel').addEventListener('change', () => setActiveCode($('codeSel').value));
    $('btnLineEnd').addEventListener('click', () => {
      if (!state.activeLine) return toast('Chưa có đường hoặc vùng đang nối');
      state.activeLine = null;
      toast('Đã kết thúc đường/vùng');
    });
    const closeCodes = () => { $('codesModal').hidden = true; fillCodeSel(); };
    $('btnCodes').addEventListener('click', () => { $('codesModal').hidden = false; renderCodeList(); });
    $('btnCodesClose').addEventListener('click', closeCodes);
    $('codesModal').addEventListener('click', (e) => { if (e.target === $('codesModal')) closeCodes(); });
    $('btnAddCode').addEventListener('click', () => {
      const name = $('newCodeName').value.trim();
      if (!name) return toast('Nhập tên mã');
      if (codeOf(name)) return toast('Mã này đã có');
      prefs.codes.push({ name, type: $('newCodeType').value });
      savePrefs();
      $('newCodeName').value = '';
      renderCodeList();
    });
    $('btnCodesReset').addEventListener('click', () => {
      prefs.codes = DEFAULT_CODES.map((c) => ({ ...c }));
      prefs.activeCode = prefs.codes[0].name;
      savePrefs();
      renderCodeList();
    });
    $('codeList').addEventListener('click', (e) => {
      const i = e.target.closest('button[data-del]')?.dataset.del;
      if (i === undefined) return;
      if (prefs.codes.length <= 1) return toast('Phải còn ít nhất 1 mã');
      prefs.codes.splice(Number(i), 1);
      if (!codeOf(prefs.activeCode)) prefs.activeCode = prefs.codes[0].name;
      savePrefs();
      renderCodeList();
    });
  }

  /* ---------- Nhiều công trình, mỗi công trình có điểm, đường nét và ảnh riêng ---------- */
  const KEY_JOBS = 'survey.jobs.v2';
  let jobStore = { active: null, jobs: [] };

  const saveJobs = () => localStorage.setItem(KEY_JOBS, JSON.stringify(jobStore));
  const activeJob = () => jobStore.jobs.find((x) => x.id === jobStore.active);
  const jobSlug = () => (activeJob()?.name || 'cong-trinh').replace(/[^\w-]+/g, '_');

  /** Đưa danh sách điểm đang mở về đúng công trình trước khi lưu */
  function syncJob() {
    const j = activeJob();
    if (j) { j.points = state.points; j.lines = state.lines; }
  }

  function loadJobs() {
    const stored = loadJSON(KEY_JOBS, null);
    if (stored && Array.isArray(stored.jobs) && stored.jobs.length) {
      jobStore = stored;
    } else {
      // Chuyển dữ liệu của bản cũ (một danh sách điểm duy nhất) sang công trình đầu tiên
      jobStore = { active: null, jobs: [{ id: uid(), name: 'Công trình 1', t: Date.now(), points: loadJSON(KEY_POINTS, []), lines: {} }] };
    }
    openJob(jobStore.active || jobStore.jobs[0].id);
  }

  function openJob(id) {
    if (jobStore.active) syncJob();
    const job = jobStore.jobs.find((j) => j.id === id) || jobStore.jobs[0];
    job.points = job.points || [];
    job.lines = job.lines || {};
    jobStore.active = job.id;
    state.points = job.points;
    state.lines = job.lines;
    state.activeLine = null;
    state.selectedId = null;
    state.vertices = [];
    document.querySelector('.brand').textContent = job.name;
    document.title = job.name;
    saveJobs();
    if (job.points.length) {
      state.centered = true;
      map.fitBounds(L.latLngBounds(job.points.map((p) => [p.lat, p.lon])).pad(0.2), { maxZoom: 17 });
    }
    renderAll();
    redrawMeasure();
  }

  function renderJobList() {
    $('jobList').innerHTML = jobStore.jobs.map((j) => {
      const act = j.id === jobStore.active ? ', đang mở' : '';
      return `<div class="code-row"><span>${esc(j.name)} <small>(${(j.points || []).length} điểm${act})</small></span>` +
        `<span class="row-inline">` +
        `<button class="btn" style="${BTN_SM}" data-job="open" data-id="${j.id}">Mở</button>` +
        `<button class="btn" style="${BTN_SM}" data-job="rename" data-id="${j.id}">Đổi tên</button>` +
        `<button class="btn btn-danger" style="${BTN_SM}" data-job="del" data-id="${j.id}">Xóa</button>` +
        `</span></div>`;
    }).join('');
  }

  async function deleteJob(id) {
    const job = jobStore.jobs.find((j) => j.id === id);
    if (!job || !confirm(`Xóa công trình "${job.name}" cùng toàn bộ điểm và ảnh của nó?`)) return;
    syncJob();
    for (const p of job.points || []) for (const ph of p.photos || []) await DB.del(ph).catch(() => {});
    jobStore.jobs = jobStore.jobs.filter((j) => j.id !== id);
    if (!jobStore.jobs.length) jobStore.jobs.push({ id: uid(), name: 'Công trình 1', t: Date.now(), points: [], lines: {} });
    if (jobStore.active === id || !activeJob()) openJob(jobStore.jobs[0].id);
    else saveJobs();
    renderJobList();
  }

  function renameJob(id) {
    const job = jobStore.jobs.find((j) => j.id === id);
    const name = prompt('Tên công trình:', job?.name || '');
    if (!job || !name || !name.trim()) return;
    job.name = name.trim();
    saveJobs();
    if (job.id === jobStore.active) {
      document.querySelector('.brand').textContent = job.name;
      document.title = job.name;
    }
    renderJobList();
  }

  function createJob() {
    const name = $('newJobName').value.trim();
    if (!name) return toast('Nhập tên công trình');
    const job = { id: uid(), name, t: Date.now(), points: [], lines: {} };
    jobStore.jobs.push(job);
    $('newJobName').value = '';
    openJob(job.id);
    renderJobList();
    $('jobModal').hidden = true;
    toast(`Đã mở công trình ${name}`);
  }

  function initJobs() {
    const close = () => { $('jobModal').hidden = true; };
    $('btnJobs').addEventListener('click', () => { renderJobList(); $('jobModal').hidden = false; });
    $('btnJobClose').addEventListener('click', close);
    $('jobModal').addEventListener('click', (e) => { if (e.target === $('jobModal')) close(); });
    $('btnJobCreate').addEventListener('click', createJob);
    $('jobList').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-job]');
      if (!b) return;
      const id = b.dataset.id;
      if (b.dataset.job === 'open') { openJob(id); renderJobList(); close(); }
      else if (b.dataset.job === 'rename') renameJob(id);
      else deleteJob(id);
    });
  }

  /* ---------- Giao hội và đường chuyền ---------- */
  let cogoOut = [];

  const cogoPoint = (id) => {
    const p = state.points.find((x) => x.id === $(id).value);
    return p ? { ...toVN(p.lat, p.lon), name: p.name } : null;
  };

  function fillCogoSel() {
    for (const id of ['cgA', 'cgB', 'cgE']) {
      const sel = $(id);
      sel.innerHTML = '';
      state.points.forEach((p) => {
        const v = toVN(p.lat, p.lon);
        sel.add(new Option(`${p.name}  (X ${v.X.toFixed(2)}, Y ${v.Y.toFixed(2)})`, p.id));
      });
    }
  }

  function showCogoMode() {
    const m = $('cogoMode').value;
    document.querySelectorAll('[data-cogo]').forEach((el) => {
      el.hidden = el.dataset.cogo !== m;
    });
  }

  function showCogo(html) { $('cogoResult').innerHTML = html; }

  function calcCogo() {
    const m = $('cogoMode').value;
    const A = cogoPoint('cgA');
    const B = cogoPoint('cgB');
    const base = $('cgName').value.trim() || 'P';
    const C = window.Cogo;
    cogoOut = [];
    try {
      if (!A || !B) throw new Error('Chọn hai điểm gốc A và B. Hai điểm phải có trong công trình đang mở.');
      if (m === 'angles') {
        const r = C.intersectAngles(A, Number($('cgAzA').value), B, Number($('cgAzB').value));
        cogoOut = [{ name: base, X: r.X, Y: r.Y }];
        const warn = r.t < 0 || r.s < 0
          ? '<div class="warn">Giao điểm nằm phía sau một trạm. Kiểm tra lại phương vị.</div>' : '';
        return showCogo(`<div>${esc(base)}: X Bắc <b>${r.X.toFixed(3)}</b> m · Y Đông <b>${r.Y.toFixed(3)}</b> m</div>` + warn);
      }
      if (m === 'dists') {
        const sols = C.intersectDistances(A, Number($('cgDA').value), B, Number($('cgDB').value));
        const k = Number($('cgSol').value) || 0;
        cogoOut = [{ name: base, X: sols[k].X, Y: sols[k].Y }];
        return showCogo(sols.map((p, i) =>
          `<div>Nghiệm ${i + 1}: X ${p.X.toFixed(3)} · Y ${p.Y.toFixed(3)}${i === k ? ' (sẽ lưu)' : ''}</div>`).join(''));
      }
      const E = cogoPoint('cgE');
      if (!E) throw new Error('Chọn điểm cuối E.');
      const legs = $('cgLegs').value.split('\n')
        .map((l) => l.trim().split(/[\s,;]+/).map(Number))
        .filter((v) => v.length >= 2 && v.every(Number.isFinite))
        .map(([beta, d]) => ({ beta, d }));
      const r = C.traverse(A, B, legs, E);
      cogoOut = r.stations.map((p, i) => ({ name: `${base}${i + 1}`, X: p.X, Y: p.Y }));
      const ms = r.misclosure;
      const rows = cogoOut.map((p) => `<div>${esc(p.name)}: X ${p.X.toFixed(3)} · Y ${p.Y.toFixed(3)}</div>`).join('');
      const prec = Number.isFinite(ms.precision) ? `1:${Math.round(ms.precision)}` : 'không xác định';
      showCogo(rows +
        `<div>Sai số khép: dX ${ms.fX.toFixed(3)} m · dY ${ms.fY.toFixed(3)} m · tổng ${ms.fs.toFixed(3)} m</div>` +
        `<div>Độ chính xác đường chuyền: ${prec}</div>`);
    } catch (err) {
      showCogo(`<div class="warn">${esc(err.message)}</div>`);
    }
  }

  function saveCogo() {
    if (!cogoOut.length) return toast('Chưa có kết quả để lưu');
    cogoOut.forEach((p) => {
      const ll = window.SurveyMath.vnToWgs(p.X, p.Y, prefs.lon0);
      addPoint({ lat: ll.lat, lon: ll.lon, Z: null, name: p.name, code: '' });
    });
    persist();
    toast(`Đã lưu ${cogoOut.length} điểm vào công trình`);
    cogoOut = [];
  }

  function initCogo() {
    const close = () => { $('cogoModal').hidden = true; };
    $('btnCogo').addEventListener('click', () => {
      fillCogoSel();
      showCogoMode();
      showCogo('Chọn kiểu tính, nhập số liệu rồi bấm Tính.');
      $('cogoModal').hidden = false;
    });
    $('btnCogoClose').addEventListener('click', close);
    $('cogoModal').addEventListener('click', (e) => { if (e.target === $('cogoModal')) close(); });
    $('cogoMode').addEventListener('change', showCogoMode);
    $('btnCogoCalc').addEventListener('click', calcCogo);
    $('btnCogoSave').addEventListener('click', saveCogo);
  }

  /* ---------- Khởi tạo ---------- */
  function init() {
    loadJobs();
    initPrefsUI();
    initProvinceUI();
    initCadUI();
    ensureCodes();
    initCodes();
    initJobs();
    initCogo();
    setLayer(prefs.layer || 'street');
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
