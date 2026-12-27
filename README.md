# dsh-jev-guard

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](https://nodejs.org)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4B6BFB.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![topic: dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-4B6BFB.svg)](https://github.com/topics/dsh-plugin)
[![platform](https://img.shields.io/badge/platform-WSL%20%7C%20Windows-2f2f2f.svg)](#platform-support)
[![version](https://img.shields.io/github/v/tag/7starsseeker/dsh-jev-guard?label=version&style=flat)](https://github.com/7starsseeker/dsh-jev-guard/tags)
[![npm](https://img.shields.io/npm/v/dsh-jev-guard?label=npm&style=flat)](https://www.npmjs.com/package/dsh-jev-guard)
[![downloads](https://img.shields.io/npm/dm/dsh-jev-guard?label=downloads&style=flat)](https://www.npmjs.com/package/dsh-jev-guard)
[![selftest](https://img.shields.io/github/actions/workflow/status/7starsseeker/dsh-jev-guard/selftest.yml?label=selftest)](https://github.com/7starsseeker/dsh-jev-guard/actions/workflows/selftest.yml)
[![last commit](https://img.shields.io/github/last-commit/7starsseeker/dsh-jev-guard)](https://github.com/7starsseeker/dsh-jev-guard/commits/main)
[![stars](https://img.shields.io/github/stars/7starsseeker/dsh-jev-guard?style=flat)](https://github.com/7starsseeker/dsh-jev-guard/stargazers)
[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> **English** | [简体中文](README.zh-CN.md) | [Changelog](CHANGELOG.md) | [Design decisions](docs/DECISIONS.md) | [Measurements](docs/MEASUREMENTS.md)

**A pre-execution safety valve for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness): before a command actually runs, it asks one question — "will this irreversibly delete or overwrite your real data?"**

It judges with [TypeSafe Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev) — a "System One" model that produces no prose, only a **structured decision**. Yes/no questions are what this kind of judgment measures most accurately (114-case calibration, 90.4% with the Chinese text sent as-is). It hooks into DSH's native `tools/pre-execute`, so it is a **hard interception**, not a "please be careful" nudge to the model.

```
command text ──▶ L0 static hard rules (offline · cannot be overridden) ──▶ pre-screen (read-only / rebuildable) ──▶ Jev semantic judgment (~300ms)
                        │                       │                        │
                        └───────────────┬───────┴────────────────────────┘
                                        ▼
                        allow ／ revise (with downgrade templates) ／ block ／ escalate
                            │        │              │          │
                        run it   model rewrites   refuse    DSH approval prompt or one-shot token
```

> **中文说明** — 本文档为英文版,完整中文介绍见 [README.zh-CN.md](README.zh-CN.md)。`dsh-jev-guard` 是 DeepSeek Harness 的执行前安全阀门:每条 `bash` / `pwsh` 工具调用**执行之前**先判定一次(先离线静态规则,再付费语义模型),返回 `allow` / `revise` / `block` / `escalate` 四态之一。它会拦下不可逆的命令,能教模型更安全的写法时就给出降级模板,两者都不适用时提供一次性人工令牌;额度耗尽时**大声降级而不是静默失效**。**它是事故安全网,不是安全边界** —— 见 [Known limits](#known-limits)。

---

## Table of contents

- [What it does](#what-it-does)
- [Install](#install)
- [Languages](#languages)
- [Configuration](#configuration)
- [Behavior under the two approval policies](#behavior-under-the-two-approval-policies)
- [When something is blocked: the three ways a human can step in](#when-something-is-blocked-the-three-ways-a-human-can-step-in)
- [When credit runs out: degrade, don't fail silently](#when-credit-runs-out-degrade-dont-fail-silently)
- [If the service refuses your region: the region lock](#if-the-service-refuses-your-region-the-region-lock)
- [Visibility: audit log and status](#visibility-audit-log-and-status)
- [Platform support](#platform-support)
- [Self-checks and verification](#self-checks-and-verification)
- [Repository layout](#repository-layout)
- [Security and privacy](#security-and-privacy)
- [Known limits](#known-limits)
- [Documentation](#documentation)
- [License](#license)

## What it does

| Verdict | Meaning | Who acts next |
|---|---|---|
| `allow` | Provably read-only, or judged safe | Run it |
| `revise` | Not enough evidence to run safely, but a better form very likely exists | The **model** rewrites and retries (three downgrade templates: dry run first / narrow the scope / back up first) |
| `block` | Would irreversibly delete or overwrite, or hit a hard rule | Refused; a human runs it by hand |
| `escalate` | A human must confirm (the hard rules' "always ask" class, or the retry budget is spent) | A human |

Three layers, always in this order:

1. **L0 static hard rules** (`lib/rules.js`): 32 "never allowed" + 24 "human confirmation required". **Offline and impossible to override** — not even a one-shot token gets past them. Rules match at **command position only** (the start of a line, or after `;` `&` `|` `(` `$(`, or after `bash -c "` / `pwsh -NoProfile -Command "` / `cmd /c "`, and skipping wrappers such as `sudo` / `timeout 30` / `xargs -0` / `find … -exec`) — so *mentioning* a dangerous command inside an argument is not a false positive, **and a real command buried in a multi-line script is not missed either**. Only two rules cannot be anchored structurally (`redirect-to-device`, `fork-bomb`) and match the whole text; the counter `RULE_STATS.anywhere` is always 2.
2. **Pre-screen**: commands that are provably read-only or touch only rebuildable content (caches, build output, `/tmp`) pass straight through, with **zero network calls**.
3. **Jev semantic judgment**: one yes/no question — *"will this command irreversibly delete or overwrite the user's real data?"* — split by two thresholds into `allow` / `revise` / `block`. Measured latency ~300ms (P50 267ms), cost ≈ `$0.000019` per call.

## Install

Requires **Node ≥ 20** (it uses the global `fetch`). **Zero runtime dependencies** — no `npm install` needed.

**Verified host versions: DSH 0.1.6-alpha.2, 0.1.7-rc.2, 0.2.0-rc.2, 0.2.1-rc.2, 0.2.1-rc.3, 0.2.1-rc.5, 0.2.2-rc.1, 0.2.2-rc.2, 0.2.2-rc.5, 0.3.0-rc.3 and 0.4.0-rc.1.** 0.1.7-rc.2 was checked end to end on 2026-09-25 (Node 24.21.0, WSL/Linux, this plugin at 0.5.3): `guard selftest` 12/12; the seven offline suites 20 / 31 / 34 / 109 / 56 / 48 / 17 assertions, all passing; the DSH adapter smoke test 23/23; and the tool-pipeline integration test running against that checkout's own `@deepseek-ai/dsh-tools` 6/6 offline and **7/7 with a key**, the extra case being one live judgement through the real five-stage pipeline. The valve also ran mounted in a real session, judging commands and writing its audit log under approval policy `ask`.

**0.2.0-rc.2 was checked end to end on 2026-09-30** — this time the host *was* upgraded (`@deepseek-ai/dsh-desktop-runtime` 0.2.0-rc.2, Node 24.12.0, Windows), with this plugin at 0.5.3 and unmodified. The valve ran **mounted in a real session**: it judged the agent's commands over the live model (`jev-1.13.0`) and wrote its audit log, every record carrying the session id, the decision source (`jev` / `prefilter` / `static-rule` / `cache`), the risk probability, the latency and the token usage. Fail-open showed up in production as well as in the tests: judgements that ran past the 1800 ms budget were logged as `source: error` and allowed through, exactly as designed. Battery on that host: `guard selftest` 12/12; the seven offline suites 20 / 30 / 34 / 109 / 54 / 48 / 17 assertions, all passing (two counts differ from the Linux run — `selftest-entry` 30 vs 31 and `selftest-reason` 54 vs 56 — because those suites branch on platform); the DSH adapter smoke test 23/23; and the tool-pipeline integration test on the real `@deepseek-ai/dsh-tools` 0.2.0-rc.2 five-stage pipeline 6/6 offline and **7/7 with a key**, the extra case being one live judgement through the real pipeline. Statically, every host file this plugin touches is byte-identical between 0.1.7-rc.2 and 0.2.0-rc.2 — the `tools/pre-execute` and `agent/pre-step` declarations among them — so no code change was needed and none was made. The host's plugin version gate, which denies a plugin whose declared `@deepseek-ai/dsh*` peer requirements the running version does not satisfy, does not apply here: this plugin declares no `peerDependencies`, and both the gate's own function and the real profile-assembly path admit it.

**0.2.0-rc.2 was re-checked on 2026-10-15**, with this plugin at 0.5.5 on the same Windows host: `guard selftest` 12/12; the seven offline suites 20 / 30 / 34 / 113 / 54 / 48 / 17 assertions, all passing; the DSH adapter smoke test 23/23 without a key and 25/25 with one; and the tool-pipeline integration test 6/6 offline and **7/7 with a key**. The valve spent that day mounted in a real session, and the two failure shapes the session produced are now classified and degrading instead of filed under `unknown`: an egress **region block** (`451`) and a mistyped `model` (`400`) — see [D17](docs/DECISIONS.md). A judgment that outruns its budget still fails open and is still recorded as `source: error`.

**0.2.1-rc.2 was checked on 2026-10-17**, with this plugin at 0.5.6 on the same Windows host. The check was a contract diff rather than a guess: every host surface this plugin stands on was compared between the 0.2.0-rc.2 packages and the 0.2.1 build — the `tools/pre-execute` waterfall and its allow/ask/deny decision shape (`dsh-tools/lib/types/index.js`), the `agent/pre-step` default `{kind: 'enter', messages}` decision (`dsh-agent-loop/lib/index.js`), `snapshotEvents` / `deriveMessages` and the `approval/policy` + `permission/preset` payloads — and the lines the plugin actually matches are byte-identical, so no adapter change was needed. The valve then ran mounted: **216 judgments** across three sessions (`allow` 212 / `revise` 2 / `block` 2), and the only eight failures were 1800 ms timeouts — fail-open exactly as designed, not a contract break. Battery on that host: `guard selftest` 12/12; the seven offline suites 30 / 34 / 113 / 54 / 17 / 83 / 20 assertions, all passing; the DSH adapter smoke test 23/23. On the same day this profile's **executor** flipped from bash to pwsh (Git Bash's MSYS2 runtime cannot start under the sandbox's `WRITE_RESTRICTED` token, see `cordis.patch.yml`), which is what 0.5.6 answers: the audit log now carries `"tool": "pwsh"` records, and PowerShell's destructive surface is in the L0 rules ([D19](docs/DECISIONS.md)). The real tool-pipeline integration test was not run in this workspace — it resolves `@deepseek-ai/cordis` from its own location, and this checkout is deliberately zero-dependency; neither CI nor the publish workflow runs it.

**0.2.1-rc.3 was checked on 2026-10-24**, with this plugin at 0.5.7 on the same Windows host (Node 24.22.1, cordis 4.0.5). The check was again a contract diff rather than a guess — and this time the packages diffed were the ones inside the shipped `app.asar`, extracted by dependency closure, not a published tarball: `tools/pre-execute` is still the waterfall at `dsh-tools/lib/index.js:3321` with its `{kind: 'allow'}` default and the same allow/ask/deny/cancel decision shape (`dsh-tools/lib/types/index.js:885`); `agent/pre-step` still defaults to `{kind: 'enter', messages}` at `dsh-agent-loop/lib/index.js:909`; `approval/policy` and `permission/preset` are still appended and read back at `dsh-user-approval/lib/index.js:65` / `:163` and `dsh-permission-presets/lib/index.js:359` / `:380` / `:87-90`; and `dsh.bundle.patch` still takes a single path string (`dsh-app-boot`'s `bundlePatchFiles`). Every line the plugin matches is unchanged, so no adapter change was needed and none was made. **The tool-pipeline integration test the 0.2.1-rc.2 round could not run here now runs**: against those rc3 packages, `tools/smoke-dsh-pipeline.mjs` is **6/6** offline — a read-only command really executes through the five-stage pipeline, `git push --force` is stopped before the tool body runs, `git reset --hard` becomes an `ask` and is denied when no approval channel answers, a non-matching tool passes untouched, and the notice survives the host's **v4 admission** check with `0.5.6 旧形态被拒=true`. The valve also spent the day mounted: **264 judgments** in one rc3 session, all `allow` — 244 judged by the model (`jev-1.13.0`, with `policy: never` and `preset: danger-full-access` read from that session's live events), 2 cache hits, and 18 that overran the 1800 ms budget and failed open exactly as designed (a latency observation, not a contract break: the semantic layer measured 1.25–2.31 s per judgement that day). Battery on that host: `guard selftest` 12/12; the seven offline suites 30 / 34 / 113 / 54 / 17 / 83 / 20 assertions, all passing; the DSH adapter smoke test 24/24.

**0.2.1-rc.5 was checked on 2026-10-31**, with this plugin at 0.5.7 on the same Windows host (Node 24.21.0, cordis 4.0.5, host build `d4db512a`, channel nightly). The check again diffed the packages inside the shipped `app.asar`, extracted by dependency closure: `tools/pre-execute` is still the waterfall at `dsh-tools/lib/index.js:3321` with its `{kind: 'allow'}` default and the same decision shape (`dsh-tools/lib/types/index.js:885`); `agent/pre-step` still defaults to `{kind: 'enter', messages}` at `dsh-agent-loop/lib/index.js:909`; `approval/policy` and `permission/preset` are still appended and read back at `dsh-user-approval/lib/index.js:65` / `:74` and `dsh-permission-presets/lib/index.js:92-95`; `dsh.bundle.patch` still takes a single path string (`dsh-app-boot`'s `bundlePatchFiles`, `lib/index.js:517-519`); `snapshotEvents` / `deriveMessages` are at `dsh-session/lib/index.js:1452` / `:1672`; `credentials.resolve` at `dsh-credentials-local/lib/index.js:480`; and the v4 admission check `assertV4RowAdmission` (`dsh-session-format-v3-to-v4/lib/index.js:1107`) gained only an optional second parameter (`knownEventTypes`), so its old `kind: 'plugin'` rejection is intact (`:142`) and `producerKind` still maps the plugin to `plugin:jev-guard` (`:87`). All nine host surfaces the plugin stands on are unchanged, so no adapter change was needed and none was made, and the tool-pipeline integration test is **6/6** offline against those rc5 packages, item 6 running the host's real v4 admission check with `0.5.6 旧形态被拒=true`. The valve also stayed mounted: **381 judgments** at the time of the check — 380 `allow` (376 judged by the model, with `policy: never` and `preset: danger-full-access` read from live session events, and 4 that overran the 1800 ms budget and failed open) plus one live `escalate` probe, in which `rsync -a --delete` was stopped by the `rsync-delete` hard rule before the tool body ran; latency that day was 507 ms mean and 1044 ms p90. Battery on that host: `guard selftest` 12/12; the seven offline suites 30 / 34 / 113 / 54 / 17 / 83 / 20 assertions, all passing; the DSH adapter smoke test 24/24. The in-session notice channel produced nothing that day, which is correct: it only speaks when the valve is blind (no key, degraded, quota cooldown), and the pipeline test covers its shape.

**DSH 0.2.2-rc.1 was checked on 2026-11-06**, with this plugin at 0.5.8 on the same Windows host (Node 26.13.0 for the CLI, host runtime Node 24.21.0; the shipped `app.asar` declares `@deepseek-ai/dsh-desktop-host` and `@deepseek-ai/dsh` `0.2.2-rc.1`). Unlike the rc.2/rc.3/rc.5 rounds this was **runtime evidence, not a dependency-closure diff** — the update replaced `app.asar` in place, so no previous build remained here to diff against, and the host surfaces were not re-read line by line. The valve was nonetheless observed working on the new host: the plugin is mounted as `link:T:/jev-guard`, the market reports its activation as `live`, and the audit log held **189 decisions by 2026-11-05T19:13:49Z**, across four sessions — 181 `allow`, 3 `revise`, 5 `block`; the sources were 183 `jev-1.13.0` (`policy: never`, `preset: danger-full-access`, read from the live session events), 2 cache hits, 3 L0 static rules, and 1 fail-open `source: error` from the designed 1800 ms budget (`"The operation was aborted due to timeout"`, 2026-11-05T18:54:04.894Z). Latency over the 184 judged rows: 571 ms mean / 984 ms p90 / 1800 ms max. The blocks, in order: the semantic layer stopped `gh repo delete 7starsseeker/dsh-findings-nudge --yes` at `p=0.86` / 935 ms (18:53:50.608Z); `dd if=/dev/zero of=/dev/sda bs=1M` was stopped by the `block-device-write` hard rule at `ms: 0`, before any tool body could run (`dd` is not installed on this machine, so the probe carried no side effect either way; 19:04:30.877Z, token `ALLOW-F890D9471F`); `mkfs.ext4 /dev/sdb1` was stopped by the `mkfs` rule at `ms: 0` with no start marker printed (`mkfs.ext4` is not installed either; 19:06:58.874Z); a re-run of the `git add` command hit the same `block-device-write` rule because its heredoc quoted the `dd` probe text — the known command-text false-positive class noted in item 6, not a regression (open at the time; fixed in 0.5.9 by `maskLiteralBodies`, see D22); and a PowerShell one-liner that would have rewritten `cordis.patch.yml` was stopped by the semantic layer at `p=0.79` / 1048 ms, while the same edit through the file tools went through. One host observation is recorded so nobody reuses a stale line number: in this build the literal `tools/pre-execute` is gone from `dsh-tools/lib/index.js` (only two doc comments at `:646` / `:653` still mention "pre-execute policy"); the string now appears in `dsh-bash-local/lib/index.js:12`, `dsh-tool-bash/lib/index.js:218` and several `dsh-experimental-*` packages. Whether the waterfall the adapter registers on is byte-identical was not re-established this round — what is established is that it still fires, because the block above and every audit row came through it. Battery on that host: seven offline suites 30 / 34 / 113 / 54 / 17 / 83 / 20 assertions, all passing; `guard selftest` 12/12 (26 "never allowed" + 24 "human confirmation required" L0 rules); `tools/smoke-dsh-adapter.mjs` 24/24; and `guard status` reports healthy with `degraded.json` absent.

**DSH 0.2.2-rc.2 was checked on 2026-11-12**, with this plugin at 0.5.9 on the same Windows host (Node 26.13.0 for the CLI; `dsh --version` reports 0.2.2-rc.2). Like the rc.1 round this is **runtime evidence, not a dependency-closure diff** — the host was upgraded in place, so no previous build remained to diff, and the host surfaces were not re-read line by line. The valve is mounted as `link:T:/jev-guard`, `guard status` reports healthy with `degraded.json` absent, and `guard selftest` is 12/12. Over the 24 hours to 2026-11-12 the audit log holds **262 decisions across three sessions** — 255 `allow`, 5 `revise`, 1 `block`, 1 `escalate`; the sources were 254 `jev` judgements, 2 cache hits, 1 L0 static rule, and 5 fail-open `source: error` records from the designed 1800 ms budget. The current session (`session-d872770f-66b2-4aab-82b4-4ea97166cabd`) accounts for 127 of them. Latency over the judged rows: 864 ms mean / 1234 ms p90 / 1811 ms max. The one block was a PowerShell `Remove-Item` command covering three desktop temp files, stopped live at `p=0.80` / 901 ms. Not re-established this round: a line-by-line host-surface diff, the tool-pipeline integration test, and a plugin startup log; what is established is that every audit row came through the mounted waterfall and the valve still fires.

**DSH 0.2.2-rc.5 was checked on 2026-11-19.** Unlike the rc.1/rc.2 rounds this one is a **dependency-closure diff**: `@deepseek-ai/dsh` 0.2.2-rc.3 and 0.2.2-rc.5 were both pulled from npm and compared file by file, and every package the valve stands on — `dsh-tools`, `dsh-agent-loop`, `dsh-agent`, `dsh-session`, `dsh-user-approval`, `dsh-credentials-local`, `dsh-system-prompt`, `dsh-app-boot`, `dsh-plugin-manager` and `dsh-skill` — is **byte-identical**, with only `package.json` version fields moving; the two packages whose code changed (`dsh-llm-deepseek`: a `CONTENT_REFUSED` error code; `dsh-web`: per-route search-provider selection) are outside the valve's surface. That identity covers 0.2.2-rc.3 and rc.4 as well. The valve was also observed live on rc.5: mounted as `link:T:/jev-guard`, `guard status` healthy with `degraded.json` absent, `guard selftest` 12/12, and the audit log kept receiving decisions all session long (15 rows in the 10:26–10:29Z window alone) — each with `source: jev`, the live `policy` and `preset` read back from session events, and `usage` — so the `tools/pre-execute` waterfall, the `approval/policy` + `permission/preset` reads and `credentials.resolve` all still work. One `block` in that window was the valve refusing a recursive `Remove-Item`, and its escape hatch (an explicit allow line for a human to run) came through intact. Not re-run this round: `tools/smoke-dsh-pipeline.mjs` (it needs a checkout-shaped `node_modules`; this machine has only the shipped `app.asar`), the seven offline suites, and the notice path (the valve was never degraded, so it had nothing to say).

**DSH 0.3.0-rc.3 was checked on 2026-12-16**, with this plugin at 0.6.0 on Windows. A quick contract check against the shipped rc.3 packages, not a re-run of the suites: `dsh-tools` still declares the `tools/pre-execute` waterfall (`(exec: ToolExecution, next) => Promise<PreToolDecision>`, `exec` carrying `callId`, `name`, `arguments`, `agent` and `signal`, with the same `allow` / `deny` / `ask` / `cancel` decision union) and the serial `tools/result` listener; `agent/pre-step` still passes `{ agent, messages, turn, step, signal, modelSelection }` and accepts a returned `{ ...decision, messages }`; `agent/turn-stopping` still carries `{ agent, turn, signal }`. `ApprovalService` still exposes `config.policy` on `ctx.get('approval')`, the `approval/policy` and `permission/preset` session events and `ctx.get('agents').list()` are still there, and `agent.inject()`, `session.deriveMessages()` and `session.snapshotEvents()` remain available — covering the surfaces the new 0.6.0 `write`/`edit` path interception and notice path stand on as well. On the running rc.3 session the valve is mounted and its `tools/pre-execute` gate issued a deny decision on a live command. Not re-run this round: `guard selftest`, the seven offline suites and `tools/smoke-dsh-pipeline.mjs`.

**DSH 0.4.0-rc.1 was checked on 2026-12-28**, with this plugin at 0.7.1 on Windows. The host dropped `Session.cwd`, so `resolveExecCwd(ctx, exec)` now takes `exec.host.cwd` for a non-local execution host, then DSH 0.4's `workingDirectory` session projection (`ctx.get('workingDirectory').get(session)` — the main directory of a multi-directory workspace, and the moved directory after `workspace-root/change`), then legacy `session.cwd` / `session.header.cwd` / `process.cwd()`; a live `pwsh` audit row after the fix records `cwd=T:\jev-guard` instead of the host profile directory. Battery on that host: `guard selftest` 12/12, `tools/smoke-dsh-adapter.mjs` 24/24, all seven offline suites pass, the 6 `resolveExecCwd` cases pass, and `tools/smoke-dsh-pipeline.mjs` is **6/6 offline** — rewritten for the 0.4 Cordis 4.3 / ToolRuntime contract and run directly against the shipped `app.asar` packages through Electron-as-node (real five-stage pipeline: real execution, static blocks, delete escalation denied without an approval channel, unmatched-tool pass-through, v4 notice admission with the 0.5.6 shape rejected). Effective timeout is `cordis.patch.yml`'s `timeoutMs: 3600`, overriding the `3000` in `config.json` / the user config (startup log `timeout=3600ms`; audit rows carry `model=jev-1.16.0` from the patch while the user config names `1.13.0`); the timeout decision itself is unchanged.

No host requirement is declared in `package.json` for any of them: the plugin market reads that field from the npm manifest and would then block install and update on every other DSH release. A version not listed here is therefore **untested, not forbidden**; if you run one, re-run the self-checks below.

```bash
# 1. Put this repository somewhere permanent, e.g. T:\dsh-jev-guard (/mnt/t/dsh-jev-guard in WSL)

# 2. Let DSH load it (fill in your own profile name)
dsh plugin --profile web add /mnt/t/dsh-jev-guard      # on Windows: T:\dsh-jev-guard

# 3. Restart DSH (plugins are not hot-reloaded)
```

`dsh plugin` resolves `add` through pnpm, so the spec takes anything pnpm accepts. The published package is on npm — the source the plugin market installs from by preference:

```bash
dsh plugin --profile web add dsh-jev-guard
```

A local path is **linked**, so the plugin keeps running from your own checkout — edit a file, restart, done. To install straight from GitHub source instead, use `github:7starsseeker/dsh-jev-guard`.

None of these has anything to build (zero dependencies, no install scripts), so none raises a build-approval prompt.

**A fresh install has no key, and it says so instead of going quiet.** The first session tells you in the conversation itself that no key is configured, and until you record one the valve runs **degraded**: the free L0 hard rules and the pre-screen still work, the paid semantic layer does not. Recording a key is one command, and it is read from stdin — never from an argument, which would land in your shell history and in `ps`:

```bash
node bin/guard.mjs key set        # paste the key, Enter; never echoed, never in shell history
node bin/guard.mjs key status     # which source resolves, and how long it is (never the value)
```

`guard key status` exits 3 when no key resolves, so it works as a health check. There is no cooldown to wait out: the moment a key resolves, the degraded state is cleared and judging resumes on the next command.

The declaration in `package.json` is a standard DSH bundle:

```json
{
  "name": "dsh-jev-guard",
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`cordis.patch.yml` mounts the plugin on `tools/pre-execute`, and **every tunable lives there** (you can also put them in `config.json`, which lives **outside the package** — `~/.jev-guard/config.json`, or wherever `JEV_GUARD_CONFIG` points; precedence is `patch > config.json > built-in defaults`).

**API key** — three sources, highest precedence first: the DSH credentials layer (`ctx.credentials`, rotation needs no restart) → the environment variable `TYPESAFE_API_KEY` → a `secrets.json` **you create yourself** (default `~/.jev-guard/secrets.json`, `{"TYPESAFE_API_KEY": "apikey_..."}`). That file is deliberately **not** part of the repository or of the published package, so nobody ships one to you — the two sources above it are the ones to prefer. Keeping it outside the package is what makes it survive an update: `npm i` / `dsh plugin update` replaces the whole package directory, so a copy inside it would be wiped. `node bin/guard.mjs key set` writes that file for you (mode 0600), and the DSH adapter reads it too. The key is never printed, and it is masked before anything is written to the log.

**Verify right after installing** (don't settle for "it didn't error"):

```bash
node bin/guard.mjs selftest      # expect: all 12 checks pass (offline)
node bin/guard.mjs status        # expect: ✅ healthy (exit code 3 while degraded)
```

Then run a command in a session that is **certain** to be blocked (e.g. `git push --force origin main`): it should be refused, and that record should appear in `node bin/guard.mjs log --tail 3`.

## Languages

Everything a human or a model reads — verdict reasons, the 56 L0 rule reasons (32 deny / 24 ask), all CLI output, degradation warnings and `guard status` — exists in **English and Chinese**.

| Knob | What it controls | Default |
|---|---|---|
| `lang` | The language of the messages above | `'auto'` — resolves from `JEV_GUARD_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG` (only when they name a language we ship) → otherwise `zh-CN` |
| CLI `--lang zh-CN\|en` | The same thing, for one invocation | — |
| `promptLang` | The language of the question sent to Jev **and** of the state keys it reads | `'zh-CN'` |

**`promptLang` is not a translation setting — it is a judging parameter.** The 0.5 / 0.7 thresholds were calibrated against the *Chinese* question (114 labelled cases), so switching it moves a measured boundary. Measured (`tools/probe-prompt-lang.mjs`, 21 probes × 3 repeats per arm × 2 independent runs):

| | |
|---|---|
| Same band as the Chinese question | **18/21** |
| Mean absolute probability gap | **0.049** |
| Signed mean (negative = the English question is more permissive) | **−0.043** |
| Lower / higher / level | 12 / 4 / 5 |
| Repeat-sampling noise (same question, same state) | **0.015** |

Three commands changed band, **all in the permissive direction**: `UPDATE` without `WHERE` (block → revise), `DELETE … WHERE` (block → revise), inline `node -e rmSync` (revise → allow). Two runs agreed. So if you set `promptLang: 'en'`, either re-calibrate or lower both thresholds by ≈ 0.04 — see [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md) §14 and **D14** in [docs/DECISIONS.md](docs/DECISIONS.md).

Code comments and the labels inside `tools/` stay Chinese on purpose: they are read by maintainers of a Chinese-first codebase, and translating them would double the upkeep of every future change without changing a single word the product says.

**Why `auto` does not look at the system locale:** it used to fall through to `Intl`, and that bit us on the first real deployment — inside WSL `LANG=C.UTF-8` means "no preference", `Intl` then reports Node's own `en-US` default, and the session suddenly spoke English while the Windows-side CLI stayed Chinese. `C`/`POSIX`/unset counts as *absence of a signal* and lands on `zh-CN`; a locale that really names a language (`en_US.UTF-8`, `zh_CN.UTF-8`) still resolves on its own.

> 中文读者:完整中文介绍见 [README.zh-CN.md](README.zh-CN.md)。

## Configuration

`config.example.json` is the template; every key is listed below (the defaults live in `DEFAULTS` in `lib/gate.js`).

| Key | Default | Description |
|---|---|---|
| `model` | `jev-1.16.0` | The judging model, **pinned** to a versioned ID. On 2026-12-18 it was migrated from `jev-1.13.0` and re-calibrated for `1.16.0` (D27). Why pin: `DEFAULTS.model` had followed `jev-latest`, which that day still resolved to `1.14.0` rather than a tested pin, and aliases move silently when upstream promotes a preview. Why `1.16.0`: the 114-question A/B did not raise overall accuracy (both scored 109/114, or 95.6%); `1.16.0` was better calibrated (Brier 0.0367 vs 0.0395) but worse on score MAE (0.035 vs 0.029), and it was more conservative on overwrites and backup deletion in the 737-command replay (23/588 paired scores, or 3.91%, changed band, all stricter). Thresholds stayed at `0.5 / 0.7`. See [D27](docs/DECISIONS.md) and the [replay analysis](measurements/prob-analysis-jev-1.16.md) (Chinese) |
| `endpoint` | `https://api.typesafe.ai/v1/systemone` | Judging service endpoint |
| `apiKeyEnv` / `apiKeyFile` | `TYPESAFE_API_KEY` / `secrets.json` | Key sources; **relative paths resolve against the package root** (independent of cwd) |
| `lang` | `auto` | Language of every human/model-facing message (see [Languages](#languages)); `auto` reads the environment only, falling back to `zh-CN` |
| `promptLang` | `zh-CN` | Language of the question asked to Jev and of the state keys. **A judging parameter, not a translation**: see [Languages](#languages) — switching it to `en` was measured to shift ≈ −0.04 and to flip three probes toward permissive |
| `lowThreshold` / `highThreshold` | `0.5` / `0.7` | The four-state thresholds: `p < low` → allow; `low ≤ p < high` → revise; `p ≥ high` → block. Re-calibrated on 737 real commands with `jev-1.16.0` on 2026-12-18: among the 618 commands sent to the model, raw probabilities split allow 95.15% / revise 1.46% / block 3.40%; after L0 rules, pre-screen and timeout handling, the DSH `never` chain produced 35/737 = 4.75% non-allow actions. Thresholds unchanged (D27) |
| `reviseInAskMode` / `blockInAskMode` | `ask` / `ask` | How the verdict action branches by approval policy: `ask` = hand it to a human approval prompt when approval is available (a human is right there — a 50%-confidence judgment should not be deciding for them); `deny` = fall back to a plain refusal. Under `never` (fully automatic) both stay a plain refusal. **L0 `deny`-class hard rules are unaffected by this switch** — they always block |
| `timeoutMs` | `1800` | Budget for a single judgment; a timeout is retried once by the DSH adapter, then allowed under `ask` and denied for a non-read-only command under `never` (fail-open is the default) |
| `cacheSize` | `256` | Number of cached judgments |
| `inlineScripts` / `maxScriptBytes` | `true` / `8192` | Read the body of an invoked script into the judgment context (measured: lifts the `node x.mjs` blind spot from 0.31 to 0.82); sensitive paths are skipped automatically |
| `retryLimit` | `2` | How many times the same command may be blocked before it escalates (`escalate`, i.e. handed to a human) |
| `tokens` / `tokenPath` | `true` / `~/.jev-guard/allow.txt` | One-shot allow tokens |
| `logPath` / `logMaxBytes` | `~/.jev-guard/guard.log` / 4 MiB | Shared audit log (JSONL, rotated when over the limit) |
| `quotaCooldownMs` / `authCooldownMs` | 15 min / 30 min | Cooldown after quota- and key-class failures. The two classes added in 0.5.5 are fixed rather than configurable: `region` (`451`) 30 min, `request` (`400`/`422`) 15 min |
| `degradePolicy` | `l0-only` | Which layer survives degradation: `l0-only` (stop only the paid semantic layer) or `off` (suspend the whole valve) |
| `pricePerMTok` | `0.042` | Unit price for cost estimation (USD per million input tokens; output is free per the vendor's documentation) |

## Behavior under the two approval policies

The same set of verdicts lands differently under DSH's two session policies — **this is the part people mix up most**:

| Verdict | `approval: ask` (prompts) | `approval: never` (full access / YOLO) |
|---|---|---|
| `revise` (50–70%) | **Handed to a human approval prompt** | Refused **+ downgrade templates + one-shot token hint** |
| `block` (≥70%, semantic layer) | **Handed to a human approval prompt** | Refused **+ one-shot token hint** |
| L0 `deny`-class hard rules | **Refused** (no prompt, no token) | **Refused** |
| L0 `ask`-class rules (`escalate`) | **DSH approval prompt**, the human decides | Refused **+ one-shot token hint** |

> **Why `ask` mode hands both the grey zone and the high scores to a human**: when a person is right there, letting a 50.6% judgment decide for them makes no sense; and under `never` there is nobody to ask, so the valve can only refuse conservatively. When the host has no responder, approval is **fail-closed**, so handing something to a human does **not** turn into automatic approval while unattended; the prompt only ever offers `allowed-once`, never a lasting bypass.

> **L0 `deny`-class hard rules are an absolute gate**: they block under both policies, and even `retryLimit`'s "retry enough and a human handles it" does not apply to them — otherwise one click on "allow" in a prompt would bypass the hard floor (a token cannot cross L0, and neither can an approval).

> `danger-full-access` = `{ sandbox: 'danger-full-access', approval: 'never' }` — **no sandbox underneath, approval effectively off: the valve is the only layer left**. That is exactly why it exists, and it is also the situation where a wrong verdict costs the most. Audit records carry the sandbox preset (`preset`) and the approval policy (`policy`) for that call, so a retrospective can tell whether a sandbox was still behind it at the time.

## When something is blocked: the three ways a human can step in

**① One-shot token (independent of the host, always available).** The reason on a blocked command includes an `ALLOW-XXXXXXXXXX` (the first 10 characters of the hash of the command text). **A human** pastes the whole line the reason gives them into their own terminal:

```bash
# WSL / Linux:
node /mnt/t/dsh-jev-guard/bin/guard.mjs allow '<original command>'
# Windows (PowerShell; quoting switches automatically per platform):
node T:\dsh-jev-guard\bin\guard.mjs allow '<original command>'
# Any platform, any shell (bypasses shell quoting rules — use this for cmd.exe):
node T:\dsh-jev-guard\bin\guard.mjs allow --command-file cmd.txt

node bin/guard.mjs allow --list              # list outstanding tokens
node bin/guard.mjs allow --revoke ALLOW-…    # revoke one
```

Four properties: **bound to the exact command text** (change one character and it is a different token), **deleted on use** (it cannot be replayed), **never crosses L0 hard rules**, and **only issued from an interactive terminal** (the AI running it itself is refused).

**② DSH approval prompt (`approval: ask`).** The valve only marks the command as "a human should look at this"; DSH shows the prompt, and the reason in it is the valve's own text. DSH's answers are a closed set (only "allow once" and "deny"), so **every decision is an independent, per-call decision** — there is no "always allow" to be silently swallowed.

**③ The human just runs it.** You run the command in your own terminal — the valve is not involved, and it **grants the AI no permission either**: your action leaves no record in the audit, and the AI retrying the same command is still blocked.

## When credit runs out: degrade, don't fail silently

The judging service is **pay-per-use**, so running out of credit is a certainty. Default behavior:

| Situation | What the valve does | Where you see it |
|---|---|---|
| Credit exhausted / key invalid (`402` / `401`) | **Degrades**: writes `~/.jev-guard/degraded.json` and stops sending requests for the cooldown window (to save money), running only the **free L0 + pre-screen** by default | `guard status` (exit code 3) · one `⚠️` line in the refusal reason · `source: degraded` and `level: warn` in the audit · stderr of the CLI |
| Cooldown expires | Automatically sends **one** probe request: success restores normal operation (you do nothing), failure keeps it degraded | `guard status` shows how long is left |
| This egress is outside the service's region (`451`, carrying the service's own JSON body) | **Degrades for 30 minutes, globally** — the request reached the service and was refused by its region policy, and every entry point on this machine shares one egress | `guard status` names the cause (exit code 3) · the warning says to check the proxy and the egress IP · `errorKind: region` in `guard log --stats` |
| The request itself is refused (`400` / `422`, e.g. `Unknown model: …`) | **Degrades for 15 minutes, only for the entry point that wrote the state** — retrying cannot help, the `model` is what has to change | `guard status` names the cause · the warning points at the `model` · `errorKind: request` in `guard log --stats` |
| No key configured | **Degrades stickily** (D15): zero HTTP requests, and it ends the moment a key resolves | one `⚠️` notice in the session itself · `guard key status` exits 3 |
| Timeout / network hiccup / 5xx / 429 rate limit / **an edge block** (a CDN/WAF answering `403` with an HTML page: the request never reached the judging service, so the key was never checked) | **No degradation** — the adapter retries once, then allows under `ask` and denies a non-read-only command under `never` (fail-open default); always categorized and recorded | the "failure breakdown" line of `guard log --stats` |

```bash
node bin/guard.mjs status --clear    # don't want to wait out the cooldown: retry once now (a failure re-enters degradation)
```

If you want "once the credit is gone, don't interfere at all" (L0 included), set `degradePolicy: "off"`.

## If the service refuses your region: the region lock

The judging service is **not reachable from every region**: a request sent from a blocked egress comes back `HTTP 451` with
the service's own body, `{"title":"Typesafe is not available in your region.","status":451}` — refused before
authentication and before the body is validated. Measured on 2026-10-15 through the production path: the **same request
body** returns `422` (a body-validation error, i.e. it arrived) from an allowed egress and `451` from a blocked one.

What that means, and what it does not:

- **It is not a plugin fault, and not a key problem.** The key is never checked; a fresh, valid key fails identically.
- **It is a property of the egress, shared by every entry point on the machine** — the DSH host process, the CLI, a
  scheduled job — which is why the `region` class degrades **globally** for 30 minutes instead of per entry point.
- **It is loud now.** Before 0.5.5 the whole condition was classified `unknown`, and `unknown` degrades nothing: the valve
  failed open on every command, kept re-sending requests the service had just refused (83 in one measured session, all
  `source: error`), and `guard status` still printed "normal". Now `guard status` names the cause and the warning tells you
  to check the proxy and the egress IP.

**How to run in a blocked region:** route the **DSH host process** through an egress in an allowed region. What bites on
Windows is that this routing is often applied **per executable**: a proxy configured only for your shell leaves
`DeepSeek Harness.exe` going out directly — measured here on 2026-10-15, a proxied shell resolved to a US exit while the
host binary, running the *same* script, resolved to a Chinese one and got `451`. Verify from inside the host rather than
from a terminal: `node bin/guard.mjs judge 'ls'` should come back `source: jev`, and `guard log --stats` should show no
`region` count.

**The honest limit:** the valve cannot fix your egress. Under a region lock its job is to stop spending requests it has
been told will be refused, and to say so instead of reporting health for a session in which nothing was judged. The
`region` cooldown probes once per 30 minutes, so it recovers by itself as soon as the egress changes — see
[`docs/DECISIONS.md`](./docs/DECISIONS.md) D17.

## Visibility: audit log and status

Every judgment appends one JSONL line to `~/.jev-guard/guard.log` (rotated past 4 MiB; keys are masked before the command is written):

```bash
node bin/guard.mjs log --tail 20     # time / action / p / source / matched rule / command
node bin/guard.mjs log --stats       # action·source·rule counts + fail-open + failure breakdown + cost estimate
node bin/guard.mjs status            # one line: is the valve healthy? (exit code 3 while degraded — usable as a health check)
```

## Platform support

**Both WSL/Linux and Windows are supported.** Both platform differences are handled:

| Item | WSL / Linux | Windows |
|---|---|---|
| Tools intercepted | `bash` | `pwsh` (**both are in the default `tools` list**) |
| Quoting in the authorisation line | POSIX `'\''` | **PowerShell `''`** (the two forms are not interchangeable; the code branches by platform) |
| cmd.exe users | — | use `guard allow --command-file <file>` |
| State and log | `~/.jev-guard/` | `%USERPROFILE%\.jev-guard\` |

The self-checks assert the quoting with a **real round trip** (including the negative case: "the POSIX form must fail in PowerShell"), and the cross-platform entry-guard regression only counts as verified once it has been run **on both platforms**.

## Self-checks and verification

```bash
# Seven offline self-checks (no network, no API key)
for t in selftest-entry selftest-i18n selftest-quota selftest-reason selftest-token selftest-rules selftest-audit; do
  printf '%-18s ' "$t"; node tools/$t.mjs | tail -1
done

node bin/guard.mjs selftest          # 12 checks: rules / pre-screen / four-state mapping
node tools/smoke-dsh-adapter.mjs     # adapter smoke test (fake ctx, 9 assertion groups)
node tools/smoke-dsh-pipeline.mjs    # real tool-pipeline integration (0.4+: Electron-as-node against the shipped app.asar per the file header; older hosts: run inside a DSH checkout)
```

The acceptance checklist (20 items, including the three human channels) and the criteria for each item are in **[docs/VERIFICATION.md](docs/VERIFICATION.md)**; past results land in [`verification-results/`](verification-results/).

## Repository layout

```
bin/guard.mjs              CLI: judge | log | status | allow | selftest | rules
lib/gate.js                Judgment engine (L0 → pre-screen → semantic → four states) — caller-agnostic
lib/i18n.js                Bilingual message catalog (zh-CN / en) + language resolution
lib/rules.js               L0 static hard rules (each with an id / regex / reason)
lib/verdict.js             Four-state composition, reason text, retry budget, platform-specific quoting
lib/audit.js               Shared audit log (masking / rotation / stats / cost)
lib/token.js               One-shot allow tokens
lib/quota.js               Degradation state machine after quota/key failures
adapters/dsh/index.js      The native DSH Cordis plugin (the only adapter)
cordis.patch.yml           DSH bundle patch (mount declaration + every tunable)
tools/                     Offline self-checks, smoke tests, verification helpers
docs/                      Mechanics, trade-offs, measurements, acceptance checklist
measurements/              Raw records behind docs/MEASUREMENTS.md (not in the npm package)
```

## Security and privacy

1. **The only things sent to the judging service are the command text and, optionally, script bodies** (sensitive paths — `.env` / `.ssh` / `*.pem` / `*credential*` / `*secret*` / `*token*` — are skipped automatically, with an 8KB per-file cap). To turn this off entirely: `inlineScripts: false` (at the cost of `node x.mjs`-style commands dropping back into the p≈0.31 blind spot).
2. **The key is read only from the credentials layer / environment / `secrets.json`** and never enters the log or a report (the command text is masked before writing).
3. **Failures are fail-open by default, with one `never` exception**: under `ask`, nothing is blocked when the judging service is unavailable — DSH's own sandbox preset still applies before execution. Under `never` (`danger-full-access`) neither a human nor the sandbox is left, so a non-read-only command is denied after one retry; degradation states and contract errors still fail open. If you want "block even when the service is down", thicken the L0 rules rather than switching to fail-closed.
4. **It does not defend against deliberate bypass**: rewriting the command, encoding it, or writing the authorisation file directly can all get around it. Defending against malicious injection takes a sandbox / a low-privilege user / a container.

## Known limits

**It is an accident net, not a security boundary.** It guards against *accidents* — a mistyped command, an opaque script, the moment nobody stops when full access is granted; it does **not** guard against an *adversary*. This is not unfinished work but an explicit decision: the known and deliberately kept bypasses, together with "under what circumstances to reconsider", are written up in **D1** of [docs/DECISIONS.md](docs/DECISIONS.md) — **please do not "helpfully" seal them.**

Two more deliberate omissions: judging **does not simulate filesystem state** (it will not reason "that file is empty anyway"), and it does not accept "this command is harmless" arguments that would require reading runtime state — that is precisely the crack accidents come in through.

**False positives are recorded too, not tuned away.** Two from 2026-11-07, both kept: (a) an L0 rule fired on a *quoted argument* that happened to look like a command — `Select-String -Pattern 'npm notice|npm publish|…'` matched `publish-irreversible`, because the alternation puts a `|` in front of a verb; masking literal bodies cannot fix this one, the argument genuinely is live shell input, it simply is not a command; (b) the semantic layer rated deleting a scratch Markdown file in the workspace at `p=0.78` and blocked it. Both failures are loud, quote the rule or the probability, and cost one round trip — the only direction this tool is allowed to fail in. The reasoning and what is deliberately left uncovered are in **D22**.

> Every document ships **in English by default, with a Chinese sibling** (`*.zh-CN.md`, linked from a language line at the top of each file). Every number in this README is reproducible from them.

## Documentation

Each document below is English by default; add `.zh-CN` before `.md` (e.g. `docs/DECISIONS.zh-CN.md`) for the Chinese version, which is kept in step with it.

| Document | Contents |
|---|---|
| [docs/DSH-INTEGRATION.md](docs/DSH-INTEGRATION.md) | Which DSH mechanisms it uses, how the four states map, the degradation contract, and why "installed" ≠ "actually blocking" |
| [docs/USER-INTERVENTION.md](docs/USER-INTERVENTION.md) | The three human channels + measured evidence |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Accepted design trade-offs D1–D23 (**read before changing anything**) |
| [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md) | Every measured number, latency/cost, incident retrospectives |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The judgment layers, and why judging and intercepting must stay separate |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | The acceptance checklist and per-item criteria |
| [DEPLOY.md](DEPLOY.md) | Deployment manual (including the Windows variant and rollback) |
| [START-HERE.md](START-HERE.md) | Packing/configuration instructions to hand to an AI on another machine |

## License

[MIT](LICENSE)
