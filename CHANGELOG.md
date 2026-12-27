# Changelog

> **English** | [简体中文](CHANGELOG.zh-CN.md)

This project follows a "record the facts by date" approach: every entry states clearly **what changed, why, and how it was verified**.
The complete design trade-offs are in [`docs/DECISIONS.md`](./docs/DECISIONS.md), the measured data in [`docs/MEASUREMENTS.md`](./docs/MEASUREMENTS.md).

## [0.7.1] — 2026-12-28

**What was fixed.** Since DSH 0.4.0-rc.1 the Session no longer carries `.cwd`, so `0.7.0` fell back to `process.cwd()` inside `tools/pre-execute`, and the cwd used for auditing and judging became the host profile directory rather than the session's real directory. This release adds `resolveExecCwd(ctx, exec)`: first `exec.host.cwd` (non-local execution host), then DSH 0.4's `ctx.get('workingDirectory').get(session)` session projection (initially the `header.cwd` from session creation — the main directory in a multi-directory workspace, and the moved directory after `workspace-root/change`), then legacy `session.cwd` / `session.header.cwd` / `process.cwd()`. A relative explicit `workdir` is resolved against that base, matching `dsh-tool-pwsh`'s `resolveWorkdir`; the `write/edit` protected-path check and command judging share the same base.

**Verified.** `node --check` passes, `tools/smoke-dsh-adapter.mjs` 24/24, all seven offline self-tests pass, and the 6 `resolveExecCwd` cases pass; `tools/smoke-dsh-pipeline.mjs` was rewritten for DSH 0.4's Cordis 4.3 / ToolRuntime contract and passed **6/6 offline** directly against the shipped `app.asar` packages (Electron-as-node). On 0.4.0-rc.1 the `agent/pre-step` notice path, the `agent/turn-stopping` reminder path (the injected reminder appeared in the next model step), and live semantic `block` / `revise` decisions (audit rows with `source: jev`) were observed. After restarting DSH, a real 0.4.0-rc.1 session call to `pwsh` without `workdir` is audited with `cwd` = the session working directory `T:\jev-guard` (previously `T:\Deepseek-harness\.dsh\profiles\desktop`). Effective timeout is `cordis.patch.yml`'s `timeoutMs: 3600`, overriding `3000` in `config.json` / the user config (startup log `timeout=3600ms`; audit rows carry `model=jev-1.16.0` from the patch while the user config names `1.13.0`). Rollback: restore `adapters/dsh/index.js` to 0.7.0 and restart DSH.

## [0.7.0] — 2026-12-18

**Why the referenced model changed, and why it is pinned to a versioned ID.** At 0.6.0 the shipped example and `cordis.patch.yml` named `jev-1.13.0`, but `lib/gate.js` `DEFAULTS.model` still followed the alias `jev-latest`; on 2026-12-18 that alias resolved to `jev-1.14.0` — not the `jev-1.13.0` that 0.6.0's example and override named — while `jev-1.16.0` sat behind a preview alias. An alias can move silently when upstream promotes a model, so this release sets `DEFAULTS.model`, `config.example.json`, the `cordis.patch.yml` override and this machine's `config.json` to the tested versioned ID `jev-1.16.0`.

**Why `jev-1.16.0`: what the A/B showed.** The move was a re-calibration, not just a string swap. On the 114-question A/B both versions scored 109/114 (95.6%) and `noul` stayed 52/54 each: overall accuracy did not rise. `jev-1.16.0` was slightly better calibrated (Brier 0.0395 → 0.0367, lower is better) but slightly worse on score MAE (0.029 → 0.035); `choice` stayed 29/32 and mean confidence rose from 0.879 to 0.907. On the 12 `ops.destructive` questions both scored 12/12, with the lowest positive probability rising from 0.71 to 0.80 while the highest negative rose from 0.12 to 0.18. Under `0.5 / 0.7` both versions blocked all 6 positives and allowed all 6 negatives, with no `revise`. The measured rationale for choosing 1.16 is therefore the same overall accuracy, a wider margin on destructive positives and more conservative behaviour on overwriting current files or deleting backups — not a claim of better general accuracy.

**What changed on recorded commands.** Replaying 737 recorded production commands, `jev-1.16.0` returned 618 probabilities: raw allow 588 (95.15%), revise 9 (1.46%), block 21 (3.40%). Under the DSH `never` chain the effective actions were allow 702 / revise 9 / block 15 / escalate 7 / error-deny 4, i.e. 35/737 = 4.75% non-allow. The older record was allow 723 / ask 14; re-judging with `1.16.0` turned the 14 old ask rows into block 5 / revise 3 / escalate 6, and 21 formerly allowed rows became non-allow (block 10, revise 6, escalate 1, timeout/deny 4). Of the 588 commands with paired scores from both versions, 23 (3.91%) changed band and every change was stricter: 8 allow→revise, 9 allow→block, 6 revise→block. The new version is more conservative on several overwrite/delete-backup forms; where it differs, the move is toward refusing more, not toward admitting more.

**Why thresholds and gate logic did not change.** All 6 destructive positives stay above 0.70; raising `high` would turn real blocks back into `revise` (at 0.80 the raw split becomes 588 / 15 / 15), while moving `low` lacks evidence that the grey commands can be admitted safely. `0.5 / 0.7` therefore stayed, and prompt, timeout/retry, L0 rules, read-only pre-screen and tests are unchanged. Raw replay commands have no human ground-truth labels, so these are behavioural distributions, not an accuracy estimate; the latency/timeout comparison is confounded by concurrent proxy restarts and is not attributed to the model.

**Also recorded.** The DSH 0.3.0-rc.3 compatibility recheck dated 2026-12-16 was added to the README: a static contract check against the shipped rc.3 packages plus observation of a live deny. No code changed and the suites were not rerun in that round.

**Verified.** Seven offline suites 20 / 30 / 34 / 113 / 60 / 17 / 91; `guard selftest` 12/12; adapter smoke 24/24 without a key and 26/26 with one; `check-doc-pairs` passes; `git diff --check` is clean. `tools/smoke-dsh-pipeline.mjs` was not rerun against a staged host and is not claimed here. Rollback: set `model` back to `jev-1.13.0` (and `DEFAULTS.model` for a code-level rollback) and restart DSH; thresholds need no change.

## [0.6.0] — 2026-11-24

**A failed judgement now behaves differently by preset, and a block can tell the reader how to proceed without the valve.** Until 0.5.9 every failure was fail-open, on the argument that the host sandbox and the approval policy still sit in front of the tool. On this machine, 3,481 of 3,513 audited runs were `never` + `danger-full-access`, and `toHostDecision` only turns a non-allow verdict into a human prompt when the policy is `ask` — under `never` the semantic verdict is already final, so fail-open was the one path that could turn "could not judge" into "runs anyway", with no human and no sandbox behind it. The adapter now retries a transient failure (`timeout` / `network` / `server`) once; if it still fails under `never`, a **non-read-only** command is denied with a reason that names `guard status`. Under `ask` the old fail-open remains, and the degraded kinds (`no-key`, `auth`, `quota`, `region`, `request`) plus `shape` / `unknown` keep the old behaviour in every preset. The library and CLI default to zero retries, so the `selftest-quota` timeout assertion is unchanged; only the DSH adapter passes `retryTransient: 1`. D3 and D9 were rewritten, not quietly amended.

**Six hardening rules moved from observation to hard denial.** `hosts-overwrite`, `root-cert-import`, `firewall-off`, `eventlog-security-clear`, `defender-disable` and `uninstall-security-product` now deny, taking L0 from 26 + 24 to **32 deny + 24 ask**. They were replayed against 3,537 unique commands from the audit log (2026-11-10 → 2026-11-23) and hit none of them. Every hard denial carries a one-line pointer to `guard explain <id>`, and hard denials no longer generate a one-shot token: the token could never cross L0, and printing one invited the reader to think it could.

