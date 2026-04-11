/**
 * ie-crime-map ETL
 * Fetches CJQ06 (quarterly, 28 Garda Divisions × 85 crime types) from CSO PxStat
 * Fetches Ireland county GeoJSON from GADM
 * Outputs processed data to src/data/
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUT_DIR = path.resolve(__dirname, '../src/data')

const CSO_BASE = 'https://ws.cso.ie/public/api.restful/PxStat.Data.Cube_API'
const GADM_URL = 'https://geodata.ucdavis.edu/gadm/gadm4.1/json/gadm41_IRL_1.json'

// ── Crime category groupings (top-level CSO codes → 8 groups) ──────────────
export const CRIME_GROUPS: Record<string, { label: string; color: string; codes: string[] }> = {
  Violence: { label: 'Violent Crime', color: '#ef4444', codes: ['01', '02', '03', '05', '06'] },
  Property: { label: 'Property Crime', color: '#f97316', codes: ['07', '08', '12'] },
  Drugs: { label: 'Drug Offences', color: '#a855f7', codes: ['10'] },
  Fraud: { label: 'Fraud & Cybercrime', color: '#eab308', codes: ['09', '15'] },
  Weapons: { label: 'Weapons Offences', color: '#6366f1', codes: ['11'] },
  Traffic: { label: 'Road Traffic', color: '#06b6d4', codes: ['04', '14'] },
  PublicOrder: { label: 'Public Order', color: '#22c55e', codes: ['13'] },
  Other: { label: 'Other', color: '#6b7280', codes: ['16'] },
}

// TOP-LEVEL crime codes to use (prevents double-counting with sub-codes)
const TOP_LEVEL_CODES = new Set(Object.values(CRIME_GROUPS).flatMap(g => g.codes))

// ── Division → County mapping ─────────────────────────────────────────────
const DIVISION_TO_COUNTIES: Record<string, string[]> = {
  '11': ['Cavan', 'Monaghan'],
  '12': ['Donegal'],
  '13': ['Sligo', 'Leitrim'],
  '14': ['Louth'],
  '21': ['Clare'],
  '22': ['Mayo'],
  '23': ['Galway'],
  '24': ['Roscommon', 'Longford'],
  '31': ['Cork'],
  '32': ['Cork'],
  '33': ['Cork'],
  '34': ['Kerry'],
  '35': ['Limerick'],
  '41': ['Laois', 'Offaly'],
  '42': ['Meath'],
  '43': ['Wicklow'],
  '44': ['Westmeath'],
  '45': ['Kildare'],
  '51': ['Tipperary'],
  '52': ['Wexford'],
  '53': ['Kilkenny', 'Carlow'],
  '54': ['Waterford'],
  '61': ['Dublin'],
  '62': ['Dublin'],
  '63': ['Dublin'],
  '64': ['Dublin'],
  '65': ['Dublin'],
  '66': ['Dublin'],
}

// ── County populations (Census 2022) ─────────────────────────────────────
export const COUNTY_POPULATION: Record<string, number> = {
  Carlow: 61928, Cavan: 82678, Clare: 130027, Cork: 608617, Donegal: 168427,
  Dublin: 1458154, Galway: 286312, Kerry: 158268, Kildare: 246977, Kilkenny: 103529,
  Laois: 91527, Leitrim: 35087, Limerick: 208080, Longford: 46634, Louth: 143522,
  Mayo: 137240, Meath: 219034, Monaghan: 65656, Offaly: 82404, Roscommon: 70951,
  Sligo: 67634, Tipperary: 170628, Waterford: 119711, Westmeath: 95175,
  Wexford: 163262, Wicklow: 155699,
}

// ── Fetch helper ──────────────────────────────────────────────────────────
async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.json()
}

// ── Parse JSON-STAT 2.0 ───────────────────────────────────────────────────
interface JsonStat2 {
  id: string[]
  size: number[]
  value: (number | null)[]
  dimension: Record<string, {
    label: string
    category: { index: string[] | Record<string, number>; label: Record<string, string> }
  }>
}

function parseJsonStat(data: JsonStat2) {
  const dimValues: Record<string, string[]> = {}
  const dimLabels: Record<string, Record<string, string>> = {}
  for (const dimId of data.id) {
    const cat = data.dimension[dimId].category
    dimValues[dimId] = Array.isArray(cat.index) ? cat.index : Object.keys(cat.index)
    dimLabels[dimId] = cat.label
  }
  return { dims: data.id, sizes: data.size, dimValues, dimLabels, values: data.value }
}

function getValue(parsed: ReturnType<typeof parseJsonStat>, indices: number[]): number {
  let flatIndex = 0
  for (let i = 0; i < indices.length; i++) flatIndex = flatIndex * parsed.sizes[i] + indices[i]
  return parsed.values[flatIndex] ?? 0
}

function getGroup(crimeCode: string): string {
  for (const [group, { codes }] of Object.entries(CRIME_GROUPS)) {
    if (codes.includes(crimeCode)) return group
  }
  return 'Other'
}

// ── Main ──────────────────────────────────────────────────────────────────
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })

  console.log('📡 Fetching CJQ06 metadata...')
  const meta = await fetchJson(`${CSO_BASE}.ReadMetadata/CJQ06/JSON`) as Record<string, unknown>
  const updated = (meta.updated as string) ?? new Date().toISOString().slice(0, 10)
  console.log(`   Updated: ${updated}`)

  console.log('📡 Fetching CJQ06 full dataset (this may take 10-20s)...')
  const raw = await fetchJson(`${CSO_BASE}.ReadDataset/CJQ06/JSON-stat/2.0/en`) as JsonStat2
  const parsed = parseJsonStat(raw)

  const [, timeDim, divDim, crimeDim] = parsed.dims
  const periods = parsed.dimValues[timeDim]
  const divCodes = parsed.dimValues[divDim]
  const crimeCodes = parsed.dimValues[crimeDim]

  // "20031" → "2003Q1"
  const periodLabel = (p: string) => `${p.slice(0, 4)}Q${p.slice(4)}`

  const divLabels = parsed.dimLabels[divDim]
  const crimeLabels = parsed.dimLabels[crimeDim]
  const topCrimes = crimeCodes.filter(c => TOP_LEVEL_CODES.has(c))

  console.log(`   Periods: ${periods.length} | Divisions: ${divCodes.length} | Top-level crimes: ${topCrimes.length}`)

  // ── Per-division quarterly data ─────────────────────────────────────────
  type PeriodData = { total: number; groups: Record<string, number> }
  type DivisionOut = {
    code: string; name: string; counties: string[]
    periods: Record<string, PeriodData>
  }

  const divisions: DivisionOut[] = divCodes.map((divCode, dIdx) => {
    const periodData: Record<string, PeriodData> = {}
    for (let tIdx = 0; tIdx < periods.length; tIdx++) {
      const pl = periodLabel(periods[tIdx])
      let total = 0
      const groups: Record<string, number> = {}
      for (const g of Object.keys(CRIME_GROUPS)) groups[g] = 0
      for (const crimeCode of topCrimes) {
        const cIdx = crimeCodes.indexOf(crimeCode)
        const val = getValue(parsed, [0, tIdx, dIdx, cIdx])
        total += val
        groups[getGroup(crimeCode)] = (groups[getGroup(crimeCode)] ?? 0) + val
      }
      periodData[pl] = { total, groups }
    }
    return {
      code: divCode,
      name: divLabels[divCode].replace(' Garda Division', '').replace('D.M.R.', 'DMR'),
      counties: DIVISION_TO_COUNTIES[divCode] ?? [],
      periods: periodData,
    }
  })

  // ── Aggregate to counties ───────────────────────────────────────────────
  const allPeriodLabels = periods.map(periodLabel)
  const allCounties = Object.keys(COUNTY_POPULATION)
  const countyPeriods: Record<string, Record<string, PeriodData>> = {}

  for (const county of allCounties) {
    countyPeriods[county] = {}
    for (const p of allPeriodLabels) {
      const groups: Record<string, number> = {}
      for (const g of Object.keys(CRIME_GROUPS)) groups[g] = 0
      countyPeriods[county][p] = { total: 0, groups }
    }
  }

  for (const div of divisions) {
    const counties = div.counties
    if (!counties.length) continue
    // Count how many divisions map to this county (for Dublin/Cork where multiple divisions share)
    for (const [period, data] of Object.entries(div.periods)) {
      for (const county of counties) {
        if (!countyPeriods[county]) continue
        countyPeriods[county][period].total += Math.round(data.total / counties.length)
        for (const grp of Object.keys(CRIME_GROUPS)) {
          countyPeriods[county][period].groups[grp] =
            (countyPeriods[county][period].groups[grp] ?? 0) +
            Math.round((data.groups[grp] ?? 0) / counties.length)
        }
      }
    }
  }

  const countiesOut = allCounties.map(county => {
    const pop = COUNTY_POPULATION[county]
    const periodRates: Record<string, { total: number; rate: number; groups: Record<string, number> }> = {}
    for (const [p, d] of Object.entries(countyPeriods[county])) {
      periodRates[p] = {
        total: d.total,
        rate: pop > 0 ? Math.round((d.total / pop) * 100_000 * 10) / 10 : 0,
        groups: d.groups,
      }
    }
    return { name: county, population: pop, periods: periodRates }
  })

  // ── Crime group metadata ────────────────────────────────────────────────
  const crimeGroupMeta = Object.entries(CRIME_GROUPS).map(([key, { label, color, codes }]) => ({
    key, label, color, codes,
    crimeNames: codes.map(c => ({
      code: c,
      label: crimeLabels[c]?.replace(/ \(\w+\)$/, '') ?? c,
    })),
  }))

  // ── Fetch Ireland county GeoJSON ────────────────────────────────────────
  console.log('🗺️  Fetching Ireland county GeoJSON from GADM...')
  const geoRaw = await fetchJson(GADM_URL) as {
    features: Array<{ type: string; properties: Record<string, string>; geometry: unknown }>
  }

  // GADM quirk: Cork appears as "NA" — detect by elimination
  const knownNames = new Set(geoRaw.features.map(f => f.properties.NAME_1).filter(n => n !== 'NA'))
  const naFeatures = geoRaw.features.filter(f => f.properties.NAME_1 === 'NA')
  const missingCounties = Object.keys(COUNTY_POPULATION).filter(c => !knownNames.has(c))
  console.log(`   NA features: ${naFeatures.length}, missing counties: ${missingCounties.join(', ')}`)

  const countyGeo = {
    type: 'FeatureCollection',
    features: geoRaw.features
      .filter(f => COUNTY_POPULATION[f.properties.NAME_1] !== undefined || f.properties.NAME_1 === 'NA')
      .map((f, _, arr) => {
        let countyName = f.properties.NAME_1
        if (countyName === 'NA' && missingCounties.length === 1) countyName = missingCounties[0]
        return {
          type: 'Feature',
          properties: { county: countyName },
          geometry: f.geometry,
        }
      })
      .filter(f => COUNTY_POPULATION[f.properties.county] !== undefined),
  }
  console.log(`   GeoJSON features: ${countyGeo.features.length}`)

  // ── Write outputs ───────────────────────────────────────────────────────
  const PUB_DIR = path.resolve(__dirname, '../public/data')
  fs.mkdirSync(PUB_DIR, { recursive: true })

  const base = { updated, groups: crimeGroupMeta }
  const files = [
    { name: 'divisions.json', content: JSON.stringify({ ...base, divisions }) },
    { name: 'counties.json', content: JSON.stringify({ ...base, counties: countiesOut }) },
    { name: 'counties.geojson', content: JSON.stringify(countyGeo) },
  ]
  for (const { name, content } of files) {
    fs.writeFileSync(path.join(OUT_DIR, name), content)
    fs.writeFileSync(path.join(PUB_DIR, name), content)
  }

  const kb = (f: string) => (fs.statSync(path.join(OUT_DIR, f)).size / 1024).toFixed(0)
  console.log('\n✅ Written to src/data/ and public/data/:')
  console.log(`   divisions.json    ${kb('divisions.json')} KB`)
  console.log(`   counties.json     ${kb('counties.json')} KB`)
  console.log(`   counties.geojson  ${kb('counties.geojson')} KB`)
  console.log('\n🏁 Done!')
}

main().catch(e => { console.error(e); process.exit(1) })
