import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import AreaPicker from './components/AreaPicker'
import ConditionsForm, { type Draft, type StartRequest } from './components/ConditionsForm'
import Generating, { type Unsaved } from './components/Generating'
import Settings from './components/Settings'
import TripView from './components/TripView'
import { clearDbProblem, dbProblem, deleteTrip, getSettings, getTrip, listAreas, listTrips, purgeExpiredGoogleCoords, saveTrip } from './db'
import TripCard from './components/TripCard'
const Records = lazy(() => import('./components/Records'))
import { chosen, draftHasInput } from './lib/draft'
import { canLeave } from './lib/leave'
import { BUILD, hardUpdate, latestBuild } from './lib/update'
import type { Conditions, MapArea, Trip } from './types'

type View =
  | { k: 'trips' } | { k: 'area'; fromForm?: boolean } | { k: 'settings' } | { k: 'records' }
  | { k: 'new'; initial?: Omit<Draft, 'withEvents'> & { withEvents?: boolean } }
  | { k: 'gen'; req: StartRequest } | { k: 'trip'; id: string }

/** 記録の画面は後から読み込むので、圏外や、新しい版に替わった直後は読み込めないことがある。そのままだと画面全体が白くなる */
class LoadGuard extends Component<{ children: ReactNode; making: boolean; unsaved: boolean }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed
      ? <section className="page"><p className="err">この画面を読み込めませんでした。圏外か、アプリが新しい版に替わったところです。つながる所で読み込み直してください。{this.props.making && '今はプランを作っています。読み込み直すと作りかけが消えるので、「旅行」の一覧に出てから押してください。'}{this.props.unsaved && 'まだ保存できていないプランがあります。読み込み直すと消えるので、先に「旅行」の一覧で保存してください。'}</p><button className="primary" onClick={() => location.replace('/?tab=records')}>読み込み直す</button></section>
      : this.props.children
  }
}

function Trips({ open, create, draft, resume, making, failed, unsaved, saveAgain }: { open: (id: string) => void; create: () => void; draft: Draft | null; resume: () => void; making: boolean; failed: string; unsaved: Unsaved[]; saveAgain: (u: Unsaved) => Promise<void> }) {
  const [trips, setTrips] = useState<Trip[] | null>(null) // null は読み込み前（まだ旅行が無いのとは分ける）
  const [areas, setAreas] = useState<MapArea[]>([])
  const [again, setAgain] = useState('') // 保存し直しても失敗したときの理由
  useEffect(() => { listAreas().then(setAreas) }, [])
  useEffect(() => { listTrips().then(t => setTrips(t.sort((a, b) => b.createdAt.localeCompare(a.createdAt)))) }, [])
  return (
    <section className="page">
      <h1>旅行一覧</h1>
      <div className="row">
        {draft && <button className="primary" onClick={resume}>入力中の旅行計画に戻る{draft.name ? `（${draft.name}）` : ''}</button>}
        <button className={draft ? '' : 'primary'} onClick={create}>新しい旅行</button>
      </div>
      {making && <p className="busy">プランを作っています。できたらこの一覧に出ます</p>}
      {failed && <p className="err">{failed}</p>}
      {unsaved.map(u => <div key={u.trip.id} className="box warn-box">
        <p>「{u.req.name}」のプランはできていますが、端末に保存できていません。空き容量を作ってから保存し直してください（アプリを閉じるか読み込み直すと消えます）。</p>
        <button className="primary" onClick={() => { setAgain(''); saveAgain(u).catch(e => setAgain((e as Error).message)) }}>もう一度保存する</button>
      </div>)}
      {again && <p className="err">{again}</p>}
      {trips?.length === 0 && !making && !unsaved.length && <p className="note">まだ旅行はありません。先に「設定」でAPIキーを入れてから、「新しい旅行」で行き先を地図か地名で選んでください。</p>}
      <ul className="trip-cards">
        {trips?.map(t => <TripCard key={t.id} trip={t} areas={areas} onOpen={() => open(t.id)} onDelete={async () => { if (confirm(`「${t.name}」を削除しますか`)) { await deleteTrip(t.id); setTrips(trips.filter(x => x.id !== t.id)) } }} />)}
      </ul>
    </section>
  )
}

