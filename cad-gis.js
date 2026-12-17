/* cad-gis.js - Nhập DXF, KML, KMZ thành danh sách điểm WGS84
 * Hợp đồng: CadGis.importFile(file, kind, opts) -> Promise<[{name, lat, lon, Z}]>
 *   Nhận diện định dạng theo NỘI DUNG file (kind chỉ là gợi ý).
 *   opts.lon0: kinh tuyến trục VN-2000 (mặc định 105)
 *   opts.cadCoord: 'VN2000' (mặc định) | 'WGS84' - hệ tọa độ trong bản vẽ DXF
 *   opts.cadAxis: 'EN' (mặc định, X = Đông, Y = Bắc như AutoCAD) | 'NE' (X = Bắc, Y = Đông)
 * Phụ thuộc: SurveyMath (survey-math.js), JSZip (vendor/jszip.min.js).
 */
(() => {
  'use strict';

  const MAX_POINTS = 5000;

  async function importFile(file, kind, opts = {}) {
    const buf = await file.arrayBuffer();
    const head = new Uint8Array(buf, 0, Math.min(buf.byteLength, 32));
    const sig = String.fromCharCode(...head);

    if (sig.startsWith('AC10')) {
      throw new Error('Đây là file DWG, chưa đọc trực tiếp. Trong AutoCAD chọn Save As, định dạng AutoCAD DXF, rồi nhập lại.');
    }
    if (sig.startsWith('AutoCAD Binary DXF')) {
      throw new Error('DXF dạng Binary chưa hỗ trợ. Trong AutoCAD chọn Save As, định dạng AutoCAD DXF (ASCII).');
    }
    if (head[0] === 0x50 && head[1] === 0x4b) {      // "PK" = file ZIP -> KMZ
      return finish(await parseKmz(buf));
    }
    const text = decodeText(buf);
    if (text.trimStart().startsWith('<')) {           // XML -> KML
      return finish(parseKml(text));
    }
    return finish(parseDxf(text, opts));
  }

  /** UTF-8 trước; nếu lỗi thì thử Windows-1258 (bảng mã tiếng Việt cũ) */
  function decodeText(buf) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      try { return new TextDecoder('windows-1258').decode(buf); }
      catch { return new TextDecoder('utf-8').decode(buf); }
    }
  }

  function finish(pts) {
    if (!pts.length) {
      throw new Error('Không tìm thấy điểm nào. DXF cần có POINT, TEXT hoặc LWPOLYLINE ở không gian mô hình (không nằm trong khối INSERT).');
    }
    if (pts.length > MAX_POINTS) throw new Error(`Tệp có ${pts.length} điểm, vượt giới hạn ${MAX_POINTS}`);
    return pts;
  }

  /* ---------- KML / KMZ (tọa độ WGS84: lon,lat,alt) ---------- */
  function parseKml(xml) {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('KML sai cú pháp');
    const out = [];
    let seq = 0;
    for (const pm of doc.getElementsByTagName('Placemark')) {
      seq++;
      const label = (pm.getElementsByTagName('name')[0]?.textContent || `KML-${seq}`).trim();
      const tuples = [...pm.getElementsByTagName('coordinates')]
        .flatMap((el) => el.textContent.trim().split(/\s+/))
        .map((t) => t.split(',').map(Number))
        .filter((c) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]));
      tuples.forEach((c, i) => out.push({
        name: tuples.length === 1 ? label : `${label}.${i + 1}`,
        lon: c[0],
        lat: c[1],
        Z: Number.isFinite(c[2]) ? c[2] : null,
      }));
    }
    return out;
  }

  async function parseKmz(buf) {
    if (!window.JSZip) throw new Error('Thiếu thư viện JSZip (vendor/jszip.min.js). Hãy build lại APK.');
    const zip = await window.JSZip.loadAsync(buf);
    const entry = Object.values(zip.files).find((f) => /\.kml$/i.test(f.name));
    if (!entry) throw new Error('File KMZ không có tệp .kml bên trong');
    return parseKml(await entry.async('string'));
  }

  /* ---------- DXF (ASCII) ---------- */
  /** Gom các nhóm mã (group code) trong mục ENTITIES thành danh sách thực thể */
  function dxfEntities(text) {
    const lines = text.split(/\r?\n/);
    const ents = [];
    let section = null, cur = null;
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = parseInt(lines[i], 10);
      if (Number.isNaN(code)) continue;
      const val = lines[i + 1].trim();
      if (code === 0 && val === 'SECTION') { section = ''; cur = null; continue; }
      if (code === 2 && section === '') { section = val; continue; }
      if (code === 0 && val === 'ENDSEC') { section = null; cur = null; continue; }
      if (section !== 'ENTITIES') continue;
      if (code === 0) { cur = { type: val, codes: [] }; ents.push(cur); }
      else if (cur) cur.codes.push([code, val]);
    }
    return ents;
  }

  const firstVal = (codes, c) => { const f = codes.find(([k]) => k === c); return f ? f[1] : null; };
  const toNum = (s) => {
    if (s == null) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };

  /** Đọc POINT, TEXT/MTEXT (lấy nội dung làm tên điểm) và đỉnh của LWPOLYLINE */
  function parseDxf(text, opts = {}) {
    const ents = dxfEntities(text);
    const lon0 = opts.lon0 ?? 105;
    const isWgs = opts.cadCoord === 'WGS84';
    const swap = opts.cadAxis === 'NE';

    const toLL = (x, y) => {
      if (isWgs) return { lat: y, lon: x };
      const X = swap ? x : y;
      const Y = swap ? y : x;
      const ll = window.SurveyMath.vnToWgs(X, Y, lon0);
      if (ll.lat < 5 || ll.lat > 25 || ll.lon < 100 || ll.lon > 118) {
        throw new Error('Tọa độ trong bản vẽ không nằm trong lãnh thổ Việt Nam. Hãy đổi "Hệ tọa độ trong bản vẽ" ở bảng tọa độ rồi nhập lại.');
      }
      return ll;
    };

    const out = [];
    let seq = 0, polyId = 0;
    const add = (name, x, y, z) => {
      const ll = toLL(x, y);
      out.push({ name, lat: ll.lat, lon: ll.lon, Z: Number.isFinite(z) ? z : null });
    };

    for (const e of ents) {
      const layer = firstVal(e.codes, 8) || '0';
      const x = toNum(firstVal(e.codes, 10));
      const y = toNum(firstVal(e.codes, 20));
      const z = toNum(firstVal(e.codes, 30));

      if (e.type === 'POINT' && x != null && y != null) {
        add(`${layer}-${++seq}`, x, y, z);
      } else if ((e.type === 'TEXT' || e.type === 'MTEXT') && x != null && y != null) {
        const label = e.codes
          .filter(([c]) => c === 1 || c === 3)
          .map(([, v]) => v)
          .join('')
          .replace(/\\P/g, ' ')
          .trim();
        add(label || `${layer}-${++seq}`, x, y, z);
      } else if (e.type === 'LWPOLYLINE') {
        const verts = [];
        for (const [c, v] of e.codes) {
          if (c === 10) verts.push({ x: Number(v), y: NaN });
          else if (c === 20 && verts.length) verts[verts.length - 1].y = Number(v);
        }
        const pid = ++polyId;
        verts
          .filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y))
          .forEach((v, i) => add(`${layer}-PL${pid}.${i + 1}`, v.x, v.y, NaN));
      }
    }
    return out;
  }

  window.CadGis = { importFile, parseKml, parseDxf };
})();
