import { Analytics } from '@vercel/analytics/react'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { MapContainer, GeoJSON, ZoomControl } from 'react-leaflet'
import type { Layer, LeafletMouseEvent, PathOptions } from 'leaflet'
import L from 'leaflet'
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts'
import type { GeoJsonObject, Feature } from 'geojson'

// ── Types ─────────────────────────────────────────────────────────────────
interface CrimeGroupMeta {
  key: string; label: string; color: string; codes: string[]
  crimeNames: { code: string; label: string }[]
}
interface PeriodData {
  total: number; rate: number; groups: Record<string, number>
}
interface CountyData {
  name: string; population: number; periods: Record<string, PeriodData>
}
interface CountiesJson {
  updated: string; groups: CrimeGroupMeta[]; counties: CountyData[]
}

// ── Colour scale (low = dark slate, mid = amber, high = red) ──────────────
function crimeColor(rate: number, maxRate: number): string {
  if (rate === 0) return '#1e1e2e'
  const t = Math.min(rate / (maxRate * 0.75), 1)
  if (t < 0.35) {
    const s = t / 0.35
    return `rgb(${Math.round(30 + s * 150)},${Math.round(40 + s * 90)},${Math.round(50 - s * 30)})`
  } else if (t < 0.7) {
    const s = (t - 0.35) / 0.35
    return `rgb(${Math.round(180 + s * 40)},${Math.round(130 - s * 70)},${Math.round(20)})`
  } else {
    const s = (t - 0.7) / 0.3
    return `rgb(${Math.round(220 + s * 19)},${Math.round(60 - s * 60)},${Math.round(20 - s * 10)})`
  }
}

// ── Period helpers ────────────────────────────────────────────────────────
function sumAnnual(periods: Record<string, PeriodData>, year: number): PeriodData {
  const qs = ['Q1', 'Q2', 'Q3', 'Q4'].map(q => `${year}${q}`)
  let total = 0; const groups: Record<string, number> = {}; let rateSum = 0; let rateCount = 0
  for (const q of qs) {
    const d = periods[q]; if (!d) continue
    total += d.total; rateSum += d.rate; rateCount++
    for (const [g, v] of Object.entries(d.groups)) groups[g] = (groups[g] ?? 0) + v
  }
  return { total, rate: rateCount > 0 ? Math.round(rateSum / rateCount * 10) / 10 : 0, groups }
}

// Average rate over a range of years
function avgRate(periods: Record<string, PeriodData>, fromYear: number, toYear: number): number {
  let sum = 0; let count = 0
  for (let y = fromYear; y <= toYear; y++) {
    const d = sumAnnual(periods, y)
    if (d.total > 0) { sum += d.rate; count++ }
  }
  return count > 0 ? sum / count : 0
}

const RECENT_YEARS = Array.from({ length: 10 }, (_, i) => 2016 + i)
function fmt(n: number) { return n.toLocaleString('en-IE') }

