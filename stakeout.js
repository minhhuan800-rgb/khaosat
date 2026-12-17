/* stakeout.js - Bố trí điểm và đọc câu NMEA (GGA) từ máy thu GNSS
 * Xuất ra: window.Stakeout = { guidance, parseNmea, nmeaChecksumOk, QUALITY }
 * Quy ước VN-2000: X = Bắc (m), Y = Đông (m).
 */
(() => {
  'use strict';

  // Chỉ số chất lượng trong câu GGA: 4 = RTK cố định (đạt cm), 5 = RTK float (đạt dm)
  const QUALITY = {
    0: 'Chưa có vị trí',
    1: 'GPS đơn (vài mét)',
    2: 'DGPS (vài mét)',
    4: 'RTK cố định (cm)',
    5: 'RTK float (dm)',
  };

  /** Chỉ dẫn từ vị trí hiện tại (rover) đến điểm thiết kế (target). Cùng hệ VN-2000. */
  function guidance(rover, target) {
    const dN = target.X - rover.X;
    const dE = target.Y - rover.Y;
    const dist = Math.hypot(dN, dE);
    const az = (Math.atan2(dE, dN) * 180 / Math.PI + 360) % 360;
    const tol = target.tol ?? 0.02;
    const reached = dist <= tol;
    const parts = [];
    if (Math.abs(dN) >= 0.001) parts.push(dN > 0 ? `Đi về Bắc ${dN.toFixed(3)} m` : `Đi về Nam ${(-dN).toFixed(3)} m`);
    if (Math.abs(dE) >= 0.001) parts.push(dE > 0 ? `Đi về Đông ${dE.toFixed(3)} m` : `Đi về Tây ${(-dE).toFixed(3)} m`);
    const text = reached ? 'Đã đến điểm' : parts.join(' · ');
    return { dN, dE, dist, az, reached, text };
  }

  /** Kiểm tra checksum của câu NMEA: XOR các ký tự giữa $ và *, so với 2 số hex sau * */
  function nmeaChecksumOk(line) {
    const s = line.trim();
    const star = s.lastIndexOf('*');
    if (!s.startsWith('$') || star < 0) return false;
    let cs = 0;
    for (let i = 1; i < star; i++) cs ^= s.charCodeAt(i);
    return cs.toString(16).toUpperCase().padStart(2, '0') === s.slice(star + 1, star + 3).toUpperCase();
  }

  /** ddmm.mmmm (vĩ độ) hoặc dddmm.mmmm (kinh độ) -> độ thập phân */
  function dmToDeg(v, hemi) {
    if (!v) return null;
    const dot = v.indexOf('.');
    if (dot < 3) return null;
    const deg = parseInt(v.slice(0, dot - 2), 10);
    const min = parseFloat(v.slice(dot - 2));
    if (!Number.isFinite(deg) || !Number.isFinite(min)) return null;
    const val = deg + min / 60;
    return hemi === 'S' || hemi === 'W' ? -val : val;
  }

  /** Đọc câu GGA. Trả về null nếu sai checksum, không phải GGA hoặc chưa có vị trí. */
  function parseNmea(line) {
    if (!nmeaChecksumOk(line)) return null;
    const s = line.trim();
    const f = s.slice(1, s.lastIndexOf('*')).split(',');
    if (f[0].slice(-3) !== 'GGA') return null;
    const quality = Number(f[6]) || 0;
    const lat = dmToDeg(f[2], f[3]);
    const lon = dmToDeg(f[4], f[5]);
    if (quality === 0 || lat == null || lon == null) return null;
    return {
      lat,
      lon,
      alt: f[9] !== '' ? Number(f[9]) : null,      // độ cao trên geoid (m)
      quality,
      qualityText: QUALITY[quality] || `Mã ${quality}`,
      sats: Number(f[7]) || 0,
      hdop: f[8] !== '' ? Number(f[8]) : null,
    };
  }

  window.Stakeout = { guidance, parseNmea, nmeaChecksumOk, QUALITY };
})();
