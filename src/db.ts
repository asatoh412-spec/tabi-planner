import { openDB, type DBSchema } from 'idb'
import type { MapArea, PrefRecord, Preset, Settings, SpotRecord, Trip, TripLog } from './types'

interface TabiDB extends DBSchema {
  settings: { key: string; value: Settings }
  trips: { key: string; value: Trip }
  presets: { key: string; value: Preset }
  areas: { key: string; value: MapArea }
  spotRecs: { key: string; value: SpotRecord }
  prefRecs: { key: number; value: PrefRecord }
  tripLogs: { key: string; value: TripLog }
}

const dbp = openDB<TabiDB>('tabi', 2, {
  upgrade(db, oldVersion) {
    if (oldVersion < 1) {
      db.createObjectStore('settings')
      db.createObjectStore('trips', { keyPath: 'id' })
      db.createObjectStore('presets', { keyPath: 'id' })
      db.createObjectStore('areas', { keyPath: 'id' })
    }
    // 版2：旅の記録（名所のチェック・県の記録・旅行のあとの記録）
    if (oldVersion < 2) {
      db.createObjectStore('spotRecs', { keyPath: 'id' })
      db.createObjectStore('prefRecs', { keyPath: 'code' })
      db.createObjectStore('tripLogs', { keyPath: 'tripId' })
    }
  },
})

export const defaultSettings: Settings = {
  googleKey: '', anthropicKey: '', rakutenAppId: '', rakutenAccessKey: '',
  claudeModel: 'claude-sonnet-5-5', maxRepair: 3,
}

/** 最後に読み書きした Google のキー（写真のURLを同期的に作るため。設定で入れた直後から使えるように、保存時にも更新する） */
export let currentGoogleKey = ''
export async function getSettings(): Promise<Settings> {
  const s = { ...defaultSettings, ...await (await dbp).get('settings', 'main') }
  currentGoogleKey = s.googleKey
  return s
}
export async function saveSettings(s: Settings) { await (await dbp).put('settings', s, 'main'); currentGoogleKey = s.googleKey }

export async function listAreas() { return (await dbp).getAll('areas') }
export async function saveArea(a: MapArea) { await (await dbp).put('areas', a) }
export async function deleteArea(id: string) { await (await dbp).delete('areas', id) }

export async function listTrips() { return (await dbp).getAll('trips') }
export async function saveTrip(t: Trip) { await (await dbp).put('trips', t) }
export async function getTrip(id: string) { return (await dbp).get('trips', id) }
export async function deleteTrip(id: string) { await (await dbp).delete('trips', id) }
export async function getArea(id: string) { return (await dbp).get('areas', id) }

export async function listPresets() { return (await dbp).getAll('presets') }
export async function savePreset(p: Preset) { await (await dbp).put('presets', p) }
export async function deletePreset(id: string) { await (await dbp).delete('presets', id) }

/** Placesの座標は取得から30日で消す（Google規約） */
export async function purgeExpiredGoogleCoords() {
  const limit = Date.now() - 30 * 864e5
  const db = await dbp
  for (const t of await db.getAll('trips')) {
    let changed = false
    for (const p of t.plans) for (const d of p.days) for (const s of d.stops) {
      if (s.googleCoord && Date.parse(s.googleCoord.fetchedAt) < limit) { delete s.googleCoord; changed = true }
    }
    for (const p of t.plans) for (const d of p.days) {
      if (d.lodging?.googleCoord && Date.parse(d.lodging.googleCoord.fetchedAt) < limit) { delete d.lodging.googleCoord; changed = true }
    }
    for (const p of t.plans) for (const d of p.days) {
      if (d.startPoint.fetchedAt && Date.parse(d.startPoint.fetchedAt) < limit) { d.startPoint = { label: d.startPoint.label, lat: NaN, lng: NaN }; changed = true }
    }
    const o = t.conditions.origin
    if (o?.source === 'google' && o.fetchedAt && Date.parse(o.fetchedAt) < limit) { t.conditions.origin = { ...o, coord: { lat: NaN, lng: NaN }, fetchedAt: undefined }; changed = true }
    if (changed) await db.put('trips', t)
  }
}

export async function listSpotRecs() { return (await dbp).getAll('spotRecs') }
export async function saveSpotRec(r: SpotRecord) { await (await dbp).put('spotRecs', r) }
export async function deleteSpotRec(id: string) { await (await dbp).delete('spotRecs', id) }
export async function listPrefRecs() { return (await dbp).getAll('prefRecs') }
export async function savePrefRec(r: PrefRecord) { await (await dbp).put('prefRecs', r) }
export async function listTripLogs() { return (await dbp).getAll('tripLogs') }
export async function saveTripLog(l: TripLog) { await (await dbp).put('tripLogs', l) }
export async function deleteTripLog(id: string) { await (await dbp).delete('tripLogs', id) }

/** 記録の書き出し・読み込み（別の端末へ移す・控えを取る）。キーは含めない */
export async function exportRecords() {
  const db = await dbp
  return { kind: 'tabi-records', version: 1, exportedAt: new Date().toISOString(), spotRecs: await db.getAll('spotRecs'), prefRecs: await db.getAll('prefRecs'), tripLogs: await db.getAll('tripLogs') }
}
export async function importRecords(x: { spotRecs?: SpotRecord[]; prefRecs?: PrefRecord[]; tripLogs?: TripLog[] }) {
  const db = await dbp
  const tx = db.transaction(['spotRecs', 'prefRecs', 'tripLogs'], 'readwrite')
  try {
    for (const r of x.spotRecs ?? []) await tx.objectStore('spotRecs').put(r)
    for (const r of x.prefRecs ?? []) await tx.objectStore('prefRecs').put(r)
    for (const r of x.tripLogs ?? []) await tx.objectStore('tripLogs').put(r)
  } catch (e) {
    // 途中の1件が壊れていたら全部取り消す（「読み込めませんでした」と出しながら半分だけ入るのを防ぐ）
    tx.done.catch(() => {})
    try { tx.abort() } catch { /* もう取り消されている */ }
    throw e
  }
  await tx.done
}

export const newId = () => crypto.randomUUID()
