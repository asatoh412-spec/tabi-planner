/** 新しい版の確認と、データ（キー・旅行）を消さずに古い版の残りだけを片付ける更新 */
import { rewind } from './nav'

export const BUILD = __BUILD__

export async function latestBuild(): Promise<string | null> {
  try {
    const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
    return r.ok ? ((await r.json()).build as string) : null
  } catch { return null }
}

/** Service Worker と保存されたページ（Cache Storage）だけを消して読み込み直す。IndexedDB（キー・旅行）と localStorage は消さない */
export async function hardUpdate() {
  try { for (const r of (await navigator.serviceWorker?.getRegistrations()) ?? []) await r.unregister() } catch { /* なし */ }
  try { for (const k of await caches.keys()) await caches.delete(k) } catch { /* なし */ }
  await rewind()
  location.replace(`${location.pathname}?v=${Date.now()}`)
}

/** ホーム画面に追加（インストール）の案内。Chrome・Edge は beforeinstallprompt を出す。iPhone の Safari は出さない */
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: InstallEvent | null = null
const listeners = new Set<() => void>()
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e as InstallEvent; listeners.forEach(f => f()) })
addEventListener('appinstalled', () => { deferred = null; listeners.forEach(f => f()) })
export const canInstall = () => !!deferred
export const isInstalled = () => matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
export const onInstallChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
export async function install() {
  if (!deferred) return false
  await deferred.prompt()
  const r = await deferred.userChoice
  deferred = null; listeners.forEach(f => f())
  return r.outcome === 'accepted'
}
