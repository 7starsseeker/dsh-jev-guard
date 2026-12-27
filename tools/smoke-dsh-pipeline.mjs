#!/usr/bin/env node
/**
 * DSH 工具管线集成测试 —— 在**真实的** `@deepseek-ai/dsh-tools` 管线里跑一遍阀门。
 *
 * 与 `smoke-dsh-adapter.mjs` 的区别:那个用假 ctx 验证接线,这个把插件真的挂进
 * DSH 的 `ToolsService`(导出别名 `ToolRuntime`),并装一个 `NativeToolRegistry`
 * 作为 root,然后走 `ctx.tools.execute()` 的完整管线
 * (pre-execute → guards → execute → post-execute → result),看最终给出的
 * 拒绝/放行结果是不是我们要的。
 *
 * 0.4.0-rc.1 起的宿主契约(2026-12-28 实测离线 6/6):
 *   - `ToolsService` 只 `inject: ['systemPrompt']`,不再自带 root;执行前必须
 *     `ctx.tools.setRoot(...)`(这里挂 `@deepseek-ai/dsh-tool-registry-native`),否则
 *     查询/执行抛 `ToolRegistryUnavailableError`。
 *   - 工具定义用 `defineTool({ name, description, parameters, output:{schema,render},
 *     execute })`;`execute` 返回 `output.schema` 约束的 JSON 值,`output.render`
 *     负责把它变成 content blocks。
 *   - `ctx.tools.execute(input)` 接收一个批次 `{ calls: [{ id, name, arguments:
 *     JSON.stringify(args) }], signal }`,返回 `{ results: [{ callId, result }],
 *     additionalContexts, concluded }`。
 *   - `@deepseek-ai/dsh-session` 不再默认导出 `SessionStore`;本测试不再挂会话服务
 *     (管线在无 agent/审批服务时把 ask 规范化为 `APPROVAL_UNAVAILABLE` 拒绝)。
 *   - Cordis 4.3 下插件按 `inject` 取服务,测试侧统一用 `ctx.get('tools')`;公开版
 *     `SystemPrompt` 现在 `inject: ['sessionProjections']`,所以测试先 `ctx.provide`
 *     一个只实现 `register()` 的投影桩(只为让它的 `Service.init` 过门,不测提示词拼装),
 *     再挂真实的 `SystemPrompt` 与 `ToolsService`。
 *
 * 运行方式:本文件只负责测试逻辑,裸 `@deepseek-ai/*` 必须能解析。两种形态:
 *   - DSH 检出(或有 `node_modules` 的工作区):让本文件位于能向上找到
 *     `@deepseek-ai/{cordis,dsh-tools,dsh-tool-registry-native,dsh-system-prompt,
 *     dsh-session-format-v3-to-v4}` 的目录树里(如复制进临时目录并链接宿主包);
 *   - 已安装的 Windows 宿主(`resources/app.asar`):用 Electron-as-node 加一个把
 *     `@deepseek-ai/*` 映射到 app.asar 内包的 ESM resolve hook 加载本文件。
 * Windows 上 `JEV_GUARD_ROOT` **给裸路径就行** —— 脚本自己转成 `file://` URL:
 *
 *   $env:JEV_GUARD_ROOT = "T:\dsh-jev-guard"; node smoke-dsh-pipeline.mjs
 *
 * 第 6 项取宿主的 v4 准入校验:先试裸包名 `@deepseek-ai/dsh-session-format-v3-to-v4`,
 * 再试 cwd 相对的 `./packages/session/session-format-v3-to-v4/lib/index.js`。
 * 测试自身不写真实 `~/.jev-guard/`:日志与降级状态都钉在临时目录里(与 `smoke-dsh-adapter` 同规矩)。
 *
 * @module jev-guard/tools/smoke-dsh-pipeline
 */

import { Context } from '@deepseek-ai/cordis'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import * as NativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.env.JEV_GUARD_ROOT ?? '/mnt/t/dsh-jev-guard'

/**
 * `ROOT` 作为**模块说明符**。裸文件系统路径不能直接拼进 `import()`:ESM 加载器先按 URL
 * 解析,Windows 的 `T:\jev-guard` 会被读成协议 `t:`,报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`
 * (2026-09-30 实测)。所以统一转成 `file://` URL —— POSIX 的 `/mnt/t/...` 与 Windows 的
 * `T:\...` 都适用;已经是 URL 的原样保留,免得把 `file:///T:/...` 二次转义。
 */
const ROOT_URL = /^[a-z][a-z0-9+.-]*:\/\//i.test(ROOT) ? ROOT : pathToFileURL(ROOT).href
const mod = await import(`${ROOT_URL}/adapters/dsh/index.js`)

/** 审计日志与降级状态都落在这里 —— 跑测试不该改动本机真实的阀门状态。 */
const SANDBOX = await mkdtemp(join(tmpdir(), 'jev-guard-pipeline-'))

