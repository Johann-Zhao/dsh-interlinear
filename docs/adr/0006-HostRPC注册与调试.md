# ADR-0006：Host RPC 注册需静态服务注入；Host 代码更新必须重启 DSH

- 状态：已接受
- 日期：2026-10-20
- 相关：FR-READ（阅读器数据通路）、M1 T1.4

## 背景（实测）

客户端页面调用 `/research-desk/ping` 返回 **HTTP 405**，而同一页面对 `dsh-mnemon` 的通道返回 **401**（未认证，但路由存在）。结论：我们的 Host 半**没有把通道注册到 Web 载体**，不是客户端调用方式错误。

根因（Cordis 注入模型）：**未通过 `inject` 声明就访问服务会被拒绝**。第一版 Host 用 `ctx.get('connection')`（无静态 `inject`）→ 服务不可见 → 注册被跳过（只留下 warn 日志），于是服务端没有该路由。诊断过程中尝试 `inject = ['connection','webServer']` 又得到 `cannot get property "webServer" without inject`，说明 `webServer` 不在该插件作用域的可注入服务里。

另一个关键约束（据 DSH 插件文档与实测）：**替换已安装包的 Host 半不会热重载**，必须重启 DSH 应用才会载入新的 JavaScript 模块代；Client 半则可通过 HMR 即时更新（本轮页面 UI 与 PDF chunk 均即时生效）。

## 决策

1. Host 半声明 `export const inject = ['connection']`，在 `apply` 中通过 `ctx.get('connection')` 注册 `connection.rpc.handle(RPC_CHANNEL, handler)`；注册放在 `ctx.effect(...)` 里以便随插件卸载回收。
2. **不使用** `webServer` 静态注入（实测该服务在此作用域不可注入；需要 Web 路由时改用 `webServer.register` 的运行时注入，另立 ADR）。
3. 每次 Host 代码改动后，验收流程固定为：`build` → `plugin_manager remove_bundle + install_bundle` → **重启 DSH** → 探测通道（见下）→ 打开页面验证。
4. 调试通道是否注册，用外部 POST 探测区分（无需登录态）：
   - `POST /<channel>/<endpoint>` 返回 **401** = 路由已注册、仅缺认证；
   - 返回 **405** = 路由未注册（落到 Web 服务器的默认处理器）。

## 代价

- Host 迭代比 Client 慢（每次需要一次应用重启）。
- 为降低重启成本：Client 半优先完成可独立验证的部分；Host 逻辑先用 Vitest 覆盖（本轮解析器/绑定器已在真实论文上通过），再靠一次重启做端到端验收。

## 验证记录

| 时间 | 动作 | 结果 |
|---|---|---|
| 首次安装后 | POST `/research-desk/ping` | 405（未注册） |
| 同次 | POST `/dsh-mnemon-read/turn-activities` | 401（路由存在，对照组） |
| 本轮 | 页面调用 ping | `transport failure ... HTTP 405`（与探测一致） |
| 本轮 | 客户端 PDF 渲染与划词（不依赖 Host） | ✅ 通过（截图：Keshav 论文标题被选中） |
