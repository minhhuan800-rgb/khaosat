/* cogo.js - Giao hội và đường chuyền (tính toán thuần, không phụ thuộc giao diện)
 * Xuất: window.Cogo = { azimuth, intersectAngles, intersectDistances, traverse }
 * Quy ước VN-2000: X = Bắc (m), Y = Đông (m). Phương vị đo từ Bắc theo chiều kim đồng hồ.
 */
(() => {
  'use strict';
  const D2R = Math.PI / 180;
  const norm360 = (a) => ((a % 360) + 360) % 360;

  /** Phương vị từ a đến b (độ, 0..360) */
  const azimuth = (a, b) => norm360(Math.atan2(b.Y - a.Y, b.X - a.X) / D2R);

  /**
   * Giao hội góc: đi từ A theo phương vị azA và từ B theo phương vị azB.
   * Trả về điểm P và t, s: t, s > 0 nghĩa là P nằm phía trước cả hai trạm.
   */
  function intersectAngles(A, azA, B, azB) {
    const uA = { X: Math.cos(azA * D2R), Y: Math.sin(azA * D2R) };
    const uB = { X: Math.cos(azB * D2R), Y: Math.sin(azB * D2R) };
    const bx = B.X - A.X, by = B.Y - A.Y;
    // Giải hệ: t*uA - s*uB = (bx, by) theo quy tắc Cramer
    const det = uA.X * (-uB.Y) - (-uB.X) * uA.Y;
    if (Math.abs(det) < 1e-9) throw new Error('Hai phương vị song song, không giao hội được');
    const t = (bx * (-uB.Y) - (-uB.X) * by) / det;
    const s = (uA.X * by - bx * uA.Y) / det;
    return { X: A.X + t * uA.X, Y: A.Y + t * uA.Y, t, s };
  }

  /**
   * Giao hội cạnh: khoảng cách dA từ A và dB từ B.
   * Luôn có hai nghiệm đối xứng qua đường AB; trả về [nghiệm 1, nghiệm 2].
   */
  function intersectDistances(A, dA, B, dB) {
    const c = Math.hypot(B.X - A.X, B.Y - A.Y);
    if (c < 1e-9) throw new Error('Hai điểm gốc trùng nhau');
    if (dA + dB < c - 1e-6 || Math.abs(dA - dB) > c + 1e-6) {
      throw new Error('Khoảng cách không đủ để hai đường tròn cắt nhau. Kiểm tra lại số đo.');
    }
    const ux = (B.X - A.X) / c, uy = (B.Y - A.Y) / c;
    const a = (dA * dA - dB * dB + c * c) / (2 * c);
    const h = Math.sqrt(Math.max(0, dA * dA - a * a));
    const at = (sgn) => ({ X: A.X + a * ux + sgn * h * (-uy), Y: A.Y + a * uy + sgn * h * ux });
    return [at(1), at(-1)];
  }

  /**
   * Đường chuyền hở nối điểm gốc A (có điểm lùi B) đến điểm cuối E đã biết.
   * legs: [{beta, d}]. beta = góc đo tại trạm (độ, phải), d = cạnh tới trạm kế tiếp (m).
   * Có n = legs.length cạnh, các trạm trung gian là n-1 điểm.
   * Sai số khép tọa độ được phân bổ theo tỷ lệ quãng đường (quy tắc Bowditch).
   */
  function traverse(A, B, legs, E) {
    const n = legs.length;
    if (n < 1) throw new Error('Cần ít nhất 1 cạnh');
    if (legs.some((l) => !(l.d > 0))) throw new Error('Cạnh phải lớn hơn 0');
    const pts = [{ X: A.X, Y: A.Y }];
    let P = { X: A.X, Y: A.Y };
    let bs = azimuth(A, B);
    for (const leg of legs) {
      const f = norm360(bs + leg.beta);
      P = { X: P.X + leg.d * Math.cos(f * D2R), Y: P.Y + leg.d * Math.sin(f * D2R) };
      pts.push({ ...P });
      bs = norm360(f + 180);
    }
    const fX = pts[n].X - E.X;
    const fY = pts[n].Y - E.Y;
    const total = legs.reduce((s, l) => s + l.d, 0);
    const fs = Math.hypot(fX, fY);
    const adj = [];
    let cum = 0;
    for (let i = 0; i <= n; i++) {
      const w = cum / total;
      adj.push({ X: pts[i].X - fX * w, Y: pts[i].Y - fY * w });
      if (i < n) cum += legs[i].d;
    }
    return {
      stations: adj.slice(1, n),
      misclosure: { fX, fY, fs, total, precision: fs > 0 ? total / fs : Infinity },
    };
  }

  window.Cogo = { azimuth, intersectAngles, intersectDistances, traverse };
})();