// ── App ───────────────────────────────────────────────────────────────────
export default function App() {
  const [data, setData] = useState<CountiesJson | null>(null)
  const [geoJson, setGeoJson] = useState<GeoJsonObject | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [year, setYear] = useState<number>(2025)
  const [showPanel, setShowPanel] = useState(false)
  const [showRankings, setShowRankings] = useState(false)
  const [rankSort, setRankSort] = useState<'rate' | 'total'>('rate')
  const geoJsonRef = useRef<L.GeoJSON | null>(null)

  // ── Load data ─────────────────────────────────────────────────────────
  useEffect(() => {
    Promise.all([
      fetch('/data/counties.json').then(r => r.json()),
      fetch('/data/counties.geojson').then(r => r.json()),
    ]).then(([d, geo]) => {
      setData(d as CountiesJson)
      setGeoJson(geo as GeoJsonObject)
    })
  }, [])

  // ── URL sync: read on data load ────────────────────────────────────────
  useEffect(() => {
    if (!data) return
    const params = new URLSearchParams(window.location.search)
    const urlYear = params.get('year')
    const urlCounty = params.get('county')
    if (urlYear) setYear(Math.max(2003, Math.min(2025, +urlYear)))
    if (urlCounty) {
      const found = data.counties.find(c => c.name === urlCounty)
      if (found) { setSelected(urlCounty); setShowPanel(true) }
    }
  }, [data])

  // ── URL sync: write on change ─────────────────────────────────────────
  useEffect(() => {
    const params = new URLSearchParams()
    params.set('year', year.toString())
    if (selected) params.set('county', selected)
    window.history.replaceState({}, '', `${window.location.pathname}?${params.toString()}`)
  }, [selected, year])

  const countyStats = useMemo(() => {
    if (!data) return new Map<string, PeriodData>()
    const map = new Map<string, PeriodData>()
    for (const county of data.counties) map.set(county.name, sumAnnual(county.periods, year))
    return map
  }, [data, year])

  const maxRate = useMemo(() => {
    let m = 0; countyStats.forEach(d => { if (d.rate > m) m = d.rate }); return m || 1
  }, [countyStats])

  const selectedCounty = useMemo(
    () => data?.counties.find(c => c.name === selected) ?? null,
    [data, selected]
  )

  const rankings = useMemo(() => {
    return [...(data?.counties ?? [])]
      .map(c => ({ name: c.name, ...(countyStats.get(c.name) ?? { total: 0, rate: 0, groups: {} }) }))
      .sort((a, b) => rankSort === 'rate' ? b.rate - a.rate : b.total - a.total)
  }, [data, countyStats, rankSort])

  const handleSelect = useCallback((county: string) => {
    setSelected(county); setShowPanel(true); setShowRankings(false)
  }, [])

  const styleFeature = useCallback((feature?: Feature): PathOptions => {
    const county = (feature?.properties as { county?: string })?.county ?? ''
    const rate = countyStats.get(county)?.rate ?? 0
    const isSel = county === selected
    return {
      fillColor: crimeColor(rate, maxRate),
      fillOpacity: 0.9,
      color: isSel ? '#f59e0b' : '#1e293b',
      weight: isSel ? 2.5 : 0.7,
      opacity: 1,
    }
  }, [countyStats, maxRate, selected])

  const onEachFeature = useCallback((feature: Feature, layer: Layer) => {
    const county = (feature.properties as { county?: string })?.county ?? ''
    const stats = countyStats.get(county)
    layer.on({
      click: (e: LeafletMouseEvent) => { e.originalEvent.stopPropagation(); handleSelect(county) },
      mouseover: (e: LeafletMouseEvent) => {
        (e.target as L.Path).setStyle({ color: '#f59e0b', weight: 2, opacity: 1 });
        (e.target as L.Path).bringToFront()
        ;(layer as L.Path).bindTooltip(
          `<div style="background:#1e1e2e;border:1px solid #334155;border-radius:8px;padding:10px 14px;color:#e2e8f0;font-size:13px;min-width:160px;pointer-events:none">
            <div style="font-weight:700;font-size:14px;margin-bottom:4px">${county}</div>
            <div style="color:#94a3b8;margin-bottom:2px">${stats?.total ? fmt(stats.total) : '—'} incidents</div>
            <div style="color:#f59e0b;font-weight:600">${stats?.rate?.toFixed(1) ?? '—'} per 100k</div>
          </div>`,
          { permanent: false, sticky: true, className: 'crime-tooltip', offset: [14, 0] }
        ).openTooltip()
      },
      mouseout: (e: LeafletMouseEvent) => {
        const l = e.target as L.Path
        if (county !== selected) l.setStyle({ color: '#1e293b', weight: 0.7 })
        ;(layer as L.Path).closeTooltip()
      },
    })
  }, [countyStats, selected, handleSelect])

  const trendData = useMemo(() => {
    if (!selectedCounty) return []
    return RECENT_YEARS.map(y => {
      const d = sumAnnual(selectedCounty.periods, y)
      return { year: y, rate: d.rate, total: d.total, ...d.groups }
    })
  }, [selectedCounty])

  useEffect(() => {
    geoJsonRef.current?.setStyle(styleFeature as (f?: Feature) => PathOptions)
  }, [styleFeature])

  // ── Share URL ─────────────────────────────────────────────────────────
  const shareUrl = useCallback(() => {
    navigator.clipboard.writeText(window.location.href).catch(() => {})
  }, [])

  if (!data || !geoJson) {
    return (
      <div className="flex items-center justify-center h-full bg-[#0a0a0f]">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm text-slate-400">Loading crime data...</p>
        </div>
      </div>
    )
  }

  const groups = data.groups

  // ── County detail panel content (shared mobile/desktop) ───────────────
  const CountyPanel = () => {
    if (!selectedCounty) return null
    const stats = sumAnnual(selectedCounty.periods, year)
    const prev = sumAnnual(selectedCounty.periods, year - 1)
    const delta = prev.total > 0
      ? Math.round(((stats.total - prev.total) / prev.total) * 100) : 0
    const avg5yr = avgRate(selectedCounty.periods, year - 5, year - 1)
    const trendVs5yr = avg5yr > 0
      ? Math.round(((stats.rate - avg5yr) / avg5yr) * 100) : 0
    const topGroup = Object.entries(stats.groups).sort((a, b) => b[1] - a[1])[0]
    const topMeta = groups.find(g => g.key === topGroup?.[0])
    const rank = rankings.findIndex(r => r.name === selected) + 1

    return (
      <>
        {/* Header */}
        <div className="px-4 pt-4 pb-3 border-b border-slate-800 flex items-start justify-between sticky top-0 bg-[#0d0d16] z-10">
          <div>
            <h2 className="font-bold text-base text-white">{selectedCounty.name}</h2>
            <p className="text-[10px] text-slate-500">Pop. {fmt(selectedCounty.population)} · #{rank} nationally</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={shareUrl}
              title="Copy share link"
              className="text-slate-500 hover:text-amber-400 text-sm transition-colors w-6 h-6 flex items-center justify-center rounded hover:bg-slate-800"
            >
              🔗
            </button>
            <button onClick={() => setShowPanel(false)}
              className="text-slate-600 hover:text-slate-300 text-lg leading-none transition-colors w-6 h-6 flex items-center justify-center rounded hover:bg-slate-800">
              ×
            </button>
          </div>
        </div>

        {/* Key stats */}
        <div className="grid grid-cols-2 gap-2 p-3 border-b border-slate-800">
          <div className="bg-slate-900/60 rounded-lg p-3 border border-slate-800">
            <p className="text-[10px] text-slate-500 mb-1 uppercase tracking-wider">Total {year}</p>
            <p className="text-lg font-bold text-white">{fmt(stats.total)}</p>
            <p className={`text-[10px] font-semibold mt-0.5 ${delta > 5 ? 'text-red-400' : delta < -5 ? 'text-green-400' : 'text-slate-500'}`}>
              {delta > 0 ? '▲' : delta < 0 ? '▼' : '→'} {Math.abs(delta)}% vs {year - 1}
            </p>
          </div>
          <div className="bg-slate-900/60 rounded-lg p-3 border border-slate-800">
            <p className="text-[10px] text-slate-500 mb-1 uppercase tracking-wider">Per 100k</p>
            <p className="text-lg font-bold text-amber-400">{stats.rate.toFixed(1)}</p>
            <p className={`text-[10px] font-semibold mt-0.5 ${
              trendVs5yr > 10 ? 'text-red-400' :
              trendVs5yr < -10 ? 'text-green-400' : 'text-slate-500'
            }`}>
              {trendVs5yr > 0 ? '▲' : trendVs5yr < 0 ? '▼' : '→'} {Math.abs(trendVs5yr)}% vs 5yr avg
            </p>
          </div>
        </div>

        {/* Top crime */}
        {topMeta && (
          <div className="mx-3 mt-3 p-3 rounded-lg border border-slate-800 bg-slate-900/40">
            <p className="text-[10px] text-slate-500 mb-1.5 uppercase tracking-wider">Most common</p>
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: topMeta.color }} />
              <span className="text-sm font-semibold text-white">{topMeta.label}</span>
              <span className="ml-auto text-xs text-slate-400 font-mono">{fmt(topGroup[1])}</span>
            </div>
          </div>
        )}

        {/* Crime breakdown bars */}
        <div className="px-3 py-3 border-b border-slate-800 mt-1">
          <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-2.5 font-medium">Breakdown {year}</p>
          {groups.map(g => {
            const val = stats.groups[g.key] ?? 0
            const pct = stats.total > 0 ? val / stats.total : 0
            return (
              <div key={g.key} className="mb-2">
                <div className="flex justify-between mb-0.5">
                  <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: g.color }} />
                    {g.label}
                  </span>
                  <span className="text-[11px] text-slate-500 font-mono">{fmt(val)}</span>
                </div>
                <div className="h-1 bg-slate-800 rounded-full overflow-hidden">
                  <div className="h-full rounded-full" style={{ width: `${pct * 100}%`, background: g.color }} />
                </div>
              </div>
            )
          })}
        </div>

        {/* Trend charts */}
        <div className="px-3 py-3 border-b border-slate-800">
          <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-2 font-medium">Total Incidents (2016–2025)</p>
          <ResponsiveContainer width="100%" height={110}>
            <LineChart data={trendData} margin={{ top: 4, right: 4, bottom: 0, left: -24 }}>
              <CartesianGrid strokeDasharray="2 4" stroke="#1e293b" />
              <XAxis dataKey="year" tick={{ fill: '#475569', fontSize: 9 }} tickLine={false} />
              <YAxis tick={{ fill: '#475569', fontSize: 9 }} tickLine={false} axisLine={false} />
              <Tooltip
                contentStyle={{ background: '#1e1e2e', border: '1px solid #334155', borderRadius: 6, fontSize: 11, padding: '6px 10px' }}
                labelStyle={{ color: '#e2e8f0' }}
                formatter={(v: unknown) => [fmt(Number(v)), 'Incidents']}
              />
              <Line type="monotone" dataKey="total" stroke="#f59e0b" strokeWidth={2} dot={false} activeDot={{ r: 3 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div className="px-3 py-3">
          <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-2 font-medium">Rate per 100k Population</p>
          <ResponsiveContainer width="100%" height={100}>
            <LineChart data={trendData} margin={{ top: 4, right: 4, bottom: 0, left: -24 }}>
              <CartesianGrid strokeDasharray="2 4" stroke="#1e293b" />
              <XAxis dataKey="year" tick={{ fill: '#475569', fontSize: 9 }} tickLine={false} />
              <YAxis tick={{ fill: '#475569', fontSize: 9 }} tickLine={false} axisLine={false} />
              <Tooltip
                contentStyle={{ background: '#1e1e2e', border: '1px solid #334155', borderRadius: 6, fontSize: 11, padding: '6px 10px' }}
                labelStyle={{ color: '#e2e8f0' }}
                formatter={(v: unknown) => [Number(v).toFixed(1), 'Per 100k']}
              />
              <Line type="monotone" dataKey="rate" stroke="#60a5fa" strokeWidth={2} dot={false} activeDot={{ r: 3 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </>
    )
  }

  return (
    <div className="flex h-full bg-[#0a0a0f] text-slate-200 overflow-hidden">

      {/* ── Left sidebar (desktop only) ───────────────────────────────── */}
      <aside className="hidden md:flex w-60 flex-shrink-0 flex-col border-r border-slate-800 bg-[#0d0d16] overflow-y-auto">

        {/* Logo / header */}
        <div className="px-4 pt-4 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2 mb-1">
            <div className="w-7 h-7 bg-red-600/20 rounded-lg flex items-center justify-center text-base">🚔</div>
            <div>
              <h1 className="font-bold text-sm text-white leading-tight">Ireland Crime Map</h1>
              <p className="text-[10px] text-slate-600">CSO · {data.updated.slice(0,10)}</p>
            </div>
          </div>
        </div>

        {/* Year slider */}
        <div className="px-4 py-3 border-b border-slate-800">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[10px] text-slate-500 uppercase tracking-wider font-medium">Year</span>
            <span className="text-amber-400 font-bold text-sm">{year}</span>
          </div>
          <input
            type="range" min={2003} max={2025} value={year}
            onChange={e => setYear(+e.target.value)}
            className="w-full h-1 accent-amber-500 cursor-pointer"
          />
          <div className="flex justify-between text-[9px] text-slate-600 mt-0.5">
            <span>2003</span><span>2025</span>
          </div>
        </div>

        {/* Crime type legend */}
        <div className="px-4 py-3 border-b border-slate-800">
          <span className="text-[10px] text-slate-500 uppercase tracking-wider font-medium block mb-2">Crime Categories</span>
          {groups.map(g => (
            <div key={g.key} className="flex items-center gap-2 mb-1.5">
              <span className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: g.color }} />
              <span className="text-xs text-slate-400">{g.label}</span>
            </div>
          ))}
        </div>

        {/* Rankings */}
        <div className="px-3 py-3 flex-1">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] text-slate-500 uppercase tracking-wider font-medium">Rankings</span>
            <button
              onClick={() => setRankSort(s => s === 'rate' ? 'total' : 'rate')}
              className="text-[10px] text-slate-600 hover:text-slate-400 border border-slate-700 rounded px-1.5 py-0.5 transition-colors"
            >
              {rankSort === 'rate' ? '/100k' : 'total'} ⇅
            </button>
          </div>
          {rankings.slice(0, 26).map((c, i) => (
            <button
              key={c.name}
              onClick={() => handleSelect(c.name)}
              className={`w-full flex items-center gap-1.5 px-2 py-1 rounded mb-0.5 text-left transition-all ${
                c.name === selected
                  ? 'bg-amber-500/15 border border-amber-500/25 text-white'
                  : 'hover:bg-slate-800/50 text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className={`text-[10px] w-4 text-center font-bold tabular-nums ${
                i === 0 ? 'text-red-400' : i === 1 ? 'text-orange-400' : i === 2 ? 'text-amber-500' : 'text-slate-700'
              }`}>{i + 1}</span>
              <span className="text-xs flex-1 truncate">{c.name}</span>
              <span className="text-[10px] font-mono text-slate-500">
                {rankSort === 'rate' ? c.rate?.toFixed(0) : ((c.total ?? 0) / 1000).toFixed(1) + 'k'}
              </span>
            </button>
          ))}
        </div>
      </aside>

      {/* ── Map ──────────────────────────────────────────────────────── */}
      <main className="flex-1 relative min-w-0">
        {/* Colour legend overlay */}
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[500] pointer-events-none select-none">
          <div className="flex items-center gap-3 bg-black/70 backdrop-blur-sm border border-slate-700/40 rounded-full px-4 py-1.5 shadow-xl">
            <span className="text-[11px] text-slate-500">Low</span>
            <div className="w-28 h-2 rounded-full" style={{
              background: 'linear-gradient(to right, #1e2a3a, #b46012, #ef4444)'
            }} />
            <span className="text-[11px] text-slate-500">High</span>
            <span className="text-[11px] text-amber-400 font-semibold">· per 100k</span>
          </div>
        </div>

        {/* Mobile: title badge */}
        <div className="md:hidden absolute top-3 left-3 z-[500]">
          <div className="flex items-center gap-1.5 bg-black/70 backdrop-blur-sm border border-slate-700/40 rounded-full px-3 py-1.5 shadow-xl">
            <span className="text-sm">🚔</span>
            <span className="text-[11px] text-white font-semibold">Ireland Crime Map</span>
          </div>
        </div>

        {/* Year badge (desktop only) */}
        <div className="hidden md:block absolute bottom-8 left-4 z-[500] pointer-events-none">
          <div className="text-4xl font-black text-white/10 select-none">{year}</div>
        </div>

        {/* Mobile: floating controls */}
        <div className="md:hidden absolute bottom-20 right-3 z-[500] flex flex-col gap-2">
          {/* Rankings button */}
          <button
            onClick={() => { setShowRankings(r => !r); setShowPanel(false) }}
            className="w-11 h-11 bg-[#0d0d16]/90 backdrop-blur-sm border border-slate-700 rounded-xl shadow-xl flex items-center justify-center text-slate-300 hover:text-white transition-colors"
            title="County rankings"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>
            </svg>
          </button>
        </div>

        {/* Mobile: year slider overlay */}
        <div className="md:hidden absolute bottom-4 left-3 right-16 z-[500]">
          <div className="bg-black/75 backdrop-blur-sm border border-slate-700/40 rounded-xl px-3 py-2 shadow-xl">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] text-slate-500 uppercase tracking-wider font-medium">Year</span>
              <span className="text-amber-400 font-bold text-sm">{year}</span>
            </div>
            <input
              type="range" min={2003} max={2025} value={year}
              onChange={e => setYear(+e.target.value)}
              className="w-full h-1 accent-amber-500 cursor-pointer"
            />
            <div className="flex justify-between text-[9px] text-slate-600 mt-0.5">
              <span>2003</span><span>2025</span>
            </div>
          </div>
        </div>

        <MapContainer
          center={[53.3, -8]}
          zoom={7}
          minZoom={6}
          maxZoom={10}
          zoomControl={false}
          style={{ height: '100%', width: '100%', background: '#0a0a0f' }}
        >
          <ZoomControl position="bottomright" />
          <GeoJSON
            key={`geo-${year}`}
            data={geoJson}
            style={styleFeature as (f?: Feature) => PathOptions}
            onEachFeature={onEachFeature}
            ref={geoJsonRef}
          />
        </MapContainer>
      </main>

      {/* ── Desktop: right detail panel ───────────────────────────────── */}
      {showPanel && selectedCounty && (
        <aside className="hidden md:flex w-72 flex-shrink-0 flex-col border-l border-slate-800 bg-[#0d0d16] overflow-y-auto">
          <CountyPanel />
        </aside>
      )}

      {/* ── Mobile: county bottom sheet ───────────────────────────────── */}
      {showPanel && selectedCounty && (
        <div className="md:hidden fixed inset-x-0 bottom-0 z-[600] bg-[#0d0d16] border-t border-slate-700 rounded-t-2xl shadow-2xl overflow-y-auto"
          style={{ maxHeight: '70vh' }}
        >
          {/* Drag handle */}
          <div className="flex justify-center pt-2 pb-1">
            <div className="w-10 h-1 bg-slate-700 rounded-full" />
          </div>
          <CountyPanel />
        </div>
      )}

      {/* ── Mobile: rankings bottom sheet ─────────────────────────────── */}
      {showRankings && (
        <>
          <div
            className="md:hidden fixed inset-0 z-[590] bg-black/40"
            onClick={() => setShowRankings(false)}
          />
          <div className="md:hidden fixed inset-x-0 bottom-0 z-[600] bg-[#0d0d16] border-t border-slate-700 rounded-t-2xl shadow-2xl overflow-y-auto"
            style={{ maxHeight: '70vh' }}
          >
            <div className="flex justify-center pt-2 pb-1">
              <div className="w-10 h-1 bg-slate-700 rounded-full" />
            </div>
            <div className="px-4 pt-2 pb-3">
              <div className="flex items-center justify-between mb-3">
                <span className="text-sm font-bold text-white">County Rankings — {year}</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setRankSort(s => s === 'rate' ? 'total' : 'rate')}
                    className="text-[10px] text-slate-600 hover:text-slate-400 border border-slate-700 rounded px-1.5 py-0.5 transition-colors"
                  >
                    {rankSort === 'rate' ? '/100k' : 'total'} ⇅
                  </button>
                  <button onClick={() => setShowRankings(false)} className="text-slate-500 text-xl leading-none">×</button>
                </div>
              </div>
              {rankings.slice(0, 26).map((c, i) => (
                <button
                  key={c.name}
                  onClick={() => handleSelect(c.name)}
                  className={`w-full flex items-center gap-2 px-2 py-2 rounded mb-1 text-left transition-all ${
                    c.name === selected
                      ? 'bg-amber-500/15 border border-amber-500/25 text-white'
                      : 'hover:bg-slate-800/50 text-slate-400'
                  }`}
                >
                  <span className={`text-xs w-5 text-center font-bold tabular-nums ${
                    i === 0 ? 'text-red-400' : i === 1 ? 'text-orange-400' : i === 2 ? 'text-amber-500' : 'text-slate-600'
                  }`}>{i + 1}</span>
                  <span className="text-sm flex-1">{c.name}</span>
                  <span className="text-xs font-mono text-slate-400">
                    {rankSort === 'rate' ? `${c.rate?.toFixed(0)}/100k` : `${((c.total ?? 0) / 1000).toFixed(1)}k`}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      <Analytics />
    </div>
  )
}
