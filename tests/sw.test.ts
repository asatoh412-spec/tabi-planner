import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const O = 'https://app.test'
type Net = (path: string) => Promise<Response>
/** public/sw.js を、偽の控えと通信で動かす。待つ長さだけ短くする */
function load(net: Net, saved: Record<string, string> = {}) {
  const store = new Map(Object.entries(saved)), on: Record<string, (e: unknown) => void> = {}
  const path = (x: string | { url: string }) => new URL(typeof x === 'string' ? x : x.url, O).pathname
  const res = (p: string) => (store.has(p) ? page(store.get(p)!, p.startsWith('/assets/') ? 'text/javascript' : 'text/html') : undefined)
  const cache = { match: async (x: string) => res(path(x)), put: async (x: string, r: Response) => { store.set(path(x), await r.text()) } }
  const src = readFileSync('public/sw.js', 'utf8')
  assert.match(src, /WAIT_MS = 3000/)
  vm.runInNewContext(src.replace('WAIT_MS = 3000', 'WAIT_MS = 30'), {
    self: { addEventListener: (k: string, f: (e: unknown) => void) => { on[k] = f }, skipWaiting() {} }, location: { origin: O }, URL, Response, setTimeout, Promise,
    caches: { open: async () => cache, match: cache.match }, fetch: (x: string) => net(path(x)),
  })
  /** ページを開く。届いたものと、裏の控えが済むのを待つ約束を返す */
  const open = async (url = '/') => {
    let got!: Promise<Response>; const later: Promise<unknown>[] = []
    on.fetch({ request: { method: 'GET', url: O + url, mode: 'navigate' }, respondWith: (p: Promise<Response>) => { got = p }, waitUntil: (p: Promise<unknown>) => later.push(p) })
    return { text: await (await got).text(), kept: Promise.all(later) }
  }
  return { store, open }
}
/** type は、同じ所からの返事と同じ basic にする（Node の Response は default） */
const page = (body: string, type = 'text/html', status = 200) => { const make = (r: Response): Response => Object.defineProperties(r, { type: { value: 'basic' }, clone: { value: () => make(Response.prototype.clone.call(r)) } }); return make(new Response(body, { status, headers: { 'content-type': type } })) }
const html = (v: string) => `<script src="/assets/${v}.js"></script>`
const after = <T>(ms: number, v: () => T) => new Promise<T>(ok => setTimeout(() => ok(v()), ms))

test('旅先で開く：返事が遅ければ控えを出し、速ければ新しいページを出す。控えが無ければ待つ', async () => {
  const saved = { '/': html('a'), '/assets/a.js': 'A' }
  const net = (ms: number): Net => p => after(ms, () => (p === '/' || p === '/x' ? page(html('b')) : page('B', 'text/javascript')))
  const slow = load(net(150), saved), r = await slow.open('/?tab=records')
  assert.equal(r.text, html('a'))
  assert.equal(slow.store.get('/'), html('a'))
  await r.kept // あとから届いた新しいページは、次に開くときのために控える
  assert.deepEqual([slow.store.get('/'), slow.store.get('/assets/b.js')], [html('b'), 'B'])
  assert.equal((await load(net(0), saved).open()).text, html('b'))
  assert.equal((await load(net(80)).open()).text, html('b'))
  assert.equal((await load(async () => { throw new TypeError('offline') }, saved).open()).text, html('a'))
  assert.match((await load(async () => { throw new TypeError('offline') }).open()).text, /オフラインです/)
})

test('旅先で開く：あとから読み込む部品（「記録」の画面）も控える', async () => {
  const files: Record<string, string> = { '/': html('b'), '/assets/b.js': 'import("./Records-1.js")', '/assets/Records-1.js': 'import{a}from"./b.js";import("./spots-2.js")', '/assets/spots-2.js': 'S' }
  const s = load(async p => page(files[p], p === '/' ? 'text/html' : 'text/javascript')), r = await s.open(); await r.kept
  assert.deepEqual([...s.store.keys()].sort(), Object.keys(files).sort())
})

test('旅先で開く：新しいページの部品が揃わなければ、控えは前の版のまま（ページだけ新しくして白い画面にしない）', async () => {
  const saved = { '/': html('a'), '/assets/a.js': 'A' }
  for (const bad of [async () => { throw new TypeError('切れた') }, async () => page('', 'text/javascript', 500), async () => page(html('b'))] as Net[]) {
    const s = load(p => (p === '/' ? Promise.resolve(page(html('b'))) : bad(p)), saved), r = await s.open()
    assert.equal(r.text, html('b')); await r.kept
    assert.equal(s.store.get('/'), html('a'))
  }
  // ログインへの転送・エラーは控えない
  const s = load(async () => page('ng', 'text/html', 503), saved), r = await s.open(); await r.kept
  assert.equal(s.store.get('/'), html('a'))
})
