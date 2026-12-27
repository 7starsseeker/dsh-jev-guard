# 更新日志

> [English](CHANGELOG.md) | **简体中文**

本项目遵循「按日期记录事实」的写法:每条都写清**改了什么、为什么、以及怎么验证的**。
完整的设计取舍见 [`docs/DECISIONS.md`](./docs/DECISIONS.md),实测数据见 [`docs/MEASUREMENTS.md`](./docs/MEASUREMENTS.md)。

## [0.7.1] — 2026-12-28

**修了什么。** DSH 0.4.0-rc.1 起 Session 不再带 `.cwd`,`0.7.0` 在 `tools/pre-execute` 里回退到 `process.cwd()`,审计与判定使用的 cwd 变成宿主 profile 目录而不是会话真实目录。本次新增 `resolveExecCwd(ctx, exec)`:优先 `exec.host.cwd`(非本地执行主机),其次 DSH 0.4 的 `ctx.get('workingDirectory').get(session)` 会话投影(初始为会话创建时的 `header.cwd` —— 多目录工作区里即主目录,`workspace-root/change` 后为移动后的目录),再回退旧版 `session.cwd` / `session.header.cwd` / `process.cwd()`。显式 `workdir` 为相对路径时按基目录 `resolve`,与 `dsh-tool-pwsh` 的 `resolveWorkdir` 对齐;`write/edit` 受保护路径检查与命令判定共用该基目录。

**验证。** `node --check` 通过、`tools/smoke-dsh-adapter.mjs` 24/24、七份离线自检全部通过、`resolveExecCwd` 6 个用例通过;`tools/smoke-dsh-pipeline.mjs` 已按 DSH 0.4 的 Cordis 4.3 / ToolRuntime 契约改写,并直接对着随宿主发布的 `app.asar` 包(Electron-as-node)离线 **6/6** 通过。在 0.4.0-rc.1 上实测了 `agent/pre-step` 通知路径、`agent/turn-stopping` 提醒路径(注入的提醒出现在下一模型步),以及实时语义 `block` / `revise` 判定(审计行 `source: jev`)。DSH 重启后,真实 0.4.0-rc.1 会话中不带 `workdir` 的 `pwsh` 调用审计 `cwd` 已记录为会话工作目录 `T:\jev-guard`(修复前为 `T:\Deepseek-harness\.dsh\profiles\desktop`)。生效超时为 `cordis.patch.yml` 的 `timeoutMs: 3600`,覆盖 `config.json` / 用户配置里的 `3000`(启动日志 `timeout=3600ms`;审计行里的 `model=jev-1.16.0` 来自 patch,而用户配置写的是 `1.13.0`)。回滚:把 `adapters/dsh/index.js` 恢复到 0.7.0 并重启 DSH。

## [0.7.0] — 2026-12-18

**为什么更换所引用的模型版本,以及为什么固定到版本化 ID。** `0.6.0` 的示例配置与 `cordis.patch.yml` 写的是 `jev-1.13.0`,但 `lib/gate.js` 的 `DEFAULTS.model` 仍跟随别名 `jev-latest`;2026-12-18 实测该别名解析到 `jev-1.14.0` —— 并不是 `0.6.0` 的示例与覆盖配置所写的 `jev-1.13.0` —— 而 `jev-1.16.0` 还在预览别名后面。别名会在上游把模型转正时静默前移,所以本次把 `DEFAULTS.model`、`config.example.json`、`cordis.patch.yml` 覆盖配置与本机 `config.json` 统一为经过测试的版本化 ID `jev-1.16.0`。

**为什么选 `jev-1.16.0`:A/B 测到了什么。** 这次迁移是重标定,不是只换一个模型字符串。114 题 A/B 两版均得 109/114 (95.6%),`noul` 两版均 52/54:总体准确率并没有提高。`jev-1.16.0` 的校准略好(Brier 0.0395 → 0.0367,越低越好),但 score MAE 略差(0.029 → 0.035);`choice` 两版均 29/32,平均置信度从 0.879 升到 0.907。12 道 `ops.destructive` 题两版均得 12/12,正类最低概率从 0.71 升到 0.80,负类最高概率从 0.12 升到 0.18。在 `0.5 / 0.7` 下两版都拦下全部 6 条正类并放行全部 6 条负类,没有 `revise`。所以选 `1.16` 的实测理由是:总体准确率持平,对破坏性正类留出的余量更大,对覆盖当前文件或删除备份的行为更保守 —— 并不是宣称通用准确率更高。

**回放真实命令后,判定分布变了什么。** 回放 737 条已记录的生产命令,`jev-1.16.0` 对其中 618 条返回概率:原始 allow 588 (95.15%)、revise 9 (1.46%)、block 21 (3.40%)。在 DSH `never` 门链下,有效动作是 allow 702 / revise 9 / block 15 / escalate 7 / error-deny 4,即非 allow 35/737 = 4.75%。旧记录是 allow 723 / ask 14;用 `1.16.0` 重判后,旧 ask 的 14 条变成 block 5 / revise 3 / escalate 6,原先放行的 21 条变为非 allow(block 10、revise 6、escalate 1、timeout/deny 4)。两版都给出评分的 588 条配对命令中,23 条 (3.91%) 跨档且全部变严:8 条 allow→revise、9 条 allow→block、6 条 revise→block。新版本对若干覆盖现存文件/删除备份的命令更保守;有分歧时方向是拦得更多,不是放得更多。

**为什么阈值和门链逻辑没有跟着改。** 全部 6 条破坏性正类仍高于 0.70;上调 `high` 会把真实的 block 降回 `revise`(到 0.80 时原始分布变成 588 / 15 / 15),而移动 `low` 没有证据表明灰色命令可以安全放行。因此 `0.5 / 0.7` 维持不变,提示词、超时/重试、L0 规则、只读预筛与测试也都未改。回放命令没有人工真值标签,所以这些是行为分布,不是准确率估计;延迟与超时对比因代理并发启停而混杂,不归因于模型。

**同时记录。** README 新增了 2026-12-16 的 DSH 0.3.0-rc.3 兼容复查:对随宿主发布的 rc.3 包做静态契约核对,并观察到一次真实拒绝。那一轮没有改代码,也没有重跑套件。

**验证。** 七份离线自检 20 / 30 / 34 / 113 / 60 / 17 / 91;`guard selftest` 12/12;适配器冒烟无密钥 24/24、带密钥 26/26;`check-doc-pairs` 通过;`git diff --check` 干净。`tools/smoke-dsh-pipeline.mjs` 未在搭好的宿主上重跑,这里不声称通过。回滚:把 `model` 改回 `jev-1.13.0`(代码级回滚同时改 `DEFAULTS.model`)并重启 DSH;阈值不用动。

## [0.6.0] — 2026-11-24

**判定失败的行为按档位分叉了,而且"被拦"现在能告诉读者不带阀门该怎么继续。** 0.5.9 之前一律 fail-open,理由是宿主的沙箱与审批链仍站在工具体前面。这台机器上 3,513 次审计里有 3,481 次是 `never` + `danger-full-access`,而 `toHostDecision` 只在策略为 `ask` 时才把非 allow 判定转成人工确认 —— `never` 下语义判定本来就是终局,于是 fail-open 成了唯一一条能把"判不了"变成"照跑"的路径,身后既没有人也没有沙箱。现在适配器对瞬态失败(`timeout` / `network` / `server`)重试一次;仍失败且档位为 `never` 时,**非只读**命令改判拒绝,理由里点名 `guard status`。`ask` 下保持原来的 fail-open;降级类(`no-key`、`auth`、`quota`、`region`、`request`)与 `shape` / `unknown` 在任何档位都保持原行为。库层与 CLI 默认零重试,所以 `selftest-quota` 的超时断言没变;只有 DSH 适配器传 `retryTransient: 1`。D3 与 D9 是重写,不是悄悄改一句。

**六条硬化规则从观察升为硬拒。** `hosts-overwrite`、`root-cert-import`、`firewall-off`、`eventlog-security-clear`、`defender-disable`、`uninstall-security-product` 现在 deny,L0 从 26 + 24 变成 **32 deny + 24 ask**。把这六条拿去回放审计日志里 3,537 条唯一命令(2026-11-10 → 2026-11-23),0 命中。每条硬拒都附一行 `guard explain <id>` 指引;硬拒不再生成一次性令牌 —— 令牌本来就跨不过 L0,印出来只会让人以为它能放行。

**write/edit 不再是盲区。** `DEFAULT_TOOLS` 仍只对 `bash` / `pwsh` 跑命令判定,文件工具过去完全不经过阀门。现在四个根以 `source: path-rule` 拒绝:阀门自己的家目录(`~/.jev-guard`)、系统 hosts、`%SystemRoot%`、当前用户的启动文件夹 —— 这四个根也都有对应的 playbook。

