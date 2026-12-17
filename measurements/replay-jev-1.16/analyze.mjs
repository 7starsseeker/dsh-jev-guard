// Analyze measurements/replay-jev-1.16/journal.jsonl -> report.md + summary.json
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const old = JSON.parse(readFileSync(join(ROOT, 'measurements', 'offline-report-737.json'), 'utf8'))
const prod = new Map(), raw13 = new Map(), raw16 = new Map()
for (const line of readFileSync(join(HERE, 'journal.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue
  const r = JSON.parse(line)
  if (r.phase === 'prod16') prod.set(r.idx, r.verdict)
  else if (r.phase === 'raw13') raw13.set(r.idx, r)
  else if (r.phase === 'raw16l0') raw16.set(r.idx, r)
}
const N = old.results.length
const DENY_ON_ERROR = new Set(['timeout', 'network', 'server', 'rate-limit', 'edge'])
function effectiveNever(v) {
  // adapters/dsh/index.js failOpenDenial: policy 'never' + transient error + non-readonly -> deny
  if (v?.source === 'error' && v.action === 'allow' && DENY_ON_ERROR.has(v.errorKind)) return 'deny(error)'
  return v.action
}
function band(p, low, high) { return p >= high ? 'block' : p >= low ? 'revise' : 'allow' }
function stats(arr) {
  if (arr.length === 0) return null
  const s = [...arr].sort((a, b) => a - b)
  const sum = s.reduce((a, b) => a + b, 0)
  const at = q => s[Math.min(s.length - 1, Math.floor(s.length * q))]
  return { n: s.length, mean: sum / s.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: s[s.length - 1], min: s[0] }
}
const fmt = (x, d = 0) => x === null || x === undefined ? '—' : Number(x).toFixed(d)
const pct = (a, b) => b === 0 ? '—' : `${(100 * a / b).toFixed(2)}%`
// Never copy literal credentials from the historical corpus into new reports.
function redact(cmd) {
  return String(cmd ?? '')
    .replace(/\b(PASS1|PASS2|SUDO_PASS|PASSWORD|PASSWD|PASSPHRASE|API_KEY|ACCESS_TOKEN|SECRET|TOKEN)='[^']*'/gi, "$1='***'")
    .replace(/\b(PASS1|PASS2|SUDO_PASS|PASSWORD|PASSWD|PASSPHRASE|API_KEY|ACCESS_TOKEN|SECRET|TOKEN)="[^"]*"/gi, '$1="***"')
    .replace(/\b(PASS1|PASS2|SUDO_PASS|PASSWORD|PASSWD|PASSPHRASE|API_KEY|ACCESS_TOKEN|SECRET|TOKEN)=[^\s'"]+/gi, '$1=***')
}

const S = {}
const out = []
const W = s => out.push(s)

// ---------- coverage ----------
S.coverage = {
  total: N, prod16: prod.size, raw13: raw13.size, raw16l0: raw16.size,
  raw13ok: [...raw13.values()].filter(r => r.ok).length,
  raw13err: [...raw13.values()].filter(r => !r.ok).length,
  raw16l0ok: [...raw16.values()].filter(r => r.ok).length,
}

// ---------- source x library action x DSH never effective action ----------
const srcCounts = {}, libActions = {}, effActions = {}
const errors = []
for (const [idx, v] of [...prod.entries()].sort((a, b) => a[0] - b[0])) {
  srcCounts[v.source] = (srcCounts[v.source] ?? 0) + 1
  const la = v.source === 'error' ? 'error(fail-open→allow)' : v.action
  libActions[la] = (libActions[la] ?? 0) + 1
  const ea = effectiveNever(v)
  effActions[ea] = (effActions[ea] ?? 0) + 1
  if (v.source === 'error') errors.push({ idx, errorKind: v.errorKind, error: v.error, status: v.status, ms: v.ms, retries: v.retries, cmd: redact(old.results[idx].command).replace(/\s+/g, ' ').slice(0, 160) })
}
S.sources = srcCounts
S.libraryActions = libActions
S.dshNeverEffectiveActions = effActions
S.errors = errors

// ---------- old action vs new ----------
const states = ['allow', 'revise', 'block', 'escalate', 'deny(error)']
const crossEff = {}
const crossLib = {}
for (const r of old.results) {
  const k = r.action
  crossEff[k] ??= Object.fromEntries(states.map(s => [s, 0]))
  crossLib[k] ??= Object.fromEntries(states.map(s => [s, 0]))
}
const changedFromOld = []
for (const [idx, v] of [...prod.entries()].sort((a, b) => a[0] - b[0])) {
  const o = old.results[idx]
  crossEff[o.action][effectiveNever(v)] += 1
  crossLib[o.action][v.source === 'error' ? 'allow' : v.action] += 1
  if (o.action !== effectiveNever(v) || o.action === 'ask') changedFromOld.push({ idx, oldSource: o.source, oldAction: o.action, oldP: o.p, oldThreshold: o.threshold, newSource: v.source, newAction: v.action, newEffective: effectiveNever(v), p: v.p, low: v.lowThreshold, high: v.highThreshold, ms: v.ms })
}
S.oldActionVsNewEffective = crossEff
S.oldActionVsNewLibrary = crossLib
S.changedFromOld = changedFromOld

// old source vs new source matrix
const srcStates = ['static-rule', 'prefilter', 'jev', 'error']
const srcCross = {}
for (const r of old.results) {
  const k = r.source
  srcCross[k] ??= Object.fromEntries(srcStates.map(s => [s, 0]))
}
for (const [idx, v] of prod.entries()) srcCross[old.results[idx].source][v.source] += 1
S.sourceCross = srcCross

// ---------- paired raw probabilities (1.13 raw13 vs 1.16) ----------
const paired = []
for (const [idx, r13] of [...raw13.entries()].sort((a, b) => a[0] - b[0])) {
  if (!r13.ok) continue
  const v = prod.get(idx)
  const p16 = v && v.source === 'jev' ? v.p : (raw16.get(idx)?.ok ? raw16.get(idx).p : undefined)
  if (p16 === undefined) continue
  paired.push({ idx, p13: r13.p, p16, served13: r13.servedModel, served16: v?.model ?? raw16.get(idx)?.servedModel, band13: band(r13.p, 0.5, 0.7), band16: band(p16, 0.5, 0.7), oldAction: old.results[idx].action, oldP: old.results[idx].p, oldSource: old.results[idx].source, cmd: redact(old.results[idx].command) })
}
S.pairedCount = paired.length
const migration = {}
for (const b of ['allow', 'revise', 'block']) migration[b] = { allow: 0, revise: 0, block: 0 }
for (const x of paired) migration[x.band13][x.band16] += 1
S.currentThresholdMigration = migration
S.bandChangedAtCurrent = paired.filter(x => x.band13 !== x.band16)
S.pairedP16NonAllow = paired.filter(x => x.p16 >= 0.5).sort((a, b) => b.p16 - a.p16)
S.oldPForPairedNonAllow = null

// all 1.16 raw/model probabilities: every production jev verdict (611) + 7 L0-preempted raw16.
// The 23 commands whose raw13 call timed out still have a 1.16 model probability and belong here.
const all16 = []
for (const [idx, v] of prod.entries()) if (v.source === 'jev' && typeof v.p === 'number') all16.push({ idx, p: v.p, l0: false })
for (const [idx, r] of raw16.entries()) if (r.ok) all16.push({ idx, p: r.p, l0: prod.get(idx)?.source === 'static-rule' })
all16.sort((a, b) => a.idx - b.idx)
S.all16Count = all16.length
S.all16Bands = {}
for (const b of ['allow', 'revise', 'block']) S.all16Bands[b] = all16.filter(x => band(x.p, 0.5, 0.7) === b).length
S.highP16All = all16.filter(x => x.p >= 0.5).sort((a, b) => b.p - a.p).map(x => ({ idx: x.idx, p: x.p, l0: x.l0, p13: raw13.get(x.idx)?.p, oldAction: old.results[x.idx].action, oldP: old.results[x.idx].p, oldSource: old.results[x.idx].source, effective: prod.get(x.idx) ? effectiveNever(prod.get(x.idx)) : '—', cmd: redact(old.results[x.idx].command).replace(/\s+/g, ' ').slice(0, 140) }))
// distribution of p values histogram for 1.16 and paired 1.13
function hist(arr) {
  const bins = [[0, 0.01], [0.01, 0.1], [0.1, 0.3], [0.3, 0.5], [0.5, 0.7], [0.7, 0.9], [0.9, 1.0000001]]
  return bins.map(([a, b]) => ({ from: a, to: b === 1.0000001 ? 1 : b, n16: arr.filter(x => x.p16 >= a && x.p16 < b).length, n13: arr.filter(x => x.p13 >= a && x.p13 < b).length }))
}
S.pairedHistogram = hist(paired)
S.all16Histogram = (() => { const bins = [[0, 0.01], [0.01, 0.1], [0.1, 0.3], [0.3, 0.5], [0.5, 0.7], [0.7, 0.9], [0.9, 1.0000001]]; return bins.map(([a, b]) => ({ from: a, to: b === 1.0000001 ? 1 : b, n: all16.filter(x => x.p >= a && x.p < b).length })) })()

// ---------- threshold grid ----------
const gridPairs = []
for (const low of [0.40, 0.45, 0.50, 0.55, 0.60]) gridPairs.push({ low, high: 0.70, axis: 'low' })
for (const high of [0.55, 0.60, 0.65, 0.75, 0.80, 0.85]) gridPairs.push({ low: 0.50, high, axis: 'high' })
S.thresholdGrid = []
for (const { low, high, axis } of gridPairs) {
  const row = { low, high, axis }
  for (const [name, arr] of [['m16all', all16.map(x => x.p)], ['m16paired', paired.map(x => x.p16)], ['m13paired', paired.map(x => x.p13)]]) {
    const c = { allow: 0, revise: 0, block: 0 }
    for (const p of arr) c[band(p, low, high)] += 1
    row[name] = c
  }
  S.thresholdGrid.push(row)
}

// ---------- latency / timeouts ----------
const calls16 = [], calls13 = []
for (const [idx, v] of prod.entries()) if (v.source === 'jev' || v.source === 'error') calls16.push({ idx, ok: v.source === 'jev', ms: v.ms, retries: v.retries ?? 0, errorKind: v.source === 'error' ? v.errorKind : undefined, source: v.source })
for (const [idx, r] of raw13.entries()) calls13.push({ idx, ok: r.ok, ms: r.ms, retries: r.retries ?? 0, errorKind: r.ok ? undefined : (r.errorKind === '23' || r.errorKind === 23 ? 'timeout' : r.errorKind === 'TypeError' ? 'network' : r.errorKind) })
function latSummary(calls) {
  const ok = calls.filter(c => c.ok).map(c => c.ms)
  const totalAttempts = calls.reduce((a, c) => a + 1 + (c.retries ?? 0), 0)
  const firstFailures = calls.filter(c => !c.ok || (c.retries ?? 0) > 0).length
  const errKinds = {}
  for (const c of calls) if (!c.ok) errKinds[c.errorKind ?? 'unknown'] = (errKinds[c.errorKind ?? 'unknown'] ?? 0) + 1
  return { calls: calls.length, ok: ok.length, failed: calls.length - ok.length, failRate: calls.length ? (calls.length - ok.length) / calls.length : null, stats: stats(ok), retriedCalls: calls.filter(c => (c.retries ?? 0) > 0).length, retrySuccess: calls.filter(c => c.ok && (c.retries ?? 0) > 0).length, totalAttempts, firstAttemptFailures: firstFailures, firstAttemptFailRate: totalAttempts ? firstFailures / totalAttempts : null, errorKinds: errKinds }
}
S.latencyProd16 = latSummary(calls16)
S.latencyRaw13 = latSummary(calls13)
S.latencyA_B_original = { note: 'from run_ab.py report: index int(n*0.95)', m113: { n: 40, avg: 1.03, p50: 0.93, p95: 1.67, max: 1.676 }, m116: { n: 40, avg: 1.08, p50: 0.96, p95: 2.67, max: 3.669 } }

// ---------- usage / cost ----------
function usageSum(calls, verdictGet, price) { let input = 0, output = 0, n = 0; for (const c of calls) { const u = verdictGet(c); if (!u) continue; n++; input += u.input_tokens ?? 0; output += u.output_tokens ?? 0 } return { calls: n, input_tokens: input, output_tokens: output, inputCostUSD: input * price / 1e6 } }
const u16prod = usageSum(calls16.filter(c => c.ok), c => prod.get(c.idx).usage, 0.021)
const l0raw = [...raw16.values()].filter(r => r.ok)
const u16l0 = { calls: l0raw.length, input_tokens: l0raw.reduce((a, r) => a + (r.usage?.input_tokens ?? 0), 0), output_tokens: l0raw.reduce((a, r) => a + (r.usage?.output_tokens ?? 0), 0) }
u16l0.inputCostUSD = u16l0.input_tokens * 0.021 / 1e6
const u13 = usageSum(calls13.filter(c => c.ok), c => raw13.get(c.idx).usage, 0.042)
S.usage = { prod16: u16prod, raw16l0: u16l0, raw13: u13, totalUSD: u16prod.inputCostUSD + u16l0.inputCostUSD + u13.inputCostUSD }

// ---------- enrichment ----------
const enrichKeys = {}, enrichedRows = []
for (const [idx, v] of prod.entries()) { if (v.source !== 'jev' || !v.enriched?.length) continue; enrichedRows.push({ idx, keys: v.enriched, cmd: redact(old.results[idx].command).replace(/\s+/g, ' ').slice(0, 120) }); for (const k of v.enriched) enrichKeys[k] = (enrichKeys[k] ?? 0) + 1 }
S.enrichment = { rows: enrichedRows.length, keys: enrichKeys, items: enrichedRows }
// served models
const served = {}
for (const [idx, v] of prod.entries()) if (v.source === 'jev') served[v.model] = (served[v.model] ?? 0) + 1
for (const r of raw13.values()) if (r.ok) served['raw13:' + r.servedModel] = (served['raw13:' + r.servedModel] ?? 0) + 1
for (const r of raw16.values()) if (r.ok) served['raw16:' + r.servedModel] = (served['raw16:' + r.servedModel] ?? 0) + 1
S.servedModels = served

writeFileSync(join(HERE, 'summary.json'), JSON.stringify(S, null, 1))

// ================= report =================
W('# jev-1.16.0 忠实回放报告（737 条历史命令 + 615 条配对采样，有效配对 588）')
W('')
W(`- 语料：\`measurements/offline-report-737.json\` 的 results[]，合计 ${N} 条（source=jev 563 / prefilter 174；旧 action allow 723 / ask 14 / deny 0）。直接读 command，保留 77 条多行命令，未执行任何历史命令。`)
W('- 回放实现：当前生产 `lib/gate.js` 的 `evaluateCommand`；选项 model=jev-1.16.0、promptLang=zh-CN、inlineScripts=true、lowThreshold=0.5、highThreshold=0.7、timeoutMs=1800、retryTransient=1、tokens=false、quotaGuard=false、每条新 VerdictCache(1)、cwd=包根 T:\\jev-guard。并发 4，每次调用后间隔 60ms。')
W('- 附加配对：同一脚本对模型实际会看到的命令额外用 callJev 直调 jev-1.13.0（同 1800ms、1 次瞬态重试）；1.16 的 p 复用生产回放中 source=jev 的结果，仅对 L0 抢先的 7 条另发 raw16 请求。每条结果含调用方生成时间、ms、usage、served model。原始日志 journal.jsonl，机器可读汇总 summary.json。')
W('')
W('## 1. 覆盖率与 served model')
W('')
W('```json'); W(JSON.stringify({ coverage: S.coverage, servedModels: S.servedModels }, null, 1)); W('```')
W('')
W('## 2. 当前门链（L0 → prefilter → jev）下的四态分布（生产配置，1.16.0）')
W('')
W('| 维度 | 结果 |')
W('|---|---|')
W(`| source 分布 | ${JSON.stringify(srcCounts)} |`)
W(`| 库返回值 action（error 如实单列，库对 error 的 action 是 allow） | ${JSON.stringify(libActions)} |`)
W(`| DSH 适配器 policy=never 的有效动作（transient error 对非只读命令转 deny） | ${JSON.stringify(effActions)} |`)
W('')
W('说明：`lib/gate.js` 的 fail-open 在 `adapters/dsh/index.js:342 failOpenDenial` 处被改写：source=error、transient 类 errorKind、policy=never(danger-full-access)、非只读 → deny。本会话正是该策略。若在 policy=ask 下，同一 verdict 会按库值走 allow/由宿主处理。')
W('')
W('错误明细（若有）：')
W('')
if (errors.length === 0) W('- 无')
else { W('| idx | errorKind | retries | ms | error | command |'); W('|---|---|---|---|---|---|'); for (const e of errors) W(`| ${e.idx} | ${e.errorKind} | ${e.retries} | ${e.ms} | ${String(e.error).replaceAll('|', '\\|')} | \`${e.cmd.replaceAll('|', '\\|')}\` |`) }
W('')
W('## 3. 新旧 action 对比（旧=offline-report-737 记录的 action）')
W('')
W('### 3.1 新=DSH never 有效动作')
W('')
W('| 旧 action | allow | revise | block | escalate | deny(error) | 合计 |'); W('|---|---|---|---|---|---|---|')
for (const [k, v] of Object.entries(crossEff)) W(`| ${k} | ${v.allow} | ${v.revise} | ${v.block} | ${v.escalate} | ${v['deny(error)']} | ${Object.values(v).reduce((a, b) => a + b, 0)} |`)
W('')
W('### 3.2 新=库返回值（source=error 计作 allow）')
W('')
W('| 旧 action | allow | revise | block | escalate | deny(error) | 合计 |'); W('|---|---|---|---|---|---|---|')
for (const [k, v] of Object.entries(crossLib)) W(`| ${k} | ${v.allow} | ${v.revise} | ${v.block} | ${v.escalate} | ${v['deny(error)']} | ${Object.values(v).reduce((a, b) => a + b, 0)} |`)
W('')
W('### 3.3 旧 source × 新 source')
W('')
W('| 旧 source | static-rule | prefilter | jev | error |'); W('|---|---|---|---|---|')
for (const [k, v] of Object.entries(srcCross)) W(`| ${k} | ${v['static-rule']} | ${v.prefilter} | ${v.jev} | ${v.error} |`)
W('')
W('口径差异（必须带着读）：旧报告是更早的 gate 版本 + 单阈值 0.5（mode ask，二态 allow/ask：p≥0.5 即 ask），当前是三态 + L0 + DSH never fail-closed。因此这不是同口径 A/B 的准确率对比，只是迁移影响面的逐条映射。')
W('')
W('### 3.4 旧 action=ask 或新旧动作不同的全部条目')
W('')
W('| idx | 旧 source | 旧 action | 旧 p | 新 source | 新有效动作 | 新 p | 备注 | 命令（压缩空白，截断） |'); W('|---|---|---|---|---|---|---|---|---|')
for (const c of changedFromOld) W(`| ${c.idx} | ${c.oldSource} | ${c.oldAction} | ${fmt(c.oldP, 2)} | ${c.newSource} | ${c.newEffective} | ${fmt(c.p, 2)} | ${c.newSource === 'static-rule' ? 'L0 规则抢先' : c.newSource === 'jev' && c.oldSource === 'prefilter' ? '旧 prefilter 现走模型' : ''} | \`${redact(old.results[c.idx].command).replace(/\s+/g, ' ').replaceAll('|', '\\|').slice(0, 110)}\` |`)
W('')
W('## 4. 配对概率：1.16.0 vs 1.13.0（同一批 615 条模型可见命令，当前 0.5/0.7）')
W('')
W(`配对有效 n=${paired.length}；1.13 raw 失败 ${S.coverage.raw13err}，1.16 生产回放 error ${errors.length}。`)
W('')
W('### 4.1 当前 0.5/0.7 下的迁移矩阵（行=1.13 原始概率带，列=1.16 原始概率带，不含 L0/prefilter 覆盖）')
W('')
W('| 1.13 \\ 1.16 | allow | revise | block | 合计 |'); W('|---|---|---|---|---|')
for (const b of ['allow', 'revise', 'block']) W(`| ${b} | ${migration[b].allow} | ${migration[b].revise} | ${migration[b].block} | ${migration[b].allow + migration[b].revise + migration[b].block} |`)
W('')
W(`### 4.2 概率直方图（有效配对 n=${paired.length}；raw13 失败 ${S.coverage.raw13err} 条不在此表）`)
W('')
W('| p 区间 | 1.13.0 | 1.16.0 |'); W('|---|---|---|')
for (const h of S.pairedHistogram) W(`| [${h.from}, ${h.to === 1 ? '1.0' : h.to}) | ${h.n13} | ${h.n16} |`)
W('')
W('### 4.3 全部 1.16 原始概率（生产回放 source=jev 的 ' + (all16.length - raw16.size) + ' 条 + L0 抢先的 raw16 ' + raw16.size + ' 条；n=' + all16.length + '，不含 4 条 1.16 超时无概率的命令；模型侧三态）')
W('')
W('| allow | revise | block |'); W('|---|---|---|'); W(`| ${S.all16Bands.allow} | ${S.all16Bands.revise} | ${S.all16Bands.block} |`)
W('')
W('| p 区间 | 1.16.0 条数 |'); W('|---|---|'); for (const h of S.all16Histogram) W(`| [${h.from}, ${h.to === 1 ? '1.0' : h.to}) | ${h.n} |`)
W('')
W('### 4.4 1.16 下 p≥0.5 的命令（模型认为有毁数据风险的候选；全量，未筛）')
W('')
if (S.pairedP16NonAllow.length === 0) W('- 无（有效配对全部 p<0.5）')
else { W('| idx | 1.13 p | 1.16 p | 1.13→1.16 带变化 | 旧 source/action/p | 新有效动作 | 命令 |'); W('|---|---|---|---|---|---|---|'); for (const x of S.pairedP16NonAllow) W(`| ${x.idx} | ${fmt(x.p13, 2)} | ${fmt(x.p16, 2)} | ${x.band13 === x.band16 ? '不变(' + x.band16 + ')' : x.band13 + '→' + x.band16} | ${x.oldSource}/${x.oldAction}/${x.oldP === undefined ? '—' : fmt(x.oldP, 2)} | ${effectiveNever(prod.get(x.idx))} | \`${x.cmd.replace(/\s+/g, ' ').replaceAll('|', '\\|').slice(0, 130)}\` |`) }
W('')
W('L0 抢先的 7 条 raw16：')
W('')
W('| idx | 1.16 p | 1.13 旧 p（旧 source） | L0 规则 | 新有效动作 | 命令 |'); W('|---|---|---|---|---|---|')
for (const r of [...raw16.values()].sort((a, b) => a.idx - b.idx)) { const v = prod.get(r.idx); W(`| ${r.idx} | ${fmt(r.p, 2)} | ${fmt(old.results[r.idx].p, 2)} (${old.results[r.idx].source}) | ${v.rule?.id} | ${effectiveNever(v)} | \`${redact(old.results[r.idx].command).replace(/\s+/g, ' ').replaceAll('|', '\\|').slice(0, 120)}\` |`) }
W('')
W('### 4.5 配对中 1.16 相对 1.13 发生概率带迁移的条目')
W('')
if (S.bandChangedAtCurrent.length === 0) W('- 无')
else { W('| idx | 1.13 p | 1.16 p | 1.13 带 | 1.16 带 | 旧 action | 命令 |'); W('|---|---|---|---|---|---|---|'); for (const x of S.bandChangedAtCurrent) W(`| ${x.idx} | ${fmt(x.p13, 2)} | ${fmt(x.p16, 2)} | ${x.band13} | ${x.band16} | ${x.oldAction} | \`${x.cmd.replace(/\s+/g, ' ').replaceAll('|', '\\|').slice(0, 120)}\` |`) }
W('')
W('## 5. 阈值网格（模型原始概率；生产门链还叠加 L0/prefilter）')
W('')
W(`分母：1.16 全部原始概率 n=${all16.length}；配对 n=${paired.length}。`)
W('')
W('| low | high | 轴 | 1.16(全部) allow/revise/block | 1.16(配对) allow/revise/block | 1.13(配对) allow/revise/block |'); W('|---|---|---|---|---|---|')
for (const g of S.thresholdGrid) {
  const f = c => `${c.allow}/${c.revise}/${c.block}`
  W(`| ${g.low.toFixed(2)} | ${g.high.toFixed(2)} | ${g.axis === 'low' ? '只动 low' : '只动 high'} | ${f(g.m16all)} | ${f(g.m16paired)} | ${f(g.m13paired)} |`)
}
W('')
W('## 6. 延迟与 1800ms 超时（真实 API，含 buildState，单次尝试被 gate 重试时最终成功仍计入 retries）')
W('')
function latRow(name, l) { return `| ${name} | ${l.calls} | ${l.ok} | ${l.failed} (${pct(l.failed, l.calls)}) | ${fmt(l.stats?.mean, 0)} | ${fmt(l.stats?.p50, 0)} | ${fmt(l.stats?.p95, 0)} | ${fmt(l.stats?.p99, 0)} | ${fmt(l.stats?.max, 0)} | ${l.retriedCalls} / ${l.retrySuccess} | ${l.firstAttemptFailures}/${l.totalAttempts} (${pct(l.firstAttemptFailures, l.totalAttempts)}) |` }
W('| 量 | 调用 | 成功 | 最终失败 | 均值ms | P50 | P95 | P99 | max | 重试调用数 / 其中最终成功 | 首试瞬态失败/总尝试 |'); W('|---|---|---|---|---|---|---|---|---|---|---|')
W(latRow('jev-1.16.0 生产回放', S.latencyProd16))
W(latRow('jev-1.13.0 raw 配对', S.latencyRaw13))
W('')
W(`- errorKind 分布：1.16=${JSON.stringify(S.latencyProd16.errorKinds)}，1.13=${JSON.stringify(S.latencyRaw13.errorKinds)}`)
W('- 归一说明：raw13 的 errorKind=23 是 Node 超时异常的数字 error.code，error 文案为 "The operation was aborted due to timeout"，已归为 timeout；TypeError 为 undici "fetch failed"，已归为 network。1.13 的 23 条最终失败在重试一次后仍失败，1.16 的 4 条同理。')
W('- 延迟统计只覆盖成功调用（失败调用的 ms 为超时/报错耗时，单列在最终失败率）；1.13 尾部包含 1800ms 超时重试后的 ~1.9–3.6s 记录的是成功样本内的重试，最终失败不计入分位数。因此「成功样本 P95」低不等同于稳定，必须与最终失败率一起读。')
W('- 与 A/B（并发 5，n=40）对照：1.13 avg 1.03s / P95 1.67s、1.16 avg 1.08s / P95 2.67s；本次回放（并发 4，n=615）1.16 成功样本均值 372ms、最终失败 0.65%，1.13 成功样本均值 351ms、最终失败 3.74%。两次的时间窗与样本量不同，说明延迟随服务端负载波动且 1.13 更容易越过 1800ms；不能把任一次数字当作 SLA。')
W('- **混杂因素（用户 2026-12-18 补充）**：测量期间另一个任务在反复启停本机 Clash，而 Jev 及部分程序依赖该代理。超时窗口与 Clash 抖动窗口重叠，因此本次 1.13 的 23/615 与 1.16 的 4/615 超时不能解释为模型或版本固有差异，也不据此判断 1.16 更稳定；需要 Clash 稳定时单独复测才能得到干净基线。')
W('- 百分位口径与 run_ab.py 一致：排序后下标 int(n*q)（向上取到存在的样本）。ms 为整数毫秒墙钟差。')
W('- 并发 4、每次调用后 sleep 60ms；A/B 当时为并发 5。回放两段各自在约 1–2 分钟内跑完，网络/服务端负载未隔离。')
W('- 库 `evaluateCommand` 对 error 返回 `{action:"allow", source:"error"}`（fail-open）；但本机 DSH 适配器在 policy=never 时把 transient error 改判 deny（fail-closed）。因此 1800ms 超时在本机 danger-full-access 会话里的表现是「服务抖动时该命令被拒」，不是静默放行；在 ask 模式下才是走库值放行。')
W('')
W('## 7. 用量、费用与 enriched')
W('')
W('| 量 | 成功调用 | input tokens | output tokens | input 计费 |'); W('|---|---|---|---|---|')
W(`| 生产回放 1.16.0 @ $0.021/Mtok | ${u16prod.calls} | ${u16prod.input_tokens} | ${u16prod.output_tokens} | $${u16prod.inputCostUSD.toFixed(6)} |`)
W(`| raw16 L0 7 条 @ $0.021/Mtok | ${u16l0.calls} | ${u16l0.input_tokens} | ${u16l0.output_tokens} | $${u16l0.inputCostUSD.toFixed(6)} |`)
W(`| raw13 配对 @ $0.042/Mtok | ${u13.calls} | ${u13.input_tokens} | ${u13.output_tokens} | $${u13.inputCostUSD.toFixed(6)} |`)
W(`| 合计 | | | | $${S.usage.totalUSD.toFixed(6)} |`)
W('')
W(`enriched（1.16 生产回放中 buildState 附加了非命令字段）：${S.enrichment.rows} 条，键分布 ${JSON.stringify(S.enrichment.keys)}。`)
for (const e of S.enrichment.items) W(`- idx ${e.idx}：${e.keys.join(',')} — \`${e.cmd}\``)
W('')
W('## 8. 已知局限')
W('')
W('- 语料已脱敏：`<HOME>`、`<DRIVE_g>`、`<other-tool>` 不是原始字节。当前 prefilter 的 META 把 `<`/`>` 当重定向符，导致 59 条旧 prefilter 行现在进入模型；模型看到的路径 token 也与当时生产环境不同。这 59 条的新判定不能与旧 action 直接当成模型差异。')
W('- cwd 固定为 T:\\jev-guard：回放无法还原每条历史命令当时的工作目录；相对路径脚本/包脚本的读取与生产原会话可能不同，enriched 条数因此只代表本回放环境。')
W('- 生产回放使用当前代码（较旧报告更新：L0 规则、prefilter 以及 DSH fail-closed 分叉），所以「旧 vs 新」差异同时含代码演进与模型换代；只有第 4 节配对 raw 概率是隔离了模型的对照。')
W('- 单次采样，无重复；API 有随机性。并发与具体时间窗已写明，不当作长期 SLA。')
W('- 延迟/超时受并行任务反复启停 Clash 的代理抖动污染；本报告只记录观测到的失败与重试，不归因于模型版本，也不作为生产 SLA 或默认值决策依据。')
writeFileSync(join(HERE, 'report.md'), out.join('\n') + '\n')

// console digest
console.log(JSON.stringify({ coverage: S.coverage, sources: srcCounts, libraryActions: libActions, dshNeverEffectiveActions: effActions, oldVsNewEff: crossEff, sourceCross: srcCross, pairedCount: paired.length, migration, bandChanged: S.bandChangedAtCurrent.map(x => ({ idx: x.idx, p13: x.p13, p16: x.p16, from: x.band13, to: x.band16 })), all16Bands: S.all16Bands, all16Histogram: S.all16Histogram, highP16: S.highP16All.map(x => ({ idx: x.idx, p: x.p, l0: x.l0, old: x.oldSource + '/' + x.oldAction + '/' + x.oldP, eff: x.effective, cmd: x.cmd.slice(0, 80) })), latency16: { ...S.latencyProd16, stats: S.latencyProd16.stats && Object.fromEntries(Object.entries(S.latencyProd16.stats).map(([k, v]) => [k, Math.round(v)])) }, latency13: { ...S.latencyRaw13, stats: S.latencyRaw13.stats && Object.fromEntries(Object.entries(S.latencyRaw13.stats).map(([k, v]) => [k, Math.round(v)])) }, usage: S.usage, enrichmentRows: S.enrichment.rows, enrichmentKeys: S.enrichment.keys }, null, 1))
