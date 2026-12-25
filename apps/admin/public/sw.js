// Mở được quầy mượn trả khi mất mạng (docs/dac-ta/offline-desk.md, mục 5). Chỉ đăng ký cho phạm vi /quay.
// Chỉ giữ trang /quay/mat-mang và tệp tĩnh của nó. Không giữ trang nào có dữ liệu, không giữ câu trả lời nào của API.
const CACHE = 'unilib-quay-v1';
const PAGE = '/quay/mat-mang';
const DESK = ['/quay', '/quay/tra', PAGE];
const PATIENCE_MS = 8000;

/** Lấy đủ trang và mọi tệp nó cần rồi mới thay bản cũ, để không bao giờ còn trang mới với tệp cũ. */
async function save() {
  const page = await fetch(PAGE, { cache: 'no-store', credentials: 'omit' }); // không cookie: bản lưu không thể mang tên ai
  if (!page.ok || page.redirected) throw new Error(`Không lấy được trang mất mạng: ${page.status}`);
  const html = await page.clone().text();
  const cache = await caches.open(CACHE);
  const files = new Set(statics(html, page.url));
  for (const url of files) {
    if (!(await cache.match(url))) {
      const file = await fetch(url);
      if (!file.ok) throw new Error(`Không lấy được ${url}: ${file.status}`);
      await cache.put(url, file);
    }
    // Phông chữ chỉ có tên trong tệp CSS. Set cho thêm phần tử trong lúc duyệt.
    if (url.endsWith('.css')) for (const font of statics(await (await cache.match(url)).text(), url)) files.add(font);
  }
  await cache.put(PAGE, page);
  for (const { url } of await cache.keys()) if (new URL(url).pathname !== PAGE && !files.has(url)) await cache.delete(url);
}
function statics(text, base) {
  const found = [...text.matchAll(/\/_next\/static\/[^"'\\\s<>()]+/g)].map(([path]) => path);
  if (base.endsWith('.css')) found.push(...[...text.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map(([, path]) => path).filter((path) => !path.startsWith('data:')));
  return found.map((path) => new URL(path, base).href);
}

self.addEventListener('install', (event) => event.waitUntil(save().then(() => self.skipWaiting())));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
let saving;
self.addEventListener('message', (event) => {
  // Trang quầy vừa mở lúc có mạng: ứng dụng có thể đã lên bản mới. Hỏng thì bản cũ vẫn dùng được.
  if (event.data === 'lam-moi') event.waitUntil(saving ??= save().catch(console.error).finally(() => { saving = undefined; }));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (request.mode === 'navigate' && DESK.includes(url.pathname)) event.respondWith(visit(request, url.pathname));
  else if (url.pathname.startsWith('/_next/static/')) event.respondWith(caches.match(request, { ignoreVary: true }).then((kept) => kept ?? fetch(request)));
});

async function visit(request, pathname) {
  let timer;
  const online = await Promise.race([
    fetch(request).catch(() => null),
    new Promise((resolve) => { timer = setTimeout(resolve, PATIENCE_MS, null); }),
  ]);
  clearTimeout(timer);
  if (online && ![502, 503, 504].includes(online.status)) return online;
  const kept = await caches.match(PAGE, { ignoreVary: true });
  if (!kept) return online ?? Response.error();
  // Chuyển hẳn địa chỉ để trang chạy đúng với đường dẫn của nó.
  return pathname === PAGE ? kept : Response.redirect(`${PAGE}${pathname === '/quay/tra' ? '#tra' : ''}`);
}