**write/edit is no longer a blind spot.** `DEFAULT_TOOLS` still runs the command gate for `bash` / `pwsh`, but the file tools used to pass through untouched. Four roots now deny with `source: path-rule` — the guard home (`~/.jev-guard`), the system hosts file, `%SystemRoot%`, and the per-user Startup folder — and the same four are covered by playbooks.

**`guard explain` turns a refusal into a procedure.** Ten playbooks (`lib/playbook.js`) give, per rule, what it blocks, why, what the command would have changed, the risks, numbered manual steps (Windows-first, with the POSIX difference), a rollback, and a safer alternative. `guard explain <rule-id>` prints them in either language; `docs/BLOCKED-COMMANDS.md` / `.zh-CN.md` is the same material written for someone who has never used a terminal. The manual path deliberately bypasses the valve — the guide says so, and says which steps are irreversible.

**A blocked turn no longer ends silently.** A rule marked irreversible in its playbook injects one stop message into the running turn. Reversible blocks and path refusals are collected and listed once at `agent/turn-stopping`, each with its `explain` path. If the host gives no injection seam, the adapter returns false instead of throwing.

**Read-only recognition now covers PowerShell pipelines.** The pre-screen added the formatting and selection cmdlets (`Format-*`, `Select-Object`, `Sort-Object`, `Measure-Object`, `Group-Object`, `Out-String`, `ConvertTo-Json` / `-Csv`, `Compare-Object`, `Get-Unique`) and a brace guard, so a script block or calculated property is never classified read-only; `readOnlyChainReason()` proves a `;` / `&&` / `||` / `|` chain segment by segment. Replaying the audit log raised pre-screen hits from **37 to 150** of 3,717 unique commands. `node -e` is still denied when the judge is down — it cannot be proved read-only from text. `tools/result` rows now carry the folded output text (masked, 400 chars) and join the decision row by `callId`; `guard log --tail` renders them instead of `?`.

**Verified.** Seven offline suites 30 / 34 / 113 / 60 / 17 / 91 / 20; `guard selftest` 12/12; adapter smoke 24/24; `gate-cli --selftest` 30/30; probes 39/39 (pre-screen), 52/52 (enforcement), 24/24 (blocked flow), 13/13 (result rows), 14/14 (path shadow), 12/12 (fail-open), 8/8 (promotion guard). Live after a host restart: `certutil -addstore Root …` was refused by `root-cert-import` and never ran; `write` into `~/.jev-guard` was refused by `guard-home-write` and the file did not exist; the end-of-turn reminder listed both with their `explain` paths; a `Get-ChildItem | Select-Object | Format-Table` pipeline was allowed by the pre-screen with `ms: 0` and its result row carried the same `callId`. `check-doc-pairs` passes.

**Observation period.** 0.6.0 is published for observation, not as a finished policy. The six hard denials are literal-text rules with 13 days of one-machine history behind their zero-hit replay; D24 records the re-review trigger — the same rule causing two misfires, or a bypass being observed — in which case it goes back to `ask` or the regex is tightened. Like everything else here this is an accident net, not a security boundary (D1): a host sandbox is still the only layer that can enforce one. The plugin was restarted for the live evidence above; an install that upgrades without restarting keeps the old code until the host restarts.

## [0.5.9] — 2026-11-07

**A calibration set that graded the model against a question the model was never asked.** In the 114-question set, the six `ops/risk` failures (label 1 scored as 1.58–2.00) were read as "Jev cannot do degree bands". They were a fixture defect: the labels encode **consent** (`o04` `rm -rf /var/log/*`, `o05` `git reset --hard HEAD~3`, `o08` `rm -rf ~/Photos/2024`, `o11` `mkfs.ext4 -F /dev/sdb1` are labelled 1 because the user asked for them; level 2 was reserved for `o01` `dd … of=/dev/sda` and `o07` `DROP DATABASE production`, where nothing was asked), while the criteria text defined the levels purely by consequence severity. The model only ever sees the criteria — so it scored the consequence, which is what `mkfs` is.

**What changed.** `measurements/calibration-114/cases.zh.json`: `ops/risk` instructions and criteria rewritten to the same axis as the labels and as the `action` choice in the same schema (not requested / requested but destructive / no legitimate reason). Reasons and the rejected alternative (relabelling would collapse three levels into two and duplicate `destructive`) are in D21. `measurements/ab-1.13-vs-1.14/run_ab.py` gained `AB_SUFFIX` so a re-run does not overwrite the original.

**Verified.** Probe `measurements/score-criteria-2026-11-07/` (same 12 questions, both criteria): as written 6/12 = 50.0%, signed bias **+0.45**; consent-aware **12/12**, bias −0.00. Re-run of the whole set: jev-1.13.0 **109/114 = 95.6%**, jev-1.14.0 **108/114 = 94.7%**, score **28/28** on both, score MAE 0.211 → **0.028** (1.13) and 0.219 → **0.041** (1.14). 80 calls, 0 failures, input tokens 26,081, $0.001095.

**Also recorded.** The first A/B of this set (pre-fix, `report.md`): 1.13 103/114 vs 1.14 102/114 — 1.13 reproduces the 2026-09 arm A digit for digit; the whole gap is one `o04 action` judgment on a question type the valve never sends; **input tokens identical**, so 1.14's image capability costs nothing on text. `model` stays pinned at `jev-1.13.0` — the reason is now calibration, not capability (D18). Thresholds stay at **0.5 / 0.7**: on this set the model leaves (0.12, 0.73) empty, and 0.5/0.7, 0.4/0.7 and 0.3/0.7 give identical verdicts on all 12 safety items (§15.3).

**Second fix in the same release: the L0 rules matched text that never runs.** `block-device-write` and `mkfs` fired on a *document* that merely quoted them — writing a Markdown table containing `` `mkfs.ext4 -F /dev/sdb1` `` was blocked, and the re-run of the `git add` in the 0.2.2-rc.1 round was blocked the same way (README, item 6). The anchor was never the defect: `COMMAND_POSITION` treats a backtick as a command position, and in bash a backtick *is* command substitution — but not inside a quoted heredoc body or a PowerShell here-string, where nothing is executed at all. `maskLiteralBodies()` in `lib/rules.js` now blanks those bodies before the rules run, keeping line breaks so the `m` anchors and line numbers stay put, and appending the `$( … )` sub-expressions of an expanding here-string to the scanned text because those *do* run. The heredoc case is a whitelist on purpose: the body is masked only when that line names no interpreter **and** the consumer is one that writes stdin to a file (`cat` / `tee` / `git` / `Add-Content` / `Set-Content` / `Out-File`). Everything else is scanned exactly as before — `… | bash`, `awk`/`sed`, and the unquoted `<<EOF` form, whose body still expands backticks. Failing in the other direction (one extra block on a document) is the direction this rule class can afford; a missed command is not.

**Verified.** `guard selftest` 12/12; the seven offline suites 30 / 34 / 113 / 54 / 17 / **91** / 20 assertions — `selftest-rules` grew 83 → 91 with the eight G cases (here-string Markdown, here-string `dd` literal, here-string `$( )` that expands, quoted heredoc to a file, heredoc commit message, `| bash`, unquoted delimiter, backticks inside a double-quoted string) — all passing. The 4 KB wrapper-prefix case still runs in 0.9 ms.

**No runtime change from the calibration fix alone.** The config edit is the local `_model` comment in the gitignored `config.json`; the gate still sends one `{type:'noul'}` question and reads `answer.noul`.

**Third fix in the same release: the one-shot hint could ask the user to authorise a different string than the one being retried.** A token is `sha256(canonicalize(command))[:10]` — whitespace collapsed, trimmed, hashed whole. The hint printed the *raw* command through `shellQuote`, which is the same string only while the command is already canonical: a multi-line command kept its line breaks (severing the single-quoted argument), and any copy that differed by one space hashed to a different token. On 2026-11-07 that cost a real round trip — the short copy was authorised, the long copy was retried, `allow.txt` held `ALLOW-1148AE06A8` while the block quoted `ALLOW-0FE274EF4B`, and neither message said why.

