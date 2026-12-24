import type { LatLng, Settings } from '../types'

// すべてブラウザから直接呼ぶ（2026-11-09 にCORSプリフライトが通ることを確認済み）

/** 応答を待つ長さ（秒）。Claude は長い返答やウェブ検索で何分もかかるので、公式の TypeScript SDK の既定と同じ10分 */
const WAIT_SEC = 30, CLAUDE_WAIT_SEC = 600

/**
 * 呼び出しと応答の読み取り。つながらないとき・いつまでも返らないとき・応答がJSONでないとき（502のHTML、途中で切れた本文）を、
 * どのAPIの失敗か分かる言葉にする。待つ長さを決めないと、電波の弱い所で「計算中」のまま操作を受け付けなくなる
 * 端末の休止などでアプリごと止まっていて、動き出したときにはもう時間が過ぎていたら、その場で打ち切らず、一度だけ30秒待つ
 * （止まっている間は通信も進まないことがある。裏のタブではタイマーがいつも遅れるので、延ばすのは一度だけ）
 */
export async function request(name: string, url: string, init?: RequestInit, waitSec = WAIT_SEC) {
  const ctl = new AbortController()
  const due = performance.now() + waitSec * 1000
  let timer = setTimeout(() => {
    if (performance.now() - due > 2000) timer = setTimeout(() => ctl.abort(), WAIT_SEC * 1000)
    else ctl.abort()
  }, waitSec * 1000)
  const late = () => new Error(`${name}から${waitSec < 60 ? `${waitSec}秒` : `${waitSec / 60}分`}待っても応答がありませんでした（通信の状態を確認して、もう一度試してください）`)
  try {
    let r: Response
    try { r = await fetch(url, { ...init, signal: ctl.signal }) } catch { throw ctl.signal.aborted ? late() : new Error(`${name}につながりませんでした（通信の状態を確認してください）`) }
    try { return { r, j: await r.json() } } catch { throw ctl.signal.aborted ? late() : new Error(`${name} HTTP ${r.status}：応答を読み取れませんでした`) }
  } finally { clearTimeout(timer) }
}

export async function gsiGeocode(address: string): Promise<{ title: string; coord: LatLng }[]> {
  const { r, j } = await request('国土地理院 住所検索', `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(address)}`)
  if (!r.ok) throw new Error(`国土地理院 住所検索 HTTP ${r.status}`)
  return (j as { geometry: { coordinates: [number, number] }; properties: { title: string } }[]).map(f => ({ title: f.properties.title, coord: { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] } }))
}

/** Places Text Search。fieldMask で料金区分が決まる（places.id のみなら無料枠無制限） */
export async function placesTextSearch(s: Settings, query: string, center: LatLng, radiusM: number, fieldMask = 'places.id') {
  const { r, j } = await request('Places', 'https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': s.googleKey, 'X-Goog-FieldMask': fieldMask },
    body: JSON.stringify({
      textQuery: query, languageCode: 'ja', regionCode: 'JP',
      locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: radiusM } },
    }),
  })
  if (!r.ok) throw new Error(`Places HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  return j as { places?: unknown[] }
}

export async function routesCompute(s: Settings, a: LatLng, b: LatLng, mode: 'WALK' | 'DRIVE' | 'TRANSIT') {
  const { r, j } = await request('Routes', 'https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': s.googleKey, 'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters' },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: a.lat, longitude: a.lng } } },
      destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } },
      travelMode: mode, languageCode: 'ja',
    }),
  })
  if (!r.ok) throw new Error(`Routes HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  return j as { routes?: { duration: string; distanceMeters: number }[] }
}

export async function claudeMessage(s: Settings, prompt: string, maxTokens = 64) {
  const { r, j } = await request('Claude', 'https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-api-key': s.anthropicKey, 'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model: s.claudeModel, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
  }, CLAUDE_WAIT_SEC)
  if (!r.ok) throw new Error(`Claude HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  return j as { content: { type: string; text?: string }[]; usage: { input_tokens: number; output_tokens: number } }
}

export interface RakutenHotel { hotelNo: number; hotelName: string; hotelMinCharge?: number; planListUrl?: string; hotelInformationUrl?: string }

export async function rakutenVacant(s: Settings, c: LatLng, radiusKm: number, checkin: string, checkout: string, adults = 1) {
  const p = new URLSearchParams({
    applicationId: s.rakutenAppId, accessKey: s.rakutenAccessKey, format: 'json', formatVersion: '2',
    datumType: '1', latitude: String(c.lat), longitude: String(c.lng), searchRadius: String(Math.min(3, Math.max(0.1, radiusKm))),
    checkinDate: checkin, checkoutDate: checkout, adultNum: String(adults), hits: '30',
  })
  const { r, j } = await request('楽天', `https://openapi.rakuten.co.jp/engine/api/Travel/VacantHotelSearch/20170426?${p}`)
  if (r.status === 404) return { hotels: [] as RakutenHotel[], raw: j }
  if (!r.ok) throw new Error(`楽天 HTTP ${r.status}: ${j?.error_description ?? j?.error ?? ''}`)
  const hotels: RakutenHotel[] = (j.hotels ?? []).map((h: unknown[]) => (h as { hotelBasicInfo?: RakutenHotel }[])[0]?.hotelBasicInfo).filter(Boolean)
  return { hotels, raw: j }
}

