// 計算の部分（src/lib・src/api）のテストを動かす。依存は増やさず、Vite で TypeScript を読み込み、Node 標準の node:test で確かめる。
// 本物の API は呼ばない（fetch は各テストが偽の応答に差し替える。差し替え忘れは失敗にする）。
import { readdirSync } from 'node:fs'
import { createServer } from 'vite'

// src/db.ts は読み込んだ時点で IndexedDB を開く。Node には無いので、開かないまま待つ偽物を置く（保存のテストはブラウザーで行う）
for (const k of ['IDBDatabase', 'IDBObjectStore', 'IDBIndex', 'IDBCursor', 'IDBTransaction', 'IDBRequest']) globalThis[k] = class { addEventListener() {} }
globalThis.indexedDB = { open: () => new globalThis.IDBRequest() }
globalThis.addEventListener ??= () => {}
globalThis.fetch = async url => { throw new Error(`テストが本物の通信をしようとした：${url}`) }

const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
try {
  for (const f of readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.test.ts')).sort()) await server.ssrLoadModule(`/tests/${f}`)
} finally { await server.close() }
