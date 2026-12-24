import type { Candidate } from '../src/api/clients'
import { remember } from '../src/lib/live'
import { emptyConditions, type Conditions, type Day, type Plan, type Settings, type Stop } from '../src/types'

export const settings: Settings = { googleKey: 'g', anthropicKey: 'a', rakutenAppId: '', rakutenAccessKey: '', claudeModel: 'm', maxRepair: 1 }
/** 1km ≒ 緯度0.009度。lat をその場所の「北へ何km」で決める */
export const at = (km: number) => ({ lat: 40 + km * 0.009, lng: 140 })
export const place = (id: string, km: number, extra: Partial<Candidate> = {}): Candidate => { const c = { id, name: `場所${id}`, location: at(km), ...extra }; remember(c); return c }
export const stop = (placeId: string, stayMin = 60, extra: Partial<Stop> = {}): Stop => ({ id: `s-${placeId}`, placeId, stayMin, kind: 'sight', pinned: false, ...extra })
export const day = (date: string, stops: Stop[], extra: Partial<Day> = {}): Day => ({
  date, startTime: '09:00', endTime: '17:00', startPoint: { ...at(0), label: '駅' }, stops, legs: [], walkMeters: 0, moveMinutes: 0, slackMinutes: 0, hotels: [], ...extra,
})
export const plan = (days: Day[], extra: Partial<Plan> = {}): Plan => ({ id: 'p', angle: 'バランス', days, issues: [], status: 'ok', attempts: 1, createdAt: '', wishHits: {}, ...extra })
export const conditions = (extra: Partial<Conditions> = {}): Conditions => ({ ...emptyConditions(), origin: { label: '駅', coord: at(0) }, ...extra })

type Reply = { status?: number; body: unknown }
/** fetch を差し替える。Routes は直線距離から（徒歩 80m/分・車 500m/分）、ほかは handler が返す */
export function fakeFetch(handler: (url: string, body: Record<string, unknown>) => Reply | null = () => null) {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input), body = init?.body ? JSON.parse(String(init.body)) : {}
    calls.push({ url, body })
    let r = handler(url, body)
    if (!r && url.includes('routes.googleapis.com')) {
      const m = Math.round(Math.abs(body.origin.location.latLng.latitude - body.destination.location.latLng.latitude) / 0.009 * 1000)
      r = { body: { routes: [{ duration: `${Math.round(m / (body.travelMode === 'WALK' ? 80 : 500)) * 60}s`, distanceMeters: m }] } }
    }
    if (!r) throw new Error(`偽の応答が無い：${url}`)
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 })
  }) as typeof fetch
  return calls
}
export const toolReply = (name: string, input: unknown, stop_reason = 'tool_use'): Reply => ({ body: { content: [{ type: 'tool_use', name, input }], stop_reason, usage: { input_tokens: 1, output_tokens: 1 } } })
export const textReply = (text: string, stop_reason = 'end_turn'): Reply => ({ body: { content: [{ type: 'text', text }], stop_reason, usage: { input_tokens: 1, output_tokens: 1 } } })