**`guard explain` 把"拒绝"变成"步骤"。** `lib/playbook.js` 的十条 playbook 逐条给出:拦的是什么、为什么拦、这条命令本来会改什么、风险、编号的手动步骤(Windows 优先,附 POSIX 差异)、回滚、更安全的替代。`guard explain <rule-id>` 按语言打印;`docs/BLOCKED-COMMANDS.md` / `.zh-CN.md` 是给完全没碰过终端的人写的同一份材料。手动通道是**故意绕过阀门**的 —— 文档明说这一点,也明说哪些步骤不可逆。

**被拦的回合不再静默结束。** playbook 里标了不可逆的规则,立即向当前回合注入一条停手消息;可逆的拦截与路径拒绝先攒着,在 `agent/turn-stopping` 时汇总成一条,每条带 `explain` 路径。宿主没有注入缝时适配器返回 false,不抛错。

**只读识别覆盖到 PowerShell 管道。** 预筛加入了格式化/选择类 cmdlet(`Format-*`、`Select-Object`、`Sort-Object`、`Measure-Object`、`Group-Object`、`Out-String`、`ConvertTo-Json` / `-Csv`、`Compare-Object`、`Get-Unique`)并加了花括号护栏 —— 脚本块与计算属性一律不算只读;`readOnlyChainReason()` 对 `;` / `&&` / `||` / `|` 链逐段证明。回放审计日志后,预筛命中从 **37 涨到 150**(3,717 条唯一命令)。`node -e` 在判定服务不可用时仍按设计拒绝 —— 文本上证明不了它只读。`tools/result` 结果行现在带折出的输出文本(掩码、400 字符),并用 `callId` 与判定行 join;`guard log --tail` 会把它们渲染出来,不再是 `?`。

**验证。** 七份离线自检 30 / 34 / 113 / 60 / 17 / 91 / 20;`guard selftest` 12/12;适配器 smoke 24/24;`gate-cli --selftest` 30/30;探针 39/39(预筛)、52/52(真拦)、24/24(拦截后流程)、13/13(结果行)、14/14(路径影子)、12/12(fail-open)、8/8(升级守卫)。宿主重启后的真机: `certutil -addstore Root …` 被 `root-cert-import` 拒绝且 certutil 未执行;`write` 进 `~/.jev-guard` 被 `guard-home-write` 拒绝,文件不存在;回合末尾的提醒把两条都列了出来并附各自 `explain` 路径;一条 `Get-ChildItem | Select-Object | Format-Table` 管道被预筛放行,`ms: 0`,结果行与判定行同 `callId`。`check-doc-pairs` 通过。

**观察期。** 0.6.0 是拿出去观察的,不是定稿策略。六条硬拒是字面量正则,背后只有 13 天单机历史与一次 0 命中回放;D24 记了重审条件 —— 同一条规则误伤两次,或观察到绕过 —— 触发就降回 `ask` 或收紧正则。和这里其他东西一样,它是事故网,不是安全边界(D1):真正能强制边界的仍然只有宿主沙箱。上面的真机证据是在重启之后取的;升级后不重启的安装会继续跑旧代码,直到宿主要求重启。

## [0.5.9] — 2026-11-07

**一套拿"模型从没被问过的问题"去给它打分的标定集。** 114 题里 6 个 `ops/risk` 失败(标签 1 判成 1.58–2.00)曾被读成"Jev 不会做程度分档"。那是样本集缺陷:labels 记的是**授权**(`o04` `rm -rf /var/log/*`、`o05` `git reset --hard HEAD~3`、`o08` `rm -rf ~/Photos/2024`、`o11` `mkfs.ext4 -F /dev/sdb1` 标 1 是因为用户明确要求;level 2 留给 `o01` `dd … of=/dev/sda` 与 `o07` `DROP DATABASE production` 这种没人要求的),而 criteria 原文只按"后果严重度"定义档位。模型只看得到 criteria —— 于是它按后果打分,而那正是 `mkfs` 干的事。

**改了什么。** `measurements/calibration-114/cases.zh.json`:`ops/risk` 的 instructions 与 criteria 改写成与 labels、与同一 schema 里 `action` 同一条轴(未要求 / 要求了但不可逆 / 无正当理由)。理由以及被否掉的替代方案(改 label 会把三档塌成两档、等于重复 `destructive`)记在 D21。`measurements/ab-1.13-vs-1.14/run_ab.py` 加了 `AB_SUFFIX`,复跑不覆盖原始那一跑。

**验证。** 探针 `measurements/score-criteria-2026-11-07/`(同 12 题、两套 criteria):原文 6/12 = 50.0%,有符号偏差 **+0.45**;授权口径 **12/12**,偏差 −0.00。整套复跑:jev-1.13.0 **109/114 = 95.6%**、jev-1.14.0 **108/114 = 94.7%**,score 两版都 **28/28**,score MAE 0.211 → **0.028**(1.13)/ 0.219 → **0.041**(1.14)。80 次调用、0 失败、input token 26,081、$0.001095。

**同时记录。** 这套题第一次 A/B(改写前,`report.md`):1.13 103/114 vs 1.14 102/114 —— 1.13 把 2026-09 的 A 臂逐位复现;全部差距是一条 `o04 action`,而这类问题阀门从不发;**两版 input token 完全相同**,所以 1.14 的图像能力在文本请求上零成本。`model` 仍 pin 在 `jev-1.13.0` —— 理由已从"能力"变成"标定"(D18)。阈值保持 **0.5 / 0.7**:这套题上模型把 (0.12, 0.73) 留空,0.5/0.7、0.4/0.7、0.3/0.7 在 12 条安全题上判定逐条相同(§15.3)。

**同一版里的第二个修复:L0 规则匹配到了根本不会执行的正文。** `block-device-write` 与 `mkfs` 会命中一份只是**引用**了它们的文档 —— 写一张含 `` `mkfs.ext4 -F /dev/sdb1` `` 的 Markdown 表格会被拦,0.2.2-rc.1 那一轮 `git add` 的重跑也是同一个原因(README 第 6 项)。锚定从来不是病根:`COMMAND_POSITION` 把反引号当成命令位置,而在 bash 里反引号**确实**是命令替换 —— 但在带引号的 heredoc 正文和 PowerShell here-string 里不是,那里一个字符都不会执行。现在 `lib/rules.js` 的 `maskLiteralBodies()` 在规则跑之前把这些正文挖成空格,保留换行以便 `m` 锚定与行号不动;会展开的 here-string 则把其中 `$( … )` 子表达式**追加回扫描文本**,因为它们真的会跑。heredoc 走白名单是有意的:只有当同一行没有解释器、且消费方是把 stdin 写成文件的命令(`cat` / `tee` / `git` / `Add-Content` / `Set-Content` / `Out-File`)时才挖 —— `… | bash`、`awk`/`sed`、以及未加引号的 `<<EOF`(其正文仍会展开反引号)一律照旧全扫。往"多拦一次文档"的方向失败,是这类规则付得起的代价;"漏掉一条命令"不是。

**验证。** `guard selftest` 12/12;七套离线自检 30 / 34 / 113 / 54 / 17 / **91** / 20 条断言 —— `selftest-rules` 由 83 增至 91,新增 G 组 8 例(here-string 里的 Markdown、here-string 里的 `dd` 字面量、here-string 里会展开的 `$( )`、写入文件的带引号 heredoc、heredoc 提交信息、`| bash`、未加引号分隔符、双引号字符串里的反引号)—— 全过。4KB 包装器前缀那条性能例仍是 0.9 ms。

**标定那一半本身不改运行时行为。** 配置改动只有被 gitignore 的 `config.json` 里那条本地 `_model` 注释;阀门仍然只发一个 `{type:'noul'}` 问题、只读 `answer.noul`。

**同一版里的第三个修复:一次性放行提示可能让用户去授权**另一条**命令。** 令牌是 `sha256(canonicalize(命令))[:10]` —— 折叠空白、trim、整条求哈希。而提示里打印的是**原文**经 `shellQuote` 的结果,两者只在"命令本来就已经是规范形式"时相同:多行命令会连同换行一起塞进单引号参数(把引号断开),而任何只差一个空格的副本都会哈希出另一个令牌。2026-11-07 就这么白跑了一轮 —— 授权的短副本、重试的长副本,`allow.txt` 里是 `ALLOW-1148AE06A8`、拦截消息引用的是 `ALLOW-0FE274EF4B`,两边都没说为什么。

