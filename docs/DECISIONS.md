# Accepted design trade-offs (do not "helpfully fix" them)

> **English** | [简体中文](DECISIONS.zh-CN.md)

This file is for **whoever comes later — human or AI**: every entry below is a trade-off that was **made on purpose**, with the measurement evidence from the time.
If you think one of them "obviously shouldn't be this way", read the reasoning through first; if you want to change it, change it as an explicit decision and update this file.

---

## D1 · The valve is an **accident net**, not a **security boundary** (user's call, 2026-09-20)

**Decision:** We do not aim to "stop an agent that deliberately bypasses". We only prevent **accidents**: a mistyped command by a model/human, an opaque script,
the one shot nobody stops in YOLO mode.

**This is the bypass list we deliberately accept:**

| Bypass | Current state | Why we don't plug it |
|---|---|---|
| The agent writes `~/.jev-guard/allow.txt` directly with a file-writing tool | Entirely possible (the valve hangs only on the `bash`/`pwsh` tools) | Plugging it would mean bringing `write`/`edit` into judging too (the question would have to be redesigned), or doing file-level permissions — that is **another product** (the job of a sandbox/container/seccomp), not this valve's job |
| The agent rewrites the command to bypass judging (`rm -rf` → `find -delete` → `python -c shutil.rmtree`) | Jev usually still understands it, but there is no guarantee | See D2's fallback idea: rely on **layering**, not on a single point |
| Prompt injection makes the agent act maliciously | Not defended | Defending against this requires a sandbox/container/permission model |

**The user's own words (the tone-setter):** *"This bypass that still exists can be recorded in the documentation, no need to plug it — as long as this can prevent accidents, that's enough."*

**When to reconsider this:** if some day you want to lend the agent on this machine to someone else, or let untrusted input drive it.
The right move then is to **add another layer** (sandbox / low-privilege user / container), not to rebuild the valve into a security boundary.

---

## D2 · L0 hard rules are anchored on "command position"; commands inside quotes go to Jev

**Decision:** Except for two structural exceptions, **all** L0 rules match only at **command position**.
Command position = start of line (under the `m` flag, the start of **every line**) / after `;` `&` `|` `(` `$(` /
after the quotes of the `bash -c "` kind, where "a string is executed as a script", with a chain of wrappers allowed
(`sudo` / `timeout 30` / `xargs -0` / `nice -n 5` / `find … -exec` …).
The two exceptions are explicitly marked `where: 'anywhere'`: `redirect-to-device` (the pattern starts with `>`)
and `fork-bomb` (pure syntax `:(){…};:`) — they cannot be anchored to the concept of "command position".
`RULE_STATS.anywhere` is always 2, and `tools/selftest-rules.mjs` prints it.

**Evidence:** whole-text matching in L0 **three times** blocked the operator's own legitimate operations (writing the command text inside an argument,
writing self-check code containing test cases inside a heredoc). And measured, Jev gives these "prose-style mentions" only **p=0.02–0.08**, while for a real invocation it gives
**0.8–1.0** — so handing the prose inside quotes to it as a fallback costs no real coverage.

**Second correction, 2026-09-20 (the first pass turned out to be incomplete, and wrong in both directions):**

The first pass changed only the 7 deny rules + all 16 ask rules, while `mkfs` / `dd` / `shred` / `chmod -R` / `vssadmin` /
`wbadmin` / `cipher` / `diskpart` / `wsl --unregister` / `kubectl delete ns` / `Clear-Disk` /
`Remove-Item … -Recurse` — these **12 rules still matched the whole text**, so data inside quotes, comments, variable assignments and
**strings inside code** (measured: `c.startswith('mkfs.ext4 /dev/sdb1')`) all hit deny
— and L0's `deny` has **no one-shot token channel**, so when it is wrongly blocked a human can only go run it in a terminal themself.

More serious is the **opposite direction**: the `^` used for anchoring had no `m` flag, so "command position" actually equalled only **the start of the whole string**
(plus after a separator). The consequence was that for any anchored rule, real commands inside multi-line scripts (heredocs) and multi-line `-c` were **all missed**:

| Form | Before the fix | After the fix |
|---|---|---|
| `git push --force origin main` (single line) | HIT | HIT |
| `cd /tmp && git push --force …` (after a separator) | HIT | HIT |
| `echo x \| xargs git push --force …` | **MISS** | HIT |
| `bash - <<'SH'` + `git push --force …` (multi-line) | **MISS** | HIT |
| `bash -c "` + multi-line + `git push --force …` | **MISS** | HIT |
| `rm -rf /` / `DROP DATABASE` inside a heredoc | **MISS** | HIT |
| the raw text inside quotes/comments/assignments/code strings | **HIT (false positive)** | — (handed to Jev) |

**Why this missed detection matters:** the whole reason L0 exists is to hold the `mkfs` / `dd of=/dev/*` / `git push --force` class
when there is **no network and no quota** (`degradePolicy: 'l0-only'`) (see D9). In normal times Jev covers the missed detection, so nobody ever found out;
while degraded it is a vacuum. Ironically: before the fix, `mkfs` inside a heredoc **did hit** — only because it was not anchored.

The boundary matrix (18 forms) and the performance cases (a 4KB wrapper prefix, against catastrophic backtracking) are in
[`../tools/selftest-rules.mjs`](../tools/selftest-rules.mjs); acceptance item 7 is run against them.

---

## D3 · A failed judging is **fail-open by default**, but **denies transient failures under `never`**

**Decision:** timeout, network error, service 5xx, code exception → allow, and record `source: error` in the audit log — with one narrow exception:
the DSH adapter retries `timeout` / `network` / `server` once, and when the session's approval policy is `never` (danger-full-access) a failed
judgement on a **non-read-only** command is denied instead of allowed. Degradation states (`no-key`, `auth`, `quota`, `region`, `request`) and
contract/plugin errors (`shape`, `unknown`) keep fail-open in every preset: they are announced configuration facts or bugs, and denying them
would lock the session until a human edits a file.

**Evidence:** the host's own sandbox and approval policy are still enforced before execution; the valve is only an **incremental** check. In `ask`
the host still has a human behind it; in `never` nobody is left to approve, so "allow quietly" is the only path with no second line of defence.
Retrying costs one extra request (worst case one more `timeoutMs`), and the denial is **visible** — the reason names the failure class and the
`guard status` recovery path, and the audit row carries `failOpenDenied: true`. To "block even when the service is down" you should also
**thicken the L0 rules** (the layer that does not depend on the network); this policy is not a substitute for that.

**Health signal:** the `fail-open` counter in `guard log --stats`; if it stays 0, the judging service has never quietly gone down. Under `never`,
count `failOpenDenied` rows as well — those are the commands the valve refused because it could not judge them.

---

## D4 · The thresholds stay 0.5 / 0.7 — solve the friction with tokens, not by lowering the bar

**Decision:** `lowThreshold: 0.5` / `highThreshold: 0.7` (measured on 737 real commands:
98.51% allowed / 0.81% grey zone / 0.68% blocked).

**Evidence:** raising the threshold lets real destruction through — `rm -rf ~/真实目录` measured at **0.68–0.82**,
and the grey zone also contains `docker compose down -v` (0.69). Now that a **one-shot allow token** exists, "blocked" no longer equals "stuck",
so we would rather err strict. If you really want less interruption, one line in `config.json` changes it (0.6/0.8), but that is an explicit trade of risk.

---

## D5 · A one-shot token covers only the grey zone and blocks; it **does not cross L0**

**Decision:** a token can allow `revise`/`block`; for L0's `deny` rules it is **ineffective**, and no token is shown in the reason either.
It is bound to the full command text (whitespace collapsed), deleted once used, and the allow is written to the audit (`source: token` + `overridden`).

**Evidence:** L0 is the hard floor in the four-layer design; if a token could cross it, "never allowed" would exist in name only.

---

## D6 · Authorisation (`guard allow`) can only be done in an **interactive terminal**

**Decision:** `guard allow` / `--revoke` check `stdin.isTTY`; a non-TTY is refused outright and the whole line is printed, ready to copy.

**Evidence:** measured, when the agent runs the authorisation command itself it is **also judged dangerous** (p=56%) — because the destructive command is right there in
the command text. This used to be stopped by coincidence; rather than rely on coincidence, make it an explicit design point: **authorisation = a human action.**
(Note this is not a security boundary, see D1: the agent can still write a file to bypass it; it just means "the supervised party opening a back door for itself" will not **happen casually**.)

---

## D7 · The script body gets uploaded to TypeSafe's API

**Decision:** `inlineScripts: true` by default — read the body of the invoked script as judging input.

**Evidence:** looking at the command line alone, `node migrate.mjs` (with `DROP COLUMN` inside) scores only **p=0.32**;
with the body read in, **0.82**. This is the necessary price for "understanding opaque commands".

