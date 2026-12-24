# 旅行プランナー

国内旅行の予定を作る個人用の Web アプリ（PWA）。Vite + React + TypeScript、地図は Google Maps、保存は IndexedDB。
決定事項・経緯・構成は HANDOFF.md、自動改修の記録は AUTO_IMPROVE.md。

## 開発
npm ci
npm run dev

## 確認
npm test        # 計算の部分のテスト（tests/。本物のAPIは呼ばない）
npm run lint
npm run build   # 型検査と組み立て。main に push すると Cloudflare Pages が同じコマンドで公開する

## 確認済みのこと（2026-11-09）
- Places API (New)・Routes API・Claude API・楽天 空室検索API はブラウザから直接呼べる（CORS可）
- 国土地理院 住所検索API（msearch.gsi.go.jp）で住所→座標が取れる
