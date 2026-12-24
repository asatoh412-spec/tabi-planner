// 旅行プランナーの Service Worker（アプリとしてホーム画面に置くため）
// 以前の版で起きた「古い版が表示され続ける」問題を繰り返さないよう、次のようにしている：
// - ページ（HTML）と version.json は毎回ネットから取る。取れないとき（オフライン）だけ控えを出す
// - /assets/ の中のファイルは名前に版の印が入っていて中身が変わらないので、控えを使ってよい
// - 新しい版の sw.js が来たら、待たずに入れ替わる
// キーや旅行・記録は IndexedDB にあり、ここでは一切触らない。
const CACHE = 'tabi-v2'
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k)
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== location.origin) return // Google・Claude・国土地理院などへの通信には関わらない
  if (url.pathname === '/version.json') return
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith((async () => {
      const c = await caches.open(CACHE)
      const hit = await c.match(req)
      const isPage = r => (r.headers.get('content-type') ?? '').includes('text/html') // 古い版の部品が無くなると、代わりにページが返ることがある
      if (hit && !isPage(hit)) return hit
      const res = await fetch(req)
      if (res.ok && res.type === 'basic' && !isPage(res)) c.put(req, res.clone())
      return res
    })())
    return
  }
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req, { cache: 'no-store' })
        // ログイン（Cloudflare Access）への転送などは控えにしない
        if (res.ok && res.type === 'basic' && !res.redirected) (await caches.open(CACHE)).put('/', res.clone())
        return res
      } catch {
        return (await caches.match('/')) ?? new Response('<meta charset="utf-8"><p style="font-family:sans-serif;padding:16px">オフラインです。つながってから開き直してください。</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      }
    })())
  }
})
