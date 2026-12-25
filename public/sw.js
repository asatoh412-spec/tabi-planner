// 旅行プランナーの Service Worker（アプリとしてホーム画面に置くため）
// 以前の版で起きた「古い版が表示され続ける」問題を繰り返さないよう、次のようにしている：
// - ページ（HTML）と version.json は毎回ネットから取る。取れないとき（オフライン）と、電波が弱くて返事が来ないときだけ控えを出す
// - /assets/ の中のファイルは名前に版の印が入っていて中身が変わらないので、控えを使ってよい
// - 新しい版の sw.js が来たら、待たずに入れ替わる
// キーや旅行・記録は IndexedDB にあり、ここでは一切触らない。
const CACHE = 'tabi-v2'
/** 控えがあるとき、ページの返事を待つ長さ。旅先の弱い電波では何十秒も返らず、その間は白い画面のままになる */
const WAIT_MS = 3000
const isPage = r => (r.headers.get('content-type') ?? '').includes('text/html') // 古い版の部品が無くなると、代わりにページが返ることがある
/** ページを控えにする。使う部品が、あとから読み込むもの（「記録」の画面）まで揃ってから置き換える（ページだけ新しくなると、次に圏外で開いたときに部品が無く、白い画面になる） */
async function keep(res) {
  const c = await caches.open(CACHE), files = new Set()
  const find = text => { for (const [, name] of text.matchAll(/(?:\/assets\/|["'`]\.\/)([\w.-]+\.(?:js|css))\b/g)) files.add(`/assets/${name}`) } // 部品どうしは「./名前」で指している
  find(await res.clone().text())
  for (const path of files) { // 部品の中に書いてある部品も、見つけるたびに後ろに足される
    let r = await c.match(path)
    if (!r || isPage(r)) {
      r = await fetch(path)
      if (!r.ok || r.type !== 'basic' || isPage(r)) return
      await c.put(path, r.clone())
    }
    if (path.endsWith('.js')) find(await r.text())
  }
  await c.put('/', res)
}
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
      if (hit && !isPage(hit)) return hit
      const res = await fetch(req)
      if (res.ok && res.type === 'basic' && !isPage(res)) c.put(req, res.clone())
      return res
    })())
    return
  }
  if (req.mode === 'navigate') {
    const page = fetch(req, { cache: 'no-store' })
    // ログイン（Cloudflare Access）への転送などは控えにしない。待ちきれずに控えを出したときも、あとから届いた新しいページは次のために控える
    event.waitUntil(page.then(res => { if (res.ok && res.type === 'basic' && !res.redirected) return keep(res.clone()) }).catch(() => {}))
    event.respondWith((async () => {
      const copy = await caches.match('/')
      try {
        return await (copy ? Promise.race([page, new Promise(ok => setTimeout(ok, WAIT_MS, copy))]) : page)
      } catch {
        return copy ?? new Response('<meta charset="utf-8"><p style="font-family:sans-serif;padding:16px">オフラインです。つながってから開き直してください。</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      }
    })())
  }
})