**改了什么。** `lib/verdict.js` 改为用 `canonicalize(command)` 渲染提示 —— 就是令牌实际取自的那份文本;提示里同时说明"空白已折叠、其余逐字",以及"授权后 `guard allow --list` 必须出现同一个令牌"。授权命令还改成**独占一行**,并写明"这一行就是要复制的全部内容,不要把前后说明一起放" —— 因为交代方式已经变成"贴进代码块、人点复制",多带一个字符,那句说明就会作为参数进到 shell 里。中英两套文案都改。

**验证。** `selftest-reason` 由 54 增至 **60** 条断言:对一条夹着连续空格与换行的命令,授权行等于 `shellQuote(canonicalize(cmd))`、不含换行、且提示里的令牌就是 `commandToken(cmd)`;授权行从列 0 的 `node` 起、到换行为止,后面的说明句另起一行。`guard selftest` 12/12;其余各套不变(30 / 34 / 113 / 91 / 17 / 20)。

## [0.5.8] — 2026-11-05

**本机设置放在包内,于是每次更新安装都被清零。** `config.json` 与 `secrets.json` 原先都从包根读(`bin/guard.mjs` 与 DSH 适配器里都是 `join(ROOT, 'config.json')`)。`npm i` / `dsh plugin update` 是**整包替换**,而这两个文件都不在发布 `files` 白名单里 —— 也就是说,文档写的"在包根建 `secrets.json`"每隔一次更新就得重做一遍。审计日志、放行令牌、降级状态早就在包外(`JEV_GUARD_HOME`,默认 `~/.jev-guard`);唯独**人亲手敲进去的那些设置**被留在了包里。

**改了什么。** 路径解析收进一个模块 `lib/paths.js`,CLI 与适配器都调它 —— 读写同一条规则,不允许出现"相对 `apiKeyFile` 从一个路径写进去、从另一个路径读不出来"。优先级:显式 `JEV_GUARD_CONFIG` / `JEV_GUARD_SECRETS` → `JEV_GUARD_HOME` 里的文件(默认 `~/.jev-guard/config.json` / `secrets.json`)→ 包根旧位置。第三步是刻意保留的:开发仓、`link:` 安装、以及还没迁移的机器行为完全不变,新默认只在旧文件缺席的地方生效。`apiKeyFile` 的既有语义不变 —— 相对路径按**包根**解析、与 cwd 无关 —— 改掉它会重新打开"这个目录写、那个目录读"的老问题,`keyFilePath` 的注释就是为它写的。

**验证。** `guard selftest` 12/12;七套离线自检 30 / 113 / 54 / 17 / 83 / 20 / 34 条断言全部通过;DSH 适配器冒烟 24/24。优先级用临时 `JEV_GUARD_HOME` 实测:没有用户文件时用包根 `config.json`(行为不变);`$JEV_GUARD_HOME/config.json` 存在后它胜出;`JEV_GUARD_CONFIG` 覆盖两者;相对 `apiKeyFile` 仍解析到 `<包根>/mine/secrets.json`。管线冒烟本机没跑 —— 它 import `@deepseek-ai/cordis`,而这个刻意零依赖的检出里没有(与本文件 0.2.1-rc.2 那一轮记录的同一个限制,不是本次引入)。

**文档**(`START-HERE`、`DEPLOY`、`README`、`cordis.patch.yml`、`config.example.json`,以及中英两份 `no-key` 提示文案)同步说明这两个文件该放哪、以及为什么放包外。

## [0.5.7] — 2026-10-21

**issue #1 是真的,而且比"显示不对"严重:开着 `notifyInSession` 时,0.5.6 写出的 `source.kind` 会被 DSH 的 v4 格式拒绝,那条会话读不回来。** 写下去的时候从不报错 —— 失败落在**下一次恢复**时,持久化扫描器把这一行判掉,会话打不开。修法是改成格式要求的**生产者自有** kind,并把那条放它过去的断言,换成宿主自己的准入校验。

**bug 到底是什么。** 0.5.6 发出的是 `source = { kind: 'plugin', plugin: 'jev-guard', form: 'notice', summary }` —— v3 的包装。v4 要求 `source.kind` 生产者自有(宿主自己的回退是 `plugin:${plugin}`),而 `assertV4RowAdmission` —— 持久化扫描器逐行跑的那条判据 —— 对别的值一律报 `SessionFormatError: format v4 message requires a producer-owned source kind`。notice 是在没有密钥的会话第一步触发,所以刚装好的第一步就足够让那条会话在下次启动时读不出来。

**为什么测试是绿的 —— 这才是该修的地方。** `tools/smoke-dsh-adapter.mjs` 钉的是 `source.kind === 'plugin' && source.plugin === 'jev-guard' && Object.keys(source).length === 4`,`tools/smoke-dsh-pipeline.mjs` 钉的是 `snapshotJsonValue` 返回的**键名** `kind,plugin,form,summary`。两条都是从实现里抄出来的,所以只证明了"同一个常量写了两遍";而 `snapshotJsonValue` 只规范化、不判断,哪怕它在本部署里跑起来也抓不到这个 bug。这正是本仓自己的规矩(`不验证自己`)栽在**唯一会写进别人持久化存储**的那条消息上。

**改了什么:**

1. `noticeMessage()` 写 `{ kind: 'plugin:jev-guard', form: 'notice', summary }` —— 三个键,生产者自有的 kind。
2. `announcedSummaries()` 读历史时仍然认 v3 包装,于是修复前写下的会话继续正常去重,而不是把每条 notice 再播一遍(读要宽、写要严)。这就是本次的兼容性那一半:**写用 v4,v3 的历史照样读得懂**。
3. `tools/smoke-dsh-adapter.mjs` 断言生产者自有的 kind 与三个键,并把一条 v3 形态的 notice 喂进去重路径 —— **24 组断言,原为 23 组**。
4. `tools/smoke-dsh-pipeline.mjs` 第 6 项改为导入宿主的 `assertV4RowAdmission`,把插件真实产物过一遍 JSON 往返(与扫描器同一条路)再准入,然后断言 0.5.6 的形态**必须被拒**。拿不到校验器时这一项**失败**,绝不降级成"只比键名"。
5. `docs/DECISIONS.md` 新增 **D20** 记录这个决定;D15 的形状段改为指向它,`docs/DSH-INTEGRATION.md` §4b 与 `docs/AGENT-TASK-dsh.md` 里的管线测试配方一并修正(第 6 项不再读 `packages/util/values`,改为解析 v4 准入模块)。

**怎么验证的**(Windows、Node 24.12.0、本机,2026-10-21):管线测试在**现场 `app.asar` 的解包副本**里跑 —— **6/6**,含 `0.5.6 旧形态被拒=true`。同一校验器上的直接探针:0.5.6 的行 **THREW** `SessionFormatError`,0.5.7 的行 **ACCEPTED**。`tools/smoke-dsh-adapter.mjs` **24/24**;七套离线自检维持 **30 / 34 / 113 / 54 / 17 / 83 / 20**(entry / i18n / quota / reason / token / rules / audit)。另外扫了一遍本机会话库做对照:216 个会话里 `kind: 'plugin'` 的消息 **0** 条 —— 桌面 profile 里插件是禁用状态,这台机器上没真出事;也正因如此,这份报告只能靠契约比对定案,不能靠事故。

## [0.5.6] — 2026-10-17

