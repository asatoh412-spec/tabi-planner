import type { KeyboardEvent } from 'react'

/** 入力欄の Enter。日本語の変換を確定する Enter は数えない（isComposing。Safari は確定後に keyCode 229 で届く） */
export const isEnter = (e: KeyboardEvent) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229
