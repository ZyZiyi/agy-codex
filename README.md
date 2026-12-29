# agy-codex

**中文** | [English](./README_EN.md)

**让 Antigravity 当总指挥，直接调度一个或多个 Codex Desktop 线程并发干活。**

平时同时开着 Antigravity 和好几个 Codex Desktop 对话，来回拆任务、复制上下文、盯进度非常累。装上 `agy-codex` 后，你可以把几个 Codex 对话绑定到当前 Antigravity 对话的**工作池**里，并给每个线程贴上分工标签（比如「后端接口」「单元测试」「前端页面」）。

之后你只需要把需求交给 Antigravity——**它负责拆单、并发派活、等结果自动回传并统一审查验收；具体的改代码和跑命令交给 Codex 去执行。**

---

## 核心特性

- **一拖多并发协作**：一个 Antigravity 对话可绑定多个 Codex Desktop 线程，单次支持最多 12 个线程并发派单。
- **分工清晰，不易派错活**：支持给每个线程备注职责，面板会自动读取对应对话的标题和工作目录；多人改同一仓库时明确各自文件边界。
- **结果自动回传**：Codex 跑完回合后，最终回复会自动回到 Antigravity，不用手动复制粘贴；超长回复自动存为本地文件按需查看，省上下文。
- **对话级隔离 + 可视化面板**：每个 Antigravity 对话拥有独立工作池，未绑定或已移出的 Codex 不会被误派；在侧边面板即可实时查看运行状态、排队数与收发记录。

### 实际用起来什么样？

在面板里绑定两个 Codex 对话，分别备注「后端接口」和「集成测试」，然后直接对 Antigravity 说：

> 让后端线程补齐分页参数校验，测试线程只改测试目录。等两边完成后，检查实现和测试对空页的处理是否一致。

Antigravity 会自动拆分任务并同时派发给两个 Codex，等两边完成后直接拉回结果帮你核对验收。

---

## 快速安装

### 1. 环境准备

开始前，请确认本机已满足以下条件：

- **Antigravity**：支持本地插件、PreInvocation Hook 和 MCP Apps 面板。
- **Node.js**：`22.13` 或更高版本（推荐 `24 LTS`，安装时保留 `npm`）。
- **Codex Desktop**：已登录，且本机 `codex` CLI 支持 `queue` 子命令。

打开终端执行下面三条命令自检（前两条应输出版本号，第三条帮助信息中应包含 `--thread` 和 `--message`）：

```sh
node --version
npm --version
codex queue --help
```

