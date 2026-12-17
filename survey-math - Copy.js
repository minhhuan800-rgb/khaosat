/* survey-math.js - Toán trắc địa dùng chung
 * Phụ thuộc: proj4 (nạp trong index.html). Xuất ra: window.SurveyMath
 * Quy ước VN-2000: X = Bắc (m), Y = Đông (m).
 */
(() => {
  'use strict';

  // Tham số Bursa-Wolf WGS84 -> VN-2000 (đối chiếu lại với điểm khống chế của dự án)
  const VN_TOWGS84 = '-191.90441429,-39.30318279,-111.45032835,-0.00928836,0.01975479,-0.00427372,0.252906278';
  const convCache = new Map();

  function converter(lon0) {
    if (!convCache.has(lon0)) {
      const def = `+proj=tmerc +lat_0=0 +lon_0=${lon0} +k=0.9999 +x_0=500000 +y_0=0 ` +
        `+ellps=GRS80 +towgs84=${VN_TOWGS84} +units=m +no_defs`;
      convCache.set(lon0, proj4('EPSG:4326', def));
    }
    return convCache.get(lon0);
  }

  /** WGS84 (độ) -> VN-2000 {X, Y} (m) với kinh tuyến trục lon0 */
  function wgsToVN(lat, lon, lon0) {
    const [E, N] = converter(lon0).forward([lon, lat]);
    return { X: N, Y: E };
  }

  /** VN-2000 {X, Y} (m) -> WGS84 {lat, lon} (độ) */
  function vnToWgs(X, Y, lon0) {
    const [lon, lat] = converter(lon0).inverse([Y, X]);
    return { lat, lon };
  }

  /** Khoảng cách phẳng giữa hai điểm VN-2000 (m) */
  const distance = (a, b) => Math.hypot(a.X - b.X, a.Y - b.Y);

  /** Chiều dài đường gấp khúc; closed = true thì tính thêm cạnh đóng */
  function polylineLength(pts, closed = false) {
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += distance(pts[i - 1], pts[i]);
    if (closed && pts.length > 2) len += distance(pts[pts.length - 1], pts[0]);
    return len;
  }

  /** Diện tích đa giác (công thức dây giày), m² */
  function polygonArea(pts) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      s += a.Y * b.X - b.Y * a.X;
    }
    return Math.abs(s) / 2;
  }

  /** Góc tại đỉnh b, tạo bởi các đoạn ba-b và c-b (độ, 0..180) */
  function angleAt(a, b, c) {
    let d = Math.abs(Math.atan2(c.Y - b.Y, c.X - b.X) - Math.atan2(a.Y - b.Y, a.X - b.X));
    if (d > Math.PI) d = 2 * Math.PI - d;
    return d * 180 / Math.PI;
  }

  /** Phương vị từ a đến b, đo từ Bắc theo chiều kim đồng hồ (0..360 độ) */
  function bearing(a, b) {
    const az = Math.atan2(b.Y - a.Y, b.X - a.X) * 180 / Math.PI; // atan2(Đông, Bắc)
    return (az + 360) % 360;
  }

  /**
   * Khối lượng đào đắp.
   *   swell (Kt): hệ số tơi xốp, đất đào rời / đất nguyên thổ
   *   compact (Kđn): đất sau đầm / đất nguyên thổ
   */
  function earthwork({ cutArea = 0, cutDepth = 0, fillArea = 0, fillDepth = 0, swell = 1.25, compact = 0.95 }) {
    const cutBank = cutArea * cutDepth;
    const fillBank = (fillArea * fillDepth) / compact;   // đất nguyên thổ cần để đắp
    const balance = cutBank - fillBank;
    return {
      cutBank,                                  // đào, nguyên thổ
      cutLoose: cutBank * swell,                // đào, sau tơi xốp
      fillBank,                                 // đắp cần, nguyên thổ
      balance,                                  // + thừa, - thiếu (nguyên thổ)
      surplusLoose: Math.max(0, balance) * swell,   // đất thừa cần chở đi (rời)
      deficitBank: Math.max(0, -balance),           // đất thiếu cần lấy từ mỏ vay (nguyên thổ)
    };
  }

  window.SurveyMath = {
    wgsToVN, vnToWgs, distance, polylineLength, polygonArea, angleAt, bearing, earthwork,
  };
})();
