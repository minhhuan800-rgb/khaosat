/* sw.js - Service worker cho chế độ ngoại tuyến
 * 1. Vỏ ứng dụng (HTML, CSS, JS, thư viện, icon): cài sẵn, ưu tiên bộ nhớ đệm.
 * 2. Ô bản đồ (tile OSM): lưu khi đã xem, giới hạn số lượng để không đầy bộ nhớ.
 * 3. Các yêu cầu khác: lấy từ mạng.
 * Khi sửa file vỏ ứng dụng, tăng VERSION để trình duyệt cập nhật bộ nhớ đệm.
 */
const VERSION = 'v1';
const SHELL_CACHE = `survey-shell-${VERSION}`;
const TILE_CACHE = 'survey-tiles-v1';
const TILE_LIMIT = 3000;

const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './survey-math.js',
  './cad-gis.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/proj4.js',
  './vendor/jszip.min.js',
];

self.addEventListener('install', (event) => {
  // addAll thất bại nếu thiếu file nào: giúp phát hiện sớm file bị thiếu khi đóng gói
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith('survey-shell-') && k !== SHELL_CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    event.respondWith(tileFirst(req));
  } else if (url.origin === self.location.origin) {
    event.respondWith(shellFirst(req));
  }
});

/** Vỏ ứng dụng: lấy từ bộ nhớ đệm trước, không có thì tải từ mạng và lưu lại */
async function shellFirst(req) {
  const cached = await caches.match(req, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const res = await fetch(req);
    if (res.ok) {
      const cache = await caches.open(SHELL_CACHE);
      cache.put(req, res.clone());
    }
    return res;
  } catch {
    if (req.mode === 'navigate') return caches.match('./index.html');
    return Response.error();
  }
}

/** Ô bản đồ: lấy từ bộ nhớ đệm trước, không có thì tải và lưu (có giới hạn) */
async function tileFirst(req) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    // Ảnh trong thẻ <img> khác nguồn trả về phản hồi "opaque" (status 0) nhưng vẫn lưu được
    if (res.ok || res.type === 'opaque') {
      cache.put(req, res.clone());
      trimCache(cache, TILE_LIMIT);
    }
    return res;
  } catch {
    return new Response('', { status: 504, statusText: 'Ngoại tuyến' });
  }
}

/** Xóa các ô cũ nhất khi vượt giới hạn */
async function trimCache(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) {
    await cache.delete(keys[i]);
  }
}