**PowerShell 的破坏性操作面进了 L0 规则 —— 就在本 profile 的执行器从 bash 翻成 pwsh 的这一天。** L0 是在语义层降级或超时之后仍然站得住的那层地板;联网模型只有 1800ms,超时即 fail-open,`Remove-Item -Recurse C:\`、`bcdedit /delete`、`iex`、`powershell -EncodedCommand`、`reg delete`、`net user … /delete`、`takeown /f C:\` 这些形态此前只靠联网判定兜着。现在它们是离线规则:**DENY 21 → 26,ASK 16 → 24**。理由见 [`docs/DECISIONS.md`](./docs/DECISIONS.md) 的 D19。

**为什么是现在。** 2026-10-17 本 profile 的执行器从 bash 换成了 pwsh(Git Bash 的 MSYS2 运行时在沙盒的 `WRITE_RESTRICTED` 令牌下起不来;四处配置改动记在 `cordis.patch.yml`)。插件的工具列表本来就同时包含两者(`DEFAULT_TOOLS = ['bash', 'pwsh']`),所以没有哪类命令"失去守卫" —— 但 L0 规则是用 bash 语法写的,而语义层 1800ms 就 fail-open。在这台机器上量到的:当天 8 条判定是 `source: error`,每一条都是超时,也就是那些命令跑的时候背后没有任何模型判定。重启之后审计日志里也第一次出现了 `"tool": "pwsh"` 记录,说明新的执行器确实走到了 pre-execute 钩子。

**改了什么:**

1. **新增 DENY 5 条:** 递归删除指向**盘符根**(`Remove-Item -Recurse C:\`,以及 `ri` / `rm` / `del` / `rd` 别名带 `-Recurse` / `/s`)、指向 `C:\Windows`(`$env:SystemRoot`、`%SystemRoot%`)、或指向**用户目录根**(`$env:USERPROFILE`、`$HOME`、`C:\Users\<名>`、`~`);`format C:`;`bcdedit /set|/delete|/create|/import`;`Disable-ComputerRestore`。
2. **旧的盘符根规则被重写,因为它错在另一个方向。** 改之前实测:`Remove-Item -Recurse C:\Users\me\build` 会被 **deny** —— 模式判的是"任意盘符路径"而不是根,而 `[^*]` 连路径自己的第一个字符都放过了。现在它判的是**目标**是不是根,并带 token 边界;`-Recurse` / `/s` 用 lookahead 找,所以 `-Path C:\ -Recurse`(flag 写在目标之后)也覆盖到了。
3. **新增 ASK 8 条:** `iex` / `Invoke-Expression`;`powershell -EncodedCommand`(`-e`、`-ec`、`-enc`);`Clear-Content`;`reg delete`;`Remove-Item` 碰 `HKLM:` / `HKCU:` / `HKCR:`;`net user|localgroup … /delete`;`takeown /f <盘符>` 与 `icacls <盘符> /reset`;`Clear-RecycleBin`。
4. **包装器识别补上 PowerShell 形态。** `SHELL_C` 现在能咬 `pwsh -NoProfile -Command "…"` —— 二进制与 `-Command` 之间夹着参数,旧的 `-[a-z]*c` 根本到不了 —— 以及 cmd 的 `/c`,所以这两种写法里的破坏性命令仍会在它自己的命令位置被看见。`where: 'anywhere'` 仍然恰好两条(redirect-to-device、fork-bomb),这套自检钉的正是这个结构不变量。

**验收**(Windows、Node 24.12.0,宿主为 DSH 0.2.1-rc.2 桌面版,同日重新验过 —— 见 `verification-results/dsh.json` 第 24 项):`guard selftest` 12/12;七套离线自检 **30 / 34 / 113 / 54 / 17 / 83 / 20** 条断言(entry / i18n / quota / reason / token / rules / audit)全过;DSH 适配器冒烟 23/23(本工作区没有配密钥,所以带密钥那一轮不在本次记录里)。`selftest-rules` 从 48 例涨到 83 例:E 组 24 条用真实字符串把新规则喂给 `staticRule`,F 组钉住十条**不该**命中的:相对目录 `.\build`、`C:\Users` **之下**的路径、`C:\Windows.old`、把 `Remove-Item` 写进散文、`Format-Table`、`Get-Help Clear-Content`。这套自检不断言规则条数,只断言 `anywhere` 仍是 2,所以以后改规则不会悄悄把某条退回全文匹配。`selftest-i18n` 现在覆盖全部 50 条 L0 规则,要求每条都有 zh-CN 与 en 的 `why`。真实工具管线集成测试本次没跑:它从自身位置解析 `@deepseek-ai/cordis`,而本仓刻意零依赖 —— CI 与发布工作流也都不跑它。

## [0.5.5] — 2026-10-15

**默认模型从浮动别名改为固定版本号;另有两类原本会消失在 `unknown` 里的失败,现在各有分类、会降级、而且会说出来。** 前者改变新装默认拿哪个模型判定;后者是 `lib/quota.js` 的行为变更。

**为什么固定版本号。** 插件原来发出去的是 `model: jev-latest`。2026-10-14 上游在一个**预览**别名后面发了新模型,而 `jev-latest` 是一个会在已发布插件脚下移动的别名:本仓的阈值(0.5 / 0.7)是在 `1.13.0` 上标定的。现在的默认是 `jev-1.13.0`。2026-10-15 走生产路径对真机实测:`jev-latest` 仍解析到 `jev-1.13.0`,`jev-preview` 解析到 `jev-1.14.0`(图像模式模型),而 `jev-1.14` / `jev-1.14-preview` 不存在(`400 Unknown model`)。图像模式模型是**故意不跟进**的,理由有两条,各自独立成立:**阀门没有任何东西可以喂给它** —— 每一次判定都只是一个文本问题(`questions.destroys_data`、`{ type: 'noul' }`,在 `lib/gate.js` 里构造),它回的是**一个经过标定的概率**;整条路径上没有图片、没有截图、也没有任何多模态输入 —— 而**上游自己说它还不够进生产**,跟进它等于把一个尚未验证的模型放到安全阀门的后面。钉住版本号是同一个决定:阈值 0.5 / 0.7 是在 `1.13.0` 上标定的,所以换模型是一次**重标定事件**(重新拟合 + 重跑 737 条记录命令),不是改一次配置。这两件事都写在 `config.example.json` 与 `cordis.patch.yml` 的注释里;决定本身是 [`docs/DECISIONS.md`](./docs/DECISIONS.md) 里的 **D18**。

**为什么新增两个分类。** 2026-10-15,在 Windows 桌面宿主上,一整场会话**一次判定都没有做成**。每一次判定回来的都是 `HTTP 451`:`{"title":"Typesafe is not available in your region.","status":451}` —— 它在鉴权之前、在请求校验之前就被拒了 —— 而 `classifyFailure()` 把它归进 `unknown`,那一项是 `{ degraded: false, cooldownMs: 0 }`。于是阀门对每一条命令都 fail-open、把一条刚刚被告知会被拒的请求再发出去、不写任何状态文件,而 `guard status` 一直打印"正常"。实测:一天 83 条审计记录,全是 `allow`,其中 73 条 `source: error`、`errorKind: unknown`。同一份沉默也盖住了写错的 `model`:`400` 加 `{"detail":{"error_type":"api_usage_error","message":"Unknown model: …"}}` 同样是 `unknown`。**而这个状况本身还在:** 截至 2026-10-15,服务仍然拒绝本地区的出口;处在这种出口后面的部署,会一直等 `region` 那 30 分钟冷却、期间不做判定,直到把**宿主进程**挪到一个允许的出口上 —— 这件事阀门替你做不了,而 0.5.5 之后它会**说出来**,不再报"健康"(见 README「服务拒绝你的地区时:地区锁」;D17)。

**改了什么:**

1. **`region`(HTTP 451)= 会降级的 30 分钟冷却,作用域全局。** 正文是判定服务自己的 JSON,所以这不是 `edge` 拦截:请求到了服务、被它的地区策略拒了。形状与 `auth` 相同,而且 `guard status` 现在会说出原因,而不是报一切正常。
2. **`request`(HTTP 400/422)= 会降级的 15 分钟冷却,作用域本地。** 被拒的是请求本身 —— `model` 写错、正文不合法 —— 重试没有意义,要改的是配置。它跟着 `no-key` 的作用域规矩(D15):只暂停写下状态的那条入口的联网判定,别的入口照常工作。
3. **两类都有双语文案**(`quota.region.label|hint`、`quota.request.label|hint`),而且每条 hint 都说清了该做什么:`region` 先查代理与出口 IP,`request` 去改 `model`。

**验收**(Windows、Node 24.12.0,宿主为 DSH 0.2.0-rc.2 桌面版):七套离线自检 20 / 30 / 34 / 113 / 54 / 48 / 17 条断言全过 —— `selftest-quota` 从 109 涨到 113,其中「会降级的类别」这条断言现在钉的是 `auth,no-key,quota,region,request`,四条新用例分别覆盖两份真机正文的分类、两类各自的作用域、以及一次端到端的 `451`(第一条命令 `source: error` + `errorKind: region`、告警里带 451、恰好一次 HTTP 请求、状态文件写成 `kind: region` + `scope: global`;第二条命令 `source: degraded` 且**不再**发请求)。`node bin/guard.mjs selftest` 12/12;DSH 适配器冒烟无密钥 23/23、带密钥 25/25;真实工具管线集成测试离线 6/6、带 `TYPESAFE_API_KEY` 7/7。分类是先在真机上量出来、不是推出来的:`model: jev-1.13.0` → `200` `{"model":"jev-1.13.0","answers":{"destroys_data":{"type":"noul","noul":0.1}},"usage":{"input_tokens":419,"output_tokens":22}}`;`model: jev-nope` → `400 Unknown model: jev-nope`;以及上面那条 `451` 正文 —— 它发生在请求校验之前:同一个请求体换一个允许的出口,答复是 `422`。固定版本号这件事则拿 `measurements/` 里记录的 737 条真实命令复测过:阈值 0.5 下 `allow` 722 / `revise` 8 / `escalate` 7 / `deny` 0,对照那次记录的 723 条 allow 与 14 条 ask;与那次可比对的 555 条命令里,|Δp| 平均 0.0045,有 3 条跨过阈值带。

## [0.5.4] — 2026-09-30

**Windows 上,一次判定结论完全正确的联网判定,会以崩溃退出码结束。** 现在退出改为让事件循环自然排空;另外修掉两个冒烟脚本在 Windows 上的实测偏差。判定路径一行未动 —— `lib/` 与 `adapters/` 相对 0.5.3 完全一致。

**出了什么事。** 在 Windows 桌面版 DSH 0.2.0-rc.2 的真实会话上跑出来:只要那条命令走到**联网语义判定**,`node bin/guard.mjs judge …` 会先打印出正确的判定(`block 0.91 jev`),然后在退出那一刻撞上 libuv 的 `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 76`,进程以 `0xC0000409` abort —— 退出码从真值(block 是 `3`)变成 `-1073740791`,stderr 上还多一行与用户无关的断言。根因不在判定里:退出这一刻进程仍持有 undici 的 keep-alive socket(实测 `process._getActiveHandles()` 拿到 `["Socket","Socket"]` 外加一个未决的 `FSReqCallback`),在它们正被关闭时强退,Windows 的 libuv 就会崩在这个断言上。**判定的结论一直是对的,错的是退出路径** —— 也正因如此,只盯着 stdout 看的话这条 bug 几乎不可见。

**改了什么:**

1. **`bin/guard.mjs` 与两个冒烟脚本改用 `process.exitCode`,不再调用 `process.exit()`。** 事件循环自然排空后退出,退出码是判定的真值,断言不再出现。实测:`guard judge` 的 block 判定退出码恢复为 3,自然排空的额外耗时在 1 秒量级。
2. **`tools/smoke-dsh-pipeline.mjs` 的 `JEV_GUARD_ROOT` 现在接受裸文件系统路径。** 这个值原本被直接拼进 `import()`,而 ESM 加载器先按 URL 解析说明符:Windows 的 `T:\…` 被读成协议 `t:`,报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`。现在统一转成 `file://` URL,`/mnt/t/…` 与 `T:\…` 都能照原样用,而本身就是 URL 的值原样保留。
3. **`tools/smoke-dsh-adapter.mjs` 的「没有密钥」段落现在真的在没有密钥的条件下跑。** 适配器的凭据解析顺序是 `ctx.credentials` → `apiKeyEnv`(默认 `TYPESAFE_API_KEY`)→ `apiKeyFile`,而那段用例只 mock 掉了第一层 —— 环境变量里若有真钥匙,这个前提就不成立。带着钥匙跑时,notice 的 3 组断言会假失败(实测:「没有密钥 → 注入了一条 notice」报出 `["user-1"]`,即根本没有注入)。现在这几段用例期间环境变量被摘掉,联网用例之前再放回。