// ---- 段階1以降で使う呼び出し ----

/** プラン作成時の候補。Google由来なので保存しない（メモリ上だけで使う） */
export interface Candidate {
  id: string
  name: string
  location: LatLng
  address?: string
  type?: string
  typeLabel?: string
  rating?: number
  ratingCount?: number
  priceLevel?: string
  periods?: OpenPeriod[]
  weekdayText?: string[]
  mapsUri?: string
  /** 写真（Googleの写真。表示時は投稿者名を必ず添える。保存しない） */
  photos?: { name: string; author?: string; authorUri?: string }[]
}
export interface OpenPeriod { open: { day: number; hour: number; minute: number }; close?: { day: number; hour: number; minute: number } }

const CANDIDATE_MASK = [
  'places.id', 'places.displayName', 'places.location', 'places.formattedAddress', 'places.primaryType',
  'places.primaryTypeDisplayName', 'places.rating', 'places.userRatingCount', 'places.priceLevel',
  'places.regularOpeningHours', 'places.googleMapsUri', 'places.photos',
].join(',')

interface RawPlace {
  id: string; displayName?: { text: string }; location?: { latitude: number; longitude: number }
  formattedAddress?: string; primaryType?: string; primaryTypeDisplayName?: { text: string }
  rating?: number; userRatingCount?: number; priceLevel?: string
  regularOpeningHours?: { periods?: OpenPeriod[]; weekdayDescriptions?: string[] }; googleMapsUri?: string
  photos?: { name: string; authorAttributions?: { displayName?: string; uri?: string }[] }[]
}
const toCandidate = (p: RawPlace): Candidate => ({
  id: p.id, name: p.displayName?.text ?? '(名称不明)',
  location: { lat: p.location?.latitude ?? 0, lng: p.location?.longitude ?? 0 },
  address: p.formattedAddress, type: p.primaryType, typeLabel: p.primaryTypeDisplayName?.text,
  rating: p.rating, ratingCount: p.userRatingCount, priceLevel: p.priceLevel,
  periods: p.regularOpeningHours?.periods, weekdayText: p.regularOpeningHours?.weekdayDescriptions, mapsUri: p.googleMapsUri,
  photos: p.photos?.slice(0, 3).map(x => ({ name: x.name, author: x.authorAttributions?.[0]?.displayName, authorUri: x.authorAttributions?.[0]?.uri })),
})

/** 営業時間・評価を含む検索（Enterprise料金：月1,000件まで無料） */
export async function placesCandidates(s: Settings, query: string, center: LatLng, radiusM: number, max = 10, includedType?: string): Promise<Candidate[]> {
  const { r, j } = await request('Places', 'https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': s.googleKey, 'X-Goog-FieldMask': CANDIDATE_MASK },
    body: JSON.stringify({
      textQuery: query, languageCode: 'ja', regionCode: 'JP', pageSize: max,
      ...(includedType ? { includedType, strictTypeFiltering: true } : {}),
      locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: Math.min(50000, radiusM) } },
    }),
  })
  if (!r.ok) throw new Error(`Places HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  return ((j.places ?? []) as RawPlace[]).map(toCandidate)
}

/** 駅名・施設名で地点を探す（出発地点用。Pro料金：月5,000件まで無料） */
/** 範囲の中だけを探す（locationBias と違い、範囲の外の同名の場所は返らない）。玄関口の自動選択に使う */
export async function placesWithin(s: Settings, query: string, center: LatLng, radiusKm: number, includedType?: string) {
  const dLat = radiusKm / 111, dLng = radiusKm / (111 * Math.cos(center.lat * Math.PI / 180))
  const { r, j } = await request('Places', 'https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': s.googleKey, 'X-Goog-FieldMask': 'places.id,places.displayName,places.location,places.formattedAddress,places.types' },
    body: JSON.stringify({
      textQuery: query, languageCode: 'ja', regionCode: 'JP', pageSize: 10,
      ...(includedType ? { includedType, strictTypeFiltering: true } : {}),
      locationRestriction: { rectangle: { low: { latitude: center.lat - dLat, longitude: center.lng - dLng }, high: { latitude: center.lat + dLat, longitude: center.lng + dLng } } },
    }),
  })
  if (!r.ok) throw new Error(`Places HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  return ((j.places ?? []) as RawPlace[]).map(toCandidate)
}
export async function placesLocate(s: Settings, query: string, center: LatLng, radiusM: number) {
  const { r, j } = await request('Places', 'https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': s.googleKey, 'X-Goog-FieldMask': 'places.id,places.displayName,places.location,places.formattedAddress' },
    body: JSON.stringify({ textQuery: query, languageCode: 'ja', regionCode: 'JP', pageSize: 5, locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: Math.min(50000, radiusM) } } }),
  })
  if (!r.ok) throw new Error(`Places HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  return ((j.places ?? []) as RawPlace[]).map(toCandidate)
}

/** 1か所の詳細（表示用。保存しない） */
export async function placeDetails(s: Settings, placeId: string, mask = 'id,displayName,location,formattedAddress,regularOpeningHours,rating,userRatingCount,googleMapsUri,primaryTypeDisplayName,priceLevel,photos'): Promise<Candidate> {
  const { r, j } = await request('Places', `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=ja`, {
    headers: { 'X-Goog-Api-Key': s.googleKey, 'X-Goog-FieldMask': mask },
  })
  if (!r.ok) throw new Error(`Places HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  return toCandidate(j as RawPlace)
}

