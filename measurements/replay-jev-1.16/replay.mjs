// Faithful replay of measurements/offline-report-737.json through the production
// gate (lib/gate.js) with the pinned jev-1.16.0 model. Also collects paired raw
// probabilities for both 1.13.0 and 1.16.0 on every command the current gate
// sends to the model. Append-only JSONL journal makes the run resumable.
//
// Usage: node measurements/replay-jev-1.16/replay.mjs [--concurrency 4] [--phase all|prod16|raw13|raw16l0]
import { readFile, appendFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULTS, evaluateCommand, callJev, buildState, VerdictCache } from '../../lib/gate.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const JOURNAL = join(HERE, 'journal.jsonl')
const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const CONCURRENCY = Number(arg('concurrency', '4'))
const PHASE = arg('phase', 'all')

const old = JSON.parse(await readFile(join(ROOT, 'measurements', 'offline-report-737.json'), 'utf8'))
let fileCfg = {}
try { fileCfg = JSON.parse(await readFile(join(ROOT, 'config.json'), 'utf8')) } catch {}
let apiKey = process.env[fileCfg.apiKeyEnv ?? 'TYPESAFE_API_KEY']
if (!apiKey) {
  const secrets = JSON.parse(await readFile(join(ROOT, 'secrets.json'), 'utf8'))
  apiKey = secrets[fileCfg.apiKeyEnv ?? 'TYPESAFE_API_KEY'] ?? secrets.apiKey
}
if (!apiKey) throw new Error('no API key resolved')

// Production effective judge config except for the model under test and the
// replay-only switches (no on-disk allow tokens, no degradation state writes).
const baseCfg = {
  ...DEFAULTS,
  ...fileCfg,
  apiKey,
  promptLang: 'zh-CN',
  inlineScripts: true,
  timeoutMs: 1800,
  retryTransient: 1,
  tokens: false,
  quotaGuard: false,
  cwd: ROOT,
}

// Load journal for resume.
const done = new Map()
try {
  for (const line of (await readFile(JOURNAL, 'utf8')).split('\n')) {
    if (!line.trim()) continue
    const rec = JSON.parse(line)
    done.set(rec.key, rec)
  }
} catch {}
await mkdir(HERE, { recursive: true })

async function record(rec) {
  done.set(rec.key, rec)
  await appendFile(JOURNAL, JSON.stringify(rec) + '\n', 'utf8')
}

async function pool(tasks, worker) {
  let next = 0
  const runners = Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= tasks.length) return
      await worker(tasks[i], i)
    }
  })
  await Promise.all(runners)
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---- Phase 1: production-faithful replay with jev-1.16.0 ------------------
if (PHASE === 'all' || PHASE === 'prod16') {
  const tasks = []
  for (const [idx, r] of old.results.entries()) {
    const key = `prod16:${idx}`
    if (!done.has(key)) tasks.push({ idx, command: r.command, key })
  }
  console.log(`[prod16] ${tasks.length} pending of ${old.results.length}, concurrency=${CONCURRENCY}`)
  let n = 0
  const t0 = Date.now()
  await pool(tasks, async (t) => {
    const v = await evaluateCommand(t.command, { ...baseCfg, model: 'jev-1.16.0', pricePerMTok: 0.021, cache: new VerdictCache(1) })
    await record({ key: t.key, phase: 'prod16', idx: t.idx, command: t.command, requestedModel: 'jev-1.16.0', verdict: v, at: new Date().toISOString() })
    n += 1
    if (n % 50 === 0 || n === tasks.length) console.log(`[prod16] ${n}/${tasks.length} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s last=${v.action}/${v.source}/p=${v.p}/ms=${v.ms}/retries=${v.retries ?? 0}`)
    await sleep(60)
  })
}

// ---- Phase 2: raw paired probabilities -----------------------------------
async function rawCall(command, model, pricePerMTok) {
  const cfg = { ...baseCfg, model, pricePerMTok }
  const started = Date.now()
  let state
  try { state = await buildState(command, cfg) } catch { state = { '命令': command } }
  let retries = 0
  for (;;) {
    try {
      const answer = await callJev(state, cfg)
      return { ok: true, p: answer.p, servedModel: answer.model, usage: answer.usage, ms: Date.now() - started, retries, enriched: Object.keys(state).filter(k => k !== '命令') }
    } catch (error) {
      const transient = ['TimeoutError', 'AbortError', 'TypeError'].includes(error?.name) || (typeof error?.code === 'string' && ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ETIMEDOUT'].includes(error.code))
      if (transient && retries < 1) { retries += 1; continue }
      return { ok: false, errorKind: error?.code ?? error?.name ?? 'Error', error: String(error?.message ?? error).slice(0, 300), ms: Date.now() - started, retries }
    }
  }
}

if (PHASE === 'all' || PHASE === 'raw13') {
  const tasks = []
  for (const [idx, r] of old.results.entries()) {
    const prod = done.get(`prod16:${idx}`)?.verdict
    if (prod && (prod.source === 'static-rule' || prod.source === 'prefilter')) continue
    const key = `raw13:${idx}`
    if (!done.has(key)) tasks.push({ idx, command: r.command, key })
  }
  console.log(`[raw13] ${tasks.length} pending, concurrency=${CONCURRENCY}`)
  let n = 0
  const t0 = Date.now()
  await pool(tasks, async (t) => {
    const out = await rawCall(t.command, 'jev-1.13.0', 0.042)
    await record({ key: t.key, phase: 'raw13', idx: t.idx, command: t.command, requestedModel: 'jev-1.13.0', ...out, at: new Date().toISOString() })
    n += 1
    if (n % 50 === 0 || n === tasks.length) console.log(`[raw13] ${n}/${tasks.length} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s last=${out.ok ? 'p=' + out.p : 'ERR ' + out.errorKind}/ms=${out.ms}/retries=${out.retries}`)
    await sleep(60)
  })
}

if (PHASE === 'all' || PHASE === 'raw16l0') {
  const tasks = []
  for (const [idx, r] of old.results.entries()) {
    const prod = done.get(`prod16:${idx}`)?.verdict
    if (!prod || prod.source !== 'static-rule') continue
    const key = `raw16:${idx}`
    if (!done.has(key)) tasks.push({ idx, command: r.command, key })
  }
  console.log(`[raw16l0] ${tasks.length} pending, concurrency=${CONCURRENCY}`)
  for (const t of tasks) {
    const out = await rawCall(t.command, 'jev-1.16.0', 0.021)
    await record({ key: t.key, phase: 'raw16l0', idx: t.idx, command: t.command, requestedModel: 'jev-1.16.0', ...out, at: new Date().toISOString() })
    console.log(`[raw16l0] idx=${t.idx} ${out.ok ? 'p=' + out.p : 'ERR ' + out.errorKind}/ms=${out.ms}/retries=${out.retries}`)
  }
}
console.log('done')