> **提示**：Windows 下如果终端找不到 `codex`，但已经安装了 Codex Desktop，插件也会自动尝试寻找桌面端自带的可执行文件；如果仍未识别，可参考下方[环境变量配置](#环境变量配置)手动指定 `CODEX_BIN`。

### 2. 放入插件目录

下载 `agy-codex-source.zip`（或在 GitHub 仓库点击 **Code → Download ZIP**）并解压。找到**直接包含 `plugin.json`** 的那个文件夹，将其重命名为 `agy-codex`，放入对应系统的插件目录：

| 系统 | 插件放置路径 |
| --- | --- |
| **Windows** | `%USERPROFILE%\.gemini\config\plugins\agy-codex\` |
| **macOS / Linux** | `~/.gemini/config/plugins/agy-codex/` |

- Windows 用户可以直接把 `%USERPROFILE%\.gemini\config\plugins` 粘贴到资源管理器地址栏快速进入（目录不存在则手动新建）。
- 放好后请确认路径结尾是 `plugins/agy-codex/plugin.json`，不要多套一层解压文件夹。

> **旧版用户注意**：如果你之前装过旧版指挥台插件，请先在 Antigravity 里停用旧版，避免两个 Hook 同时响应 `/codex-bridge`。新版使用独立的数据目录，不会自动迁移旧工作池，安装后重新绑定一次即可。

### 3. 安装依赖并构建面板

在 `agy-codex` 目录（包含 `package.json`）打开终端，运行：

```sh
npm ci
npm run build:ui
```

看到 `Built minimal MCP App UI` 且生成了 `ui/dist/app.html`，就说明构建成功了。

> **Windows PowerShell 提示**：如果系统拦截了 `npm.ps1`，改用 `npm.cmd ci` 和 `npm.cmd run build:ui` 即可。

### 4. 启用并测一下连通性

1. **重启 Antigravity**，确认插件列表里的 **agy-codex** 已启用（如使用 CLI，可用 `agy plugin list` / `agy plugin enable agy-codex` 检查和开启）。
2. 打开一个具体对话，点击右侧辅助面板的 **+ → agy-codex**（或在对话框直接发「打开 agy-codex」）。
3. 在 Codex Desktop 里开一个测试对话，复制它的 **Thread ID**（完整 UUID），粘贴到面板的 **Codex Thread ID** 输入框，点击 **+ 绑定到工作池**。
4. 面板显示绑定成功后，在 Antigravity 里发一句测试消息（会消耗少量模型额度）：

> 请向刚绑定的 Codex 线程派发一条测试消息，要求它只回复“连接成功”，不要修改文件或执行命令。收到回复后告诉我结果。

如果 Codex Desktop 收到了任务，且 Antigravity 顺利收到回复，说明整个链路已经打通！

---

## 日常使用指南

### 绑定与追加 Codex 线程

- **首次绑定当前对话**：在具体对话中打开侧边面板，填入 Codex 的完整 Thread ID（可选填「职责分工」和「首轮任务」），点击 **+ 绑定到工作池**，当前对话会自动进入指挥模式。
- **静默追加更多线程**：如果当前已有工作池，在「**绑定目标**」下拉框里选中目标工作池，留空「首轮任务」后点击绑定，即可直接把新线程加进去，不占用对话轮次。
- **快捷命令绑定**：也可以直接在聊天框输入 `/codex-bridge <线程UUID>` 快速绑定并启动；一次绑定多个线程时用英文逗号隔开（不要加空格），例如：
  ```text
  /codex-bridge <UUID1>,<UUID2>
  ```

### 并发派单小贴士

- 单次批量派单最多支持 **12 个线程**，每个线程同一批只接收一个任务。
- 当多个 Codex 同时操作**同一个代码仓库**时，建议在需求里顺手交代清楚各自的修改范围（比如“后端只改 `api/`，测试只改 `tests/`”），避免互相覆盖文件。

### 暂停、恢复与移出线程

- **暂停指挥**：点击面板上的 **退出指挥模式**，或直接对 Antigravity 说「退出指挥模式」。退出后恢复正常对话，**已绑定的工作池会完整保留**。
- **恢复指挥**：随时发一句 `/codex-bridge`，或在面板点击 **当前对话进入指挥模式** 即可无缝继续。
- **移出某个线程**：在工作池列表点击对应线程右侧的 **× 移出**，之后不会再给它派发新任务。
- **注意**：退出模式或移出线程只停止新派单，**不会**强行中止已经发给 Codex 正在执行中的任务。

### 清理记录与工作池

- **清空全部收发记录**：只清理面板里展示的历史收发记录，保留工作池绑定。
- **清空此工作池**：删除该对话的绑定关系和本地消息缓存（建议先等该池正在执行的任务结束后再清理）。
- 以上操作都**不会删除 Codex Desktop 里的原始对话**。此外，当你在 Antigravity 中删除某个对话后，插件也会自动清理对应的废弃工作池。

---

## 常见问题排查

| 遇到的问题 | 排查与解决办法 |
| --- | --- |
| **插件列表找不到 agy-codex** | 检查目录层级是否为 `plugins/agy-codex/plugin.json`，确认已启用并重启 Antigravity。 |
| **面板提示“尚未构建”** | 在插件目录执行 `npm ci` 和 `npm run build:ui`，确认 `ui/dist/app.html` 已生成。 |
| **状态栏提示 CLI 未就绪** | 在终端跑一次 `codex queue --help` 检查版本。如果本机装了多个 Codex，把环境变量 `CODEX_BIN` 指向支持 `queue` 的可执行文件，再重启 Antigravity。 |
| **任务已发出，但一直没收到回复** | 1. 确认 Codex Desktop 正在运行；<br>2. 去 Codex Desktop 看一下该线程是不是卡在**等待手动审批**；<br>3. 检查面板顶部状态栏是否显示 **自动回传就绪**。 |
| **无法绑定到当前对话** | 请从具体对话的右侧辅助栏（`+ → agy-codex`）打开面板，而不是全局视图；确认粘贴的是完整 UUID，并检查自定义 `PLUGIN_DATA` 配置是否一致。 |

---

## 进阶配置与安全说明

### 环境变量配置

绝大多数情况下无需额外配置，仅在路径非默认或 CLI 检测失败时按需设置：

| 环境变量 | 说明 |
| --- | --- |
| `CODEX_BIN` | 自动检测失败或默认 CLI 不支持 `queue` 时，手动指定可执行文件的完整路径 |
| `CODEX_HOME` | Codex 数据目录不在默认的 `~/.codex` 时指定 |
| `AGY_CONVERSATIONS_DIR` | Antigravity 对话数据库目录不在默认的 `~/.gemini/antigravity/conversations` 时指定 |
| `PLUGIN_DATA` | 自定义插件本地数据目录（请确保 Hook、MCP 服务与 CLI 指向同一目录，且位于代码仓库外） |

### 本地数据与安全边界

- **执行权限**：发给 Codex 的任务会在对应线程的工作目录与 Codex 自身权限下执行。请只绑定可信线程，不要在任务文本里直接粘贴密钥或凭据。
- **本地存储**：插件数据默认存放在宿主分配的 `PLUGIN_DATA`（未指定时为 `~/.gemini/antigravity/plugin_data/agy-codex/`），包含工作池配置（`sessions.json`）及各对话的本地消息邮箱（`mailboxes/<conversationId>/`）。
- **本机通信**：自动回传服务仅监听本机回环地址 `127.0.0.1` 的临时端口，请在可信的本机环境中使用。

<details>
<summary><strong>开发者与底层参考（MCP 工具、CLI 手动回传与测试命令）</strong></summary>

#### 暴露的 MCP 工具

| 工具名 | 说明 |
| --- | --- |
| `open_agy_codex` | 打开管理面板（支持预填 `threadId`） |
| `codex_send` | 向当前工作池内的单个已绑定线程派单，返回异步等待命令 `waitCommand` |
| `codex_dispatch_many` | 批量并发派单（最多 12 个线程），返回等待任一或全部回复的命令 |
| `codex_status` | 查看当前工作池状态、队列及各线程进度 |

- 派单和状态工具均强制校验 Hook 提供的 `conversationId`，不会跨对话串池。
- 等待进程结合本机 HTTP、文件事件与只读 SQLite 自动接收回复；超过 3000 字符的长回复会默认截断内联，完整内容保存在返回的 `fullReplyPath`。

#### 自动回传不可用时的 CLI 手动回传

自动读取依赖 Codex Desktop 的 SQLite 结构与 `queue` 命令。如遇版本差异导致自动回传不可用，可通过内置 CLI 的 `reply` 子命令手动回传（需传入 `--thread`、`--conversation-id` 和 `--in-reply-to`），运行以下命令查看完整参数：

```sh
node scripts/codex-bridge.mjs
```

#### 本地开发与校验

```sh
npm run check   # 重建面板并运行模拟环境下的单元测试（无需真实 Codex 对话）
npm audit       # 检查依赖安全
```

如安装了支持校验的 Antigravity CLI，也可在插件根目录运行清单检查（应识别到 1 个 Hook、1 个 MCP 服务、1 个技能）：

```sh
agy plugin validate . --strict
```

</details>

## 许可证

本项目采用 [MIT 许可证](./LICENSE)。