export interface RouteResult { minutes: number; meters: number; polyline?: string }

export async function routeBetween(s: Settings, a: LatLng, b: LatLng, mode: 'WALK' | 'DRIVE'): Promise<RouteResult | null> {
  const { r, j } = await request('Routes', 'https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': s.googleKey, 'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline' },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: a.lat, longitude: a.lng } } },
      destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } },
      travelMode: mode, languageCode: 'ja',
    }),
  })
  if (!r.ok) throw new Error(`Routes HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  const x = j.routes?.[0]
  if (!x) return null
  return { minutes: Math.round(parseInt(x.duration) / 60), meters: x.distanceMeters ?? 0, polyline: x.polyline?.encodedPolyline }
}

export interface ClaudeUsage { input: number; output: number; searches: number }

/** JSONだけを返させる。web検索を使う場合は maxSearches > 0 */
const webSearchTool = (n: number) => ({ type: 'web_search_20250305', name: 'web_search', max_uses: n, user_location: { type: 'approximate', country: 'JP', timezone: 'Asia/Tokyo' } })

export interface JsonTool { name: string; description: string; input_schema: Record<string, unknown> }

async function callClaude(s: Settings, body: Record<string, unknown>) {
  const { r, j } = await request('Claude', 'https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-api-key': s.anthropicKey, 'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(body),
  }, CLAUDE_WAIT_SEC)
  if (!r.ok) throw new Error(`Claude HTTP ${r.status}: ${j?.error?.message ?? ''}`)
  return j as ClaudeResp
}

type ClaudeResp = { content?: { type: string; text?: string; name?: string; input?: unknown; content?: { url?: string }[] }[]; stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number; server_tool_use?: { web_search_requests?: number } } }

/** サーバー側の道具（ウェブ検索）が長引くと pause_turn で一度返ってくるので、続きを頼んで1つの返答にまとめる */
async function callClaudeAll(s: Settings, body: Record<string, unknown>, onEach: (j: ClaudeResp) => void): Promise<ClaudeResp> {
  let j = await callClaude(s, body)
  onEach(j)
  const content = [...(j.content ?? [])]
  for (let k = 0; k < 3 && j.stop_reason === 'pause_turn'; k++) {
    const msgs = [...(body.messages as unknown[]), { role: 'assistant', content: j.content }]
    j = await callClaude(s, { ...body, messages: msgs })
    onEach(j)
    content.push(...(j.content ?? []))
  }
  return { ...j, content }
}

/**
 * JSONを返させる。
 * - tool を渡すと、その道具を必ず使わせ、引数（決まった形のJSON）として受け取る（形が崩れない）
 * - web検索を使う場合（maxSearches > 0）は文章からJSONを取り出し、取り出せなければ「JSONだけで出し直して」ともう一度頼む
 */
export async function claudeJSON<T>(s: Settings, system: string, user: string, opts: { maxTokens?: number; maxSearches?: number; tool?: JsonTool; onUsage?: (u: ClaudeUsage) => void } = {}): Promise<{ data: T; usage: ClaudeUsage; sources: string[] }> {
  const usage: ClaudeUsage = { input: 0, output: 0, searches: 0 }
  const addUsage = (j: ClaudeResp) => {
    const u = { input: j.usage?.input_tokens ?? 0, output: j.usage?.output_tokens ?? 0, searches: j.usage?.server_tool_use?.web_search_requests ?? 0 }
    usage.input += u.input; usage.output += u.output; usage.searches += u.searches
    opts.onUsage?.(u)
  }
  const body: Record<string, unknown> = { model: s.claudeModel, max_tokens: opts.maxTokens ?? 8000, system, messages: [{ role: 'user', content: user }] }
  if (opts.tool) {
    // 道具の使用を強制する指定（tool_choice: tool）は、モデルによっては使えない（2026-11-12 実測：claude-sonnet-5-5 で 400）。
    // そのため「自動」にして、指示で必ず使わせる。使われなかったときは文章からの読み取りに回す
    body.tools = opts.maxSearches ? [webSearchTool(opts.maxSearches), opts.tool] : [opts.tool]
    body.tool_choice = { type: 'auto' }
    body.system = `${system}\n- 必ず ${opts.tool.name} を1回だけ呼んで結果を提出する。文章では答えない`
    const j = await callClaudeAll(s, body, addUsage)
    const t = (j.content ?? []).find(b => b.type === 'tool_use' && b.name === opts.tool!.name)
    const srcs = (j.content ?? []).filter(b => b.type === 'web_search_tool_result').flatMap(b => (Array.isArray(b.content) ? b.content : []).map(c => c.url ?? '')).filter(Boolean)
    if (t && j.stop_reason === 'max_tokens') throw new Error('Claudeの返答が長さの上限で途中で切れました。もう一度試すか、日数や希望を減らしてください')
    // 配列のはずの項目が配列でない（欠けている）引数は使わず、下の出し直しへ回す
    const props = (opts.tool.input_schema.properties ?? {}) as Record<string, { type?: string }>
    const input = t?.input as Record<string, unknown> | undefined
    if (input && ((opts.tool.input_schema.required ?? []) as string[]).every(k => props[k]?.type !== 'array' || Array.isArray(input[k]))) return { data: input as T, usage, sources: srcs }
    const text0 = (j.content ?? []).filter(b => b.type === 'text').map(b => b.text ?? '').join('')
    try { return { data: extractJSON<T>(text0), usage, sources: [] } } catch { /* 下の出し直しへ */ }
    return repair(text0, j.stop_reason, [])
  }
  if (opts.maxSearches) body.tools = [webSearchTool(opts.maxSearches)]
  const j = await callClaudeAll(s, body, addUsage)
  const blocks = j.content ?? []
  const text = blocks.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
  const sources = blocks.filter(b => b.type === 'web_search_tool_result').flatMap(b => (Array.isArray(b.content) ? b.content : []).map(c => c.url ?? '')).filter(Boolean)
  try {
    return { data: extractJSON<T>(text), usage, sources }
  } catch {
    return repair(text, j.stop_reason, sources)
  }

  // 文章が混ざってJSONを取り出せなかったとき：同じ内容をJSONだけで出し直してもらう（検索も道具も使わない）
  async function repair(text: string, stop: string | undefined, sources: string[]): Promise<{ data: T; usage: ClaudeUsage; sources: string[] }> {
    const shape = opts.tool ? `\n形：${JSON.stringify(opts.tool.input_schema)}` : ''
    const j2 = await callClaude(s, { model: s.claudeModel, max_tokens: opts.maxTokens ?? 8000, system, messages: [
      { role: 'user', content: user },
      { role: 'assistant', content: text || '（返答なし）' },
      { role: 'user', content: `上の返答の内容を、JSONだけで出し直してください。説明文やコードブロックの印は付けないでください。${shape}` },
    ] })
    addUsage(j2)
    const text2 = (j2.content ?? []).filter(b => b.type === 'text').map(b => b.text ?? '').join('')
    try { return { data: extractJSON<T>(text2), usage, sources } } catch {
      throw new Error(`Claudeの返答からJSONを読み取れませんでした（終了理由：${stop ?? '不明'}、返答の冒頭：${text.slice(0, 80).replace(/\s+/g, ' ')}…）`)
    }
  }
}

export function extractJSON<T>(text: string): T {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const src = fence ? fence[1] : text
  const i = Math.min(...['{', '['].map(c => { const k = src.indexOf(c); return k < 0 ? Infinity : k }))
  const close = src[i] === '[' ? ']' : '}'
  const k = src.lastIndexOf(close)
  if (!isFinite(i) || k < i) throw new Error('Claudeの返答からJSONを読み取れませんでした')
  return JSON.parse(src.slice(i, k + 1)) as T
}

/** Places の写真のURL（Place Photos：月1,000件まで無料、超えると1,000件あたり$7）。キーはウェブサイト制限付き */
export const photoUrl = (key: string, name: string, w = 400) => `https://places.googleapis.com/v1/${name}/media?maxWidthPx=${w}&key=${encodeURIComponent(key)}`
