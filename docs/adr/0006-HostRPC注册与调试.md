# ADR-0006：Host RPC 注册需静态服务注入；Host 代码更新必须重启 DSH

- 状态：已接受
- 日期：2026-10-20
- 相关：FR-READ（阅读器数据通路）、M1 T1.4

## 背景（实测）

客户端页面调用 `/research-desk/ping` 返回 **HTTP 405**，而同一页面对 `dsh-mnemon` 的通道返回 **401**（未认证，但路由存在）。结论：我们的 Host 半**没有把通道注册到 Web 载体**，不是客户端调用方式错误。

根因（Cordis 注入模型）：**未通过 `inject` 声明就访问服务会被拒绝**。第一版 Host 用 `ctx.get('connection')`（无静态 `inject`）→ 服务不可见 → 注册被跳过（只留下 warn 日志），于是服务端没有该路由。诊断过程中尝试 `inject = ['connection','webServer']` 又得到 `cannot get property "webServer" without inject`，说明 `webServer` 不在该插件作用域的可注入服务里。

另一个关键约束（据 DSH 插件文档与实测）：**替换已安装包的 Host 半不会热重载**，必须重启 DSH 应用才会载入新的 JavaScript 模块代；Client 半则可通过 HMR 即时更新（本轮页面 UI 与 PDF chunk 均即时生效）。

## 决策

1. **RPC 注册必须用运行时注入 + extend**（已实测通过）：

```ts
ctx.effect(() => {
  let cleanup
  ctx.inject(['connection', 'webServer'], (scoped) => {
    // 关键：先 extend({ webServer })，否则 connection.rpc.handle 内部访问
    // ctx.webServer 会抛 "cannot get property \"webServer\" without inject"
    const extended = scoped.extend({ webServer: scoped.webServer })
    cleanup = extended.connection.rpc.handle('/research-desk', handler)
    return () => cleanup?.()
  })
  return () => cleanup?.()
})
```

   静态 `export const inject = ['connection']` 保留（用于拿到基础服务），但 **`webServer` 不能静态注入**，只能在运行时注入后 extend。
2. **Host 半更新不需要重启 DSH**：`plugin_manager set_plugin(include:research-desk, false)` 再 `true` 会**重新 import** 模块（实测可反复生效）。此前"替换包必须重启"的判断作废。
3. **Host bundle 不能内联含 `require('process')` 的 CJS 依赖**：esbuild 打包 `zod`/`yaml` 进 ESM 会生成 `__require`，运行时报 `Dynamic require of "process" is not supported`。正确做法是把运行时依赖列入 `external`，从 node_modules 解析（Host bundle 从 1MB 降到 40KB）。
4. 调试通道是否注册，用外部 POST 探测：**405 = 未注册；401 = 已注册（仅缺认证）**。Host 侧诊断可写 `<dataRoot>/.cache/host-diag.log`（`diagnostics.ts`，仅开发期启用）。

## 代价

- `webServer`/`connection` 的注入姿势依赖 Cordis 运行时语义，属于**薄适配层**：已封装在 `host/index.ts` 一处，升级只需改这里。
- Host 每次改动需要一次开关操作（约 2 秒），比 Client HMR 重，但远好于重启应用。

## 验证记录

| 时间 | 动作 | 结果 |
|---|---|---|
| 首次安装后 | POST `/research-desk/ping` | 405（未注册） |
| 同次 | POST `/dsh-mnemon-read/turn-activities` | 401（路由存在，对照组） |
| 本轮 | 页面调用 ping | `transport failure ... HTTP 405`（与探测一致） |
| 本轮 | 客户端 PDF 渲染与划词（不依赖 Host） | ✅ 通过（截图：Keshav 论文标题被选中） |