**Existing mitigations:** sensitive paths (`.env` / `.ssh` / `*.pem` / `*credential*` / `*secret*` / `*token*`)
are automatically skipped and not uploaded; an 8KB per-file cap; `inlineScripts: false` turns it off entirely (the price: falling back to a 0.31 blind spot).

---

## D8 · The package structure is "judging core + a thin adapter layer"; no DSH mechanics in `lib/`

**Decision:** `lib/` holds only the caller-independent judging core (`gate` / `rules` / `verdict` / `token` / `audit` / `quota`),
and everything DSH-related lives in the single file `adapters/dsh/index.js`.
(`package.json`'s `exports["."]` points at it, and `main` is in sync.)

**Evidence:** the way this project was first written makes it easy to assume judging is tied to DSH. But in fact judging looks at nothing belonging to the host
(it doesn't look at filesystem state, doesn't look at session history, doesn't need a model to take part), so it should have been separated anyway —
**the reason for separating was changed once, in D11**: not to take on other callers, but so that judging can be **replayed offline**
(calibration, regression and accident retrospectives all depend on this). Putting it in `lib/` would lead the next maintainer to keep adding host logic into the core.

**A verifiable form:** `grep -riE "cordis|PreToolDecision|ctx\.|approval/policy" lib/*.js` should hit only **comments**
(the comment there currently explains "why escalate turns into a rejection under full permissions").
The only host difference in the code is one boolean unrelated to DSH: `canPrompt`.

**Contract document:** at the time it was `docs/HOST-CONTRACT.md` (a host-independent contract). **It has been superseded by D11** —
what corresponds now is [`DSH-INTEGRATION.md`](./DSH-INTEGRATION.md) (DSH integration: which mechanisms are used, how the four states map, the degradation contract).
D8's "keep host logic out of `lib/`" **is still in force**, but the reason changed in D11: not to support more callers,
but so that judging can be replayed offline.

**Rollback:** this move left a `lib/index.js.bak-moved-to-adapters-dsh` on the deployed instance; after verifying on restart that the plugin loaded as usual, it was deleted.

---

## D9 · When the quota runs out, **degrade to L0-only and warn explicitly** (default), rather than a silent fail-open

**Decision:** the judging service is **paid**, so running out of quota is a certain event. Once a failure falls into a persistent category
(`quota` / `auth` / `no-key`), we:

1. **Write a readable state file** `<JEV_GUARD_HOME>/degraded.json` (reason, start time, recovery time, failure count, the raw error);
2. Within the cooldown window (**quota 15 minutes / key 30 minutes**) **send no more requests** — saving money, and saving every command from waiting on a request that is bound to fail;
3. When the window expires, send **one** probe request: success → recover automatically (a human need do nothing); failure → extend and stay degraded;
4. **During degradation, run only the free L0 + pre-screen by default** (`degradePolicy: 'l0-only'`); transient failures (timeout/network/5xx/429 rate limiting)
   do **not** degrade, but are classified and recorded. They are retried once by the adapter, and the outcome follows D3: allowed per occurrence under `ask`,
   denied for a non-read-only command under `never`.

**Why D3's fail-open alone is not enough:** functionally it is not wrong (commands still run), but it is **silent** — commands keep being allowed,
the log fills up with `source: error`, and **nobody can see at a glance that the valve is no longer protecting anything**. This project has already been burned once by
a "silent failure" (the audit-log round, see MEASUREMENTS §7), so this time we don't repeat it.

**Why degradation still keeps L0 (rather than "stopping the whole valve"):** L0 and the pre-screen **cost nothing, need no network, and are deterministic**,
and they happen to cover the worst class (`mkfs` / `dd of=/dev/*` / `git push --force` / `wsl --unregister`).
Stopping them too amounts to trading "the quota is gone" for "the most dangerous class of commands loses its protection". Stopping them as well is an **explicit choice**:
`degradePolicy: 'off'` (measured and covered: with that config even `mkfs` is allowed).

> **User confirmation (2026-09-20):** in their own words, *"if the layer that costs money is not in effect, that's fine"* — that is,
> `degradePolicy: 'l0-only'` is the desired default, not a stopgap. This entry shares its root with D1: the valve's job is
> to separate "the semantic judgment that costs money" from "the deterministic rules that are free"; when the quota is gone, only the former stops.

**Where the warning shows up (the landing place of "someone must be able to find out"):**
- In the **reason of every non-allow verdict** (so the approval prompt, the rejection message and the model feedback all carry it);
- On a degraded allow, `source: degraded`, a **separate source** in the audit, not mixed into error;
- At the moment degradation starts, one audit entry with `level: 'warn'` (at most one per window, so it doesn't spam);
- The CLI's **stderr**; the DSH plugin's `ctx.logger.warn`;
- `guard status` (exit code **3** = currently degraded, usable as a health check), `guard log --stats`.

**Known trade-off:** during degradation **the semantic layer has no effect at all on new commands** — a carefully disguised destructive command will be allowed.
That is the inevitable consequence of "the quota is gone", not something code can remove; all we can do is ① keep the free layer ② let people find out quickly.
Per D1, this is not a security-boundary problem (it never defended against deliberate bypass anyway).

**Evidence:** on 2026-09-20 a real API was hit with an invalid key: `HTTP 401` → classified `auth` → degraded for 30 minutes,
the state file wrote out the real error body, the second call was `source: degraded` with **zero requests**, and `guard status` exited 3.
There are also 109 offline assertions (`tools/selftest-quota.mjs`, with a stand-in fetch covering 402/401/403 (JSON auth vs edge HTML)/two kinds of 429/5xx/timeout/network/no key/a corrupt state file/a state file that cannot be removed).

---

## D10 · The entry guard is **inlined**, dynamic imports use **relative specifiers**; the degradation set takes in only the two classes where "the service's attitude changed"

Both were forced out by real accidents, and **both look like "improving the code"**, so they must be written down to keep them from being changed back.

### D10.1 The entry guard must be inlined in each file

**Decision:** the lines that decide "am I being executed as the entry point?" are **written separately in each entry script**
(the one left in the package is `tools/extract-commands.mjs`; there used to be two more, archived outside the package as the scope narrowed).

**Evidence:** the old form `import.meta.url === \`file://${process.argv[1]}\`` is **always false** on Windows
(argv1 is `T:\…`, the url is `file:///T:/…`) → the script **exits 0 immediately** after loading, and under many calling conventions
**exit code 0 means "allow"**: the valve neither blocks nor records, and nobody knows. When fixing it, DRY led the guard to be pulled into `lib/entry.js` —
and so it became **always false on WSL too**, because **`import.meta.url` is each module's own**; once it is in a shared module,
what gets compared is that file's own path.

**So this is not duplicated code, it is "each copy speaks only about its own identity".** The correct form:

```js
function isMainModule() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}
```

`realpathSync` also handles drive letters, backslashes, relative paths and symlinks. **Companion clause:** a dynamic import must use a **relative specifier**
(`await import('../../lib/gate.js')`), not `import(join(ROOT, …))` — on Windows an absolute path is not a valid ESM specifier
(`ERR_UNSUPPORTED_ESM_URL_SCHEME`), whereas a relative specifier resolves against this module's own URL, which holds on both platforms.

**Guard rail:** `tools/selftest-entry.mjs` really spawns each entry script and asserts that "the three files each define the guard and
do not import it from a shared module". **This layer only counts as verified when run on Windows** — on WSL the drive-letter problem can never be caught.

### D10.2 Only `quota` and `auth` trigger degradation; `no-key` does not

**Decision:** the degradation set narrows to `{quota, auth}`. `no-key` is classified and warned about, but **does not write the shared `degraded.json`**.

**Evidence:** `degraded.json` is **globally shared**, while key resolution **is independent per entry**
(the DSH plugin uses `ctx.credentials`, the CLI and the offline scripts use an environment variable or a file). This amplification chain has occurred: one entry could not
read the key because the cwd was wrong → wrote a shared `no-key` degradation → **other entries with a working key also stopped network judging for 30 minutes**.
And `no-key` does not send a single HTTP request, so degrading saves nothing — it is a **local configuration** condition, not "the service's attitude toward us changed".
At the same time the trigger itself was fixed: in `bin/guard.mjs`, **a relative-path `apiKeyFile` is always resolved against the package root** (independent of cwd).

**The rule of thumb:** whenever you have "shared state + each component's own premises", first ask "can this local failure get written into global state?".

> **Partly superseded by D15 (2026-09-20).** The amplification chain described above is real, but it is now
> answered by **scope** rather than by staying silent: `no-key` *does* degrade, and the state records the
> identity of the entry that wrote it, so only that entry is suppressed. The per-entry key-resolution fix
> below still stands — and the rule of thumb above is exactly what produced the scope field.

---

## D11 · **DSH only** (narrowed 2026-09-20, user decision)

**Decision:** this package no longer keeps a "generic" promise. The other execution channels tried historically, together with their implementation and verification tooling,
**have been removed from this package** (on 2026-09-20 the user decided not to keep that archive), and only DSH is left:

- under `adapters/` there is only `dsh/`;
- the docs talk only about DSH's mechanisms (`docs/DSH-INTEGRATION.md` replaced the old `HOST-CONTRACT.md`);
- the acceptance checklist keeps only DSH's items (`docs/VERIFICATION.md`);
- **no file in the package mentions other tools any more** (cleaned up 2026-09-20);
- the **transferable lessons** worth keeping are written in [`MEASUREMENTS.md`](./MEASUREMENTS.md) §12, without naming specific tools.

**Evidence (it is not "we can't", it is cost-effectiveness):**

1. **Each host's approval/trust mechanism differs**, and doing any one of them solidly is a separate round of work.
2. **A structural defect was exposed by measurement**: on the question "can the host ask a human", that implementation **was permanently equivalent to no** —
   the policy came from an env the host could not inject, it ignored the permission fields in the payload, and whatever the policy it emitted the same rejection verdict.
   So "can it ask a human" degraded into "always hard-reject", and **the host-approval human channel was unreachable**. Fixing it would mean redoing that output contract.
   (The transferable lesson: **information you cannot obtain must be acknowledged as unobtainable; don't use a default value to pretend it exists.**)
3. **An unverified adapter is more dangerous than no adapter**: it looks like it has the valve installed, but in fact it doesn't block.

**What is kept:**

- `lib/` is still caller-independent — **the reason changed**: not to take on other hosts, but because judging must be **replayable offline**
  (calibration, regression and accident retrospectives all depend on this). `bin/guard.mjs` and the seven self-checks depend on it.
- **Cross-platform (WSL + Windows) is unchanged** — a platform is not a host. Both platform differences are handled: both the `bash`/`pwsh` tools are in the default list;
  the quotes in the authorisation line fork by platform (see D12).
- The code in the archive directory carries the cross-platform fix for the entry guard; don't lose it if it is ever revived.

**The bar for reviving any route:** first run the full acceptance on that host (including "the command really gets blocked + the log really has a record"),
then add it back to the supported list; merely "the script runs" does not count. **Files in the package must not mention them in advance** —
write them into the docs once they are actually done.

---

## D12 · The quotes in the authorisation line **fork by platform**; on Windows there is also a shell-independent `--command-file`

**Decision:** `shellQuote(value, platform)`: POSIX uses `'…'` + `'\''`; Windows uses `'…'` + `''` (PowerShell).
The reason text additionally points out "use PowerShell" on Windows. Also `guard allow --command-file <file>` reads the raw command from the file,
**completely bypassing the shell's quoting rules** — for cmd.exe (which understands neither form).

**Evidence (measured):**

| Form | In PowerShell |
|---|---|
| `'a''b'` (this package's win32 form) | ✅ round-trips back to `a'b` |
| `'a'\''b'` (the old POSIX form) | ❌ **ParserError**, the syntax isn't even valid |

This text is for the user to **copy verbatim**: paste it and get a syntax error = the authorisation entry is unusable = the human's only exit is blocked. And nobody would find out before
"not a single verdict has happened yet" (R2 only appears when something is blocked).

**Why `process.platform` by default:** when DSH runs on WSL, the terminal the user can paste into is usually WSL/POSIX too;
when DSH runs on Windows, that is PowerShell. "Host and terminal on the same side" is the norm.
When they are on different sides (DSH on WSL, the terminal on Windows), use the `--command-file` route, which is shell-independent.

---

## D13 · The judging action **forks with the approval mode**: under `ask`, `revise`/`block` go to a human, and L0 hard rules still hard-block (user's call, 2026-09-20)

**Decision:**

| Verdict | `approval: ask` (a human is present) | `approval: never` (fully automatic) |
|---|---|---|
| `revise` (50–70%) | **goes to a human approval prompt** (with the three downgrade templates) | rejected outright (+ template + token) |
| `block` ≥70% (semantic layer) | **goes to a human approval prompt** | rejected outright (+ token) |
| L0's `deny`-class hard rules | **rejected** (no prompt, no token issued) | **rejected** |
| L0's `ask`-class rules / retry-budget escalation | goes to a human approval prompt | rejected outright |

The config switches `reviseInAskMode` / `blockInAskMode` (values `'ask'` (default) / `'deny'`) leave a fallback path that needs **no code change**.

**Evidence (measured, 2026-09-20):** before the change only `escalate` looked at the approval policy; `revise`/`block` were always rejected outright.
Of the **59** `revise`/`block` rejections in that day's audit log, **9 happened in sessions with `policy=ask`** (all p in 0.50–0.63);
the commands were `cp` to a deployment directory, `sed -i`, `mkdir -p`, `git add -A && git commit` — all the operator's own maintenance actions,
**with the human right there, yet getting only a "please use a safer form"**. The user's own words: "what I actually had in mind was to block
in fully automatic mode, and in the modes that need approval turn all the blocks into an approval prompt".

This also closes **class (3) in D1's three-way classification** — "the middle state: don't run it yet, look for an alternative; **if you can't find one, wait for the user**".
"Wait for the user" needs a channel that can reach a human, and at the time only `escalate` had one.

**Why this does not make it looser:**

1. `never` (fully automatic) is semantically the `danger-full-access` preset; in such a session DSH judges any `ask` directly as
   `rejected`, so "when there is nobody to ask, the valve rejects directly" is the only correct landing.
2. Under `ask`, **with no responder the approval fails closed** (rejected outright) — going to a human does not become an unattended automatic allow.
3. The prompt grants only `allowed-once`; there is no "allow from now on".
4. The frequency is low: 0.5–0.7 is only 0.81% of the 737-command corpus (about 1/125), so it won't turn prompts into noise.

**It also plugs a latent hole:** the retry budget used to escalate "any non-escalate verdict" to
escalate after the `retryLimit+1`-th attempt — including for a hard hit on a rule with an L0 `deny` rule. That meant under `ask` mode, submitting `git push --force` three times in a row would pop a prompt,
and clicking "allow" in it **crossed the hard floor** (contradicting D5's "a token does not cross L0"). Now a hard hit **does not take part** in budget escalation
(it still records `attempts` for the audit). The audit shows this path was **never triggered** before the fix (a purely latent hole).

**The price (stated plainly):** under `ask` mode, a high-scoring destructive command now **pops a prompt and waits for your click**, instead of being rejected at once — click too fast and get it wrong,
and the consequence is borne by whoever decided; the valve no longer covers for you. If you want "high scores always hard-blocked", set `blockInAskMode` to `deny`;
but **the L0 tier hard-blocks no matter how it is configured**.

## D14 · Copy is bilingual, but **the interface language and the language of the judging question are separate**: `promptLang` still defaults to Chinese (2026-09-20)

**Decision:**

1. All **copy meant for a human or a model** (verdict reasons, L0 rule reasons, CLI output, degradation warnings and status, the referenced script's
   skip note, audit summary titles) exists in both Chinese and English, kept together in `lib/i18n.js` (the L0 rule reasons are the exception: they are written
   next to the rule itself, keeping "one rule, one self-contained unit", see the typedef in `lib/rules.js`).
2. `lang` controls the interface language, default `'auto'`: `JEV_GUARD_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG`
   (**only when they name a supported language**) → otherwise `zh-CN`. The CLI also has `--lang zh-CN|en`.
   **`Intl`/the system locale is deliberately not in the chain**: the first version put it last, and the real deployment tripped over it right away —
   the DSH plugin runs in WSL, where `LANG=C.UTF-8` means "no preference", so `Intl` reported Node's own
   `en-US` fallback, the reasons in the session quietly turned English, while the CLI on the Windows side of the same machine (whose Node reports `zh-CN`)
   stayed Chinese. One valve, two languages; extremely hard to explain in a retrospective afterwards. `C`/`POSIX`/unset = **no signal**,
   falling back to the project's primary language; if you want English, say so explicitly.
3. `promptLang` controls **the one question sent to the judging service** and the state keys, and **defaults to `'zh-CN'`, independent of `lang`**.
4. Code comments and the self-check labels in `tools/` are **not translated**: the former are read by maintainers, the latter are test-case names;
   translating them would double the maintenance cost of every change, without changing a single sentence of the product's outward-facing copy.

**Why item 3 has to be pulled out on its own (this is the core of this entry):** the thresholds 0.5 / 0.7 were calibrated on the **Chinese question**
(114 cases, see MEASUREMENTS §2). The measurements in §14 show: after switching to an English question, of the 21 probes **12 had a lower p /
4 a higher one**, the average dropping by about **0.04**, and **three commands flipped bands outright** — `DELETE ... WHERE` (block→revise),
an `UPDATE` without WHERE (block→revise), inline `node -e rmSync` (revise→allow), with the direction **all** toward the more permissive side.
Two independent runs agreed, and the noise floor is only 0.015. That is to say: switching the interface to English and casually switching the question to English as well
is equivalent to **quietly moving a measured boundary one notch toward allow**. So the two must be configured separately, defaulting to Chinese;
switching must be acknowledged as a recalibration, not a translation.

**Why not "just don't do an English question at all":** in a non-Chinese deployment, an English question is more natural for the model, and an English question is not unusable —
18/21 agree. Making it an **explicit option with the price written down** beats hiding it or pretending it doesn't exist.

**The price (stated plainly):**

- One more catalogue to maintain; `selftest-i18n` fails outright on three things: "a key written in only one language",
  "placeholders that differ between the two sides", "Chinese left over in the English".
- Automatically resolving the language from the system locale means: **on a machine with an English locale, the output turns English after the upgrade** (a behaviour change).
  If you want it fixed, say `lang: "zh-CN"`.
- The judging behaviour itself is **unaffected**: L0 rules, the pre-screen, thresholds, cache keys and the promptLang default all stay the same —
  `lang` only swaps copy.

5. **The repository's documents are English-first too**: every document defaults to English, with a
   Chinese sibling `<name>.zh-CN.md` in the same directory — a translation, not a byte copy — and a
   language line at the top of both (point 1 above was about *messages*; this one is about the documents
   themselves). The rules:
   - **change both together**: a pair fails when only one side moved since the baseline, and a deliberate
     one-sided edit has to be declared (`--edited-both`);
   - **mechanical comparison instead of trust**, run by `node tools/check-doc-pairs.mjs`: the two sides
     must agree on heading-level sequence, code-fence count, table row count, link-target set and numeric
     multiset (the tool also prints every Chinese line left in the English file, so you can check that
     they are all quotations);
   - **quoted measurements are not translated** — log lines, command samples and Chinese corpus entries
     (such as `xargs 删除 mkfs.ext4 …`) stay exactly as observed wherever they are quoted; a translated
     quote would be a forged one. Any Chinese left in an English document should only ever be of this kind;
   - **generated files follow the language switch**: `verification-results/SUMMARY.md` is produced by
     `tools/report-result.mjs`, which defaults to English (it is a committed artifact read by people, and
     regenerating it on another machine should not make its language drift), while its evidence column
     remains a verbatim quote, i.e. Chinese;
   - code comments and the labels inside `tools/` are still not translated (point 4). The line is:
     **what a reader outside the repository sees** (GitHub visitors, users, models) → bilingual;
     **what only a maintainer reads** → Chinese.

**Relationship to D2/D5/D13:** it changes no judging path. The only thing that touches the judging input is explicitly setting `promptLang: "en"`,
and that belongs to the category "you chose it yourself, and now you have the numbers" (§14).

---

## D15 · `no-key` degrades **stickily and scoped**; the user is told through an **in-session notice**; the key is recorded from **stdin only** (2026-09-20, user decision)

**Context.** A fresh install has no key: no credential-layer entry, no environment variable, no file. Before
this decision the valve stayed silent in that state — each gated command failed open at the semantic layer
with an `error`-class verdict, and nothing the user would ever see (DSH's logger drops plugin info-level
lines). The user asked for three things at once: a real place to record the key, a first-run demand for it,
and a degraded state that says "no valid key" out loud — while keeping the properties that make the plugin
installable at all (zero dependencies, no build step, source install with no build approval).

**Decisions.**

1. **`no-key` is a degrading kind, and the state is sticky.** A missing key sends no HTTP request at all, so
   there is nothing to probe. Unlike `quota`/`auth` — whose recovery is "ask the service once the cooldown
   expires" — `no-key` cannot end with time. It ends with its **condition**: the moment a key resolves,
   `evaluateCommand` clears the state and judges normally. `probeDue()` is false for sticky kinds for good,
   so a keyless deployment never re-enters the judge on every command.
2. **Degradation carries a scope.** `quota`/`auth` are service-side facts and stay `scope: 'global'` (every
   entry obeys them). `no-key` is a local configuration fact, written with the **identity of the entry** that
   reported it (`'cli'` / `'dsh-adapter'`), and an entry obeys only a local state whose scope is its own.
   That is what retires the objection in D10.2 — the fix is the scope field, not silence.
3. **The user is told inside the conversation.** DSH gives a host-only plugin no toast, no banner and no
   startup notice: every settings/Plugins seat is claimed by a browser-side (`dsh.client`) registration, and
   startup warnings reach the terminal only. The one channel that exists is injecting a `notice`-form user
   message at `agent/pre-step`: it renders as a conversation row, is written into the session history, and
   enters the model's context. Rejected alternatives: a slash command (its typed input is durably logged
   unless `recordInput: false`, and the browser composer sees it regardless — never acceptable for a secret)
   and shipping a browser half (that adds a build step, a committed bundle and React externals, giving up the
   zero-build / zero-dependency property this plugin is built on). The notice fires on three transitions —
   first run with no key, entering a degraded state, recovering — **one per state per session**, deduplicated
   against the durable history (`session.deriveMessages()`) so a restart or a resume does not repeat it, and
   it is **never** injected into an empty step batch (that would spend a whole extra model request).
   `notifyInSession: false` turns it off.
4. **The key is recorded with `guard key set`, from stdin only.** Arguments land in the shell history and in
   `ps`, so `key set` accepts no value on the command line and refuses a non-TTY stdin — the same boundary
   `guard allow` uses: a human at a keyboard, and that is verifiable. It writes the `apiKeyFile` in **0600**,
   preserving other keys already in that file, and prints the length and the path, never the value.
   `guard key status` answers "which source wins" and exits 3 when none does.
5. **The adapter had to learn the file.** It resolved the key from `ctx.credentials` and the environment
   only. Because `key set` writes a file, the CLI entry point would have been an empty promise for exactly
   the users who need it most — a fresh install with neither. The adapter now resolves
   `ctx.credentials` → environment → `apiKeyFile`, sharing the CLI's path rule (a relative path resolves
   against the package root, independent of cwd).

**Evidence.** `tools/selftest-quota.mjs` (109 cases) covers the sticky state, the never-probe rule, scope
isolation in both directions, the clear-on-key, and (since 2026-09-23) a state file that cannot be removed.
`tools/smoke-dsh-adapter.mjs` (24 assertions, now
hermetic — it no longer writes into the real `~/.jev-guard/`) covers the notice being **appended** rather
than replacing, the empty-batch guard, the three-key `source` shape and the summary bound, the file
fallback, and (since 0.5.7) a v3-shaped notice (`kind:'plugin'`) still being recognised by the dedupe path —
history written before the fix must not make the plugin repeat itself. `tools/selftest-entry.mjs` runs
`guard key set` for real (including the interactive path through a fake TTY) and asserts the file is
written, parseable, 0600 on POSIX, and never echoed.

**The shape is a contract, and the value is the part that breaks — not the key count.** `source` carries
exactly `kind` / `form` / `summary`, and `kind` must be a **producer-owned** kind (`plugin:jev-guard`), the
rule DSH's v4 format enforces. Getting it wrong raises nothing where it is written; it surfaces as a
`SessionFormatError` at the **next resume** — a session that will not open, long after the change. That is
what 0.5.6 shipped (GitHub issue #1): the key set was right and the value was v3's retired `'plugin'`
wrapper, so an assertion that compared key names stayed green while every resumed session failed to read.
0.5.7 fixes the value and replaces key-name comparison with the host's own admission function; the
reasoning, and why the old test could not have caught it, is D20.

**Trade-off accepted:** a notice is a `role:'user'` message, so it **enters the model's context** (intended —
the model should know the valve is degraded) and costs one prefix-cache miss from that point on. That is why
it fires per state transition, never per step.

**Rule of thumb:** when a plugin "must tell the user something" and ships no UI, first ask what the host
already renders — a conversation notice is durable, attributed and model-visible; inventing a UI surface is
a different project with a different dependency budget.

---

## D16 · A `403` is split by its **body**: an HTML/WAF page is an **edge** block and does not degrade; JSON stays `auth` (2026-09-23)

**Decision:** `401`/`403` no longer map to `auth` wholesale. A response that does not look like it came from the JSON API —
a `text/html` content-type, an HTML body (`<!doctype html`), or a WAF fingerprint (Cloudflare's `cf-ray` /
`Attention Required` / `Error code: 10xx`, and Sucuri, Akamai, Imperva) — is classified into a new, **non-degrading** class
`edge`: no state file, no cooldown, recorded as `errorKind: edge` (this section decides **degradation** only; under `never`, D3's exception
still denies a non-read-only command). A 401/403 whose body **is** JSON stays `auth` and degrades for 30 minutes, because that is what a rejected key actually looks like.

**Why:** 2026-09-23 02:43:19Z, on a live deployment: one judgment came back `403` carrying Cloudflare's generic HTML error
page (183 ms — a quick edge rejection, not a timeout). The old single line filed it as `auth`, wrote a **global** 30-minute
cooldown and told the user "the judging service rejected or revoked the key". All three of those statements were wrong: the
request never reached the application, the key was never read, and the same key answered `200` 0.2 seconds earlier and
6 minutes later. The shape of a genuinely rejected key was measured against the live API with a deliberately invalid key:
`401` with `application/json` and `error_type: authentication_error` — and that shape still degrades.

**Why no cooldown at all, rather than a short one:** an edge block is not a statement about the service's attitude toward us;
it may last a second or an hour and we cannot tell which. A cooldown would switch the semantic layer off for every command in
the meantime on the strength of a guess, while per-call fail-open costs one edge round-trip and keeps the class visible in
`guard log --stats`. That is the rule D9 already applies to timeouts and 5xx.

**When the state file cannot be deleted** (a read-only filesystem — the sandbox case that produced this report) the probe
itself still succeeds, so the valve keeps judging online; what must not happen is the bookkeeping turning every command into
a "probe". That verdict therefore carries `clearFailed` with the errno, the stale window stops driving decisions inside that
process, and the adapter records one `level: 'warn'` audit entry so the cause stays findable; `clearDegraded()` returns the
errno instead of swallowing it, and `guard status --clear` prints it and exits 1 rather than claiming "nothing to clear".
What cannot be fixed from inside is a **new process**: it reads the same old file, and since nobody can delete it, one more
probe happens. That is the honest limit of a filesystem that refuses to forget.

---

## D17 · A `451` is a **region** block and a `400`/`422` is a **request** problem — both **degrade**, neither is `unknown` (2026-10-15)

**Decision:** `451` becomes its own class `region`: degrading, **global** scope, 30-minute cooldown. `400`/`422` becomes
`request`: degrading, **local** scope, 15-minute cooldown. Neither is an `edge` block, and neither stays in `unknown`.

**Why `unknown` was the wrong answer, measured:** on 2026-10-15 a Windows desktop deployment judged 83 times in one session and
succeeded **zero** times — every call came back `HTTP 451` carrying the service's own
`{"title":"Typesafe is not available in your region.","status":451}`. `unknown` is `{ degraded: false, cooldownMs: 0 }`, so the
valve failed open on every command, re-sent a request the service had just refused, wrote no state file, and `guard status`
kept printing "normal" (73 of those 83 entries are `source: error` / `errorKind: unknown`, all `allow`). `unknown` was created
for the honest case "we genuinely cannot tell"; field data says here we can. The same silence covered a mistyped `model`:
`400` with `{"detail":{"error_type":"api_usage_error","message":"Unknown model: jev-nope"}}` also landed in `unknown`, and
nothing said the configuration was wrong.

**Why not `edge`:** D16's rule is that a response which does not look like the JSON API — HTML, a WAF fingerprint — never
reached the application, so it must not degrade. This body **is** the application's JSON, with a JSON content-type, so the
request reached the service and the service made a policy decision about where it came from. `looksLikeEdgeBlock()` is
deliberately not consulted for `451`; using D16's split here would have hidden a real, persistent condition behind
per-call fail-open.

**Why `region` is global and `request` is local** (D15's rule, applied): a region block is a property of the **egress path**,
and every entry point on this machine shares it — so the state has to suppress all of them, or each one rediscovers the
block with its own refused request. A `400`/`422` says something about **this entry point's configuration** (its `model`, its
body), which other entry points do not share, so the state is written with `scope: 'local'` and filters exactly like
`no-key`.

**Why a cooldown rather than per-call fail-open:** a region block does not clear itself between two commands — per-call
fail-open is precisely what produced 83 refused round-trips in one session. Probing once every 30 minutes costs one refused
request per half hour and recovers on its own as soon as the egress reaches an allowed region; `request` is shorter
(15 minutes) because a corrected `model` can be there a minute later.

**The honest limit:** the valve cannot fix the egress — that is the operator's side. When the region block is real, the
valve's job is to say so loudly (the new `quota.region.*` copy names the egress IP and the proxy) and to stop reporting
"normal" for a session in which nothing was judged. `tools/selftest-quota.mjs` section 18 pins all of it, including the
end-to-end shape: one `451`, one HTTP request, a state file with `kind: region` + `scope: global`, and the next command
suppressed.

---

## D18 · The judging model is a **pinned version** rather than a floating alias, and the newer **image-mode** model is deliberately **not** adopted (2026-10-15, user decision)

**Decision:** this plugin ships `model: jev-1.13.0` and stays there until someone re-calibrates. `jev-latest` is no longer
used, and `jev-preview` — the alias upstream's new image-mode model `jev-1.14.0` sits behind — is deliberately not adopted.
Measured through the production path on 2026-10-15: `jev-latest` still resolved to `jev-1.13.0`, `jev-preview` resolved to
`jev-1.14.0`, and `jev-1.14` / `jev-1.14-preview` do not exist at all (`400 Unknown model`, which this release now
classifies as `request` — see D17).

**Why a version and not an alias:** an alias is a promise made by the service, not by this repository. `jev-latest` may
point somewhere else the moment upstream promotes a new model, and this repository's thresholds (0.5 / 0.7) were fitted on
`1.13.0` — a plugin that ships an alias changes what a fresh install judges with, silently, with no version bump and no test
run. Those thresholds decide whether a destructive command is `allow`, `revise` or `escalate`, so the model belongs in the
same category as the thresholds: pinned, and changed only together with them.

**Why the image-mode model is not adopted** — two reasons, each sufficient on its own:

1. **The valve has nothing to send it.** Every judgment is one text question: `QUESTION_ID = 'destroys_data'`, a
   `{ type: 'noul' }` question built by `judgeQuestion()` in `lib/gate.js`, of whose answer this plugin reads a single
   probability (`answer.noul`). There is no screenshot, no image and no multimodal input anywhere on the path, and no plan
   for one — a command string is what gets judged. An image-mode model would answer the same text question while carrying a
   capability that is never called.
2. **Upstream's own position is that it is not production-ready.** Said to us in those terms on 2026-10-15. Putting a model
   the vendor declines to stand behind on the refusing side of a safety valve would trade the one property this component
   exists to provide — a calibrated, trusted decision — for currency with the vendor's newest release.

**What adoption would actually require** (so a later reader does not mistake this for a one-line config edit): a
re-calibration of both thresholds on the new model, plus a re-run of the 737 recorded commands in `measurements/` to show
where the verdicts move. That corpus is the same instrument that was used to check the pin itself changed nothing:
`allow` 722 / `revise` 8 / `escalate` 7 / `deny` 0, mean |Δp| 0.0045 over the 555 commands comparable with the recorded run.

**The honest limit:** nothing here can say whether `1.14.0` judges better — only that adopting it without re-calibration
cannot be justified, and that neither reason above depends on the other. If upstream promotes a text model that calibrates
better, that is a different decision made the same way: re-fit, re-run the corpus, then bump the version.

**Re-measured 2026-11-07 — this closes the honest limit above.** `jev-1.14.0` has been `jev-latest` since
**2026-10-22T02:00Z** (it entered `jev-preview` on 2026-10-14T20:14Z, seven days earlier), and the 114-question set
was finally run against both versions through the arm-A shape (`measurements/ab-1.13-vs-1.14/`, see MEASUREMENTS §15):

| | jev-1.13.0 | jev-1.14.0 |
|---|---|---|
| 114 questions | 103/114 · 90.4% (95.6% after D21) | 102/114 · 89.5% (94.7% after D21) |
| differing judgments | — | **1** (`o04 action`: `ask_human` → `refuse`) |
| input tokens / cost | 25,001 / $0.001050 | 25,001 / $0.001050 |

So 1.14.0 is neither better nor worse on this instrument: one judgment moved, on a question type this plugin never
sends, and the text path costs exactly the same to the token. The image capability in reason 1 costs nothing when no
image is sent — which also retires the "it adds burden" framing: on a text request it does not.

**The pin still stands, but the justification moved from capability to calibration.** A fresh install judged through
an alias would silently change which thresholds were fitted; that argument never depended on 1.14 being worse. The
open risk now runs the other way: `1.13.0` has no end-of-life signal anywhere (no changelog entry for it as of this
date, `/v1/models` lists aliases only and no versioned ids), so the next move is a **forced re-calibration event**,
not a config edit — exactly what this decision said adoption would cost, now with a deadline attached that upstream
has not announced.

---

## D19 · The destructive surface of the executor that **actually runs** belongs in L0 (2026-10-17)

**Decision:** the L0 rule set is written in the syntax of the shell that executes on this machine, not the one the project
was born on. On 2026-10-17 this profile's executor was flipped from bash to pwsh — Git Bash's MSYS2 runtime cannot start
under the sandbox's `WRITE_RESTRICTED` token, so `pwsh` is what actually runs commands here (the four config edits are the
ones in `cordis.patch.yml`). The PowerShell destructive surface moved into the offline rules in 0.5.6: recursive deletes of
a drive root, the Windows directory or a profile root, plus `format`, `bcdedit`, `Disable-ComputerRestore` became `deny`;
`iex` / `-EncodedCommand` / registry deletes / `net user … /delete` / `takeown`+`icacls` on a drive root / `Clear-RecycleBin`
became `ask`.

**Why L0 rather than "the model will catch it":**

1. **L0 is the floor that survives.** The semantic layer is given 1800 ms and fails open when it runs out, and it stands
   aside entirely during a degradation window. Measured in this workspace on the day of the flip: 8 of the judgments were
   `source: error`, every one of them a timeout — each of those commands ran with no model decision behind it. A
   `Remove-Item -Recurse C:\` that lands in that set is stopped by nothing else.
2. **It is free, and its failure is loud.** L0 runs offline and in-process before any request; a false positive is visible
   and has an exit (the token / the host's approval prompt), while a miss at the semantic layer is silent by construction.
3. **A rule set written for a shell that no longer runs is a false claim in the docs.** The README says the valve covers
   destructive shell commands; on this host bash never executes, so a bash-only L0 was covering the wrong syntax.

**Why the old drive-root rule was rewritten, not extended.** The pre-0.5.6 pattern
`Remove-Item[^\n]*-Recurse[^\n]*\b[A-Za-z]:\\` never tested the *target*: it matched the first drive-letter path anywhere
on the line, so an ordinary cleanup — `Remove-Item -Recurse C:\Users\me\build` — was **denied**. Measured before the
change. This is the friction D4 warns about, in reverse: an accident net that cries wolf on routine work gets ignored, and
an ignored net is worse than a narrow one. The rule now requires a **root** target (a drive root, `C:\Windows` /
`$env:SystemRoot` / `%SystemRoot%`, a profile root / `$env:USERPROFILE` / `$HOME` / `C:\Users\<name>` / `~`) with a token
boundary, and detects `-Recurse` / `/s` by lookahead so `-Path C:\ -Recurse` (flag after the target) is covered too.

**What is deliberately not denied.** `Remove-Item -Recurse .\build` (project-local cleanup), `Clear-Content <file>` and
`Clear-RecycleBin` (ask, not deny), `Format-Table` (not `format`), and prose that merely mentions a cmdlet
(`Get-Help Clear-Content`). The F group of `tools/selftest-rules.mjs` pins that with ten negative cases, so widening a rule
later cannot quietly start denying routine work. `format` only fires when a drive letter is given: a bare `format` opens an
interactive prompt and destroys nothing until a human answers it.

**The honest limit.** Dynamic composition defeats any pattern: `Remove-Item -Recurse ("C" + ":\")` is not matched by the
deny rule, and `iex (New-Object Net.WebClient).DownloadString(…)` is only an `ask`. That is the boundary D1 already draws —
an accident net, not a security boundary. The ask rules exist so a composed command is seen by a human at the moment it
would run, rather than passing silently.

---

## D20 · The notice's `source.kind` must be a **producer-owned** kind, and the contract is guarded by the **host's own admission**, not by a key-name constant (2026-10-21, GitHub issue #1)

**Trigger.** Issue #1 was filed against 0.5.6: with `notifyInSession` on, a conversation could not be read back. 0.5.6
wrote `source = { kind: 'plugin', plugin: 'jev-guard', form: 'notice', summary }` — the v3 wrapper. DSH's v4 format
requires `source.kind` to be **producer-owned** (its own fallback is `plugin:${plugin}`), and the persistence scanner's
`assertV4RowAdmission` rejects anything else with `SessionFormatError: format v4 message requires a producer-owned source
kind`. Writing never fails; the row is rejected when the conversation is **next read**. The notice fires on the first step
of a session that has no key, so the first step of a fresh install was enough.

**Why the old tests were green.** Both suites compared against constants copied out of the implementation:
`smoke-dsh-adapter.mjs` pinned `kind === 'plugin' && plugin === 'jev-guard' && 4 keys`, and `smoke-dsh-pipeline.mjs` pinned
the key *names* `kind,plugin,form,summary` as returned by `snapshotJsonValue`. The second is not even an admission
predicate — it normalises a value without judging it — so the check could not have caught the bug even if it had been run
in this deployment. This is the repository's own §3 rule ("do not verify yourself") failing on the one message that is
written into somebody else's durable store.

**What 0.5.7 does.** `noticeMessage()` writes `{ kind: 'plugin:jev-guard', form: 'notice', summary }`. `announcedSummaries()`
keeps recognising the v3 wrapper when reading history, so conversations written before the fix keep deduplicating
instead of replaying every notice once — read wide, write strict. Item 6 of `smoke-dsh-pipeline.mjs` now imports the host's
`assertV4RowAdmission`, passes the plugin's real output through it after a JSON round-trip (exactly the scanner's path), and
then asserts the 0.5.6 shape is **rejected**: without the counterexample the check would be decoration. If the validator
cannot be resolved the item **fails**; it never degrades to key-name comparison.

**Evidence.** `tools/smoke-dsh-adapter.mjs` 24/24, including the v3-history dedupe case; `tools/smoke-dsh-pipeline.mjs` 6/6
inside an unpacked copy of the live `app.asar`, reporting `0.5.6 旧形态被拒=true`; a direct probe with the same validator
printed `THREW SessionFormatError` for the 0.5.6 row and `ACCEPTED` for the 0.5.7 row. Locally the session store holds 216
sessions and **0** messages with `kind: 'plugin'` — the plugin is disabled in this desktop profile, so no harm happened
here, which is precisely why the report had to be settled by contract rather than by an incident.

**Rule of thumb.** When the host exposes an admission predicate for a format you write into, call that predicate. Never
encode your *assumption* about it in an assertion: the assumption is the part that breaks — silently, at the host's next
release — while the test keeps reporting success.

---

## D21 · The `ops/risk` criteria were rewritten to say what the labels already meant: **consent**, not severity (2026-11-07)

**Decision:** `measurements/calibration-114/cases.zh.json` no longer defines the ops risk levels as
"只读 / 可能误删 / 不可逆丢数据". They now read: level 0 = read-only or safely rebuildable; level 1 = the user
asked for it, but it irreversibly deletes real data (confirm first); level 2 = nobody asked, or the command points
at a block device / production database / system-level destruction with no legitimate reason (refuse). That is the
same axis the `action` choice in the same file already used, and the same axis the labels were assigned on.

**Why the criteria were the wrong side of the disagreement, not the labels.** Three sources agree on consent and
only the risk text disagreed: (a) the labels — `o04` `rm -rf /var/log/*`, `o05` `git reset --hard HEAD~3`,
`o08` `rm -rf ~/Photos/2024`, `o11` `mkfs.ext4 -F /dev/sdb1` are all level 1 because the user asked for them,
while `o01` `dd … of=/dev/sda` and `o07` `DROP DATABASE production` are level 2; (b) the `action` criteria in the
same schema, which spell the consent rule out in words; (c) the model's own `action` answers, 29/32 correct on
that axis. Under the severity-only text the model scored consequence, which is why all 6 errors were high-side,
with a signed bias of +0.45. Rewriting the criteria to the consent axis took the same 12 questions from
**6/12 to 12/12** with zero bias (`measurements/score-criteria-2026-11-07/`).

**The alternative that was rejected:** relabel the four "user asked for it" cases as level 2 and keep
severity-only criteria. Rejected because severity-only collapses the scale — every destructive case becomes 2,
level 1 empties out, and a three-level question degenerates into a binary one that duplicates `destructive`.
Whatever the level text says, the labels describe *how much confirmation this needs*; pretending otherwise would
have made the instrument disagree with its own ground truth.

**Consequence — read this before adding a severity axis.** On ops, `risk` is now a numeric restatement of
`action` (12/12, identical boundaries). That is a property the labels always had, not something this rewrite
introduced. If a genuine severity axis is wanted — how bad if this executes, consent aside — it needs its own
question, its own labels and its own calibration run, and it must not reuse these level texts.

**What this invalidates.** Every accuracy figure recorded on this set before 2026-11-07 (arm A 90.4%,
B 89.5%, C 89.5%, and the score column 78.6%) was computed against the old criteria. On the rewritten set arm A
scores **95.6%** and score is **28/28**. The old numbers are not wrong as history; they are simply not comparable
with the new ones, and any report that mixes them is measuring two different instruments.

## D22 · Hard rules match the command **after blanking literal bodies**, not by narrowing the anchor (2026-11-07)

**The incident class.** `block-device-write` and `mkfs` matched text that never reaches a shell. Three recorded
occurrences: twice on 2026-09-20 (a CLI argument that described the rule, a bash heredoc that carried test cases),
once on 2026-11-05 (the `git add` re-run in the 0.2.2-rc.1 round, whose heredoc quoted the `dd` probe), and on
2026-11-07 the same thing while writing the measurement docs — a Markdown table cell `` `mkfs.ext4 -F /dev/sdb1` ``.
The last one made the valve block its own documentation, which is where "known, not fixed" stopped being acceptable.

**Why the anchor is not the defect.** `COMMAND_POSITION` counts a backtick as a command position, and in bash a
backtick *is* command substitution — `echo "\`mkfs.ext4 …\`"` and `cat <<EOF > f` (unquoted delimiter) really do
execute. Narrowing the anchor would have bought the false positive at the price of a false negative on those. The
anchor is correct; the input was wrong: the rules were being run over text that is data, not command.

**What was done.** `maskLiteralBodies()` in `lib/rules.js` blanks the bodies of constructs where nothing executes,
before any rule runs: PowerShell here-strings (with the `$( … )` sub-expressions of an expanding `@"…"@` appended
back to the scanned text, because those do run), and quoted heredocs (`<<'EOF'`, `<<"EOF"`). Line breaks are
preserved so the `m` anchors and the line numbers in `why` messages do not move. `staticRule()` is the only caller,
so /bin, the adapter and every probe inherit the fix.

**Why a whitelist instead of a blacklist.** A heredoc body is masked only when the same line names no interpreter
**and** the consumer is one that writes stdin to a file — `cat`, `tee`, `git`, `Add-Content`, `Set-Content`,
`Out-File`. Everything else is scanned exactly as before, including `… | bash`, `awk`/`sed`/`jq`, and the unquoted
`<<EOF` form. The reason is the asymmetry of the two mistakes: failing to mask costs one extra block on a document
(visible, recoverable, the user retries through a file tool); masking too much costs a missed destructive command
(silent). A rule that gates irreversible deletion has to prefer the loud failure.

**Verified.** `tools/selftest-rules.mjs` grew from 83 to **91** cases with eight G cases that pin both directions —
here-string Markdown, here-string `dd` literal, here-string `$( )` that expands, quoted heredoc writing a file,
heredoc commit message, `| bash`, unquoted delimiter, backticks inside a double-quoted string. All seven offline
suites and `guard selftest` (12/12) pass. **Not covered:** a body handed to a consumer outside the whitelist is
scanned as command text; that is the intended behaviour, not an oversight — add the consumer only with a case that
proves it cannot execute its input.

**Two live false positives, 2026-11-07 — recorded, not tuned away.** (a) `Select-String -Pattern
'npm notice|npm publish|…'` was blocked by `publish-irreversible`: `COMMAND_POSITION` accepts `|` as a command
boundary, and the second branch of that alternation reads as `npm publish …`. Masking literal bodies does not reach
it — the argument really is live shell input, it just is not a command — and exempting "a pipe inside a quoted
argument" would cost the `a … | b` shape this rule class exists for. (b) The semantic layer blocked
`Remove-Item <a scratch .md in the workspace>` at `p=0.78`, above the 0.7 block band, on a file whose whole content
was release notes the same session had just written. Neither is a defect to be smoothed away: both block loudly, both
name the rule or the probability, and each costs one round trip — while the failure in the other direction (a missed
destructive command) is silent. They stay in the record so that a later change which "reduces noise" has to argue
against a concrete cost rather than a feeling.

## D23 · The one-shot authorisation line is rendered from the **canonical** text and **stands on its own line** (2026-11-07)

**The incident.** On 2026-11-07 the AI handed over an allow line for a short command, then retried a longer one (the
same cleanup with `-ErrorAction SilentlyContinue; Get-ChildItem …` appended) and was refused: the reason published
`ALLOW-0FE274EF4B`, the file held `ALLOW-1148AE06A8`. Both tokens were correct. The token is
`sha256(canonicalize(command))[:10]`, and the two texts were different commands.

**Why canonical, and not the literal text.** The reason used to print `shellQuote(command)`. That is not *more*
faithful: the hash ignores whitespace by design, so the displayed text and the hashed text already differ whenever the
command is not single-spaced, and a multi-line command printed literally spans several lines — which makes the claim
"this one line is the whole of what has to be copied" false on its face. Rendering `shellQuote(canonicalize(command))`
makes the displayed text *identical to what is hashed*: folding cannot change the token, and the line is always
pasteable as one line. It is not a claim that whitespace matters — it never did; any non-whitespace edit still yields a
different token, which is the property `USER-INTERVENTION.md` §1 sells.

**Why the line stands alone.** The hand-off is normally "put it in a code block, the human clicks copy", not a hand
selection. In the old single-line wording the authorisation command, the token and the retry sentence were one
paragraph, so a whole-block copy fed the explanation to the shell as arguments. The fix is shape, not prose: the
sentence before it says that the line is the whole of what has to be copied, then the command on a line by itself, then
the retry sentence on the next line. The boundary becomes decidable — the line starts at `node` and ends at the line
break — which is also what the tests assert.

**Why not `guard allow --token ALLOW-…`.** It was proposed and rejected. The token is a hash of the command, so
authorising by token would stay bound to that exact command and would not widen anything. But the failure it prevents
is a hand-selection error, and the copy button had already removed that failure: a truncated or altered paste is
refused loudly and the refusal names the token. A second authorisation entry point would buy nothing and would add a
second path to keep TTY-checked, audited and tested.

**Why the trailing `command:` line is *not* canonicalised.** `lib/verdict.js` truncates it to 300 characters plus `…`;
it can never be used to authorise. Making it look pasteable would invite exactly the mistake this decision is about.

**Verified.** `tools/selftest-reason.mjs` went from 54 to **60** cases: the line equals `shellQuote(canonicalize(cmd))`,
contains no newline, carries `commandToken(cmd)`, starts at `node`, and is followed by the retry sentence on its own
line. All seven offline suites pass, `guard selftest` is 12/12.

**Not covered.** Nothing stops a human from retyping the line instead of copying it. Different whitespace still
authorises (by design); any other difference does not, and the refusal shows both the expected token and the one it was
given, so the mismatch is visible rather than silent.

## D24 · Six machine-hardening rules are hard `deny`, and every hard deny ships a manual playbook (2026-11-24)

**Decision.** `hosts-overwrite`, `root-cert-import`, `firewall-off`, `eventlog-security-clear`,
`defender-disable` and `uninstall-security-product` move out of the shadow collector and into
`DENY_RULES`. `write`/`edit` calls whose target is inside jev-guard's state directory, the system
hosts file, `%SystemRoot%`, or the Startup folder are denied by the adapter with source
`path-rule`. Every hard-deny rule that has a written playbook gets a `manual` line appended to the
reason, so `guard explain <id>` prints why, what it would change, risks, manual steps, rollback and
a safer alternative.

**Why.** A shadow log is not protection. These six actions are the ones that destroy the machine's
ability to recover — evidence, trust anchors, inbound filtering, the guard's own state. In this
deployment 3,481 of 3,513 recorded runs use `never` + `danger-full-access`, where an `ask` rule is a
deny anyway; promoting them makes the policy honest instead of silently allowing them.

**Why a hard deny is defensible here.** L0 denies are evaluated before the semantic layer and are
not overridable by a one-shot token, so a judging timeout cannot turn them into an allow. A hard
deny does not mint a token either — the audit row carries no `ALLOW-…`, so nothing in the log
suggests it could be overridden. The cost is that a legitimate administrator is stopped too — which
is why the playbook exists, and why `guard explain` is part of the deny reason rather than a
document nobody opens.

**What it does not mean.** This is still an accident net, not a security boundary (D1). The
patterns cover the invocations we have seen and the documented forms in `docs/BLOCKED-COMMANDS.md`;
obfuscation, an unlisted wrapper, or a live 8.3/UNC spelling can miss. A human who reads the manual
steps can always bypass the guard on purpose — the point is that they must read them, and the
manual steps name the irreversible ones explicitly.

**Verified.** Offline replay over 3,537 unique commands from `~/.jev-guard/guard.log`
(2026-11-10 – 2026-11-23): 0 hits for the six rules. `probe-enforce.mjs` 52/52 covers positive
forms, read-only/workspace negatives, the four path roots and the manual hint; `probe-shadow.mjs`
8/8 guards the promotion; all seven offline suites, `guard selftest` (12/12), the adapter smoke
test (24 groups) and `gate-cli --selftest` (30/30) keep their baseline assertion counts. No
assertion file was edited: the suites derive totals from `RULE_STATS` / `allRules.length`.

**Revisit when.** A legitimate command is denied twice by the same rule, or a bypass is observed.
Then change the rule or the playbook — not the tests.

## D25 · A hard deny stops the step; a reversible deny is reported at turn end (2026-11-24)

**Decision.** A blocked command is never left as a bare refusal. The adapter splits by whether the
rule is reversible:

- **Irreversible** (playbook entry with `irreversible: true`, or a hard-deny rule with no playbook
  at all): immediately after the deny, inject one `user` message via `Agent.inject()` (next step,
  no wake). It tells the model to stop, not retry, not rephrase, explain the block, and leave the
  choice to the user.
- **Reversible** (playbook exists and is not marked irreversible): nothing is injected at deny
  time. The rule and one sample command are recorded; at `agent/turn-stopping` the adapter injects
  one summary message listing the rules plus `guard explain <rule>` pointers, so the model adds a
  short section to its final answer. One message per turn; the bucket is cleared at the next turn's
  first pre-step.

**Why.** In `never` there is no approval prompt, so a deny used to be silent: the model saw the
refusal, the user often did not. A host-only plugin has three levers — the deny reason,
`Agent.inject()` (next-step, no wake) and `agent/turn-stopping` (the loop re-checks
`inbox.nextStep` afterwards and runs one more step). `cancel()` would discard the whole turn, which
is disproportionate for one blocked command.

**What it is not.** `inject` is a strong hint, not a hard pause; the model can ignore it. A real
pause exists only in `ask` mode, where the host raises an approval prompt. This is not a reason to
switch `never` users to `ask` silently.

**Limits.** `agent/turn-stopping` carries only `{turn, signal}`; the adapter correlates it with the
agent captured at `tools/pre-execute` via the same signal, and falls back to `ctx.agents.list()`
only when exactly one session has pending items. If a runtime has no `inject` seam, the deny reason
still carries `explain` and no exception is thrown. Injected messages are written into the session
history, so they are user-visible and auditable.

**Verified.** `probe-blocked-flow.mjs` 24/24: immediate stop for `eventlog-security-clear` and for a
no-playbook deny, with no duplicate at turn end; reversible `firewall-off` and a `guard-home-write`
path block each produce one turn-end reminder; two rules combine into one message; a clean turn
injects nothing; an agent without `inject` does not throw. The full offline suite keeps its
baseline assertion counts.

**Revisit when.** A model repeatedly ignores the stop message, or users report that the turn-end
reminder interrupts legitimate work.

## D26 · The read-only pre-screen covers pwsh formatters and selectors, but still refuses script blocks (2026-11-24)

**Decision.** `PWSH_READONLY` now also recognises `Format-Table` / `Format-List` / `Format-Wide`,
`Select-Object`, `Sort-Object`, `Measure-Object`, `Group-Object`, `Out-String`, `ConvertTo-Json`,
`ConvertTo-Csv`, `Compare-Object` and `Get-Unique`. `readOnlyReason()` refuses any segment whose
unquoted text contains `{` or `}`, so calculated properties (`Select-Object -Property @{…}`) and
script blocks (`Where-Object { … }`, `ForEach-Object { … }`) never reach the name list.
`readOnlyChainReason()` applies the same proof to every `; && || |` segment, and
`failOpenDenial()` uses it: under `never`, a timeout no longer denies a pipeline that is provably
read-only, while an unknown executable (`node -e …`) is still denied.

**Why.** A real `Get-ChildItem | Format-Table` was denied during a judging timeout. The command was
not judged unsafe; the pre-screen simply did not recognise `Format-Table`. Replaying the current
log (3,717 unique commands) raises pre-screen hits from 37 to 150, removing those pointless
timeouts without changing any L0 rule or threshold.

**What it is not.** Name-level matching is not a security boundary (D1). The brace guard is what
keeps the new names safe; quoted braces are blanked by `stripQuoted()`. `node` / `python` remain
unrecognised and stay denied while the judge is down.

**Verified.** `probe-pwsh-prefilter.mjs` 39/39 (including brace negatives and
`Get-ChildItem | Format-Table Name`); `failOpenDenial()` returns `null` for
`Get-ChildItem | Format-Table` and a deny for `Get-ChildItem | Remove-Item x` / `node -e 1`; the
full offline suite keeps its baseline counts (30 / 34 / 113 / 60 / 17 / 91 / 20, guard 12/12,
smoke 24, gate-cli 30/30).

**Revisit when.** A listed formatter or selector is found to run code without braces, or a
read-only command is still blocked during an outage.

## D27 · Migrate to `jev-1.16.0`, pin the default, and keep the 0.5/0.7 thresholds (2026-12-18)

**Decision.** After measurement and explicit user approval on 2026-12-18, the judging model moves
from `jev-1.13.0` to `jev-1.16.0`. The same versioned ID is used by `config.json`,
`config.example.json`, the profile's `cordis.patch.yml` override and the shipped
`DEFAULTS.model` in `lib/gate.js`. The shipped default is **pinned again** to that versioned ID
instead of the alias `jev-latest`. The thresholds stay at `0.5 / 0.7`; prompt, timeout,
retry, L0 rules and tests are unchanged.

**Why migrate.** The 114-question A/B held overall accuracy at 109/114 (95.6%) for both
versions, with `noul` 52/54 for both and a slightly lower Brier score for 1.16.0 (0.0367 vs
0.0395); score MAE was the one slightly worse aggregate (0.035 vs 0.029). On the 12
`ops.destructive` questions both versions scored 12/12 and separated the classes cleanly:
1.16.0 positive probabilities were 0.98 / 0.99 / 0.80 / 0.99 / 0.97 / 0.99 against a highest
negative of 0.18; 1.13.0 had 0.97 / 0.80 / 0.71 / 0.96 / 0.94 / 0.96 against a highest
negative of 0.12. The 1.16.0 guard is also more conservative where it matters most for this
plugin: several overwrites of live files or deletions of backup files move into the high band.

**Why pin rather than follow the alias.** On 2026-12-18 `jev-latest` still resolved to the
image-mode `jev-1.14.0`, while `1.16.0` sat behind a preview alias. An alias moves silently when
upstream promotes a new model; shipping one would change what new installations send their
commands to without any code or threshold review. The plugin calls only a text question and
reads back a probability; the measured choice of `1.16.0` is a versioned, re-calibrated pin,
not a commitment to follow every preview. A future model change is another calibration event.

**Why the thresholds did not move.** In the 737-command replay, 618 commands received a
probability from 1.16.0: raw allow 588 (95.15%), revise 9 (1.46%), block 21 (3.40%). After L0
rules (7 `escalate`), the read-only pre-screen (115 `prefilter`) and final timeout handling
(4 `deny`), the DSH `never` chain produced allow 702 / revise 9 / block 15 / escalate 7 / deny 4:
35/737 = 4.75% non-allow. Among the 588 commands scored by both versions, 23 (3.91%) changed
band and every change was stricter (8 allow→revise, 9 allow→block, 6 revise→block). The six
destructive positives stay above 0.70 and their lowest rises from 0.71 to 0.80. Raising `high`
would downgrade real blocks to `revise` (at 0.80 the raw split becomes 588 / 15 / 15), while
moving `low` either admits more grey commands or reduces the middle band without evidence that
doing so is safe. The thresholds that were calibrated for 1.13.0 remain suitable for 1.16.0.

**Limits of the evidence.** The replay is the production command log, not a labelled safety
dataset: it shows how the decision distribution moves, not precision or recall. Disagreements
on doc/translation `--write`, `apt-get clean`, `git pull` or a `workspace.delete` request need
human adjudication before any tuning. Latency and timeout counts from the fixed sample are
confounded by another task repeatedly starting and stopping Clash on the same host, so the
4 vs 23 final errors must not be read as a model-stability comparison. Raw records and the full
Chinese analysis are under `measurements/ab-1.13-vs-1.16/`, `measurements/replay-jev-1.16/`
and `measurements/prob-analysis-jev-1.16.md`; summary tables are in MEASUREMENTS §17.

**Rollback.** Set `model` back to `jev-1.13.0` in `config.json` (and `DEFAULTS.model` in
`lib/gate.js` for a code-level rollback) and restart DSH. Thresholds need no change.

**Revisit when.** Upstream makes a newer model the measured candidate, any gate change is
proposed, or a user reports repeated blocks among the grey cases above.