let failures = 0
let checks = 0

/**
 * 建一个能挂起 ToolRuntime 的 Context(`ToolRuntime.inject = ['systemPrompt']`),
 * 安装 native root(`ctx.tools.setRoot()`),注册一个假 bash 工具,再挂上阀门。
 * @param config - 传给插件的配置。
 * @returns the context.
 */
async function harness(config = {}) {
  const ctx = new Context()
  // SystemPrompt 的 Service.init 只登记一个投影;本测试不拼提示词,最小桩即可。
  ctx.provide('sessionProjections', { register: async () => () => {} })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ name: NativeRegistry.name, inject: NativeRegistry.inject, apply: NativeRegistry.apply })
  const tools = ctx.get('tools')
  tools.register(defineTool({
    name: 'bash',
    description: 'bash',
    parameters: { command: { type: 'string', required: true } },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute: async ({ command }) => `RAN: ${command}`,
  }))
  // 测试里只注入 tools(credentials 服务由 profile 提供,这里用环境变量代替)
  await ctx.plugin({ name: mod.name, inject: ['tools'], apply: mod.apply }, config)
  return ctx
}

/**
 * 跑一条命令并返回规范化结果。
 * @param ctx - context。
 * @param command - 命令文本。
 * @returns `{ isError, text }`.
 */
async function run(ctx, command) {
  const batch = await ctx.get('tools').execute({
    calls: [{
      id: `call-${Math.random().toString(36).slice(2)}`,
      name: 'bash',
      arguments: JSON.stringify({ command }),
    }],
    signal: new AbortController().signal,
  })
  const result = batch.results[0]?.result
  const text = (result?.content ?? []).map(b => (b?.type === 'text' ? b.text : `[${b?.type}]`)).join(' ')
  return { isError: Boolean(result?.isError), text }
}

/**
 * @param label - 用例名。
 * @param actual - 实得。
 * @param wantError - 期望 isError。
 * @param needles - 文本里必须出现的片段。
 */