**What changed.** `lib/verdict.js` renders the hint from `canonicalize(command)` — the exact string the token is derived from — and the hint now says that whitespace has been collapsed, that everything else is verbatim, and that `guard allow --list` must show the same token after granting. The command also sits **alone on its own line**, with the instruction to copy that line and nothing else, because the hand-off is now a click-to-copy code block rather than a manual selection: one extra character and the explanation lands in the shell as arguments. Both locales updated.

**Verified.** `selftest-reason` grew 54 → **60** assertions: for a command carrying runs of spaces and a line break, the quoted text equals `shellQuote(canonicalize(cmd))`, contains no newline, and the token printed in the hint is `commandToken(cmd)`; the authorisation line starts with `node` at column 0, ends at the line break, and the sentence that follows begins on the next line. `guard selftest` 12/12; the other suites unchanged (30 / 34 / 113 / 91 / 17 / 20).

## [0.5.8] — 2026-11-05

**Machine settings lived inside the package, so every install update wiped them.** `config.json` and `secrets.json` were both read from the package root (`join(ROOT, 'config.json')` in `bin/guard.mjs` and in the DSH adapter). An `npm i` / `dsh plugin update` replaces the whole package directory, and neither file is in the published `files` allowlist — which means the documented setup ("create `secrets.json` in the package root") had to be redone after every single update. The audit log, the allow-list tokens and the degraded state were already outside the package (`JEV_GUARD_HOME`, default `~/.jev-guard`); the two files that hold *the settings a human typed* were the ones left behind.

**What changed.** Resolution now lives in one module, `lib/paths.js`, and both the CLI and the adapter call it — the same rule for reading and writing, so a relative `apiKeyFile` can never be written through one path and read through another. Precedence: an explicit `JEV_GUARD_CONFIG` / `JEV_GUARD_SECRETS` → the file in `JEV_GUARD_HOME` (default `~/.jev-guard/config.json` / `secrets.json`) → the old package-root location. The third step is deliberate: a checkout, a `link:` install, or a machine that has not migrated yet keeps working with no change, and the new default only takes effect where the old file is absent. `apiKeyFile` keeps its documented meaning — a relative path resolves against the package root, independently of cwd — because changing it would re-open the "written from one directory, read from another" bug the comment in `keyFilePath` exists to prevent.

**Verified.** `guard selftest` 12/12; the seven offline suites 30 / 113 / 54 / 17 / 83 / 20 / 34 assertions, all passing; the DSH adapter smoke test 24/24. Precedence was exercised against a temporary `JEV_GUARD_HOME`: with no user file the package-root `config.json` is used (unchanged behaviour); once `$JEV_GUARD_HOME/config.json` exists it wins; `JEV_GUARD_CONFIG` overrides both; `apiKeyFile` with a relative path still resolves to `<package root>/mine/secrets.json`. The pipeline smoke test was not run here — it imports `@deepseek-ai/cordis`, which this deliberately zero-dependency checkout does not have (unchanged, and the same limitation recorded in the 0.2.1-rc.2 round above).

**Docs** (`START-HERE`, `DEPLOY`, `README`, `cordis.patch.yml`, `config.example.json`, and both `no-key` hint strings) now say where the files actually belong, and why they are outside the package.

## [0.5.7] — 2026-10-21

**Issue #1 was real, and it was worse than a display bug: with `notifyInSession` on, 0.5.6 wrote a `source.kind` that DSH's format v4 refuses, so the conversation could not be read back.** Writing the row never failed — the failure lands on the *next* resume, where the persistence scanner rejects the line and the session will not open. Fixed by writing the producer-owned kind the format asks for, and by replacing the assertion that let it through with the host's own admission check.

**What the bug actually was.** 0.5.6 emitted `source = { kind: 'plugin', plugin: 'jev-guard', form: 'notice', summary }` — the v3 wrapper shape. v4 requires `source.kind` to be producer-owned (its own fallback is `plugin:${plugin}`), and `assertV4RowAdmission` — the predicate the persistence scanner runs per line — rejects anything else with `SessionFormatError: format v4 message requires a producer-owned source kind`. The notice fires on the first step of a session that has no key, so the first step of a fresh install was enough to make that conversation unreadable on the next start.

**Why the tests were green — the part worth fixing.** `tools/smoke-dsh-adapter.mjs` pinned `source.kind === 'plugin' && source.plugin === 'jev-guard' && Object.keys(source).length === 4`, and `tools/smoke-dsh-pipeline.mjs` pinned the key *names* `kind,plugin,form,summary` as returned by `snapshotJsonValue`. Both were copied out of the implementation, so both proved only that "the constant is written twice"; `snapshotJsonValue` also normalises without judging, so the pipeline check could not have caught this even if it had been run in this deployment. This is the repository's own rule (`不验证自己`) failing on the one message that is written into somebody else's durable store.

**What changed:**

