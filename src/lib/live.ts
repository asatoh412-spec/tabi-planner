import { useEffect, useState } from 'react'
import { placeDetails, type Candidate } from '../api/clients'
import { currentGoogleKey, getSettings } from '../db'

// Google由来の情報はここ（メモリ）にだけ置く。ページを閉じれば消える。
const cache = new Map<string, Candidate>()
const pending = new Map<string, Promise<Candidate | null>>()

export const remember = (c: Candidate) => cache.set(c.id, c)

/** 写真のURLを作るためのキー（設定から読む） */
getSettings().catch(() => {})
export const googleKey = () => currentGoogleKey
export const peek = (id: string) => cache.get(id)

/** 使う人が希望に書いた言葉。圏外や電波の弱い所で Google の名前が取れないとき、代わりに出す（自分で書いたものなので、旅行と一緒に保存してある） */
const words = new Map<string, string>()
export const learnWords = (wishes: { text: string; placeId?: string }[]) => wishes.forEach(w => { if (w.placeId && w.text.trim()) words.set(w.placeId, w.text.trim()) })
export const wordOf = (id: string) => words.get(id)

export function fetchLive(id: string): Promise<Candidate | null> {
  if (cache.has(id)) return Promise.resolve(cache.get(id)!)
  if (!navigator.onLine) return Promise.resolve(null)
  if (!pending.has(id)) {
    // 終わったら pending から外す（成功は cache に入る）。外さないと、通信の失敗やキー未設定で一度 null になった場所を、ページを開いている間は取り直さなかった
    pending.set(id, getSettings().then(s => s.googleKey ? placeDetails(s, id) : null).then(c => { if (c) cache.set(id, c); return c }).catch(() => null).finally(() => pending.delete(id)))
  }
  return pending.get(id)!
}

/** 新しく取りに行かず、手元にあるもの（取っている途中のものは、その返事）だけを見る */
export const known = (id: string): Promise<Candidate | null> => Promise.resolve(cache.get(id) ?? pending.get(id) ?? null)

export function useLive(id: string | undefined): Candidate | null {
  const [c, setC] = useState<Candidate | null>(id ? cache.get(id) ?? null : null)
  useEffect(() => { if (id) fetchLive(id).then(setC) }, [id])
  return c
}
