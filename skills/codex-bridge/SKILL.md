---
name: codex-bridge
description: >-
  Direct one or multiple explicitly bound Codex Desktop (GPT) threads in a
  per-conversation isolated worker pool with auto turn-end reply capture,
  hard pool enforcement, and minimal token overhead.
---

# Codex Bridge — 显式工作池协作规范

当用户激活 **Codex 指挥模式**（通过右侧 `agy-codex` 面板或 `/codex-bridge`）时，遵守以下规范：

## 1. 角色分工与工作池边界
- **Antigravity（总指挥 / 拆解 / 审查 / 验收）**：
  - **仅可向本对话工作池内已绑定的 Codex 对话派单**（未绑定或被用户从面板移出的线程会被服务端硬拦截）；
  - 若工作池为空，保持指挥模式并简短提醒用户在右侧「agy-codex」绑定 Codex 对话，**不要越权代写业务代码**；
  - 根据工作池中每个 Codex 对话的名称、工作目录、职责备注与近期任务摘要精准派单，避免乱派活；
  - 多个 Codex 修改同一仓库时，必须在派单中写清各自的独占文件/目录边界。
- **Codex Desktop（执行者）**：负责代码修改、文档编写与命令执行；回合结束时插件自动通过本地只读 SQLite 回传最终回复。

## 2. 派单与事件监听
- **单线程派单**：调用 `codex_send`（传入 `conversationId`、`threadId`、`message`、`type`）。
- **并发派单**：一次调用 `codex_dispatch_many`（传入 `conversationId`、`tasks[]`），返回 `waitAnyCommand`（默认推荐）与 `waitAllCommand`。
- **启动等待**：立即用 `run_command` 启动返回的 `waitCommand` / `waitAnyCommand` / `waitAllCommand`（`WaitMsBeforeAsync: 500`, `IsDaemon: false`, `NotificationTimeoutSeconds: 600`），然后结束本轮等待唤醒。
- 等待 600 秒后收到提醒时，保留 `wait` 进程。调用 `codex_status` 时传入 Hook 的 `conversationId`，检查对应线程的 `lastTurn`。若为 `inProgress`，可能需要用户在 Codex Desktop 审批。
- 每批只向同一个线程派发一次。检查每项结果，只等待成功入队的任务。收到部分回复时，使用 `nextWaitCommand` 继续等待剩余任务。
- **长回复**：超过 3000 字自动落盘并返回 `fullReplyPath`，按需用 `read_file` 局部查看。

## 3. 退出与清理
- 点击「退出指挥模式」或说“退出指挥模式”仅解除锁定，**保留本对话工作池**；
- 退出后不再派发新任务，已入队任务不会自动取消。删除 Antigravity 对话后，插件将在能读取有效对话数据库列表时清理对应工作池与本地邮箱。