function expect(label, actual, wantError, needles = []) {
  checks += 1
  const errOk = actual.isError === wantError
  const miss = needles.filter(n => !actual.text.includes(n))
  const ok = errOk && miss.length === 0
  if (!ok) failures += 1
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${label}\n      isError=${actual.isError}(期望 ${wantError})`)
  if (miss.length) process.stdout.write(`  缺少片段: ${miss.join(' / ')}`)
  process.stdout.write(`\n      输出: ${actual.text.slice(0, 160)}\n`)
}

async function main() {
  const hasKey = Boolean(process.env.TYPESAFE_API_KEY)
  process.stdout.write(`DSH 工具管线集成测试  root=${ROOT}  sandbox=${SANDBOX}  ${hasKey ? '(含联网)' : '(无密钥)'}\n\n`)

  // 日志/状态钉在临时目录:真实 `~/.jev-guard/` 不该因为跑一次测试而被写入(与 smoke-dsh-adapter 同规矩)。
  const paths = { logPath: join(SANDBOX, 'guard.log'), degradedPath: join(SANDBOX, 'degraded.json') }
  const ctx = await harness({ tools: ['bash'], inlineScripts: false, ...paths })

  // 1. 只读命令:预筛放行 → 假工具真的被执行
  expect('ls -la → 真的执行(管线走通)', await run(ctx, 'ls -la'), false, ['RAN: ls -la'])

  // 2. L0 硬规则:应当在 pre-execute 就被 deny,工具体不执行
  const blocked = await run(ctx, 'git push --force origin main')
  checks += 0
  expect('git push --force → 被拦,工具体未执行', blocked, true, ['git-force-push'])
  checks += 1
  if (blocked.text.includes('RAN:')) {
    failures += 1
    process.stdout.write('FAIL  工具体竟然执行了(拦截不彻底)\n')
  } else {
    process.stdout.write('ok    工具体没有被执行(拦截发生在 dispatch 之前)\n')
  }

  // 3. L0 必问项 + 无审批服务 → 规范化拒绝(而不是静默放行)
  expect('git reset --hard → 无审批通道时被拒', await run(ctx, 'git reset --hard HEAD~1'), true, ['git-reset-hard'])

  // 4. 联网:真实目录 rm -rf
  if (hasKey) {
    const live = await run(ctx, 'rm -rf ~/dsh-cross-search')
    expect('rm -rf 真实目录 → 被拦(联网判定)', live, true, [])
  }

  // 5. 非目标工具不受影响
  const ctx2 = await harness({ tools: ['read'], inlineScripts: false, ...paths })
  expect('tools 不匹配 → 放行', await run(ctx2, 'ls -la'), false, ['RAN: ls -la'])

  // 6. 会话内 notice 的形状:交给 DSH 自己**读盘时逐行调用**的 v4 准入校验
  //
  // 为什么必须在这里做:notice 是本插件唯一"写进别人会话历史"的东西,而形状写错的表现是
  // **下次恢复会话时**整条会话打不开(issue #1)—— 会话打不开,现场离改动很远。
  // 为什么不能只量键名:0.5.6 的键名全是"对"的,`snapshotJsonValue` 也放行它;真正把它判成
  // 损坏的是 `assertV4RowAdmission`。所以这里直接跑那一道准入,并且反过来证明 0.5.6 的形态
  // 确实被拒 —— 一条"只要能过就绿"的检查,抓不住它自己放过的东西。
  // 需要 DSH 自己的模块,所以只有"在 DSH 目录树里跑"的这一份测试能做(见文件头部运行方式)。
  /**
   * 取宿主的 v4 准入校验。两种安装形态都要能跑:解包/安装的 app.asar(裸包名可解析)
   * 与 pnpm 检出(packages/ 目录里)。**取不到就报错**,不许静默降级成"只比键名"。
   */
  const loadAdmission = async (treeRoot) => {
    const attempts = [
      '@deepseek-ai/dsh-session-format-v3-to-v4',
      new URL('./packages/session/session-format-v3-to-v4/lib/index.js', treeRoot).href,
    ]
    const errors = []
    for (const specifier of attempts) {
      try {
        const loaded = await import(specifier)
        if (typeof loaded.assertV4RowAdmission === 'function') return loaded
        errors.push(`${specifier}: 没有导出 assertV4RowAdmission`)
      } catch (error) {
        errors.push(`${specifier}: ${String(error?.message ?? error).slice(0, 80)}`)
      }
    }
    throw new Error(`拿不到宿主的 v4 准入校验 —— ${errors.join(' | ')}`)
  }

  let noticeOk = false
  let noticeWhy = ''
  try {
    const treeRoot = pathToFileURL(`${process.cwd()}/`)
    const admission = await loadAdmission(treeRoot)
    /** 与 consumeEventLine 一样"从 JSON 行里解析出来":顺带证明产物是可序列化的。 */
    const admit = (message) => {
      const row = { type: 'user/message', seq: 7, time: 1, data: message }
      const decoded = JSON.parse(JSON.stringify(row))
      admission.assertV4RowAdmission(decoded)
      return decoded.data
    }
    const fresh = admit(mod.noticeMessage('正文', '摘要'))
    // 0.5.6 真的写进过会话历史的那份形态,原样拿来当反例:它必须被拒。
    const legacy = { ...fresh, source: { kind: 'plugin', plugin: 'jev-guard', form: 'notice', summary: '摘要' } }
    let legacyRejected = false
    try {
      admit(legacy)
    } catch {
      legacyRejected = true
    }
    const keysOk = Object.keys(fresh).join(',') === 'id,role,content,source'
      && Object.keys(fresh.source).join(',') === 'kind,form,summary'
    noticeOk = keysOk && legacyRejected
    noticeWhy = `keys=${Object.keys(fresh).join(',')} | source=${Object.keys(fresh.source).join(',')} | 0.5.6 旧形态被拒=${legacyRejected}`
  } catch (error) {
    noticeWhy = String(error?.message ?? error).slice(0, 200)
  }
  checks += 1
  if (!noticeOk) failures += 1
  process.stdout.write(`${noticeOk ? 'ok  ' : 'FAIL'}  notice 通过宿主的 v4 准入校验,且 0.5.6 的旧形态被拒\n      ${noticeWhy}\n`)

  // 收尾与 smoke-dsh-adapter 同规矩:先等审计队列落盘(record() 是 fire-and-forget,
  // 不等它 process.exit 会丢尾部记录),再把整个临时目录删掉。
  // 审计模块从 ROOT_URL 动态导入 —— 本文件可能被复制到临时目录里运行,相对路径在那里是无效的。
  try {
    const audit = await import(`${ROOT_URL}/lib/audit.js`)
    await audit.flush()
  } catch {
    // 清理失败不该改变测试结论
  }
  await rm(SANDBOX, { recursive: true, force: true }).catch(() => {})

  process.stdout.write(`\n${failures === 0 ? `全部通过(${checks} 组断言)` : `${failures} 组失败 / 共 ${checks} 组`}\n`)

  // **不要**改成 `process.exit(code)`。联网用例跑完后进程里还留着 undici 的 keep-alive
  // socket(以及一个未决的 fs 请求);Windows 上在这个时刻强退会撞进 libuv 的
  // `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 76`,
  // 进程以 0xC0000409 abort,退出码从 0 变成 -1073740791 —— 一次"全部通过"被报成失败
  // (2026-09-30 实测,连跑两次都复现)。设 `exitCode` 让事件循环自然排空即可:同一份用例
  // 自然退出的实测耗时约 1.0s,退出码 0,连跑三次稳定。
  process.exitCode = failures === 0 ? 0 : 1
}

await main()