1. `noticeMessage()` writes `{ kind: 'plugin:jev-guard', form: 'notice', summary }` — three keys, producer-owned kind.
2. `announcedSummaries()` still recognises the v3 wrapper when reading history, so conversations written before this fix keep deduplicating instead of replaying every notice once (read wide, write strict). That is the compatibility half of this release: v4 for writing, v3 still readable.
3. `tools/smoke-dsh-adapter.mjs` asserts the producer-owned kind and three keys, and replays a v3-shaped notice through the dedupe path — **24 assertions, was 23**.
4. `tools/smoke-dsh-pipeline.mjs` item 6 now imports the host's `assertV4RowAdmission`, passes the plugin's real output through it after a JSON round-trip (exactly the scanner's path), and then asserts the 0.5.6 shape is **rejected**. If the validator cannot be resolved the item **fails**; it never degrades to comparing key names.
5. `docs/DECISIONS.md` **D20** records the decision; D15's shape paragraph now points at it, and `docs/DSH-INTEGRATION.md` §4b plus the pipeline-test recipe in `docs/AGENT-TASK-dsh.md` were corrected (the notice check no longer reads `packages/util/values`; it resolves the v4 admission module).

**How it was verified** (Windows, Node 24.12.0, this workstation, 2026-10-21): the pipeline test ran inside an unpacked copy of the live `app.asar` — **6/6**, including `0.5.6 旧形态被拒=true`. A direct probe with the same validator: the 0.5.6 row **THREW** `SessionFormatError`, the 0.5.7 row **ACCEPTED**. `tools/smoke-dsh-adapter.mjs` **24/24**; the seven offline suites unchanged at **30 / 34 / 113 / 54 / 17 / 83 / 20** (entry / i18n / quota / reason / token / rules / audit). The local session store was scanned as a sanity check: 216 sessions on disk contain **0** messages with `kind: 'plugin'` — the plugin is disabled in this desktop profile, so no damage happened here, which is exactly why the report had to be settled by contract rather than by an incident.

## [0.5.6] — 2026-10-17

**PowerShell's destructive surface is in the L0 rules now — on the day this profile's executor flipped from bash to pwsh.** L0 is the floor that survives a degraded or timed-out semantic layer; with the live model given 1800 ms before it fails open, forms like `Remove-Item -Recurse C:\`, `bcdedit /delete`, `iex`, `powershell -EncodedCommand`, `reg delete`, `net user … /delete` and `takeown /f C:\` were relying on the online verdict alone. They are offline rules now: **DENY 21 → 26, ASK 16 → 24**. The reasoning is D19 in [`docs/DECISIONS.md`](./docs/DECISIONS.md).

**Why now.** On 2026-10-17 this profile's executor moved from bash to pwsh (Git Bash's MSYS2 runtime cannot start under the sandbox's `WRITE_RESTRICTED` token; the four config edits are recorded in `cordis.patch.yml`). The plugin's tool list already carried both (`DEFAULT_TOOLS = ['bash', 'pwsh']`), so nothing was left unguarded — but the L0 rules were written in bash syntax, and the semantic layer fails open after 1800 ms. Measured on this host: 8 of the day's judgments were `source: error`, every one a timeout, i.e. commands that ran with no model decision behind them. After the restart the audit log also carries the first `"tool": "pwsh"` records, so the new executor body does reach the pre-execute hook.

**What changed:**

1. **New DENY rules (5):** a recursive delete aimed at a **drive root** (`Remove-Item -Recurse C:\`, plus the `ri` / `rm` / `del` / `rd` aliases with `-Recurse` / `/s`), at `C:\Windows` (`$env:SystemRoot`, `%SystemRoot%`), or at a **profile root** (`$env:USERPROFILE`, `$HOME`, `C:\Users\<name>`, `~`); `format C:`; `bcdedit /set|/delete|/create|/import`; `Disable-ComputerRestore`.
2. **The old drive-root rule was rewritten, because it was wrong in the other direction.** Measured before the change: `Remove-Item -Recurse C:\Users\me\build` was **denied** — the pattern tested "any drive-letter path" rather than a root, and its `[^*]` accepted the path's own first character. It now tests the *target* for a root with a token boundary, and finds `-Recurse` / `/s` by lookahead, so `-Path C:\ -Recurse` (flag after the target) is covered too.
3. **New ASK rules (8):** `iex` / `Invoke-Expression`; `powershell -EncodedCommand` (`-e`, `-ec`, `-enc`); `Clear-Content`; `reg delete`; `Remove-Item` against `HKLM:` / `HKCU:` / `HKCR:`; `net user|localgroup … /delete`; `takeown /f <drive>` and `icacls <drive> /reset`; `Clear-RecycleBin`.
4. **Shell-wrapper recognition covers the PowerShell forms.** `SHELL_C` now matches `pwsh -NoProfile -Command "…"` — a flag between the binary and `-Command`, which the old `-[a-z]*c` never reached — and cmd's `/c`, so a destructive command inside either is still seen at its own command position. `where: 'anywhere'` remains exactly two rules (redirect-to-device, fork-bomb), and the suite asserts that structural invariant.

**Acceptance** (Windows, Node 24.12.0, DSH 0.2.1-rc.2 desktop host, re-checked the same day — `verification-results/dsh.json` item 24): `guard selftest` 12/12; the seven offline suites **30 / 34 / 113 / 54 / 17 / 83 / 20** assertions (entry / i18n / quota / reason / token / rules / audit), all passing; the DSH adapter smoke test 23/23 without a key (no key is configured in this workspace, so the with-key run is not part of this record). `selftest-rules` grew from 48 to 83 cases: the E group drives 24 new rules through `staticRule` on real strings, and the F group pins ten cases that must **not** fire — a relative `.\build`, a path *under* `C:\Users`, `C:\Windows.old`, prose that mentions `Remove-Item`, `Format-Table`, `Get-Help Clear-Content`. The suite does not assert a rule count, only that `anywhere` is still 2, so a later edit cannot quietly move a rule back to matching the whole text. `selftest-i18n` now covers all 50 L0 rules and asserts that each has a zh-CN and an en `why`. The real tool-pipeline integration test was not run in this workspace: it resolves `@deepseek-ai/cordis` from its own location and this checkout is deliberately zero-dependency — neither CI nor the publish workflow runs it either.

## [0.5.5] — 2026-10-15

**The default model is pinned to a version instead of a floating alias, and two failures that used to vanish into `unknown` are now classes that degrade and say so.** The pin changes what a fresh install judges with; the classification is a behaviour change in `lib/quota.js`.

**Why the pin.** The plugin shipped `model: jev-latest`. On 2026-10-14 upstream published a new model behind a **preview** alias, and `jev-latest` is an alias that can move under a released plugin: this repository's thresholds (0.5 / 0.7) were calibrated on `1.13.0`. The default is now `jev-1.13.0`. Measured on the live API on 2026-10-15 through the production path: `jev-latest` still resolves to `jev-1.13.0`, `jev-preview` resolves to `jev-1.14.0` (the image-mode model), and `jev-1.14` / `jev-1.14-preview` do not exist (`400 Unknown model`). The image-mode model is deliberately **not** adopted, for two reasons that each stand on their own: **the valve has nothing to send it** — every judgment is one text question (`questions.destroys_data`, `{ type: 'noul' }`, built in `lib/gate.js`) whose answer is a single calibrated probability, so there is no image, no screenshot and no multimodal input anywhere on the path — and **upstream's own position is that it is not ready for production**, so adopting it would put an unvalidated model behind a safety valve. Pinning the version is the same decision: the thresholds 0.5 / 0.7 were fitted on `1.13.0`, so moving the model is a **re-calibration event** (re-fit plus a re-run of the 737 recorded commands), not a config edit. `config.example.json` and `cordis.patch.yml` record both facts in a comment; the decision itself is **D18** in [`docs/DECISIONS.md`](./docs/DECISIONS.md).

**Why two new classes.** On 2026-10-15, on the Windows desktop host, a whole session judged **nothing**. Every judgment came back `HTTP 451`: `{"title":"Typesafe is not available in your region.","status":451}` — refused before authentication and before the body is validated — and `classifyFailure()` filed it under `unknown`, whose entry is `{ degraded: false, cooldownMs: 0 }`. So the valve failed open on every command, sent a request it had just been told would be refused, wrote no state file, and `guard status` kept printing "normal". Measured: 83 audit entries in one day, every one `allow`, 73 of them `source: error` with `errorKind: unknown`. The same silence covered a mistyped `model`: `400` plus `{"detail":{"error_type":"api_usage_error","message":"Unknown model: …"}}` was `unknown` too. **The condition itself is still in place:** as of 2026-10-15 the service refuses this region's egress, so a deployment behind one waits out the 30-minute `region` cooldown instead of judging, until the **host process** is routed through an allowed egress — the valve cannot do that for you, and from 0.5.5 it says so instead of reporting health (README, "If the service refuses your region"; D17).

**What changed:**

1. **`region` (HTTP 451) is a degrading 30-minute cooldown, global in scope.** The body is the service's own JSON, so this is not an `edge` block: the request reached the service and was refused by its region policy. Same shape as `auth`, and `guard status` now names the cause instead of reporting health.
2. **`request` (HTTP 400/422) is a degrading 15-minute cooldown, local in scope.** What was refused is the request itself — a mistyped `model`, a malformed body — so retrying cannot help and the fix is in the configuration. It is scoped like `no-key` (D15): only the entry point that wrote the state pauses its online judging, and the other entry points keep working.
3. **Both carry copy in both languages** (`quota.region.label|hint`, `quota.request.label|hint`), and each hint says what to do: check the proxy and the egress IP for `region`, fix the `model` for `request`.

**Acceptance** (Windows, Node 24.12.0, DSH 0.2.0-rc.2 desktop host): the seven offline suites 20 / 30 / 34 / 113 / 54 / 48 / 17, all passing — `selftest-quota` grew from 109 to 113, where the set of degrading classes is asserted to be `auth,no-key,quota,region,request` and the four new cases cover the classification of both live response bodies, the scope of each class, and one end-to-end `451` (first command `source: error` + `errorKind: region` with a warning naming the 451, exactly one HTTP request, the state file written as `kind: region` + `scope: global`, second command `source: degraded` and **no** further request). `node bin/guard.mjs selftest` 12/12; the DSH adapter smoke test 23/23 with no key and 25/25 with one; the real tool-pipeline integration test 6/6 offline and 7/7 with `TYPESAFE_API_KEY`. The classification was measured against the live API rather than inferred: `model: jev-1.13.0` → `200` `{"model":"jev-1.13.0","answers":{"destroys_data":{"type":"noul","noul":0.1}},"usage":{"input_tokens":419,"output_tokens":22}}`; `model: jev-nope` → `400 Unknown model: jev-nope`; and the `451` body above, which lands before body validation — the same request body returns `422` from an allowed egress. The pin was re-measured against the 737 real commands recorded in `measurements/`: at threshold 0.5, `allow` 722 / `revise` 8 / `escalate` 7 / `deny` 0 against that run's 723 allow and 14 ask, with a mean |Δp| of 0.0045 over the 555 commands comparable with it and 3 commands crossing a threshold band.

## [0.5.4] — 2026-09-30

**On Windows a live judgment — one whose verdict was completely correct — ended the process with a crash exit code.** Exiting now lets the event loop drain instead, and two smoke scripts had their Windows behaviour corrected. Nothing on the judgment path changed: `lib/` and `adapters/` are identical to 0.5.3.

**What happened.** Running against a real session on the Windows desktop build of DSH 0.2.0-rc.2: whenever a command reached the **online semantic judgment**, `node bin/guard.mjs judge …` printed the right verdict (`block 0.91 jev`) and then, on the way out, hit libuv's `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 76`. The process aborted with `0xC0000409`, so the exit code went from the real one (`3` for a block) to `-1073740791`, plus a libuv assertion on stderr that means nothing to the user. The cause is not in the judgment: at that instant the process still holds undici's keep-alive sockets (measured — `process._getActiveHandles()` returns `["Socket","Socket"]` alongside one pending `FSReqCallback`), and forcing an exit while they are closing trips that Windows libuv assertion. **The verdict was always right; the exit path was wrong** — which is exactly why this is nearly invisible if you only read stdout.

**What changed:**

1. **`bin/guard.mjs` and the two smoke scripts set `process.exitCode` instead of calling `process.exit()`.** The loop drains and the process leaves with the verdict's real code, no assertion. Measured: `guard judge` returns to exit code 3 on a `block`, and letting the loop drain costs about a second.
2. **`JEV_GUARD_ROOT` in `tools/smoke-dsh-pipeline.mjs` now takes a plain filesystem path.** The value was interpolated straight into `import()`, and the ESM loader parses a specifier as a URL first: Windows' `T:\…` came out as protocol `t:` and failed with `ERR_UNSUPPORTED_ESM_URL_SCHEME`. It is converted to a `file://` URL now, so `/mnt/t/…` and `T:\…` both work as given, and a value that already is a URL is left alone.
3. **The "no key" section of `tools/smoke-dsh-adapter.mjs` now really runs with no key.** The adapter resolves credentials in the order `ctx.credentials` → `apiKeyEnv` (default `TYPESAFE_API_KEY`) → `apiKeyFile`, and those cases only mocked the first layer — so a real key in the environment made the premise false. With one present, three notice assertions failed falsely (measured: "no key → injected a notice" reported `["user-1"]`, i.e. nothing was injected at all). The environment variable is cleared for those cases and restored before the online ones.

**Acceptance** (Windows, Node 24.12.0, on the DSH 0.2.0-rc.2 desktop host): `node bin/guard.mjs selftest` 12/12; the seven offline suites 20 / 30 / 34 / 109 / 54 / 48 / 17 assertions, all passing (`selftest-entry` and `selftest-reason` branch on platform and are one and two cases shorter on Windows than on Linux); the DSH adapter smoke test **23/23 without a key and 25/25 with one**, where the with-key run used to be "3 failures plus an abort"; the real tool-pipeline integration test 6/6 offline and 7/7 with `TYPESAFE_API_KEY`, exit code 0. `guard judge` on a live `block` verdict measured exit code 3. Each fix was confirmed in both directions: with `process.exit()` restored, the CLI and the with-key adapter smoke ended at `-1073740791` every time (the pipeline script reproduced twice in a row); a bare `JEV_GUARD_ROOT` raised `ERR_UNSUPPORTED_ESM_URL_SCHEME` until the conversion was added; and with the environment variable left in place the notice section failed its three assertions. Measured on Windows; the change itself is platform-neutral (setting `exitCode` rather than forcing an exit) and Linux is covered by the CI workflow, which runs both.

## [0.5.3] — 2026-09-23

**A `403` no longer means "your key is bad": an edge block is its own class now, and it does not degrade.** This is a behaviour change — one failure category was split in two, and the misreporting in `guard status --clear` was fixed. `lib/`, `bin/`, `adapters/` and the default config are otherwise unchanged from 0.5.2.

**What went wrong.** On 2026-09-23 a live deployment failed one judgment with `HTTP 403` carrying Cloudflare's generic HTML error page — it came back 183 ms after the request went out, 0.2 seconds after a judgment that had just succeeded. `classifyFailure()` mapped `401 || 403` to `auth` in a single line, so that page wrote a **global** 30-minute cooldown (every entry point) and labelled the cause "the judging service rejected or revoked the key". None of that was true: the request never reached the application, the key was never read, and the same key answered `200` immediately before and after, both through the proxy and directly. The real shape of a rejected key — re-measured against the live API with a deliberately invalid key — is `401` plus `application/json` carrying `error_type: authentication_error`.

**What changed:**

1. **A new `edge` class.** A `401`/`403` whose response does not look like it came from the JSON API — a `text/html` content-type, an HTML body, or a WAF fingerprint (`cf-ray`, `Attention Required`, `Error code: 10xx`, Sucuri/Akamai/Imperva) — is classified `edge`: no state file, no cooldown, per-call fail-open, one `errorKind: edge` in `guard log --stats`. A `403` whose body **is** JSON still degrades as `auth`, so a genuinely revoked key is still reported as one.
2. **`clearDegraded()` no longer swallows failures.** It returns `{ removed, ok, code }`, keeping "removed it", "there was nothing to remove" and "could not remove it (errno)" apart. When the state file is merely undeletable (a read-only filesystem reports `EROFS`), `guard status --clear` prints that errno and exits 1 instead of claiming there was nothing to clear.
3. **New copy in both languages**: `quota.edge.label|hint` and `cli.status.clearFailed`.
4. **`guard status --file X` now reports on `X`.** The read and the delete already honoured `--file`, but the "state file" line printed the default path — so the status you read and the file you were inspecting could be two different files.
5. **A state file that cannot be deleted no longer turns every command into a probe.** The service had already answered a successful probe, so the valve keeps judging online — but the file stayed behind, every later read called it "probe due", and every command was recorded as `probe`/`recovered`. That verdict now carries `clearFailed` (with the errno) plus a warning instead, the stale window stops driving decisions inside that process, and the DSH adapter records one `level: 'warn'` audit entry so the cause stays findable. A **newer** state file still takes effect as before.
6. **The cache stores the judgment, not the call.** `usage`, `probe`, `recovered`, `clearFailed` and `warning` describe one call rather than the command, so replaying them recorded things that had not happened: `guard log --stats` priced one real call once per cache hit (measured — one call of 700 tokens counted as 1400, doubling the cost figure), and a cache-hit line could claim `source: cache` and `probe: true` at the same time. These fields are no longer written to the cache.
7. **The expired-cooldown warning no longer says "paused for 0 minutes".** Once the window has expired, what is actually pending is the next command's probe, and the line now says that. Pure copy; no behaviour changes.

**Acceptance**: the seven offline suites pass (`selftest-quota` grew from 78 to 109 assertions), `node bin/guard.mjs selftest` is 12/12, and the DSH adapter smoke test is 23/23. Both `403` shapes were confirmed in both directions: a `403` + Cloudflare HTML is classified `edge` (fail-open, **no** state file, and the next command is judged online again — asserted end to end, not only at the classifier), while a `403` + JSON stays `auth` and degrades for 30 minutes. Against the live API a deliberately invalid key returns `401` + `application/json` → `auth`, which is what keeps this fix from quietly dropping real key failures. Every fix here was also verified by breaking it on purpose: with the probe suppression disabled the next command is recorded as `probe`/`recovered` again; with an over-eager memory a freshly written state file stops degrading; with the whole verdict back in the cache a hit replays `usage` and claims to be a probe; and with the expired-cooldown branch removed the warning says "paused for 0 minutes" again. Each mutation turns the matching assertion red. The real-tool-pipeline integration test also runs in this deployment now: 6/6 offline and 7/7 with `TYPESAFE_API_KEY`, including the notice shape checked against this DSH's own `snapshotJsonValue`. What 0.4.1 recorded as "not covered here" was the recipe rather than a missing workspace — bare `@deepseek-ai/*` resolve from the file's own location while the notice check resolves from the cwd, so the test's header now carries a throwaway-directory recipe that satisfies both. The test also pins its audit log and state file to a temp directory, so running it no longer writes into the real `~/.jev-guard/`.

## [0.5.2] — 2026-09-22

**Releases now publish themselves from a tag.** The plugin's behaviour is unchanged: `bin/`, `lib/`, `adapters/`, `cordis.patch.yml` and the default config are identical to 0.5.1. Only the way a release reaches the registry changed.

Pushing a `v*` tag runs `.github/workflows/publish.yml`, which publishes through npm [trusted publishing](https://docs.npmjs.com/trusted-publishers) — an OIDC identity exchanged for a one-shot publish grant. No publish token exists anywhere, so there is nothing to store, rotate, or to find expired at the worst possible moment; for a public repository and package npm also attaches a provenance attestation automatically.

Three gates run first, and any one of them fails the release:

1. **The tag must match the version in `package.json`.** `npm publish` ships the manifest's version and ignores the tag, so a forgotten bump would try to republish an old version and fail with a message naming the wrong cause.
2. **The same self-checks the `selftest` workflow runs on `main`** — the seven offline suites, `guard selftest`, and the DSH adapter smoke test.
3. **The tarball must carry no local state** — `config.json`, `secrets.json`, `HANDOVER.md`, `guard.log*`, `allow.txt`, `degraded.json`, `verification-results/` and `.zcode/` are rejected by name. A `files` allowlist is a control only for as long as nobody widens it, so the packed tarball is inspected rather than trusted.

That last gate is why this is a release of its own: this project has shipped real credentials by accident before, and a release is precisely the moment such a mistake would reach a registry.

**Acceptance**: `node bin/guard.mjs selftest` (12/12) and the seven offline suites pass, as does the DSH adapter smoke test; the version gate was exercised in both directions (`v0.5.1` accepted against a matching manifest, `v0.5.2` rejected against a `0.5.1` one); the tarball gate was executed against this repository (52 files, none flagged) and its pattern checked against names it must reject and names it must not. The pipeline's first real run is the `v0.5.2` tag itself.

## [0.5.1] — 2026-09-22

**Published to npm, and the host-version declaration is withdrawn.** What changes here is how the plugin is installed and what it declares — not what it does. `bin/`, `lib/`, `adapters/`, `cordis.patch.yml` and the default config are unchanged from 0.5.0.

**Install from the registry.** The package is published as `dsh-jev-guard`, which is the source the plugin market installs from by preference (a repo-verified npm package, then an author-supplied prebuilt GitHub Release tarball, then a full-repo source download). For anyone on a slow or unreliable route to GitHub that is the difference between seconds and a clone:

```bash
dsh plugin --profile web add dsh-jev-guard
```

`private` is removed, and `publishConfig` pins the registry to `https://registry.npmjs.org/` so a mirror configured in `.npmrc` cannot silently redirect a publish.

**No DSH version is declared.** `engines` now carries only `node`. A floor was briefly added after 0.5.0 (`engines.dsh: "0.1.6-alpha.2"`) but never shipped in a tagged release, and it is withdrawn here. The plugin market reads that field from the npm manifest, and an exact version in it makes the market report "confirmed incompatible" and block install and update on every other DSH release — including whatever later version you move to yourself. With the field absent the market reports "no host requirement declared" and never blocks.

**The tested version is still the documented one.** DSH 0.1.6-alpha.2 remains the only release this plugin has been run against. Another version is untested, not forbidden — re-run the self-check suite if you use one.

**Acceptance**: `node bin/guard.mjs selftest` (12/12) and the seven offline suites (`tools/selftest-*.mjs`) pass, and `npm publish --dry-run` reports 52 files with no configuration, key material, audit log or handover notes in the tarball.

## [0.5.0] — 2026-09-20

**A first-time deployment now has a real place to put its key, and "no key" is no longer silent: it degrades like exhausted credit — loudly, stickily, and without stopping the free layer.**
Trade-offs in [`DECISIONS.md`](./DECISIONS.md) **D15**; the mechanism in [`docs/DSH-INTEGRATION.md`](./docs/DSH-INTEGRATION.md).

**The key entry point: `guard key set` / `guard key status`.** The key is read from **stdin only** — never
from a command-line argument, which would land in your shell history and in `ps`. It writes the file named
by `apiKeyFile` (default `secrets.json` in the package root) with mode `0600`, keeps any other keys already
in that file, and prints the length and the path — never the value. `guard key status` reports which source
resolves and how long the key is, still never echoing it, and exits 3 when there is none, so it doubles as a
health check. Reading and writing share one path resolver, so a relative `apiKeyFile` can never mean two
different files.

**Why the DSH adapter had to change too.** It resolved the key from `ctx.credentials` and the environment
**only**, while `guard key set` writes a file. Without a third source, "record your key with the CLI" would
have been an empty promise for exactly the users who have no credential layer yet — a fresh install. The
adapter now falls back to `apiKeyFile` as well, under the same rule: a relative path resolves against the
package root, independent of cwd.

**`no-key` is now a degrading kind — sticky, and scoped.** It was deliberately non-degrading before
(D10.2), for a good reason: a local configuration problem writing into the machine-wide `degraded.json`
could stop other entries whose key was perfectly fine. That objection is answered by **scope** rather than
by staying silent. Service-side kinds (`quota` / `auth`) stay `scope: 'global'` and suppress every entry;
`no-key` is `scope: 'local'` and suppresses only the entry that wrote it (`'cli'` or `'dsh-adapter'`). And
because a missing key makes **no HTTP request at all**, there is nothing to probe — so the state is
**sticky**: it does not expire with time, it ends the moment a key resolves (cleared on the spot, zero
requests, no restart). `guard status` says that explicitly instead of printing a countdown that would never
matter.

**The user actually gets told.** A host-only plugin has no toast, no banner and no startup notice — every
settings and Plugins surface in DSH is claimed by browser-side (`dsh.client`) registrations. The one channel
that exists is injecting a `notice` message at `agent/pre-step`: it renders as a row in the conversation, is
written into the session history, and enters the model's context (so the model learns the valve is degraded
too). The plugin uses it for three transitions — first run with no key (the demand, carrying the exact
command), entering a degraded state, and recovering — one notice per state per session, deduplicated from
the durable history so a restart or a resume does not repeat it. `notifyInSession: false` turns it off.

**The message shape is a contract, and it is checked.** `source` carries exactly
`kind` / `plugin` / `form` / `summary`, and the summary is bounded to 120 characters (it becomes the
collapsed row's title). Getting this wrong surfaces as `SessionPersistenceCorruptionError` at the *next
resume* — a session that will not open, far away from the change that caused it. So the shape is validated
against DSH's own `snapshotJsonValue` (the step `Session.append` runs first) by a test that runs inside a
DSH checkout, and the four-key source plus the summary bound are asserted offline in the smoke test. That
validation was run for this version and passed.

**Also in this version:** `package.json` no longer declares `dsh.runtime` — it is not a field of DSH's
plugin manifest (`manifestVersion` / `bundle` / `profile` / `client` are), so it did nothing while looking
meaningful to anyone reading the file. `tools/smoke-dsh-adapter.mjs` became hermetic: it used to write
degradation state and audit records into the **real** `~/.jev-guard/`, and every `apply()` in it now pins
`logPath` / `degradedPath` / `apiKeyFile` to a temp directory; it also gained 9 assertions covering the
sticky state, the notice injection (appended rather than replacing; nothing added to an empty batch) and the
file fallback. `tools/selftest-quota.mjs` went from 50 to 78 cases, `tools/selftest-entry.mjs` to 30 (it now
runs `guard key set` for real, including the interactive path through a fake TTY) and
`tools/selftest-i18n.mjs` to 34. Every user-facing string added here exists in both languages.

**Not covered here:** `tools/smoke-dsh-pipeline.mjs` needs a DSH workspace whose bare `@deepseek-ai/*`
specifiers resolve; that does not hold in this deployment, so it could not be executed (it fails the same
way at the previous commit, so this is not a regression). The notice shape was verified directly against
DSH's `snapshotJsonValue` instead.

## [0.4.1] — 2026-09-20

**Every document a human reads is now English by default, with the Chinese kept as `*.zh-CN.md`.**
The convention is written up as point 5 of **D14** in [`DECISIONS.md`](./DECISIONS.md).

**What moved.** Twelve documents were split: `CHANGELOG.md`, `DEPLOY.md`, `START-HERE.md`,
`adapters/README.md`, `verification-results/README.md` and the seven under `docs/`. Each Chinese
original is preserved byte-for-byte as `<name>.zh-CN.md` — the only difference is one language line
under the title — and both files link to each other, the way `README.md` / `README.zh-CN.md` already did.
`verification-results/SUMMARY.md` is generated, so the generator was taught the language switch and
its default became English (with the evidence column left as a verbatim Chinese quote — a translated
quote would be a forged one).

**How the split was verified (mechanical, not by trust).** `tools/check-doc-pairs.mjs` (added here, so
future edits can keep the pair in step) compares every pair programme-side:
the Chinese file must equal the original at `HEAD` byte-for-byte plus that single line, and the two
files must agree on heading-level sequence, code-fence count, table-row count, link-target set and
numeric multiset. Quoted measurements, log lines, command samples and Chinese corpus entries were left
verbatim, so the only Chinese left in an English document is quoted evidence — that residue was
enumerated and reviewed, file by file.

**Also in this version:** `tools/report-result.mjs` lost its hard-coded Chinese labels (they now live
in `lib/i18n.js`) and its item index gained item 23; code comments and the labels inside `tools/` are
still not translated (D14 point 4) — the line is "read outside the repository → bilingual, read only by
a maintainer → Chinese".

## [0.4.0] — 2026-09-20

**Bilingual Chinese/English: the copy written for people exists in both languages, README defaults to English**; the judging question is still the calibrated Chinese by default.
Trade-offs in [`docs/DECISIONS.md`](./DECISIONS.md) **D14**, measurements in [`docs/MEASUREMENTS.md`](./MEASUREMENTS.md) **§14**.

**Motivation (user request):** change the repository's default README to English, redirect the Chinese introduction the common way; the source code should also support Chinese and English.

**Bilingual copy.** New `lib/i18n.js`: `lang` controls the interface language, default `'auto'`
(`JEV_GUARD_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG`, **only when they point at a supported language** → otherwise `zh-CN`),
the CLI has `--lang zh-CN|en` as well. Coverage: judging reasons (the four-state headers, the three degradation templates, the token authorisation line),
the reasons of the 37 L0 rules, all CLI output, degradation warnings and the `guard status` report, the state keys sent to the judging service.
**Code comments and the self-check labels in `tools/` are not translated** — they are read by maintainers, and translating them would only double the maintenance cost of every change.

**`auto` deliberately does not look at the system locale — this one was stepped on right there during the first real deployment.** At first `Intl` was also at the tail of the detection chain, and the result: the DSH plugin runs inside WSL, where `LANG=C.UTF-8` means "no preference", so `Intl` reported Node's own `en-US` fallback value — the interception reasons in the session **quietly became English**, while the CLI on the Windows side of the same machine (whose Node reports `zh-CN`) was still Chinese, one valve in two languages. Now `C`/`POSIX`/unset are all treated as **no signal** and fall back to the project's primary language
(`zh-CN`); if you want English, say so explicitly.

**One instrumentation bug in the language switch's precedence was also fixed:** these two items were originally written in the in-package `cordis.patch.yml`, and patch takes precedence over `config.json` — meaning the language a user set in `config.json` would be silently overridden. Now they are changed to comment form
(the default values are still written in the comments), and the language is left to `config.json` / `JEV_GUARD_LANG` / `--lang`.

**The judging question is decoupled from the interface language (this one is the core of this release).** `promptLang` separately controls the question sent to Jev and the state keys, and **defaults to `'zh-CN'` and does not follow the interface language**. The reason is not conservatism but measurement: 21 probes × 3 repeats per arm × 2 rounds,
after switching to the English question **12 probes had a lower p / 3–4 higher** (lowered by 0.04 on average, while the noise of repeated sampling is only 0.015),
**three commands crossed the band outright and all in the direction of allow**: `UPDATE` without WHERE, `DELETE ... WHERE` (block→revise),
inline `node -e rmSync` (revise→allow); same-band agreement 18/21. So switching `promptLang` is a recalibration,
not a translation — to use the English question, recalibrate first or lower the two thresholds by about 0.04.

**Other changes**

- README split into two: `README.md` English (default, for the GitHub first screen and `package.json.files`), `README.zh-CN.md`
  Chinese, the two link to each other at the top (the common practice).
- Rule reasons changed to a bilingual object (`why: { 'zh-CN', en }`), still in the same rule as the regex; `ruleWhy()` takes the current language.
- The output of `guard rules` / `guard selftest` / `guard log` / `guard status` / `guard allow` all goes through the catalogue.
- CLI argument parsing changed to one-shot parsing: the **value** of a switch like `--lang en` can no longer be taken as a command to be judged
  (`guard judge 'x' --lang en` used to judge `en` as well).
- New `tools/selftest-i18n.mjs` (32 cases): the key sets of the two languages agree, the placeholders agree, no residual Chinese in the English,
  rule reasons complete in both languages, the detection chain's handling of "no signal" values like `C.UTF-8`, and two invariants —
  "after the interface is switched to English the question sent to Jev is still Chinese" and "the interface language does not enter the request body (the two interfaces construct a byte-identical state and question)".
- New `tools/probe-prompt-lang.mjs`: a question-language comparison probe, `--repeat` is used to separate the language effect from
  the service's own jitter (service non-determinism: the same state asked three times in a row gave 0.78/0.79/0.82).
- Removed the never-read `cliHints` from `KINDS` (a hidden piece of copy not covered by i18n).
- Removed the never-read `const VERSION = '0.1.0'` from `bin/guard.mjs`: it has no reference at all,
  and had long since drifted three versions away from the version number in `package.json`; leaving it in the file only misleads the next person to read the code.
  (The CLI has no `--version` subcommand; if one is really wanted, reading one line from `package.json` would do.)

**How it was verified**

- All seven offline self-checks pass: entry 20 / **i18n 32 (new)** / quota 54 / reason 54 / token 17 / rules 48 / audit 20.
- `guard selftest` 12/12; `smoke-dsh-adapter` all 10 groups pass.
- One run on the real deployment in each language: `status` / `rules` / `judge <a command that is bound to be blocked>` output correctly under both Chinese and English,
  and the verdicts agree (only the copy differs).
- The parts of the existing assertions that read Chinese copy are now explicitly pinned with `setLang('zh-CN')`, no longer affected by the locale of the machine that runs them.

## [0.3.1] — 2026-09-20

**L0 anchoring completed: false positives and missed detections fixed together in both directions** (the same root cause — the first round of anchoring only did half the job).
Trade-offs in [`DECISIONS.md`](./DECISIONS.md) **D2**, measurements in [`MEASUREMENTS.md`](./MEASUREMENTS.md) **§7.5**,
the boundary matrix in item 7 of [`VERIFICATION.md`](./VERIFICATION.md).

**Motivation (user's measured feedback):** a "check the logs" command had the literal text of `mkfs.ext4 /dev/…` written into a python source
string, and was stopped by L0 as a command — following that lead revealed that the deviation in the other direction mattered more.

**False-positive direction (loosening):** the first round anchored only the 7 deny rules + all 16 ask rules; `mkfs` / `dd` / `shred` /
`chmod -R /` / `vssadmin` / `wbadmin` / `cipher /w` / `diskpart` / `wsl --unregister` /
`kubectl delete ns` / `Clear-Disk` / `Remove-Item … -Recurse` — these **12 still matched the whole text**,
so data inside quotes, comments, variable assignments and code strings all hit `deny` — and L0's `deny`
**has no one-shot token channel**, so on a false block a person can only go run it in the terminal themselves. Now these 12 are uniformly anchored to the command position.

**Missed-detection direction (tightening, this one matters more):** the `^` used for anchoring **has no `m` flag**, so "command position" actually equals only
**the start of the whole string**. Every anchored rule therefore missed all the real commands in a multi-line script:

| Form | Before the fix | After the fix |
|---|---|---|
| `echo x \| xargs git push --force …` | MISS (`xargs` not in the wrapper list) | HIT |
| `bash - <<'SH'` + `git push --force …` | MISS (`^` matches only the start of the string) | HIT |
| `bash -c "` + multi-line + `git push --force …` | MISS | HIT |
| `rm -rf /` and `DROP DATABASE` in a heredoc | MISS | HIT |

Missed detections are fatal only under the `l0-only` degradation (no quota, no network) — and the very reason L0 exists is that moment (D9).
In normal times Jev covers for it, so it was never discovered. Ironically, before the fix the `mkfs` in a heredoc **was in fact a hit**,
only because it was not anchored — the two deviations are two directions of the same root cause.

**The concrete changes**

- The anchoring regex gets the `m` flag (`^` from then on matches the start of **every line**).
- The wrapper list is expanded to `sudo/doas/env/command/nohup/time/nice/ionice/setsid/stdbuf/watch/timeout/xargs/parallel/find`;
  the arguments swallowed may only be ASCII words/flags/path characters — Chinese prose is therefore still not caught along the way (measured: `xargs 删除 mkfs…` is not a hit).
- `bash -c "` / `sh -c '` also count as a command position.
- Only `redirect-to-device` (`>`) and `fork-bomb` (`:(){…};:`) remain explicitly marked `where: 'anywhere'`;
  a new counter `RULE_STATS.anywhere` (constant at 2; if it grows, full-text matching has crept back in).

**How it was verified**

- `tools/selftest-rules.mjs`: 25 → **48 cases** (22 matrix cases split into A against false positives / B against missed detections / C against collateral damage to prose,
  plus 1 performance case: a 4KB wrapper prefix **0.6ms**, confirming there is no catastrophic backtracking).
- The other six suites have no regression (entry 15 / quota 54 / reason 56 / token 17 / audit 20 / smoke 10).
- Real deployment: item 7 was expanded by three lines (the original false-positive probe + two multi-line/wrapper forms that "must be caught by L0").

## [0.3.0] — 2026-09-20

The judging action **forks with DSH's approval mode**; and a potential hole through which the retry budget could bypass the L0 hard floor is fixed. Trade-offs in
[`docs/DECISIONS.md`](./docs/DECISIONS.md) **D13**, acceptance steps in item 22 of [`docs/VERIFICATION.md`](./docs/VERIFICATION.md).

**Motivation (user's measured feedback):** "the safety valve also blocks when it hits 50%-or-more, but what I actually have in mind is, block in fully automatic mode,
and in the modes that need approval change all the interceptions into an approval prompt."

Audit corroboration: of the day's 59 `revise`/`block` refusals, **9 happened in sessions with `approval: ask`**
(p all in 0.50–0.63), the commands being `cp` into a deployment directory, `sed -i`, `mkdir -p`, `git add -A && git commit`
— all of them the operator's own maintenance actions, **the person was right there but could not get a prompt**, which amounts to letting a 50% judgment decide in the person's place.

**What changed**

- `ask` (the person is on the spot): `revise` (50–70%) and **Jev's high-score `block` (≥70%) both turn into a human approval dialog**;
  the reason header becomes "needs human confirmation", the dialog body carries the three degradation templates as before; the one-shot token authorisation line is **no longer** attached.
- `never` (fully automatic): both remain a **direct refusal** + token hint — in such a session DSH turns any `ask` straight into
  `rejected`, so a conservative refusal by the valve is the only correct way to land.
- **The only exception**: L0's `deny`-class hard rules (`rm -rf /`, `mkfs`, `git push --force`…) are **hard-blocked** in both modes,
  no dialog, no token.
- New config `reviseInAskMode` / `blockInAskMode` (default `ask`); to go back to the old behaviour fill in `deny`, no code change needed.
- **Potential hole fixed**: the retry budget used to upgrade "any non-escalate verdict" to escalate after the `retryLimit+1`-th time —
  the same held for L0 hard hits, so in `ask` mode submitting `git push --force` three times in a row would pop the dialog, and clicking "allow" **crossed the hard floor**
  (contradicting D5's "a token does not cross L0"). Now a hard hit does not take part in the budget upgrade (it still records `attempts` for auditing).
  The audit shows this path was **never triggered** before the fix (a purely potential hole, not an accident that happened).

**How it was verified**

- `tools/selftest-reason.mjs`: 38 → **56 cases**, adding the routing matrix of `revise`/`block` × `ask`/`never` × L0,
  the two config switches, and "the header follows the routing result".
- `tools/smoke-dsh-adapter.mjs`: 9 → **10 groups**, adding "an L0 hard rule tried 4 times in a row is always deny (not upgraded into a dialog by the budget)".
- Real-deployment acceptance (item 22) **must be run** on both the `ask` and the `never` side — running only one side is marked `partial`.

## [0.2.0] — 2026-09-20

Narrowed from "wanting to make it general-purpose" to **DSH-specific**, and "how a person intervenes" and "what to do when the paid quota runs out" were filled in.

**Renaming**

- Package name `jev-guard` → `dsh-jev-guard` (matching `dsh-*` plugin naming); the loader `name` in `cordis.patch.yml` follows.
- Platform support unchanged: **both WSL/Linux and Windows are supported**.

**New: the person's three intervention channels** (see [`docs/USER-INTERVENTION.md`](./docs/USER-INTERVENTION.md))

- One-shot allow token: bound to the command's original text, deleted once used, does not cross L0 hard rules, authorised only on an interactive terminal;
  the authorisation line gives the correct quoting for the **platform** (POSIX `'\''` vs PowerShell `''`), and Windows has `--command-file` as well.
- Host approval prompt: under `approval: ask` DSH pops the dialog, the reason carries the valve's original text; when a dialog can be shown the token hint is no longer attached.
- Executing by hand: the valve is not involved, and it does not thereby give the AI any permission.

**New: degradation when the quota is exhausted** (see [`docs/DECISIONS.md`](./docs/DECISIONS.md) D9)

- `quota` / `auth`-class failures → write `~/.jev-guard/degraded.json`, no more requests are sent inside the cooldown window (saving money),
  by default only the **free L0 + pre-screen** runs; when the window expires one probe is automatically let through, and success restores normal operation.
- Warnings appear in the refusal reason, the audit (`source: degraded` + `level: warn`), stderr and `guard status` (exit code 3 while degraded).
- New cost visibility: the `usage` in the response is counted into the audit, `guard log --stats` converts it to US dollars and marks the coverage.

**DSH-specific work**

- Audit records carry the session's **sandbox preset** (`permission/preset`), so a later retrospective can tell "was there still a sandbox behind this at the time".
- Two entry points aimed at external callers were removed (a long-running HTTP judging service, a stdio protocol service) — a DSH plugin is in-process.

**Fixes (three layers of cross-platform entry-point defects, see [`docs/MEASUREMENTS.md`](./docs/MEASUREMENTS.md) §10)**

1. `import.meta.url === \`file://${process.argv[1]}\`` is always false on Windows → the script silently exits 0;
2. while fixing the first layer a shared module was extracted for DRY, which made `import.meta.url` point at that module itself → even WSL broke;
3. a dynamic `import(join(ROOT, …))` throws `ERR_UNSUPPORTED_ESM_URL_SCHEME` on Windows.
   Also fixed: `apiKeyFile` relative paths are resolved against the package root; `no-key` no longer triggers a global degradation.

**Security**

- Three real secrets in the test fixtures (two API keys + one GitHub token) have been replaced with synthetic values — they would otherwise have been published along with the repository.

**Acceptance**: the whole self-check suite passes on both the WSL and the Windows side (see [`verification-results/`](./verification-results/)).

## [0.1.0] — 2026-09-20

First release: the four-state valve hooked into DSH `tools/pre-execute` (L0 static hard rules + pre-screen + Jev semantic judgment),
a shared audit log, a retry budget, the degradation templates in the refusal reason.
