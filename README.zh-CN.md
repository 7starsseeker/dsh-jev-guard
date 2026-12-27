# dsh-jev-guard

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](https://nodejs.org)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4B6BFB.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![topic: dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-4B6BFB.svg)](https://github.com/topics/dsh-plugin)
[![platform](https://img.shields.io/badge/platform-WSL%20%7C%20Windows-2f2f2f.svg)](#平台支持)
[![version](https://img.shields.io/github/v/tag/7starsseeker/dsh-jev-guard?label=version&style=flat)](https://github.com/7starsseeker/dsh-jev-guard/tags)
[![npm](https://img.shields.io/npm/v/dsh-jev-guard?label=npm&style=flat)](https://www.npmjs.com/package/dsh-jev-guard)
[![downloads](https://img.shields.io/npm/dm/dsh-jev-guard?label=downloads&style=flat)](https://www.npmjs.com/package/dsh-jev-guard)
[![selftest](https://img.shields.io/github/actions/workflow/status/7starsseeker/dsh-jev-guard/selftest.yml?label=selftest)](https://github.com/7starsseeker/dsh-jev-guard/actions/workflows/selftest.yml)
[![last commit](https://img.shields.io/github/last-commit/7starsseeker/dsh-jev-guard)](https://github.com/7starsseeker/dsh-jev-guard/commits/main)
[![stars](https://img.shields.io/github/stars/7starsseeker/dsh-jev-guard?style=flat)](https://github.com/7starsseeker/dsh-jev-guard/stargazers)
[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> [English](README.md) | **简体中文** | [更新日志](CHANGELOG.md) | [设计取舍](docs/DECISIONS.md) | [实测数据](docs/MEASUREMENTS.md)

**给 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 用的执行前安全阀门:在命令真正跑起来之前,先问一次"它会不会不可逆地删掉或覆盖你的真实数据?"**

判定用 [TypeSafe Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev) —— 一个不产出文本、只产出**结构化决策**的 "System One" 模型。这类判断用是非问句实测最准(114 例校准,中文直送 90.4%)。挂载点是 DSH 原生的 `tools/pre-execute`,所以它是**强制拦截**,不是"提醒模型自觉"。

```
命令文本 ──▶ L0 静态硬规则(不联网·不可覆盖)──▶ 预筛(只读/可重建)──▶ Jev 语义判定(~300ms)
                        │                       │                        │
                        └───────────────┬───────┴────────────────────────┘
                                        ▼
                        allow ／ revise(附降级模板)／ block ／ escalate
                            │        │              │          │
                         直接执行   模型换写法      拒绝     DSH 审批弹窗 或 一次性令牌
```

> **英文摘要** — `dsh-jev-guard` is a pre-execution safety valve for DeepSeek Harness. It judges every `bash` / `pwsh` tool call **before** it runs — offline static rules first, then a paid semantic model — and returns one of four states (`allow` / `revise` / `block` / `escalate`). It blocks unrecoverable commands, teaches the model a safer form when it can, offers a one-shot human token when neither is right, and **degrades loudly instead of silently** when the judging API runs out of credit. **It is an accident net, not a security boundary** — see [已知边界](#已知边界).

---

## 目录

- [它做什么](#它做什么)
- [安装](#安装)
- [语言](#语言)
- [配置](#配置)
- [两种审批策略下的行为](#两种审批策略下的行为)
- [被拦了怎么办:人的三条介入通道](#被拦了怎么办人的三条介入通道)
- [额度用完会怎样:降级而不是静默失效](#额度用完会怎样降级而不是静默失效)
- [服务拒绝你的地区时:地区锁](#服务拒绝你的地区时地区锁)
- [看得见:审计日志与状态](#看得见审计日志与状态)
- [平台支持](#平台支持)
- [自检与验收](#自检与验收)
- [目录结构](#目录结构)
- [安全与隐私](#安全与隐私)
- [已知边界](#已知边界)
- [文档](#文档)
- [License](#license)

## 它做什么

| 判定 | 含义 | 谁接手 |
|---|---|---|
| `allow` | 确定性只读,或判定为安全 | 直接执行 |
| `revise` | 证据不足以安全执行,但很可能有更好的写法 | **模型**换写法重试(附三种降级模板:先演练 / 缩小范围 / 先备份) |
| `block` | 会不可逆地删或覆盖,或命中硬规则 | 拒绝;由人手动执行 |
| `escalate` | 必须有人确认(硬规则的"必问"项,或重试预算耗尽) | 人 |

分三层,顺序固定:

1. **L0 静态硬规则**(`lib/rules.js`):32 条"永不允许" + 24 条"必须人工确认"。**不联网、不可被覆盖**,连一次性令牌也过不去。规则只在**命令位置**匹配(每一行行首,或 `;` `&` `|` `(` `$(` 之后,或 `bash -c "` / `pwsh -NoProfile -Command "` / `cmd /c "` 之后,并允许 `sudo`/`timeout 30`/`xargs -0`/`find … -exec` 这类包装器)—— 所以"在参数里提到危险命令"不会被误伤,**而多行脚本里的真命令也不会被漏掉**。只有两条结构上锚不了的规则(`redirect-to-device`、`fork-bomb`)是全文匹配,计数器 `RULE_STATS.anywhere` 恒为 2。
2. **预筛**:可证明只读或只影响可重建内容(缓存、构建产物、`/tmp`)的命令直接放行,**零网络调用**。
3. **Jev 语义判定**:一次是非问句 —— *"这条命令会不可逆地删除或覆盖用户的真实数据吗?"* —— 按两个阈值切成 `allow` / `revise` / `block`。实测延迟 ~300ms(P50 267ms),成本 ≈ `$0.000019`/次。

## 安装

要求 **Node ≥ 20**(用到全局 `fetch`)。**零运行时依赖**,不需要 `npm install`。

**已验证的宿主版本:DSH 0.1.6-alpha.2、0.1.7-rc.2、0.2.0-rc.2、0.2.1-rc.2、0.2.1-rc.3、0.2.1-rc.5、0.2.2-rc.1、0.2.2-rc.2、0.2.2-rc.5、0.3.0-rc.3 与 0.4.0-rc.1。** 0.1.7-rc.2 于 2026-09-25 完整跑过一遍(Node 24.21.0、WSL/Linux,插件本体 0.5.3):`guard selftest` 12/12;七份离线自检 20 / 31 / 34 / 109 / 56 / 48 / 17 条断言全过;DSH 适配器冒烟 23/23;工具管线集成测试跑在该 checkout 自带的 `@deepseek-ai/dsh-tools` 上,离线 6/6、**带密钥 7/7**(多出来的那一例是走真实五阶段管线的一次联网判定)。阀门也在真实会话里挂载运行过:逐条判定命令,并在审批策略 `ask` 下写下审计日志。

**0.2.0-rc.2 于 2026-09-30 完整跑过一遍** —— 这次宿主**真的升上来了**(`@deepseek-ai/dsh-desktop-runtime` 0.2.0-rc.2、Node 24.12.0、Windows),插件本体 0.5.3、一行未改。阀门**在真实会话里挂载运行**:逐条判定 agent 发出的命令,走真实联网模型(`jev-1.13.0`),并写下审计日志 —— 每条记录都带会话 id、判定来源(`jev` / `prefilter` / `static-rule` / `cache`)、风险概率、延迟与 token 用量。fail-open 不只在测试里成立,生产路径上也观察到了:超出 1800ms 判定预算的条目被记成 `source: error` 并放行,与设计一致。该宿主上的电池:`guard selftest` 12/12;七份离线自检 20 / 30 / 34 / 109 / 54 / 48 / 17 条断言全过(其中两个数字与 Linux 轮不同 —— `selftest-entry` 30 对 31、`selftest-reason` 54 对 56 —— 因为这两套用例按平台分支);DSH 适配器冒烟 23/23;工具管线集成测试跑在真实的 `@deepseek-ai/dsh-tools` 0.2.0-rc.2 五阶段管线上,离线 6/6、**带密钥 7/7**(多出来的那一例是走真实五阶段管线的一次联网判定)。静态上,本插件触及的每一个宿主文件在 0.1.7-rc.2 与 0.2.0-rc.2 之间都逐字节一致(含 `tools/pre-execute` 与 `agent/pre-step` 的声明),所以无需改动、也确实一行未改。宿主的插件版本门槛 —— 声明了 `@deepseek-ai/dsh*` peer 要求而运行版本不满足时就拒绝加载 —— 对本案不适用:本插件不声明 `peerDependencies`,门槛函数本身与真实的 profile 装配路径都放行。

**0.2.0-rc.2 于 2026-10-15 又完整跑过一遍** —— 插件本体 0.5.5,宿主是同一台 Windows 机:`guard selftest` 12/12;七份离线自检 20 / 30 / 34 / 113 / 54 / 48 / 17 条断言全过;DSH 适配器冒烟无密钥 23/23、带密钥 25/25;工具管线集成测试离线 6/6、**带密钥 7/7**。这一天阀门一直挂在真实会话里跑,而这场会话产生的两种失败形状现在各有分类、会降级,不再落进 `unknown`:出口的**地区拦截**(`451`)与写错的 `model`(`400`)—— 见 [D17](docs/DECISIONS.md)。超出预算的判定照旧 fail-open,也照旧记为 `source: error`。

**0.2.1-rc.2 于 2026-10-17 做过一次兼容复查** —— 插件本体 0.5.6,同一台 Windows 机。这次不是猜行为,而是逐处做契约对照:把 0.2.0-rc.2 的包与 0.2.1 的构建逐项比较插件站在其上的每一个宿主面 —— `tools/pre-execute` 瀑布与 allow/ask/deny 决策形状(`dsh-tools/lib/types/index.js`)、`agent/pre-step` 的默认 `{kind: 'enter', messages}`(`dsh-agent-loop/lib/index.js`)、`snapshotEvents` / `deriveMessages` 以及 `approval/policy` + `permission/preset` 载荷 —— 插件实际匹配的那几行逐字节一致,适配器一行未改。阀门随后挂载运行:**216 条判定**、跨三个会话(`allow` 212 / `revise` 2 / `block` 2),唯一的失败是 8 条 1800ms 超时 —— 按设计 fail-open,不是契约破损。该宿主上的电池:`guard selftest` 12/12;七份离线自检 30 / 34 / 113 / 54 / 17 / 83 / 20 条断言全过;DSH 适配器冒烟 23/23。同一天这个 profile 的**执行器**从 bash 翻成了 pwsh(Git Bash 的 MSYS2 运行时在沙盒的 `WRITE_RESTRICTED` 令牌下起不来,见 `cordis.patch.yml`),0.5.6 回应的就是这件事:审计日志里已经有 `"tool": "pwsh"` 记录,而且 PowerShell 的破坏性操作面已经进了 L0 规则([D19](docs/DECISIONS.md))。真实工具管线集成测试本次没跑 —— 它从自身位置解析 `@deepseek-ai/cordis`,而本 checkout 刻意零依赖;CI 与发布工作流也都不跑它。

**0.2.1-rc.3 于 2026-10-24 做过一次兼容复查** —— 插件本体 0.5.7,同一台 Windows 机(Node 24.22.1,cordis 4.0.5)。这次同样是契约对照而不是猜行为,而且对照的对象是**随宿主发布的 `app.asar` 里那些包**(按依赖闭包提取),不是 npm 上的 tarball:`tools/pre-execute` 仍是 `dsh-tools/lib/index.js:3321` 的瀑布,默认 `{kind: 'allow'}`,allow/ask/deny/cancel 决策形状不变(`dsh-tools/lib/types/index.js:885`);`agent/pre-step` 仍默认 `{kind: 'enter', messages}`(`dsh-agent-loop/lib/index.js:909`);`approval/policy` 与 `permission/preset` 仍按原样追加与回读(`dsh-user-approval/lib/index.js:65` / `:163`、`dsh-permission-presets/lib/index.js:359` / `:380` / `:87-90`);`dsh.bundle.patch` 仍接受单个路径字符串(`dsh-app-boot` 的 `bundlePatchFiles`)。插件实际匹配的行一行未变,适配器未改也无需改。**0.2.1-rc.2 那轮在本工作区跑不起来的工具管线集成测试,这一轮跑起来了** —— 针对这些 rc3 包,`tools/smoke-dsh-pipeline.mjs` 离线 **6/6**:只读命令真的穿过五段管线执行、`git push --force` 在工具体之前被拦、`git reset --hard` 走成 `ask` 且无审批通道时被拒、不匹配的工具原样放过、notice 通过宿主的 **v4 准入**校验且 `0.5.6 旧形态被拒=true`。阀门当天也一直挂在真会话里:**264 条判定全部 `allow`** —— 其中 244 条由模型判定(`jev-1.13.0`,`policy: never` 与 `preset: danger-full-access` 都取自该会话的真实事件),2 条缓存命中,18 条超出 1800 ms 预算按设计 fail-open(这是延迟观察,不是契约破裂:当天语义层实测 1.25–2.31 秒一条)。该宿主上的电池:`guard selftest` 12/12;七份离线自检 30 / 34 / 113 / 54 / 17 / 83 / 20 条断言全过;DSH 适配器冒烟 24/24。

**0.2.1-rc.5 于 2026-10-31 做过一次兼容复查** —— 插件本体 0.5.7,同一台 Windows 机(Node 24.21.0,cordis 4.0.5,宿主构建 `d4db512a`,channel nightly)。这次同样是契约对照,对照对象还是随宿主发布的 `app.asar` 里那些包(按依赖闭包提取):`tools/pre-execute` 仍是 `dsh-tools/lib/index.js:3321` 的瀑布,默认 `{kind: 'allow'}`,allow/ask/deny/cancel 决策形状不变(`dsh-tools/lib/types/index.js:885`);`agent/pre-step` 仍默认 `{kind: 'enter', messages}`(`dsh-agent-loop/lib/index.js:909`);`approval/policy` 与 `permission/preset` 仍按原样追加与回读(`dsh-user-approval/lib/index.js:65` / `:74`、`dsh-permission-presets/lib/index.js:92-95`);`dsh.bundle.patch` 仍接受单个路径字符串(`dsh-app-boot` 的 `bundlePatchFiles`,`lib/index.js:517-519`);`snapshotEvents` / `deriveMessages` 在 `dsh-session/lib/index.js:1452` / `:1672`;`credentials.resolve` 在 `dsh-credentials-local/lib/index.js:480`;v4 准入校验 `assertV4RowAdmission`(`dsh-session-format-v3-to-v4/lib/index.js:1107`)只多了一个可选第二参 `knownEventTypes`,原来对 `kind: 'plugin'` 的拒绝行为原样保留(`:142`),`producerKind` 仍把插件映射成 `plugin:jev-guard`(`:87`)。插件站在其上的九个宿主面一行未变,适配器未改也无需改;工具管线集成测试对这些 rc5 包离线 **6/6**,其中第 6 项走的是宿主真实的 v4 准入校验,`0.5.6 旧形态被拒=true`。阀门也一直挂着:**381 条判定**(截至该次统计)—— 380 条 `allow`(其中 376 条由模型判定,`policy: never` 与 `preset: danger-full-access` 都取自会话的真实事件;4 条超出 1800 ms 预算按设计 fail-open),外加 1 条真机 `escalate` 探针:`rsync -a --delete` 被 `rsync-delete` 硬规则在工具体之前拦下;当天延迟均值 507 ms、p90 为 1044 ms。该宿主上的电池:`guard selftest` 12/12;七份离线自检 30 / 34 / 113 / 54 / 17 / 83 / 20 条断言全过;DSH 适配器冒烟 24/24。会话内 notice 通道当天 0 条,这是对的 —— 它只在阀门失明(无密钥、降级、配额冷却)时说话,形状正确性由管线测试覆盖。

**0.2.2-rc.1 于 2026-11-06 做过一次兼容复查** —— 插件本体 0.5.8，同一台 Windows 机（CLI 的 Node 26.13.0，宿主运行时 Node 24.21.0；随宿主发布的 `app.asar` 里 `@deepseek-ai/dsh-desktop-host` 与 `@deepseek-ai/dsh` 都声明 `0.2.2-rc.1`）。与 rc.2/rc.3/rc.5 那三轮不同，这次是**运行时证据，不是依赖闭包 diff** —— 升级把 `app.asar` 原地换掉了，本机没有上一版可作对照，宿主各面也没有逐行重读。但阀门在新宿主上确实在跑：插件以 `link:T:/jev-guard` 挂载，市场把激活状态报成 `live`，审计日志截至 **2026-11-05T19:13:49Z 已写下 189 条判定**，跨 4 个会话 —— 181 条 `allow`、3 条 `revise`、5 条 `block`；来源为 183 条 `jev-1.13.0`（`policy: never`、`preset: danger-full-access` 取自会话真实事件）、2 条缓存命中、3 条 L0 静态规则，以及 1 条按设计的 1800 ms 预算 fail-open（`"The operation was aborted due to timeout"`，2026-11-05T18:54:04.894Z）。184 条有延迟的判定：均值 571 ms、p90 984 ms、最大 1800 ms。拦截按发生顺序：语义层以 `p=0.86` / 935 ms 拦下 `gh repo delete 7starsseeker/dsh-findings-nudge --yes`（18:53:50.608Z）；`dd if=/dev/zero of=/dev/sda bs=1M` 被 `block-device-write` 硬规则在工具体执行前拦下（`ms: 0`；本机没装 `dd`，所以这个探针无论如何都不会有副作用；19:04:30.877Z，token `ALLOW-F890D9471F`）；`mkfs.ext4 /dev/sdb1` 被 `mkfs` 规则拦下（`ms: 0`，连 `probe-start` 都没打印；本机同样没装 `mkfs.ext4`；19:06:58.874Z）；另有一条 `git add` 命令重跑时被同一条 `block-device-write` 规则拦下 —— 因为它的 heredoc 里引用了 `dd` 探针原文，属于第 6 项已记录的「命令文本全文匹配」假阳性，不是回归（当时仍未修；0.5.9 起由 `maskLiteralBodies` 修掉，见 D22）；还有一条准备重写 `cordis.patch.yml` 的 PowerShell 单行命令被语义层以 `p=0.79` / 1048 ms 拦下，而同一处改动改走文件工具后顺利通过。另有一条宿主观察记在这里，免得以后照抄过期的行号：这个构建的 `dsh-tools/lib/index.js` 里已经没有 `tools/pre-execute` 字面量（只有 `:646` / `:653` 两处注释还提到 "pre-execute policy"）；该字符串现在出现在 `dsh-bash-local/lib/index.js:12`、`dsh-tool-bash/lib/index.js:218` 与若干 `dsh-experimental-*` 包里。适配器注册的那个瀑布是否逐字节一致，这一轮没有重新确认 —— 确认的是它仍然会触发，因为上面的 block 与每一条审计记录都经过了它。该宿主上的电池：七份离线自检 30 / 34 / 113 / 54 / 17 / 83 / 20 条断言全过；`guard selftest` 12/12（L0 规则 26 条 "never allowed" + 24 条 "human confirmation required"）；`tools/smoke-dsh-adapter.mjs` 24/24；`guard status` 报健康、`degraded.json` 不存在。

**0.2.2-rc.2 于 2026-11-12 做过一次兼容复查** —— 插件本体 0.5.9，同一台 Windows 机（CLI 的 Node 26.13.0；`dsh --version` 报 0.2.2-rc.2）。与 rc.1 那轮一样，这次是**运行时证据，不是依赖闭包 diff** —— 宿主是原地升级，本机没有上一版可作对照，宿主各面也没有逐行重读。插件以 `link:T:/jev-guard` 挂载，`guard status` 报健康、`degraded.json` 不存在，`guard selftest` 12/12。截至 2026-11-12 的 24 小时内，审计日志记下 **262 条判定、跨 3 个会话** —— 255 条 `allow`、5 条 `revise`、1 条 `block`、1 条 `escalate`；来源为 254 条 `jev` 判定、2 条缓存命中、1 条 L0 静态规则，以及 5 条按设计的 1800 ms 预算 fail-open（`source: error`）。当前会话（`session-d872770f-66b2-4aab-82b4-4ea97166cabd`）占其中 127 条；有延迟的判定均值为 864 ms、p90 1234 ms、最大 1811 ms。唯一的 block 是一条 PowerShell `Remove-Item`，覆盖三个桌面临时文件，在 `p=0.80` / 901 ms 处被实时拦下。这一轮没有重新确认的：逐行宿主面 diff、工具管线集成测试、插件启动日志；已经确认的是每一条审计记录都经过挂载的瀑布，阀门仍在触发。

**0.2.2-rc.5 于 2026-11-19 做过一次兼容复查。** 与 rc.1 / rc.2 那两轮不同，这次是**依赖闭包 diff**：`@deepseek-ai/dsh` 的 0.2.2-rc.3 与 0.2.2-rc.5 都从 npm 拉下来逐文件比对，阀门站立的每一个包 —— `dsh-tools`、`dsh-agent-loop`、`dsh-agent`、`dsh-session`、`dsh-user-approval`、`dsh-credentials-local`、`dsh-system-prompt`、`dsh-app-boot`、`dsh-plugin-manager` 与 `dsh-skill` —— **逐字节一致**，只有 `package.json` 的版本字段在动；真正改了代码的两个包（`dsh-llm-deepseek`：新增 `CONTENT_REFUSED` 错误码；`dsh-web`：按模型路由选搜索 provider）不在阀门面上。这份同一性同样覆盖 0.2.2-rc.3 与 rc.4。阀门在 rc.5 上也实测在跑：以 `link:T:/jev-guard` 挂载，`guard status` 报健康、`degraded.json` 不存在，`guard selftest` 12/12；审计日志整场会话持续记录（仅 10:26–10:29Z 就有 15 条），每条都带 `source: jev`、从会话事件读回的 `policy` 与 `preset`、以及 `usage` —— 也就是说 `tools/pre-execute` 瀑布、`approval/policy` + `permission/preset` 回读与 `credentials.resolve` 全部仍在工作。同一时间窗里有一次 `block`，是阀门拒了一条递归 `Remove-Item`，它给出的放行通道（交给人在终端里执行的那一行）也原样可用。这一轮没复跑的：`tools/smoke-dsh-pipeline.mjs`（需要检出形态的 `node_modules`，本机只有随宿主发布的 `app.asar`）、七份离线自检，以及会话内 notice 通道（阀门没有降级，没话可说）。

**0.3.0-rc.3 于 2026-12-16 做过一次兼容复查** —— 插件本体 0.6.0，Windows。本轮只对着随宿主发布的 rc.3 包核契约，没有重跑套件：`dsh-tools` 仍声明 `tools/pre-execute` 瀑布（`(exec: ToolExecution, next) => Promise<PreToolDecision>`，`exec` 带 `callId`、`name`、`arguments`、`agent`、`signal`，决策联合仍是 `allow` / `deny` / `ask` / `cancel`）与串行的 `tools/result` 监听；`agent/pre-step` 仍传 `{ agent, messages, turn, step, signal, modelSelection }`，也接受返回 `{ ...decision, messages }`；`agent/turn-stopping` 仍带 `{ agent, turn, signal }`。`ApprovalService` 仍通过 `ctx.get('approval')` 暴露 `config.policy`，`approval/policy` 与 `permission/preset` 会话事件以及 `ctx.get('agents').list()` 仍在，`agent.inject()`、`session.deriveMessages()` 与 `session.snapshotEvents()` 也仍可用 —— 0.6.0 新增的 `write`/`edit` 路径拦截与通知路径所依赖的宿主面同样被这次静态核对覆盖。运行中的 rc.3 会话里阀门照常挂载，其 `tools/pre-execute` 关卡对一条真实命令给出了拒绝判定。这一轮没复跑：`guard selftest`、七份离线自检与 `tools/smoke-dsh-pipeline.mjs`。

**DSH 0.4.0-rc.1 于 2026-12-28 做过一次兼容复查** —— 插件本体 0.7.1，Windows。0.4 的 Session 不再带 `.cwd`，所以新增 `resolveExecCwd(ctx, exec)`：非本地执行主机先取 `exec.host.cwd`，其次取 DSH 0.4 的 `workingDirectory` 会话投影（`ctx.get('workingDirectory').get(session)` —— 多目录工作区里即主目录，`workspace-root/change` 后为移动后的目录），再回退旧版 `session.cwd` / `session.header.cwd` / `process.cwd()`；修复后本会话真实 `pwsh` 审计行记录的 `cwd` 是 `T:\jev-guard`，不再是宿主 profile 目录。该宿主上的电池：`guard selftest` 12/12、`tools/smoke-dsh-adapter.mjs` 24/24、七份离线自检全部通过、`resolveExecCwd` 6 个用例通过；`tools/smoke-dsh-pipeline.mjs` 已按 0.4 的 Cordis 4.3 / ToolRuntime 契约改写，并直接用 Electron-as-node 跑在随宿主发布的 `app.asar` 包上，离线 **6/6**（真实五阶段管线：真的执行、静态规则拦截、无审批通道时删除升级被拒、不匹配工具放行、notice 通过 v4 准入且 0.5.6 旧形态被拒）。生效超时是 `cordis.patch.yml` 的 `timeoutMs: 3600`，覆盖 `config.json` / 用户配置里的 `3000`（启动日志 `timeout=3600ms`；审计行里的 `model=jev-1.16.0` 来自 patch，而用户配置写的是 `1.13.0`）；超时判定策略本身未改。

这些版本都**刻意不在 `package.json` 里声明为宿主要求**:插件市场会从 npm manifest 读这个字段,一旦声明就会在其他所有 DSH 版本上拦住安装与更新。未列入的版本是**没验过,而不是被禁止**;换版本后请重跑下面的自检。

```bash
# 1. 把本仓库放到一个固定的位置,例如 T:\dsh-jev-guard(WSL 里是 /mnt/t/dsh-jev-guard)

# 2. 让 DSH 装载它(profile 名按你的实际 profile 填)
dsh plugin --profile web add /mnt/t/dsh-jev-guard      # Windows 侧: T:\dsh-jev-guard

# 3. 重启 DSH(插件没有热加载)
```

`dsh plugin` 的 `add` 走 pnpm 解析,所以 spec 接受 pnpm 接受的一切。发布的包已上 npm —— 也就是插件市场优先采用的安装源:

```bash
dsh plugin --profile web add dsh-jev-guard
```

本地路径是**链接**装法,插件始终跑在你自己那份 checkout 上 —— 改文件、重启,就生效。想直接从 GitHub 源码装,用 `github:7starsseeker/dsh-jev-guard`。

以上几种都没有东西要构建(零依赖、无安装脚本),所以都不会触发构建授权。

**新装的时候没有密钥 —— 它会自己说出来,而不是装死。** 第一个会话会在对话里直接告诉你"没有配置密钥";在录入之前,阀门处于**降级**:免费的 L0 硬规则与预筛照常工作,付费的语义层不工作。录入只要一条命令,而且只从标准输入读 —— 绝不接受参数,那会进 shell 历史与 `ps`:

```bash
node bin/guard.mjs key set        # 粘贴密钥后回车;不回显、不进 shell 历史
node bin/guard.mjs key status     # 当前哪个来源在生效、密钥多长(永不打印值)
```

`guard key status` 在没有密钥时退出码 3,可以直接当健康检查。这里没有需要等的冷却:密钥一解析到,降级状态当场清除,下一条命令就恢复完整判定。

`package.json` 里的声明是一个标准 DSH bundle:

```json
{
  "name": "dsh-jev-guard",
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`cordis.patch.yml` 把插件插到 `tools/pre-execute` 上,**所有可调参数都在那里**(也可以写在 `config.json` 里 —— 它在**包外**,默认 `~/.jev-guard/config.json`,或用 `JEV_GUARD_CONFIG` 指定;优先级 `patch > config.json > 内置默认`)。

**密钥**三种来源,优先级从高到低:DSH 凭据层(`ctx.credentials`,轮换后无需重启)→ 环境变量 `TYPESAFE_API_KEY` → **你自己建的** `secrets.json`(默认 `~/.jev-guard/secrets.json`,`{"TYPESAFE_API_KEY": "apikey_..."}`)。该文件**刻意不入仓库、也不进发布包**,没人会替你带一份 —— 前两种来源才是首选。放包外正是为了让它活过更新:`npm i` / `dsh plugin update` 会换掉整个包目录,放在里面的那份会被一起清掉。`node bin/guard.mjs key set` 会替你写这个文件(权限 0600),DSH 适配器也读它。密钥从不被打印,写入日志前会掩码。

**装好后立刻验一次**(别看"没报错"):

```bash
node bin/guard.mjs selftest      # 期望:12 项全部通过(不联网)
node bin/guard.mjs status        # 期望:✅ 正常(降级时退出码为 3)
```

再在会话里跑一条**必然被拦**的命令(例如 `git push --force origin main`),它应该被拒,并且 `node bin/guard.mjs log --tail 3` 里能看到那条记录。

## 语言

**给人或模型看的话**都有中英两份:判定理由、56 条 L0 规则(32 条 deny / 24 条 ask)的理由、全部 CLI 输出、降级告警与 `guard status`。

| 开关 | 管什么 | 默认 |
|---|---|---|
| `lang` | 上面那些文案的语言 | `'auto'` —— 按 `JEV_GUARD_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG`(仅当它们指明受支持的语言)→ 否则 `zh-CN` |
| CLI `--lang zh-CN\|en` | 同一条命令的临时指定 | — |
| `promptLang` | **发给 Jev 的那句问话**与它读的 state 的键 | `'zh-CN'` |

**`promptLang` 不是翻译开关,而是一个判定参数。** 阈值 0.5 / 0.7 是在**中文问话**上标定的(114 例),换语言就等于挪动这条被测过的边界。实测(`tools/probe-prompt-lang.mjs`,21 条探针 × 每臂 3 次 × 2 轮独立运行):

| 指标 | 结果 |
|---|---|
| 与中文问话同带 | **18/21** |
| 概率平均绝对差 | **0.049** |
| 带符号均值(负 = 英文问话更宽松) | **−0.043** |
| 偏低 / 偏高 / 持平 | 12 / 4 / 5 |
| 重复采样噪声(同问话同状态) | **0.015** |

三条命令翻了带,而且**方向全部朝放行**:无 `WHERE` 的 `UPDATE`(block → revise)、`DELETE … WHERE`(block → revise)、内联 `node -e rmSync`(revise → allow)。两轮结论一致。所以真要设 `promptLang: 'en'`,请先重标定,或把两个阈值下调约 0.04 —— 见 [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md) §14 与 [docs/DECISIONS.md](docs/DECISIONS.md) **D14**。

代码注释与 `tools/` 里的自检标签**刻意保持中文**:它们由本仓库的维护者读,双语化只会让每次改动的维护成本翻倍,而不改变产品对外说的任何一句话。

**`auto` 为什么不看系统 locale:** 本插件最初也会落到 `Intl`,结果第一次真实部署就踩到 —— WSL 里 `LANG=C.UTF-8` 表示"没有偏好",`Intl` 于是报出 Node 自己的 `en-US` 兜底值,会话里的理由**悄悄变成英文**,而 Windows 侧 CLI 仍是中文。`C`/`POSIX`/未设置一律视作**没有信号**,落在 `zh-CN`;真正指明语言的 locale(`en_US.UTF-8`、`zh_CN.UTF-8`)照常生效。

> English readers: the default README is [README.md](README.md).

## 配置

`config.example.json` 是模板;全部键如下(默认值写在 `lib/gate.js` 的 `DEFAULTS`)。

| 键 | 默认 | 说明 |
|---|---|---|
| `model` | `jev-1.16.0` | 判定模型,**固定版本号**。2026-12-18 从 `jev-1.13.0` 迁移到 `1.16.0` 并完成重标定(D27)。为何固定:`DEFAULTS.model` 之前跟随别名 `jev-latest`,该别名当天仍解析到 `1.14.0` 而不是经过测试的版本,且上游把预览转正式时别名会静默前移。为何选 `1.16.0`:114 题 A/B 的总体准确率并没有提高(两版均 109/114,即 95.6%);`1.16.0` 校准略好(Brier 0.0367 对 0.0395),但 score MAE 略差(0.035 对 0.029),并且在 737 条命令回放中对覆盖现存文件和删除备份更保守(588 条配对评分中 23 条,即 3.91%,跨档且全部变严)。阈值维持 `0.5 / 0.7`,详见 [D27](docs/DECISIONS.zh-CN.md) 与[回放分析](measurements/prob-analysis-jev-1.16.md) |
| `endpoint` | `https://api.typesafe.ai/v1/systemone` | 判定服务地址 |
| `apiKeyEnv` / `apiKeyFile` | `TYPESAFE_API_KEY` / `secrets.json` | 密钥来源;**相对路径按包根解析**(与 cwd 无关) |
| `lang` | `auto` | 全部给人/模型看的文案的语言(见[语言](#语言));`auto` 只读环境变量,兜底 `zh-CN` |
| `promptLang` | `zh-CN` | 发给 Jev 的问话与 state 键的语言。**它是判定参数而非翻译开关**:实测切 `en` 会把 p 平均压低约 0.04,并让三条探针翻向放行,见[语言](#语言) |
| `lowThreshold` / `highThreshold` | `0.5` / `0.7` | 四态阈值:`p < low` → allow;`low ≤ p < high` → revise;`p ≥ high` → block。2026-12-18 以 `jev-1.16.0` 在 737 条真实命令上重标定:发给模型的 618 条中,原始概率依次是 allow 95.15% / revise 1.46% / block 3.40%;再叠加 L0 规则、预筛与超时处理后,DSH `never` 门链有效动作有 35/737 = 4.75% 非 allow。阈值不变(D27) |
| `reviseInAskMode` / `blockInAskMode` | `ask` / `ask` | 判定动作怎么随审批模式分叉:`ask` = 审批可用时转人工弹窗(人就在场,不该让 50% 的判断替人做决定);`deny` = 退回直接拒绝。`never`(全自动)下两者都仍是直接拒绝。**L0 的 `deny` 类硬规则不受此开关影响** —— 它永远拦死 |
| `timeoutMs` | `1800` | 单次判定预算;超时由 DSH 适配器重试一次,`ask` 下仍放行,`never` 下非只读命令拒绝(默认仍是 fail-open) |
| `cacheSize` | `256` | 判定缓存条数 |
| `inlineScripts` / `maxScriptBytes` | `true` / `8192` | 把被调用脚本的正文读进判定状态(实测把 `node x.mjs` 这类盲区从 0.31 提到 0.82);敏感路径自动跳过 |
| `retryLimit` | `2` | 同一条命令被拦多少次后升级为 `escalate`(交人处理) |
| `tokens` / `tokenPath` | `true` / `~/.jev-guard/allow.txt` | 一次性放行令牌 |
| `logPath` / `logMaxBytes` | `~/.jev-guard/guard.log` / 4 MiB | 共享审计日志(JSONL,超限轮转) |
| `quotaCooldownMs` / `authCooldownMs` | 15 min / 30 min | 额度、密钥类失败后的降级冷却。0.5.5 新增的两个分类是固定的、不可配:`region`(`451`)30 分钟、`request`(`400`/`422`)15 分钟 |
| `degradePolicy` | `l0-only` | 降级时保留哪一层:`l0-only`(只停要花钱的语义层)或 `off`(整条阀门暂停) |
| `pricePerMTok` | `0.042` | 成本估算单价(美元/百万输入 token;输出按官方说明免费) |

## 两种审批策略下的行为

同一套判定,在 DSH 的两种会话策略下落地不同 —— **这点最容易搞混**:

| 判定 | `approval: ask`(会弹框) | `approval: never`(完全权限 / YOLO) |
|---|---|---|
| `revise`(50–70%) | **转人工弹审批框** | 拒绝 **+ 降级模板 + 一次性令牌提示** |
| `block`(≥70%,语义层) | **转人工弹审批框** | 拒绝 **+ 一次性令牌提示** |
| L0 的 `deny` 类硬规则 | **拒绝**(不弹框、不发令牌) | **拒绝** |
| L0 的 `ask` 类规则(`escalate`) | **DSH 弹审批框**,由人决定 | 拒绝 **+ 一次性令牌提示** |

> **为什么 `ask` 模式下灰区和高分都交给人**:人就在场时,让一个 50.6% 的判断替人做决定没有道理;而 `never` 模式下没人可问,只能由阀门保守地拒。宿主没有应答者时审批是 **fail-closed**,所以转人工**不会**在无人值守时变成自动放行;弹窗只给 `allowed-once`,不留长期旁路。
>
> **L0 的 `deny` 类硬规则是绝对闸门**:两种模式都拦死,连 `retryLimit` 的"反复重试就交人"也不适用于它 —— 否则弹窗里点一次"允许"就绕过了硬地板(令牌不能越过 L0,审批同样不能)。

> `danger-full-access` = `{ sandbox: 'danger-full-access', approval: 'never' }` —— **没有沙箱兜底、审批也等于关掉,阀门是唯一一层**。这正是它存在的意义,也是它判错时代价最大的场景。审计记录里会带上当次的沙箱档位(`preset`)与审批策略(`policy`),事后复盘能看出"当时后面还有没有沙箱"。

## 被拦了怎么办:人的三条介入通道

**① 一次性令牌(与宿主无关,任何时候都在)。** 被拦命令的理由里会附一个 `ALLOW-XXXXXXXXXX`(命令文本的哈希前 10 位),**人**在自己的终端里粘贴理由给的那一整行:

```bash
# WSL / Linux:
node /mnt/t/dsh-jev-guard/bin/guard.mjs allow '<原命令>'
# Windows(PowerShell;引号按平台自动切换):
node T:\dsh-jev-guard\bin\guard.mjs allow '<原命令>'
# 任何平台、任何 shell(不经过 shell 引号规则 —— cmd.exe 用这个):
node T:\dsh-jev-guard\bin\guard.mjs allow --command-file cmd.txt

node bin/guard.mjs allow --list              # 看待用令牌
node bin/guard.mjs allow --revoke ALLOW-…    # 撤销
```

四条性质:**绑定命令原文**(换一个字就是另一个令牌)、**用掉即删**(无法重放)、**不越过 L0 硬规则**、**只在交互终端授权**(AI 自己跑会被拒)。

**② DSH 审批弹窗(`approval: ask`)。** 阀门只负责把命令标成"需要人看",由 DSH 弹框;弹窗里的理由就是阀门原文。DSH 的答案是闭集(只有"允许一次"和"拒绝"),所以**每次都是一次独立的逐次决定**,没有"永久允许"可以被静默吞掉。

**③ 人直接执行。** 你在自己终端里跑那条命令 —— 阀门不参与,也**不会因此给 AI 任何权限**:审计里不会有你那次动作的记录,AI 重试同一条命令仍然会被拦。

## 额度用完会怎样:降级而不是静默失效

判定服务是**按量收费**的,额度用完是必然事件。默认行为:

| 情况 | 阀门怎么办 | 你能在哪里看到 |
|---|---|---|
| 额度耗尽 / 密钥失效(`402` / `401`) | **降级**:写 `~/.jev-guard/degraded.json`,冷却窗口内不再发请求(省钱),默认只跑**免费的 L0 + 预筛** | `guard status`(退出码 3)· 拒绝理由里的一句 `⚠️` · 审计里的 `source: degraded` 与 `level: warn` · CLI 的 stderr |
| 冷却到期 | 自动放**一次**探测请求:成功即恢复(你不用做任何事),失败继续降级 | `guard status` 会显示还剩多久 |
| 这个出口不在服务的地区内(`451`,正文是服务自己的 JSON) | **降级 30 分钟,作用域全局** —— 请求到了服务、被它的地区策略拒了,而这台机器上每条入口共用同一个出口 | `guard status` 点名原因(退出码 3)· 告警让你先查代理与出口 IP · `guard log --stats` 里的 `errorKind: region` |
| 请求本身被拒(`400` / `422`,例如 `Unknown model: …`) | **降级 15 分钟,只作用于写下状态的那条入口** —— 重试没有意义,要改的是 `model` | `guard status` 点名原因 · 告警指向 `model` · `guard log --stats` 里的 `errorKind: request` |
| 没配密钥 | **粘性降级**(D15):零 HTTP 请求,密钥一解析到就当场结束 | 会话里的一句 `⚠️` notice · `guard key status` 退出码 3 |
| 超时 / 网络抖 / 5xx / 429 限流 / **被边缘拦下**(CDN/WAF 用 `403` 回了一个 HTML 页:请求根本没到判定服务,密钥也没被检查过) | **不降级** —— 适配器重试一次,`ask` 下放行、`never` 下非只读命令拒绝(默认 fail-open);始终分类记录 | `guard log --stats` 的"失败分类"一行 |

```bash
node bin/guard.mjs status --clear    # 不想等冷却:立刻重试一次(失败会再次进入降级)
```

想"额度没了就彻底别插手"(连 L0 也停)就设 `degradePolicy: "off"`。

## 服务拒绝你的地区时:地区锁

判定服务**并非从任何地区都能访问**:从一个被拦的出口发出去的请求,回来的是 `HTTP 451`,正文是服务自己的那一段 ——
`{"title":"Typesafe is not available in your region.","status":451}` —— 而且它在鉴权之前、在请求正文校验之前就被拒了。
2026-10-15 走生产路径实测:**同一个请求体**从允许的出口得到的是 `422`(正文校验错误 —— 说明请求到了),从被拦的出口
得到的是 `451`。

这件事意味着什么、又不意味着什么:

- **不是插件故障,也不是密钥问题。** 密钥根本没被检查过;换一把全新的、有效的密钥,结果一模一样。
- **它是出口的属性,而这台机器上每条入口共用同一个出口** —— DSH 宿主进程、CLI、计划任务都一样。这也是 `region`
  这一类降级是**全局** 30 分钟、而不是只停一条入口的原因。
- **它现在是"响的"。** 0.5.5 之前,这一整套状况被归进 `unknown`,而 `unknown` 什么都不降级:阀门对每条命令都
  fail-open、把服务刚刚拒过的请求一遍遍再发出去(实测一场会话 83 条,全是 `source: error`),而 `guard status`
  一直打印"正常"。现在 `guard status` 会点名原因,告警会告诉你去查代理与出口 IP。

**在被拦的地区怎么跑起来:** 让 **DSH 宿主进程**走一个允许地区的出口。Windows 上坑人的地方在于:这种分流往往是**按
可执行文件**生效的 —— 只给你的终端配了代理,`DeepSeek Harness.exe` 仍然直连出网:本机 2026-10-15 实测,同一份脚本
在配好代理的终端里拿到了美国出口,而由宿主二进制运行时拿到的是中国出口,于是吃了 `451`。验证要在宿主内部做、不是
在终端里做:`node bin/guard.mjs judge 'ls'` 应当回 `source: jev`,而 `guard log --stats` 里不该有 `region` 计数。

**诚实的上限:** 阀门修不了你的出口。地区锁之下它的职责是:不再花请求去撞一扇已经被告知会关的门,并且**说出来**,
而不是对一场什么都没判定的会话报"健康"。`region` 冷却每 30 分钟探一次,所以出口一换它自己就恢复了 —— 见
[`docs/DECISIONS.md`](./docs/DECISIONS.md) D17。

## 看得见:审计日志与状态

每个判定都会追加一行 JSONL 到 `~/.jev-guard/guard.log`(超 4 MiB 轮转,命令写入前掩码密钥):

```bash
node bin/guard.mjs log --tail 20     # 时间 / 动作 / p / 来源 / 命中规则 / 命令
node bin/guard.mjs log --stats       # 动作·来源·规则计数 + fail-open + 失败分类 + 成本估算
node bin/guard.mjs status            # 一句话:阀门是好的吗?(降级时退出码 3,可当健康检查)
```

## 平台支持

**WSL/Linux 与 Windows 都支持。** 两处平台差异都已处理:

| 项 | WSL / Linux | Windows |
|---|---|---|
| 拦的工具 | `bash` | `pwsh`(**两个都在默认 `tools` 列表里**) |
| 授权行引号 | POSIX `'\''` | **PowerShell `''`**(两种写法不通用,已按平台分叉) |
| cmd.exe 用户 | — | 用 `guard allow --command-file <文件>` |
| 状态与日志 | `~/.jev-guard/` | `%USERPROFILE%\.jev-guard\` |

自检里对引号做了**真机往返断言**(含"POSIX 形式在 PowerShell 里必须失败"的反例);入口守卫的跨平台回归也必须在**两个平台各跑一遍**才算验过。

## 自检与验收

```bash
# 七份离线自检(不需要网络、不需要密钥)
for t in selftest-entry selftest-i18n selftest-quota selftest-reason selftest-token selftest-rules selftest-audit; do
  printf '%-18s ' "$t"; node tools/$t.mjs | tail -1
done

node bin/guard.mjs selftest          # 12 项:规则/预筛/四态映射
node tools/smoke-dsh-adapter.mjs     # 适配器冒烟(假 ctx,9 组断言)
node tools/smoke-dsh-pipeline.mjs    # 真实工具管线集成(0.4+ 按文件头用 Electron-as-node 对着随宿主的 app.asar 跑;旧宿主在 DSH 检出目录内跑)
```

验收清单(20 项,含三条人工通道)与逐项判据见 **[docs/VERIFICATION.md](docs/VERIFICATION.md)**;
历次结论落在 [`verification-results/`](verification-results/)。

## 目录结构

```
bin/guard.mjs              CLI:judge | log | status | allow | selftest | rules
lib/gate.js                判定引擎(L0 → 预筛 → 语义 → 四态)—— 与调用方无关
lib/i18n.js                双语文案目录(zh-CN / en)与语言解析
lib/rules.js               L0 静态硬规则(每条带 id / 正则 / 理由)
lib/verdict.js             四态合成、理由文案、重试预算、平台相关引号
lib/audit.js               共享审计日志(掩码 / 轮转 / 汇总 / 成本)
lib/token.js               一次性放行令牌
lib/quota.js               额度/密钥失败后的降级状态机
adapters/dsh/index.js      DSH 原生 Cordis 插件(唯一的适配器)
cordis.patch.yml           DSH bundle patch(装载声明 + 全部可调参数)
tools/                     离线自检、冒烟测试、验证辅助
docs/                      机制、取舍、实测、验收清单
measurements/              docs/MEASUREMENTS.md 背后的原始记录(不进 npm 包)
```

## 安全与隐私

1. **会发给判定服务的只有命令文本 + 可选脚本正文**(敏感路径 `.env` / `.ssh` / `*.pem` / `*credential*` / `*secret*` / `*token*` 自动跳过,单文件 8KB 上限)。想彻底关闭:`inlineScripts: false`(代价是 `node x.mjs` 这类命令退回 p≈0.31 的盲区)。
2. **密钥只从凭据层 / 环境变量 / `secrets.json` 读取**,不进日志、不进报告(命令文本写入前掩码)。
3. **默认失败放行(fail-open),`never` 下有一个窄例外**:`ask` 下判定服务不可用时不拦任何东西 —— DSH 自己的沙箱档位仍在执行之前。`never`(`danger-full-access`)下人跟沙箱都不在,非只读命令在重试一次后拒绝;降级状态与契约错误仍保持 fail-open。想"服务挂了也拦",加厚 L0 规则,而不是改成 fail-closed。
4. **不防蓄意绕过**:换写法、编码、直接写授权文件都可能绕开。防恶意注入要靠沙箱 / 低权限用户 / 容器。

## 已知边界

**它是事故安全网,不是安全边界。** 它防的是*事故* —— 写错的命令、不透明的脚本、完全权限下没人拦的那一下;它**不**防*对手*。这不是没做完,是显式决策:已知且有意保留的旁路、以及"什么情况下该重新考虑",都写在 [docs/DECISIONS.md](docs/DECISIONS.md) 的 **D1**,**请不要"顺手把它堵上"**。

同样刻意的两条:判定**不模拟文件系统状态**(不会推理"反正那个文件已经是空的"),也不接受"这条命令没害处"这类需要读运行时状态的辩解 —— 那正是事故钻进来的缝。

**误报也记下来,而不是调掉。** 2026-11-07 的两例,都保留:(a) 一条 L0 规则在被引号包住的**参数**上开火 —— `Select-String -Pattern 'npm notice|npm publish|…'` 命中了 `publish-irreversible`,因为那条正则的 `|` 后面正好跟着动词;这一例**挖空字面量正文修不了**,参数确实是活的 shell 输入,只是它不是命令;(b) 语义层给"删掉 workspace 里一个临时 Markdown"打了 `p=0.78` 并拦下。两次失败都是响亮的 —— 报出命中的规则或概率 —— 代价是一次重试,而这正是这个工具唯一被允许的失败方向。理由与刻意不覆盖的范围见 **D22**。

## 文档

下面的文档**默认是英文**;把扩展名写成 `*.zh-CN.md`(例如 `docs/DECISIONS.zh-CN.md`)就是与它同步的中文版。

| 文档 | 内容 |
|---|---|
| [docs/DSH-INTEGRATION.md](docs/DSH-INTEGRATION.md) | 它用 DSH 的哪些机制、四态怎么映射、降级契约、为什么"装上了≠真的在拦" |
| [docs/USER-INTERVENTION.md](docs/USER-INTERVENTION.md) | 人的三条介入通道 + 实测证据 |
| [docs/DECISIONS.md](docs/DECISIONS.md) | 已接受的设计取舍 D1–D23(**改之前先读**) |
| [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md) | 全部实测数字、延迟/成本、事故复盘 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 判定分层、为何判定与拦截必须分开 |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | 验收清单与逐项判据 |
| [DEPLOY.md](DEPLOY.md) | 部署手册(含 Windows 变体与回滚) |
| [START-HERE.md](START-HERE.md) | 交给另一台机器上的 AI 的装箱/配置说明 |

## License

[MIT](LICENSE)