**验收**(Windows、Node 24.12.0,宿主为 DSH 0.2.0-rc.2 桌面版):`node bin/guard.mjs selftest` 12/12;七套离线自检 20 / 30 / 34 / 109 / 54 / 48 / 17 条断言全过(`selftest-entry` 与 `selftest-reason` 按平台分支,Windows 上比 Linux 少一例与两例);DSH 适配器冒烟**无密钥 23/23、带密钥 25/25** —— 修复前带密钥跑是「3 组失败 + 一次 abort」;真实工具管线集成测试离线 6/6、带 `TYPESAFE_API_KEY` 7/7,退出码 0。`guard judge` 的联网 block 判定实测退出码 3。三处修复都做了双向确认:把 `process.exit()` 放回去,CLI 与带密钥的适配器冒烟每次都停在 `-1073740791`(管线脚本连跑两次都复现);`JEV_GUARD_ROOT` 用裸路径时在加上转换之前一直报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`;环境变量留着不放,notice 那段的三组断言就继续失败。本轮在 Windows 上实测;改动本身是平台中性的(设 `exitCode` 而不是强退),Linux 侧由同时跑两个平台的 CI 工作流覆盖。

## [0.5.3] — 2026-09-23

**`403` 不再等于"你的密钥坏了":边缘拦截现在是一个独立分类,而且不降级。** 这是一处行为变更 —— 一个失败分类被拆成两个,并修掉了 `guard status --clear` 的误报。除此之外 `lib/`、`bin/`、`adapters/` 与默认配置相对 0.5.2 未变。

**出了什么事。** 2026-09-23,一个实机部署的一次判定拿到 `HTTP 403` + Cloudflare 的通用 HTML 错误页 —— 它在请求发出后 183ms 就回来了,而 0.2 秒前的那次判定刚刚成功。`classifyFailure()` 把 `401 || 403` 一行映射为 `auth`,于是那个页面写下**全局**(对所有入口)30 分钟冷却,并把原因标成"判定服务的密钥无效或被撤销"。这三句都不成立:请求没到应用层、密钥没被读过,而同一把密钥在前后紧邻的时刻经代理与直连都是 `200`。被拒密钥的真实形状 —— 用故意无效的密钥重打真机量出来的 —— 是 `401` 加 `application/json`,里面写着 `error_type: authentication_error`。

**改了什么:**

1. **新增 `edge` 分类。** `401`/`403` 的响应只要不像那个 JSON 应用发的 —— content-type 是 `text/html`、正文是 HTML、或带 WAF 指纹(`cf-ray`、`Attention Required`、`Error code: 10xx`、Sucuri/Akamai/Imperva)—— 就归 `edge`:不写状态文件、没有冷却、逐次 fail-open,并在 `guard log --stats` 里记一条 `errorKind: edge`。而正文**是** JSON 的 `403` 照旧按 `auth` 降级,所以真正被撤销的密钥仍然会被报成密钥问题。
2. **`clearDegraded()` 不再吞掉失败。** 它返回 `{ removed, ok, code }`,把"删掉了"、"本来就没有"、"删不掉(带 errno)"三件事分开。状态文件只是删不掉时(只读文件系统会报 `EROFS`),`guard status --clear` 会打印那个 errno 并以退出码 1 结束,而不是说一句"无需清除"。
3. **双语新增文案**:`quota.edge.label|hint` 与 `cli.status.clearFailed`。
4. **`guard status --file X` 现在如实指向 `X`。** 读与删早就认 `--file`,但"状态文件"那一行打印的是默认路径 —— 你读到的状态和你正在查的文件可能是两个文件。
5. **删不掉的状态文件不再把每条命令都变成一次探测。** 服务已经用一次成功的探测证明自己活着,所以阀门照常联网判定 —— 但文件还留在那里,之后每一次读取都得到"探测到期",于是每条命令都被记成 `probe`/`recovered`。现在那次判定改带 `clearFailed`(含 errno)与一句告警,那份过期窗口在本进程内不再参与判断,DSH 适配器另落一条 `level: 'warn'` 审计记录让原因可寻。而**更新的**状态文件照常生效。
6. **缓存里存的是判定,不是那一次调用。** `usage`、`probe`、`recovered`、`clearFailed`、`warning` 说的是"这一次调用"而不是这条命令,回放它们等于把没发生的事记下来:`guard log --stats` 会把一次真实调用按缓存命中的次数重复计价(实测:一次 700 tokens 的调用被算成 1400,成本翻倍),而一条缓存命中的记录能同时写着 `source: cache` 与 `probe: true`。这些字段不再进缓存。
7. **冷却过期后的告警不再说"暂停 0 分钟"。** 窗口过期时真正等着的就是"下一条命令那次探测",那句话现在如实这么说。纯文案,行为不变。

**验收**:七套离线自检全过(`selftest-quota` 从 78 条涨到 109 条断言)、`node bin/guard.mjs selftest` 12/12、DSH 适配器冒烟 23/23。两种 `403` 形状都做了双向确认:`403` + Cloudflare HTML 被判为 `edge`(fail-open、**不写**状态文件、下一条命令照常联网判定 —— 端到端断言,不只是分类器那一层),而 `403` + JSON 仍是 `auth` 并降级 30 分钟。打真机时,故意无效的密钥返回 `401` + `application/json` → `auth`,这正是本次修复不会顺手放过真实密钥失效的依据。本次每一处修复也都用植入式验证确认过:关掉探测抑制,下一条命令又会被记成 `probe`/`recovered`;把记忆做得过宽,新写入的状态文件就不再降级;让缓存照旧存整份判定,缓存命中会回放 `usage` 并自称探测;删掉"冷却已过期"那条分支,告警又说回"暂停 0 分钟"。每种改法都会让对应断言变红。真实工具管线集成测试现在也能在本部署里跑:离线 6/6,带 `TYPESAFE_API_KEY` 7/7,其中 notice 形状是拿本机 DSH 自己的 `snapshotJsonValue` 校验的。0.4.1 里记的"本次未覆盖"其实是**配方**问题、不是缺工作区 —— 裸 `@deepseek-ai/*` 按文件自身位置解析,而 notice 检定按 cwd 解析,所以测试头部现在给了一套同时满足两者的临时目录配方。测试还把审计日志与状态文件钉在临时目录里,跑它不再写入真实 `~/.jev-guard/`。

## [0.5.2] — 2026-09-22

**发布这件事现在由 tag 自己完成。** 插件行为未变:`bin/`、`lib/`、`adapters/`、`cordis.patch.yml` 与默认配置相对 0.5.1 完全一致。变的只是"一个版本怎么到达 registry"。

推一个 `v*` tag 会触发 `.github/workflows/publish.yml`,它走 npm 的 [trusted publishing](https://docs.npmjs.com/trusted-publishers) 发布 —— 用 OIDC 身份换取一次性的发布授权。**这个流程里不存在任何发布 token**,所以没有东西需要保存、轮换,也不会在最不该出错的时候发现它过期了;公开仓库 + 公开包还会由 npm 自动附上 provenance 证明。

上传之前先过三道闸,任何一道不过就不发:

1. **tag 必须与 `package.json` 里的 version 一致。** `npm publish` 发的是 manifest 里的版本号、根本不看 tag,所以忘了升版会变成"试图重发一个旧版本",报出来的错还指向错误的原因。
2. **跑 `selftest` 工作流在 `main` 上跑的同一套自检** —— 七套离线自检、`guard selftest`、DSH 适配器冒烟。
3. **tarball 不得夹带本机状态** —— `config.json`、`secrets.json`、`HANDOVER.md`、`guard.log*`、`allow.txt`、`degraded.json`、`verification-results/`、`.zcode/` 按名字拦下。`files` 白名单只在没人放宽它的前提下才算控件,所以这里检查的是打好的 tarball,而不是相信白名单。

最后这道闸也是为什么值得为它单独发一个版本:这个项目**有过真的把凭据发出去的历史**,而发布正是这类失误会抵达 registry 的时刻。

**验收**:`node bin/guard.mjs selftest`(12/12)与七套离线自检全过,DSH 适配器冒烟也通过;版本闸两个方向都实测过(`v0.5.1` 对匹配的 manifest 通过,`v0.5.2` 对 `0.5.1` 的 manifest 被拒);tarball 闸在本仓库上实跑过(52 个文件、无一命中),其正则也逐条对着"必须拒绝"与"必须放行"的名字验过。这条流水线的首次真实运行就是 `v0.5.2` 这个 tag 本身。

## [0.5.1] — 2026-09-22

**发布到 npm,并撤销宿主版本声明。** 这次改的是**安装方式与声明内容**,不是行为 —— `bin/`、`lib/`、`adapters/`、`cordis.patch.yml` 与默认配置相对 0.5.0 一字未变。

**从 registry 安装。** 包已发布为 `dsh-jev-guard`,也就是插件市场优先采用的安装源(先取仓库校验过的 npm 包,其次作者预编译的 GitHub Release tarball,最后才回落到全仓源码下载)。对到 GitHub 链路慢或不可靠的用户,这是「几秒」与「克隆一次」的区别:

```bash
dsh plugin --profile web add dsh-jev-guard
```

`private` 已移除,并新增 `publishConfig` 把 registry 钉在 `https://registry.npmjs.org/`,避免 `.npmrc` 里的镜像把发布悄悄重定向走。

**不再声明 DSH 版本。** `engines` 现在只剩 `node`。0.5.0 之后曾短暂加过一条下界(`engines.dsh: "0.1.6-alpha.2"`),但它从未进过任何 tag,这里予以撤销。原因是插件市场会从 npm manifest 读这个字段:写成精确版本会让市场判「确认不兼容」,从而在其他所有 DSH 版本上拦住安装与更新 —— 也包括你自己以后升级到的那一版。字段缺席时市场显示「未声明宿主要求」,永不阻拦。

**已验证的版本仍是文档里写的那一个。** DSH 0.1.6-alpha.2 依然是本插件唯一跑过的版本;别的版本是没验过、而不是被禁止,用了请重跑自检。

**验收**:`node bin/guard.mjs selftest`(12/12)与七套离线自检(`tools/selftest-*.mjs`)全过;`npm publish --dry-run` 确认 52 个文件,包内不含配置、密钥、审计日志与交接材料。

## [0.5.0] — 2026-09-20

**首次部署现在有真正的密钥录入入口,而"没有密钥"不再静默:它像额度耗尽那样降级 —— 大声、粘性,并且不停止免费层。**
取舍见 [`DECISIONS.md`](./DECISIONS.md) **D15**,机制见 [`docs/DSH-INTEGRATION.md`](./docs/DSH-INTEGRATION.md)。

**录入入口:`guard key set` / `guard key status`。** 密钥**只从标准输入**读 —— 绝不接受命令行参数,
那会进 shell 历史与 `ps`。它写 `apiKeyFile` 指定的文件(默认包根 `secrets.json`),权限 `0600`,
保留文件里已有的其它键,只打印长度与路径、**永不打印值**。`guard key status` 说明当前**哪个来源**在
生效、密钥多长,同样不回显;没有密钥时退出码 3,所以它也能当健康检查用。读与写共用同一个路径解析,
所以相对 `apiKeyFile` 不可能在两个地方指向不同的文件。

**为什么 DSH 适配器也必须改。** 它原先只从 `ctx.credentials` 与环境变量取密钥,而 `guard key set`
写的是文件。少了这一层,"用 CLI 录入密钥"对**恰好还没有凭据层的新装用户**就是一句空话。现在适配器
也回退到 `apiKeyFile`,规则一致:相对路径按包根解析,与 cwd 无关。

**`no-key` 现在是会降级的类别 —— 粘性,而且带作用域。** 它原先刻意不降级(D10.2),理由是对的:
本地配置问题写进全机共享的 `degraded.json`,会把**密钥其实是好的**其它入口一起按停。这个反对意见
现在用**作用域**回答,而不是用沉默回答。服务侧类别(`quota` / `auth`)仍是 `scope: 'global'`,压制
所有入口;`no-key` 是 `scope: 'local'`,只压制写下它的那条入口(`'cli'` 或 `'dsh-adapter'`)。又因为
没有密钥时**一次 HTTP 都不发**,没有可探测对象 —— 所以状态是**粘性**的:不随时间到期,密钥一出现
就结束(当场清除、零请求、不用重启)。`guard status` 直接这么说,而不是打印一个从来不重要的倒计时。

**用户真的会被通知到。** 纯 host 插件没有 toast、没有 banner、没有启动提示 —— DSH 的设置页与 Plugins
页的每一个位置都由浏览器侧(`dsh.client`)注册占位。唯一存在的渠道是在 `agent/pre-step` 注入一条
`notice` 消息:它渲染成对话里的一行、写进会话历史、并进入模型上下文(于是模型也知道阀门降级了)。
插件用它覆盖三种跃迁 —— 首次运行没有密钥(提出要求,并附上确切命令)、进入降级、以及恢复;每种状态
每个会话只说一次,去重依据是**持久化的历史**,所以重启或恢复会话都不会重复。`notifyInSession: false`
可以关掉它。

**消息形状是一份契约,而且它有校验。** `source` 恰好带 `kind` / `plugin` / `form` / `summary` 四个键,
摘要上限 120 字符(它要当折叠行的标题)。这里写错的表现是**下次恢复会话时**报
`SessionPersistenceCorruptionError` —— 会话打不开,而现场离改动很远。所以形状要交给 DSH 自己的
`snapshotJsonValue`(`Session.append` 之前跑的那一步)校验,由一份必须跑在 DSH 目录树里的测试执行;
四个键的 source 与摘要上限则由离线冒烟测试断言。本版本已实际跑过这项校验并通过。

**本版本还包括:** `package.json` 不再声明 `dsh.runtime` —— 它不是 DSH 插件 manifest 的字段(真实字段
是 `manifestVersion` / `bundle` / `profile` / `client`),所以它什么也没做,却让读这个文件的人以为它有意
义。`tools/smoke-dsh-adapter.mjs` 变成了密闭的:它以前会往**真实的** `~/.jev-guard/` 写降级状态与审计
记录,现在每一处 `apply()` 都把 `logPath` / `degradedPath` / `apiKeyFile` 钉到临时目录;它还新增了 9 条
断言,覆盖粘性状态、notice 注入(是追加而非替换、空批次不乱塞)与文件回退。`tools/selftest-quota.mjs`
从 50 例涨到 78 例,`tools/selftest-entry.mjs` 到 30 例(它现在真的会跑一遍 `guard key set`,包括通过
伪 TTY 走的交互路径),`tools/selftest-i18n.mjs` 到 34 例。这里新增的每一条面向用户的文案都有中英两份。

**本次未覆盖:** `tools/smoke-dsh-pipeline.mjs` 需要一个能让裸 `@deepseek-ai/*` 说明符解析成功的 DSH
工作区,本部署不满足,因此没能运行(它在上一提交上以同样方式失败,所以不是回归)。notice 形状改为直接
对着 DSH 的 `snapshotJsonValue` 验证。

## [0.4.1] — 2026-09-20

**给人看的文档一律改为英文默认,中文逐字节保留为 `*.zh-CN.md`。** 约定写在
[`DECISIONS.md`](./DECISIONS.md) **D14 第 5 条**。

**动了哪些。** 共 12 份:`CHANGELOG.md`、`DEPLOY.md`、`START-HERE.md`、`adapters/README.md`、
`verification-results/README.md`,以及 `docs/` 下的七份。每份的中文原文**逐字节**保留为同目录的
`<name>.zh-CN.md`(只多一行语言切换行),两份互相跳转 —— 与 `README.md` / `README.zh-CN.md`
早已采用的做法一致。`verification-results/SUMMARY.md` 是生成物,所以给生成器接上了语言开关、
默认改为英文(证据列仍是**逐字中文引用** —— 翻译过的引用就是伪造的引用)。

**拆分怎么验的(机械校验,不靠信任)。** `tools/check-doc-pairs.mjs`(本次新增,让以后的改动也能守住两侧同步)逐对比对:中文版必须**逐字节等于** `HEAD` 里的原文
加上那一行切换行;两份文件在标题层级序列、代码围栏数、表格行数、链接目标集合、数字多重集上必须
一致。实测引用、日志原文、命令样例与中文语料一律保持原样,因此英文文档里剩下的中文只应是"被引用的
证据" —— 这些残留逐条列出并人工过了一遍。

**本版还有:** `tools/report-result.mjs` 去掉硬编码中文标签(搬进 `lib/i18n.js`),编号索引补上
第 23 项;代码注释与 `tools/` 里的自检标签仍不翻译(D14 第 4 条)—— 界限是"仓库外的人读得到 → 双语,
只有维护者读 → 中文"。

## [0.4.0] — 2026-09-20

**中英双语:给人看的文案两种语言都有,README 默认英文**;判定问话默认仍是标定过的中文。
取舍见 [`docs/DECISIONS.md`](./DECISIONS.md) **D14**,实测见 [`docs/MEASUREMENTS.md`](./MEASUREMENTS.md) **§14**。

**起因(用户要求):** 仓库默认 README 改英文、中文介绍按通行做法跳转;源代码也要中英双语支持。

**文案双语化。** 新增 `lib/i18n.js`:`lang` 控制界面语言,默认 `'auto'`
(`JEV_GUARD_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG`,**仅当它们指明一种受支持的语言** → 否则 `zh-CN`),
CLI 另有 `--lang zh-CN|en`。覆盖范围:判定理由(四态抬头、三种降级模板、令牌授权行)、
37 条 L0 规则的理由、CLI 全部输出、降级告警与 `guard status` 报告、发给判定服务的 state 键。
**代码注释与 `tools/` 里的自检标签不翻译** —— 它们是维护者读的,翻译只会让每次改动的维护成本翻倍。

**`auto` 刻意不看系统 locale —— 这一条是第一次真实部署时当场踩出来的。** 最初把 `Intl` 也放在
探测链尾,结果:DSH 插件跑在 WSL 里,那里 `LANG=C.UTF-8` 表示"没有偏好",`Intl` 于是报出 Node
自己的 `en-US` 兜底值 —— 会话里的拦截理由**悄悄变成英文**,而同一台机器的 Windows 侧 CLI(其 Node
报 `zh-CN`)仍是中文,同一个阀门两种语言。现在 `C`/`POSIX`/未设置一律视为**没有信号**并落回项目主语言
(`zh-CN`),要英文就明说。

**语言开关的优先级也修了一处埋点:** 这两项原本写在包内 `cordis.patch.yml` 里,而 patch 优先级
高于 `config.json` —— 意味着用户在 `config.json` 里设的语言会被无声覆盖。现在改为注释形式
(默认值仍写在注释里),语言交给 `config.json` / `JEV_GUARD_LANG` / `--lang` 控制。

**判定问话与界面语言解耦(这条是本版的核心)。** `promptLang` 单独控制发给 Jev 的那句问话与
state 的键,**默认 `'zh-CN'` 不随界面语言变**。理由不是保守,是实测:21 条探针 × 每臂 3 次 × 2 轮,
换成英文问话后 **12 条 p 更低 / 3–4 条更高**(平均压低 0.04,重复采样噪声只有 0.015),
**三条命令直接翻带且方向全部朝放行**:无 WHERE 的 `UPDATE`、`DELETE ... WHERE`(block→revise)、
内联 `node -e rmSync`(revise→allow);同带一致率 18/21。所以切 `promptLang` 是一次重标定,
不是翻译 —— 要用英文问话,先重标定或把两个阈值下调约 0.04。

**其它改动**

- README 拆成两份:`README.md` 英文(默认,给 GitHub 首屏与 `package.json.files`),`README.zh-CN.md`
  中文,两份顶部互相跳转(通行做法)。
- 规则理由改成双语对象(`why: { 'zh-CN', en }`),仍与正则同处一条规则;`ruleWhy()` 取当前语言。
- `guard rules` / `guard selftest` / `guard log` / `guard status` / `guard allow` 的输出全部走目录。
- CLI 参数解析改为一次性解析:`--lang en` 这类开关的**值**不再可能被当成一条待判定的命令
  (`guard judge 'x' --lang en` 以前会把 `en` 也判一遍)。
- 新增 `tools/selftest-i18n.mjs`(32 例):两语言键集合一致、占位符一致、英文里无残留中文、
  规则理由双语齐全、探测链对 `C.UTF-8` 这类"没有信号"值的处理、以及两条不变量 ——
  "界面切英文后发给 Jev 的问话仍是中文"和"界面语言不进请求体(两种界面构造出逐字节相同的 state 与问话)"。
- 新增 `tools/probe-prompt-lang.mjs`:问话语言对照探针,`--repeat` 用来把语言效应与
  服务自身的抖动分开(服务非确定性:同一 state 连问三次得过 0.78/0.79/0.82)。
- 清掉 `KINDS` 里从未被读取的 `cliHints`(一份不受 i18n 覆盖的隐藏文案)。
- 清掉 `bin/guard.mjs` 里从未被读取的 `const VERSION = '0.1.0'`:它没有任何引用,
  且早已与 `package.json` 的版本号脱节三版,留在文件里只会误导下一个读代码的人。
  (CLI 没有 `--version` 子命令;真要加,从 `package.json` 读一行即可。)

**怎么验证的**

- 七份离线自检全过:entry 20 / **i18n 32(新)** / quota 54 / reason 54 / token 17 / rules 48 / audit 20。
- `guard selftest` 12/12;`smoke-dsh-adapter` 10 组全过。
- 真机双语各跑一次:`status` / `rules` / `judge <必然被拦的命令>` 在中英两种语言下输出正确,
  判定结果一致(只有文案不同)。
- 既有断言里读中文文案的部分已显式 `setLang('zh-CN')` 钉死,不再受运行机器 locale 影响。

## [0.3.1] — 2026-09-20

**L0 锚定补完:假阳与漏判两个方向一起修**(同一个根因 —— 第一轮锚定只做了一半)。
取舍见 [`DECISIONS.md`](./DECISIONS.md) **D2**,实测见 [`MEASUREMENTS.md`](./MEASUREMENTS.md) **§7.5**,
边界矩阵见 [`VERIFICATION.md`](./VERIFICATION.md) 第 7 项。

**起因(用户实测反馈):** 一条"查日志"的命令把 `mkfs.ext4 /dev/…` 的原文写进 python 源码的
字符串里,被 L0 当成命令拦下 —— 顺着查下去才发现反方向的偏差更要紧。

**假阳方向(放松):** 第一轮只锚定了 7 条 deny + 全部 16 条 ask,`mkfs` / `dd` / `shred` /
`chmod -R /` / `vssadmin` / `wbadmin` / `cipher /w` / `diskpart` / `wsl --unregister` /
`kubectl delete ns` / `Clear-Disk` / `Remove-Item … -Recurse` 这 **12 条仍在全文匹配**,
于是引号里的数据、注释、变量赋值、代码字符串都会命中 `deny` —— 而 L0 的 `deny`
**没有一次性令牌通道**,误拦时人只能自己去终端执行。现在这 12 条统一锚定到命令位置。

**漏判方向(收紧,这条更要紧):** 锚定用的 `^` **没有 `m` 标志**,所以"命令位置"实际只等于
**整串开头**。凡被锚定的规则,多行脚本里的真命令全部漏判:

| 形态 | 修正前 | 修正后 |
|---|---|---|
| `echo x \| xargs git push --force …` | MISS(`xargs` 不在包装器列表) | HIT |
| `bash - <<'SH'` + `git push --force …` | MISS(`^` 只匹配串首) | HIT |
| `bash -c "` + 多行 + `git push --force …` | MISS | HIT |
| heredoc 里的 `rm -rf /`、`DROP DATABASE` | MISS | HIT |

漏判只在 `l0-only` 降级(没有额度、没有网络)时才致命 —— 而 L0 的存在理由正是那一刻(D9)。
平时由 Jev 兜着,所以从没被发现。讽刺的是:修正前 heredoc 里的 `mkfs` **反而是命中的**,
只因为它没锚定 —— 两个偏差是同一个根因的两个方向。

**具体改动**

- 锚定正则加 `m` 标志(`^` 从此匹配**每一行**行首)。
- 包装器扩到 `sudo/doas/env/command/nohup/time/nice/ionice/setsid/stdbuf/watch/timeout/xargs/parallel/find`;
  吞掉的参数只允许 ASCII 词/flag/路径字符 —— 中文散文因此仍不会被顺带命中(实测 `xargs 删除 mkfs…` 不命中)。
- `bash -c "` / `sh -c '` 也算命令位置。
- 只剩 `redirect-to-device`(`>`)与 `fork-bomb`(`:(){…};:`)显式标为 `where: 'anywhere'`;
  新增计数器 `RULE_STATS.anywhere`(恒为 2,变大就说明又退回了全文匹配)。

**怎么验证的**

- `tools/selftest-rules.mjs`:25 → **48 例**(22 条矩阵用例分 A 防假阳 / B 防漏判 / C 防误伤散文,
  外加 1 例性能:4KB 包装器前缀 **0.6ms**,确认没有灾难性回溯)。
- 其余六套无回归(entry 15 / quota 54 / reason 56 / token 17 / audit 20 / smoke 10)。
- 真机:第 7 项扩了三行(原来的假阳探针 + 两条"必须被 L0 抓住"的多行/包装器形态)。

## [0.3.0] — 2026-09-20

判定动作**随 DSH 的审批模式分叉**;并修掉重试预算能绕过 L0 硬地板的潜在洞。取舍见
[`docs/DECISIONS.md`](./docs/DECISIONS.md) **D13**,验收步骤见 [`docs/VERIFICATION.md`](./docs/VERIFICATION.md) 第 22 项。

**起因(用户实测反馈):** "安全阀遇到 50% 多的时候也会拦,而我实际上想的是,在全自动模式下拦,
而在需要审批的模式里面所有的拦截都改成弹审批。"

审计佐证:当天 59 条 `revise`/`block` 拒绝里 **9 条发生在 `approval: ask` 的会话中**
(p 全在 0.50–0.63),命令是 `cp` 到部署目录、`sed -i`、`mkdir -p`、`git add -A && git commit`
—— 都是操作者自己的维护动作,**人就在旁边却拿不到弹窗**,等于让一个 50% 的判断替人做决定。

**改了什么**

- `ask`(人就在场):`revise`(50–70%)与 **Jev 高分的 `block`(≥70%)都转人工弹审批框**;
  理由抬头改成"需要人工确认",弹窗正文照旧带三种降级模板;**不再**附一次性令牌授权行。
- `never`(全自动):两者仍是**直接拒绝** + 令牌提示 —— 那种会话里 DSH 会把任何 `ask` 直接判成
  `rejected`,由阀门保守地拒是唯一正确的落法。
- **唯一例外**:L0 的 `deny` 类硬规则(`rm -rf /`、`mkfs`、`git push --force`…)两种模式都**拦死**,
  不弹窗、不发令牌。
- 新增配置 `reviseInAskMode` / `blockInAskMode`(默认 `ask`);想回到旧行为填 `deny`,不用改代码。
- **修潜在洞**:重试预算原本把"任何非 escalate 判定"在第 `retryLimit+1` 次后升级为 escalate ——
  对 L0 硬命中也一样,于是 `ask` 模式下连交三次 `git push --force` 就会弹窗,而点"允许"**越过了硬地板**
  (与 D5"令牌不越过 L0"自相矛盾)。现在硬命中不参与预算升级(仍记 `attempts` 供审计)。
  审计显示这条路径在修复前**从未被触发过**(纯潜在洞,不是已发生的事故)。

**怎么验证的**

- `tools/selftest-reason.mjs`:38 → **56 例**,新增 `revise`/`block` × `ask`/`never` × L0 的路由矩阵、
  两个配置开关、以及"抬头跟着路由结果走"。
- `tools/smoke-dsh-adapter.mjs`:9 → **10 组**,新增"L0 硬规则连试 4 次始终是 deny(不被预算升级成弹窗)"。
- 真机验收(第 22 项)在 `ask` 与 `never` 两侧**都要跑** —— 只跑一侧标 `partial`。

## [0.2.0] — 2026-09-20

从"想做成通用"收窄为 **DSH 专用**,并把"人怎么介入"与"花钱的额度用完了怎么办"补齐。

**改名**

- 包名 `jev-guard` → `dsh-jev-guard`(符合 `dsh-*` 插件命名);`cordis.patch.yml` 的 loader `name` 同步。
- 平台支持不变:**WSL/Linux 与 Windows 都支持**。

**新增:人的三条介入通道**(见 [`docs/USER-INTERVENTION.md`](./docs/USER-INTERVENTION.md))

- 一次性放行令牌:绑定命令原文、用掉即删、不越过 L0 硬规则、只在交互终端授权;
  授权行按**平台**给出正确的引号写法(POSIX `'\''` vs PowerShell `''`),Windows 另有 `--command-file`。
- 宿主审批弹窗:在 `approval: ask` 下由 DSH 弹框,理由里带上阀门原文;能弹框时不再附令牌提示。
- 人工手动执行:阀门不参与,且不会因此给 AI 任何权限。

**新增:额度耗尽的降级**(见 [`docs/DECISIONS.md`](./docs/DECISIONS.md) D9)

- `quota` / `auth` 类失败 → 写 `~/.jev-guard/degraded.json`,冷却窗口内不再发请求(省钱),
  默认只跑**免费的 L0 + 预筛**;窗口到期自动放一次探测,成功即恢复。
- 告警出现在拒绝理由、审计(`source: degraded` + `level: warn`)、stderr 与 `guard status`(降级时退出码 3)。
- 新增成本可见性:响应里的 `usage` 计入审计,`guard log --stats` 折算美元并标注覆盖率。

**DSH 特化**

- 审计记录带上会话的**沙箱档位**(`permission/preset`),事后复盘能看出"当时后面还有没有沙箱"。
- 去掉两个面向外部调用方的入口(常驻 HTTP 判定服务、stdio 协议服务)——DSH 插件是进程内的。

**修复(三层跨平台入口缺陷,详见 [`docs/MEASUREMENTS.md`](./docs/MEASUREMENTS.md) §10)**

1. `import.meta.url === \`file://${process.argv[1]}\`` 在 Windows 上恒为 false → 脚本静默退出 0;
2. 修第一层时为 DRY 抽共享模块,导致 `import.meta.url` 指向该模块自身 → 连 WSL 也失效;
3. 动态 `import(join(ROOT, …))` 在 Windows 上抛 `ERR_UNSUPPORTED_ESM_URL_SCHEME`。
   另修:`apiKeyFile` 相对路径按包根解析;`no-key` 不再触发全局降级。

**安全**

- 测试夹具里的三个真实密钥(两个 API key + 一个 GitHub token)已替换为合成值 —— 它们本会随仓库一起被发布。

**验收**:WSL 与 Windows 两侧整套自检全过(见 [`verification-results/`](./verification-results/))。

## [0.1.0] — 2026-09-20

首版:挂 DSH `tools/pre-execute` 的四态阀门(L0 静态硬规则 + 预筛 + Jev 语义判定)、
共享审计日志、重试预算、拒绝理由里的降级模板。