export default function App() {
  const [view, setView] = useState<View>(() => (new URLSearchParams(location.search).get('tab') === 'records' ? { k: 'records' } : { k: 'trips' }))
  // 入力中の条件（範囲の指定に行って戻っても消えないように。端末にも控える）
  const [draft, setDraftState] = useState<Draft | null>(() => { try { const t = localStorage.getItem('tabi-draft'); return t ? JSON.parse(t) : null } catch { return null } })
  const setDraft = useCallback((d: Draft | null) => { setDraftState(d); try { if (d) localStorage.setItem('tabi-draft', JSON.stringify(d)); else localStorage.removeItem('tabi-draft') } catch { /* 保存できなくても続行 */ } }, [])
  const [online, setOnline] = useState(navigator.onLine)
  const [newer, setNewer] = useState(false)
  const [problem, setProblem] = useState(dbProblem)
  useEffect(() => { const f = () => setProblem(dbProblem); f(); addEventListener('tabi-db-problem', f); return () => removeEventListener('tabi-db-problem', f) }, [])
  // 新しい版が公開されていれば知らせる（起動時と、画面に戻ってきたとき）
  useEffect(() => {
    const check = () => latestBuild().then(b => setNewer(!!b && b !== BUILD))
    check()
    const onVis = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])
  useEffect(() => {
    purgeExpiredGoogleCoords()
    // ホーム画面に置けるアプリ（PWA）にするための Service Worker。ページは毎回ネットから取るので古い版は残らない（public/sw.js）
    navigator.serviceWorker?.register('/sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {})
    const on = () => setOnline(true), off = () => setOnline(false)
    addEventListener('online', on); addEventListener('offline', off)
    return () => { removeEventListener('online', on); removeEventListener('offline', off) }
  }, [])
  const onDone = useCallback((id: string) => setView({ k: 'trip', id }), [])
  // 作成中の条件（ほかの画面に移っても作成は続くので、一覧で知らせる）・その間の失敗の理由・一覧の読み直しの印
  const [making, setMaking] = useState<string[]>([])
  const [failed, setFailed] = useState('')
  const [rev, setRev] = useState(0)
  const onMaking = useCallback((req: StartRequest, on: boolean) => {
    const k = JSON.stringify(req.conditions)
    if (on) setFailed('')
    setMaking(ks => { if (on) return [...ks, k]; const i = ks.indexOf(k); return ks.filter((_, j) => j !== i) })
  }, [])
  // 入力中の条件は、旅行として保存できるまで消さない（失敗・キー未設定・再読み込みで入力し直しになるのを防ぐ）
  const onSaved = useCallback((req: StartRequest) => {
    setRev(n => n + 1)
    const same = (d: Draft | null) => !!d && JSON.stringify(d.conditions) === JSON.stringify(req.conditions)
    setDraftState(d => (same(d) ? null : d)) // 端末の控えが書けなくても、画面の控えは消す
    try { const t = localStorage.getItem('tabi-draft'); if (t && same(JSON.parse(t))) localStorage.removeItem('tabi-draft') } catch { /* 残っていても困らない */ }
  }, [])
  // 作成中にほかの画面へ移っている間に保存できなかった旅行（費用がかかっているので捨てず、一覧から保存し直せるようにする）
  const [unsaved, setUnsaved] = useState<Unsaved[]>([])
  const onUnsaved = useCallback((u: Unsaved) => setUnsaved(us => [...us, u]), [])
  const saveAgain = useCallback(async (u: Unsaved) => {
    await saveTrip(u.trip)
    setUnsaved(us => us.filter(x => x !== u))
    if (u.partial) setFailed(`「${u.req.name}」：${u.partial}`)
    onSaved(u.req)
  }, [onSaved])
  /** 入力中の控えが消える（next があれば、それに置き換わる）前に、中身があれば確かめる。続けてよければ true */
  const asking = useRef(false)
  async function mayDropDraft(next?: { name: string; conditions: Conditions }) {
    if (!draft) return true
    if (asking.current) return false
    asking.current = true
    try {
      const has = await Promise.all([getSettings(), listAreas(), listTrips()]).then(([s, a, t]) => draftHasInput(draft, s, a, t, next), () => true)
      const which = draft.name ? `（${draft.name}）` : ''
      return !has || confirm(`${making.includes(JSON.stringify(draft.conditions)) ? `いま作っている旅行${which}の、入力の控えが消えます（作れなかったときは、入力し直しになります）` : `入力中の旅行計画${which}が消えます`}。${next ? 'この旅行の条件に置き換えて' : '新しい旅行を始めて'}よいですか？`)
    } finally { asking.current = false }
  }
  const tab = view.k === 'new' || view.k === 'gen' || view.k === 'trip' ? 'trips' : view.k
  return (
    <div className="app">
      {newer && <div className="update-bar no-print">新しい版があります <button onClick={() => canLeave(true) && hardUpdate()}>更新する</button><span className="note">{unsaved.length ? '（まだ保存できていないプランは消えます。先に「旅行」の一覧で保存してください）' : '（キーや旅行は消えません）'}</span></div>}
      {!online && <div className="offline no-print">オフラインです（このアプリはオンラインで使います）</div>}
      {problem && <div className="err page no-print db-problem" role="alert">{problem} <button className="small" onClick={() => { clearDbProblem(); setProblem('') }}>閉じる</button></div>}
      <main>
        {view.k === 'trips' && <Trips key={rev} making={making.length > 0} failed={failed} unsaved={unsaved} saveAgain={saveAgain} open={id => setView({ k: 'trip', id })} create={async () => { if (!await mayDropDraft()) return; setFailed(''); setDraft(null); setView({ k: 'new', initial: undefined }) }} draft={draft && making.includes(JSON.stringify(draft.conditions)) ? null : draft /* 作成中のものを二重に作らないよう、終わるまで戻るボタンを出さない */} resume={() => setView({ k: 'new', initial: draft ?? undefined })} />}
        {view.k === 'new' && <ConditionsForm key={JSON.stringify(view.initial?.conditions ?? null).length} initial={view.initial ?? draft ?? undefined} onDraft={setDraft} onStart={req => setView({ k: 'gen', req })} />}
        {view.k === 'gen' && <Generating req={view.req} onDone={onDone} onSaved={onSaved} onMaking={onMaking} onFailed={setFailed} onUnsaved={onUnsaved} onCancel={() => setView({ k: 'new', initial: view.req })} />}
        {view.k === 'trip' && <TripView tripId={view.id} onBack={() => setView({ k: 'trips' })} onRegenerate={async (c, name) => { if (!await mayDropDraft({ name, conditions: c })) return; const t = await getTrip(view.id); setView({ k: 'new', initial: { name, conditions: c, from: t && chosen(t.name, t.conditions) } }) }} />}
        {view.k === 'area' && <AreaPicker onBack={view.fromForm || draft ? () => setView({ k: 'new', initial: draft ?? undefined }) : undefined}
          onSaved={draft ? a => setDraft({ ...draft, conditions: { ...draft.conditions, areaIds: [...new Set([...(draft.conditions.areaIds ?? []), a.id])] } }) : undefined} />}
        {view.k === 'settings' && <Settings />}
        {view.k === 'records' && <LoadGuard making={making.length > 0} unsaved={unsaved.length > 0}><Suspense fallback={<p className="note page">読み込んでいます…</p>}><Records /></Suspense></LoadGuard>}
      </main>
      <nav className="tabs no-print">
        {([['trips', '旅行'], ['records', '記録'], ['settings', '設定']] as const).map(([k, l]) =>
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => (k === view.k || canLeave()) && setView({ k } as View)}>{l}</button>)}
      </nav>
    </div>
  )
}
