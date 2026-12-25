import type { Leg, Stop } from '../types'

export const KIND: Record<Stop['kind'], string> = { sight: '名所', meal: '食事', cafe: 'カフェ', shop: '買い物', other: 'その他', lodging: '宿' }
export const LEGMODE: Record<Leg['mode'], string> = { walk: '徒歩', car: '車', train: '公共交通' }
