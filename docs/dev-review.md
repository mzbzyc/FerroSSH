# FerroSSH 开发评审与优化建议

> 评审日期：2026-12-19
> 评审基线：`fd0ed16`（M0–M11 已完成，版本 0.1.0）
> 关联文档：`docs/mvp-plan.md`（模块拆解 / 里程碑 / 安全清单 / 测试矩阵）

## 1. 总体结论

项目分层清晰（`ssh-core` 纯能力层 → `ssh-cli` 验证层 / Tauri 命令层 → React 前端），安全基线（TOFU、系统钥匙串、`zeroize`、CSP、`cargo audit/deny`）与测试（39 单测 + 9 条进程内 e2e、CI 多平台）在同类项目中处于上游水平，M0–M11 功能面已经足够宽。

下一阶段的重点应从「加功能」转为：**稳定性 / 性能 → 安全细节 → 可维护性 → 发布收尾 → 界面打磨**。以下问题按优先级排列，均带代码位置，可直接转为 issue。

---

## 2. 代码问题清单

### 2.1 P0：稳定性与性能（建议下一迭代内完成）

| 编号 | 位置 | 问题 | 建议 |
|---|---|---|---|
| D1 | `apps/desktop/src-tauri/src/lib.rs:570-578`（`pump_shell`） | 每收到一个 `ChannelMsg::Data` 就立即 `B64.encode` + `app.emit("ssh://data")`，**未实现** README 中承诺的「16ms 批量合并」。`cat` 大文件、`yes`、`tail -f` 日志等场景会产生 IPC 风暴 | 在泵内做 16ms / 64KB 先到先发合并：用小缓冲累积，超阈值或定时到期后一次 emit；前端仍用 `term.write` 写入合并后的字节 |
| D2 | `apps/desktop/src/components/TerminalPane.tsx:182-217` | 每个 `TerminalPane` 都注册一份全局 `ssh://data` / `ssh://closed` / `ssh://cwd` 监听，再按 `sessionId` 过滤。开 N 个标签时每条输出事件被投递、过滤 N 次，监听器数量随标签数线性增长 | 改为模块级单例路由（如 `src/sessionBus.ts`）：全应用只注册一份监听，按 `sessionId` 查表分发给对应 term 实例；`TerminalPane` 只做注册/注销 |
| D3 | `crates/ssh-core/src/session.rs:515`（`client::Config::default()`）、`session.rs:533/565`（`TcpStream::connect`） | 没有 keepalive interval / inactivity timeout，建连没有超时。半开连接（拔网线、NAT 超时、休眠唤醒）只能等操作系统 TCP 超时，可能十几分钟；不可达主机会长时间卡在「连接中」 | `Config { keepalive_interval: Some(30s), keepalive_max: 3, inactivity_timeout: Some(...) }`；`TcpStream::connect` 用 `tokio::time::timeout` 包 10s；前端补「断线自动重连 / 一键重连」 |
| D4 | `apps/desktop/src-tauri/src/lib.rs`（各 `#[tauri::command]` 中同步调用 keyring / 文件 IO） | 异步 command 里直接执行阻塞操作（钥匙串读写、`sessions.json` / 配置文件读写），钥匙串响应慢（如 Linux Secret Service 弹解锁框）时会占住 tokio worker | 用 `tauri::async_runtime::spawn_blocking` 包装 keyring 与文件 IO；或把 `ssh_connect` 中同步部分抽成独立函数统一包一层 |

### 2.2 P1：安全细节

| 编号 | 位置 | 问题 | 建议 |
|---|---|---|---|
| D5 | `crates/ssh-core/src/known_hosts.rs:93-105`（`record`）、`lib.rs:376-380` | `HostKeyPolicy::TrustAndRecord` 无条件**追加**指纹。若调用方在指纹不匹配时仍传 `trustHostKey: true`（前端 bug 或未来改动），新指纹会被追加，`check()` 随后命中新记录，**等于绕过 mismatch 保护** | `record` 写入前先检查：该 `host:port` 已存在不同指纹时直接返回错误（绝不覆盖/追加冲突记录）；前端只在 `HostKeyUnknown` 路径传 `trustHostKey`，mismatch 路径禁用该选项 |
| D6 | `crates/ssh-core/src/known_hosts.rs:1-8, 63-66` | 自研格式 `host:port SHA256:...` 与 OpenSSH `~/.ssh/known_hosts` 不兼容（缺密钥类型、`[host]:port`、hashed host），老用户切换到 FerroSSH 需重新确认所有主机，也无法复用系统已信任的条目 | 至少支持**只读**解析 OpenSSH 格式（含 `[host]:port`、`|1|` 哈希主机名）；写入保持自有格式，避免破坏系统文件 |
| D7 | `crates/ssh-core/src/secrets.rs:17-19` | 钥匙串条目键是 `user@host:port`，同一主机不同会话配置共享同一个密码，改一个等于改全部；多个配置想用不同密码时无法表达 | 条目键改为包含 `profileId`（或 `user@host:port#profileId`），无 profile 的手动连接仍回退旧键，保持兼容 |
| D8 | `crates/ssh-core/src/config.rs`（`config_dir`） | 配置目录在 Unix 上未显式收紧权限（默认受 umask 影响），`sessions.json`、`state.json` 含主机与用户名信息 | Unix 下创建目录后 `set_permissions(0o700)`，文件 `0o600` |
| D9 | `crates/ssh-cli/src/main.rs`（`--password` / `--passphrase`） | 明文密码进入进程命令行，可被同机其他用户通过进程列表看到，也会写入 shell 历史 | 默认禁用该参数或改为从 stdin / 环境变量读取（`FERROSSH_PASSWORD` 等），仅保留 `--insecure` 下允许命令行传入 |

### 2.3 P2：可维护性

| 编号 | 位置 | 问题 | 建议 |
|---|---|---|---|
| D10 | `apps/desktop/src/App.tsx`（2743 行）、`SftpPanel.tsx`（1276 行）、`styles.css`（2683 行）、`src-tauri/src/lib.rs`（1475 行） | 单文件过大，状态与副作用高度集中，改动回归面大 | `lib.rs` 按域拆 `commands/{ssh,sftp,forward,profile,config}.rs`；`App.tsx` 抽 `hooks/useConfig`、`useTabs`、`useCommands`、`useWorkspaces`、`useTasks`，或引入 zustand 做轻量 store；`SftpPanel` 拆本地栏 / 远端栏 / 右键菜单 / 传输逻辑；CSS 按组件拆分 |
| D11 | `apps/desktop/package.json` | 前端仓库内**零自动化测试**（无 vitest / playwright；此前的 CDP 验证为临时脚本）。`cwd.ts`、`fuzzy.ts`、`keybindings.ts`、`settings.ts`、`colors.ts` 均为纯函数 | 引入 vitest，先覆盖 5 个纯函数模块（约 1 天工作量）；再补 1–2 条 WebDriver 冒烟（启动、连接弹窗、打开 SFTP） |
| D12 | `apps/desktop/src/App.tsx` | 无 React ErrorBoundary，任一组件渲染抛错整窗白屏 | 顶层与各弹窗加 ErrorBoundary，降级为可恢复提示 |
| D13 | `apps/desktop/src-tauri/src/lib.rs:1362-1389` | 配置热加载靠 900ms 轮询整个配置目录签名，持续扫描磁盘且延迟最高约 1s | 用 `notify` crate 做文件系统事件监听（带防抖），保留轮询作兜底 |
| D14 | `apps/desktop/src/styles.css` | 字号碎片化：12px ×45、11px ×38、10px ×12、10.5px ×7、9px ×3，共 11 种字号；10–11px 在 Windows 125%/150% 缩放下偏小 | 建立字号 token（如 `--fs-xs: 11px / --fs-sm: 12px / --fs-md: 13px`），统一为 4–5 档 |

---

## 3. 界面与交互优化建议

> 现状：深/浅双主题 + 6 套终端配色、双栏 SFTP、分组树侧栏、命令面板、通知中心、快捷键自定义均已具备，功能密度高。主要提升空间在**一致性、可访问性、信息层级与反馈**，而非推倒重来。

### 3.1 视觉规范与主题

| 编号 | 现状 | 建议 |
|---|---|---|
| U1 | 字号 11 种且含 10.5/11.5/12.5px 半像素值（`styles.css`）；基础字号 13px，但 10–11px 用量最多 | 收敛为 4–5 档字号 token；正文最小 12px，辅助信息最小 11px，删除 9–10px 与半像素字号 |
| U2 | 浅色主题 `--muted: #64748b` 在 `--panel-2: #eef2f7` 上对比度约 **4.3:1**，10–11px 小字低于 WCAG AA 4.5:1 | 浅色 muted 加深至约 `#526074`（对 `#eef2f7` 约 5.3:1）；状态色（ok/warn/danger）同步复核 |
| U3 | 圆角/阴影/间距多为字面量（`--radius` 仅一处 token） | 补齐 `--space-1..6`、`--shadow-sm/md`、`--focus-ring` 等 token，深/浅主题各一份，减少后续主题适配漏改 |
| U4 | 图标混用文本符号 `× ▾ ▸ ✎ ⚙`（`App.tsx:2145/2161`、`SessionSidebar.tsx:260/272/291/403`、`SftpPanel.tsx:1061/1073`、`TerminalPane.tsx:493`），不同字体/DPI 下渲染大小与基线不一致 | 引入统一图标集（`lucide-react` 或内联 SVG 组件），固定 14/16px 两档；`×` 类按钮补 `aria-label` |
| U5 | 自定义主题已有导入（`SettingsDialog`），但没有可视化编辑 | 二期可加「主题编辑器」：取色器修改 8 个语义色变量 + 实时预览 + 导出 JSON |

### 3.2 布局与信息架构

| 编号 | 现状 | 建议 |
|---|---|---|
| U6 | 工具栏 6 个文字开关（分屏 / 广播 / 片段 / 转发 / SFTP / 命令，`App.tsx:2165-2216`）平铺在标签栏右侧，功能属性不同却同级排列，且快捷键只藏在 `title` 里 | 按语义分组：视图（分屏、SFTP）｜会话工具（广播、片段、转发）｜全局（命令面板）；组间加分隔线；有快捷键的在 `title` 中附带（如 `分屏 (Ctrl+Shift+D)`） |
| U7 | 窗口尺寸/位置不记忆（`tauri.conf.json` 固定 1280×800，无 window-state 插件）；侧栏宽度却持久化 | 接入 `tauri-plugin-window-state` 记忆窗口大小、位置、最大化状态 |
| U8 | 分屏固定 50/50（`.terminals.split` 下两栏 `flex: 1 1 0`，`styles.css:474-490`），不能拖动比例，也看不出哪一栏有焦点 | 中间加可拖动分隔条（双击复位 50/50）；聚焦面板加 1px 强调色描边或标签高亮 |
| U9 | 状态栏主机密钥指纹藏在 `title` tooltip（`App.tsx:2431`） | 点击指纹弹出详情卡：完整 SHA256、算法、来源（known_hosts 行号）、复制按钮、查看/编辑 known_hosts 入口 |
| U10 | 侧栏 280px 内同时承载：品牌、搜索、我的会话（分组树 + 颜色点 + 编辑/删除按钮）、SSH 配置主机、导入/导出、设置；会话项操作按钮常驻显示 | 操作按钮改为 hover/focus 才显示，减少视觉噪音；主机行右侧加连接状态点（未连接/连接中/已连接/已断开）；「SSH 配置」分区可折叠并记忆 |
| U11 | 首次启动空状态只有一句提示和「新建连接」按钮（`App.tsx:2389-2396`） | 空状态增加引导动作：「从 ~/.ssh/config 选择主机」「导入 MobaXterm」「查看快捷键 (F1)」，降低首次使用门槛 |

### 3.3 弹窗、菜单与反馈一致性

| 编号 | 现状 | 建议 |
|---|---|---|
| U12 | 6 个弹窗中只有 `CommandPalette` / `KeybindingsDialog` / `PromptDialog` / `QuickOpen` 处理 `Escape`；`ConnectDialog`、`SettingsDialog`、`ForwardDialog`、`WorkspaceDialog`、`ExportDialog`、`HostKeyDialog` 均无 Esc 关闭，也无焦点圈闭（仅 3 处 `autoFocus`），点击遮罩直接取消（`ConnectDialog.tsx:93`） | 抽公共 `<Modal>`：Esc 关闭、焦点圈闭（Tab 循环）、打开时聚焦首个输入/主按钮、关闭后焦点归还触发元素、`role="dialog" aria-modal="true" aria-labelledby`；对「连接中/导入中」等有副作用的场景禁用遮罩关闭 |
| U13 | 右键菜单、工具栏下拉为自定义 `div`，未见 `role="menu"` / 方向键导航 | 统一菜单组件：`role="menu"/"menuitem"`、上下键移动、Enter 触发、Esc 关闭、超出视口自动翻转 |
| U14 | 长任务反馈分散：连接按钮无统一 busy 态、SFTP 传输只有单文件进度条、通知中心被动记录 | ① 主操作按钮统一 `loading` 态（禁用 + 旋转图标）；② SFTP 增加底部「传输中心」：队列列表、进度汇总、暂停/取消/重试、完成后可打开所在目录；③ 状态栏显示传输中任务数 |
| U15 | 删除、递归删除等破坏性操作使用 `PromptDialog` 文本确认（各弹窗风格不一） | 统一危险操作确认组件：危险色主按钮、明确对象路径、递归删除显示条目数（已有）+ 不可撤销提示 |

### 3.4 可访问性

| 编号 | 现状 | 建议 |
|---|---|---|
| U16 | 全项目 `aria-*` / `role` 仅 26 处；`styles.css` 中 `:focus-visible` 只有 1 条规则 | 补全局 `:focus-visible` 焦点环（`--focus-ring`，深浅主题均可见）；纯图标按钮补 `aria-label`；开关类按钮统一 `aria-pressed`（SFTP 跟随开关已做，可推广到分屏/广播/片段/转发） |
| U17 | 大量 11px 辅助文字 + 部分 `--muted` 对比度不足 | 见 U1/U2；并检查禁用态文字对比度（建议 ≥ 3:1） |
| U18 | 终端内交互（搜索条、右键、选中）对键盘用户支持有限 | 终端搜索条支持 `F3`/`Shift+F3` 跳转、显示匹配计数；SFTP 列表支持方向键移动选中、Enter 进入、Delete 删除 |

### 3.5 终端区体验

| 编号 | 现状 | 建议 |
|---|---|---|
| U19 | 标签标题为 `user@host` 或会话名，状态仅靠小圆点颜色区分 | 标签增加状态语义：连接中脉冲动画、已断开灰显 + 重连图标；hover 显示完整 `user@host:port`、cwd、指纹短码 |
| U20 | 终端字体固定（`--font-mono` 回退链），不可在设置中更换 | 设置增加「终端字体」下拉（读取系统等宽字体候选 + 自定义输入）与行高选项；与字号一起即时预览 |
| U21 | 粘贴多行命令无确认，`Ctrl+Shift+V` 直接写入 | 多行/含换行粘贴时弹轻量确认（可勾选「不再提示」），防止误执行危险命令 |
| U22 | 断线后仅显示 `[连接已关闭]` 文本 | 断线时在终端上方显示非侵入式横幅：「连接已断开 · 原因 · 重连 / 关闭」，保留滚动缓冲便于查看断开前输出 |

### 3.6 SFTP 面板

| 编号 | 现状 | 建议 |
|---|---|---|
| U23 | 无传输队列（`SftpPanel.tsx` 中无队列/暂停概念），多文件上传下载只能逐个看进度 | 同 U14 的传输中心；支持拖拽多个文件排队、冲突策略（覆盖/跳过/重命名/全部应用）、失败重试 |
| U24 | 双栏模式下本地侧能力弱于远端侧（无右键菜单、无多选批量操作） | 本地侧对齐远端侧：右键菜单（上传、新建文件夹、删除、在资源管理器打开）、多选、拖拽上传 |
| U25 | 文件列表仅名称/大小/权限/时间，缺类型图标与排序 | 目录/文件/链接用不同图标；列头点击排序（名称/大小/时间）；长文件名中间省略并 hover 显示全名 |
| U26 | 路径面包屑可点击（已有），但无路径输入框 | 面包屑旁加「编辑路径」按钮（`Ctrl+L`）切换为可输入路径，支持 `~` 与粘贴路径直达 |

### 3.7 设置与个性化

| 编号 | 现状 | 建议 |
|---|---|---|
| U27 | 设置弹窗为单页滚动，分组已做（`show(...)` 过滤），但搜索/定位缺失 | 设置项增多后加左侧分类导航（外观 / 终端 / SFTP / 快捷键 / 配置）或顶部搜索框 |
| U28 | 快捷键已有可视化编辑（`KeybindingsDialog`），冲突提示与默认值恢复体验可加强 | 冲突快捷键高亮并给出一键替换；每条显示「默认值」与单条重置；支持按命令名搜索 |
| U29 | 界面文案全中文硬编码 | 若计划面向国际用户开源，提前抽 `i18n`（`zh-CN` / `en-US`），至少把菜单、弹窗、状态栏文案集中到 `locales/` |

### 3.8 窗口与跨平台

| 编号 | 现状 | 建议 |
|---|---|---|
| U30 | 仅 Windows 有打包脚本与截图验证；macOS/Linux 未验证 | CI 增加 macOS / Linux 的 `tauri build` 冒烟（至少 `cargo check` + 前端构建已在做，补 bundle 产物）；验证 Linux 下 keyring（Secret Service）弹窗体验与字体回退 |
| U31 | 高 DPI 缩放下未做专门适配（图标为文本符号，见 U4） | 图标改 SVG 后天然适配；用 100%/125%/150%/200% 缩放做一轮目视检查（侧栏宽度、弹窗、SFTP 列宽） |

---

## 4. 功能路线建议（按用户价值排序）

| 优先级 | 方向 | 内容 |
|---|---|---|
| P0 | 发布收尾 | Windows Authenticode 签名、Tauri updater、macOS/Linux 打包脚本与 CI 产物、版本号语义化（当前 0.1.0） |
| P1 | 传输 | SFTP 断点续传（当前覆盖写）、整目录递归上传、传输队列 / 暂停 / 限速 |
| P1 | 认证 | `keyboard-interactive`（大量生产机需要 OTP/2FA）、FIDO2 `sk-ssh`、跳板机加密私钥的口令交互入口、agent forwarding |
| P1 | 兼容 | `~/.ssh/config` 主机一键转存为「我的会话」；`known_hosts` 兼容 OpenSSH 只读解析 |
| P2 | 体验 | 会话断开自动重连、标签会话分组 / 最近关闭恢复、自定义主题可视化编辑、i18n |

---

## 5. 建议排期

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **第 1 步（稳定性）** ✅ | D1 输出批量合并、D2 事件单例路由、D3 keepalive + 建连超时 + 重连、D5 `TrustAndRecord` 防覆盖 | `cat` 10MB 日志不卡顿（CPU/事件数明显下降）；拔网线 30s 内显示断开；伪造 mismatch 后传 `trustHostKey` 被拒绝并有单测 |
| **第 2 步（可维护性）** ✅ | D11 vitest 覆盖纯函数 ✅、D12 ErrorBoundary ✅、D4 `spawn_blocking` ✅（钥匙串 / 会话文件 / `config_load`）、D10 前端纯函数抽离 `appModel.ts` ✅（App.tsx 2746 → 1167 行；前端拆出 `TopBar` / `StatusBar` / `TerminalArea` / `appCommands` / `appTypes` 与 `hooks/useConfigFiles` / `useProfiles` / `useTasks` / `useWorkspaces`；Rust `lib.rs` 1475 行拆为 `state.rs` + `commands/{ssh,sftp,forward,local,profile,config,launch}.rs`） | 前端 77 条单测通过；`App.tsx` 1167 行（< 1200）；`lib.rs` 仅入口与命令注册；clippy / fmt / 前端构建全绿 |
| **第 3 步（界面打磨）** ✅ | 已做：U12 统一 `Modal`（Esc / 焦点圈闭 / 焦点归还，7 个弹窗接入）、U13 统一 `Menu`（`role=menu`、方向键 / Home / End 导航、Esc 关闭、焦点归还；分屏/片段/标签右键/标签列表/终端右键/SFTP 菜单全部接入）、U4 内联 SVG 图标集替换文本符号、U1/U2/U16 字号 token + 浅色 muted 加深 + 全局 `:focus-visible` + 开关按钮 `aria-pressed`、U6 工具栏按语义分组、U8 分屏可拖动分隔条（20%–80% 钳制、双击 / Home 复位、方向键微调、聚焦半屏描边高亮）、U9 指纹详情弹层（查看 / 复制）、U11 空状态引导、U20 终端字体族与行高设置（候选下拉 + 自定义 + 即时生效）、U21 多行粘贴确认（可勾选不再提示）、U22 断线横幅 + 重新连接、U25 SFTP 文件类型图标（文件夹 / 文件）与名称 / 大小 / 时间排序（目录优先，独立远端 / 本地排序）、U26 SFTP 路径输入（`Ctrl+L` / 编辑按钮，支持 `~` 与粘贴直达）、U27 设置左侧分类导航（外观 / 终端 / SFTP / 配置，搜索时跨分类）、U28 快捷键冲突行高亮 + 一键替换 + 显示默认值、U14 基础版（底部传输中心：所有上传 / 下载走串行队列，任务列表含方向、进度、状态，支持重试 / 移出排队 / 清除已完成，状态栏显示「传输中 N」）、U24（本地侧 Ctrl/Shift 多选、右键菜单：上传 / 打开 / 在文件管理器中显示 / 复制路径与文件名 / 新建文件夹 / 刷新 / 删除，配套 Rust 命令 `local_delete` / `local_mkdir` / `local_reveal`）、U23（冲突策略、整目录传输与队列控制：`sftpConflictPolicy` 设置项「每次询问 / 覆盖 / 跳过 / 重命名」，上传与下载前检测同名文件，`planTransfers` / `uniqueTransferName` 生成覆盖 / 跳过 / 保留扩展名的重命名计划，询问时弹窗列出冲突文件可一键选择并支持 Esc；整目录递归上传 `uploadTree.ts` 与下载 `downloadTree.ts` 纯逻辑各配 4 条单测，展开目录树、父在前创建目标目录、空目录保留、按目录标记冲突、深度上限 16，上传支持「上传文件夹」/ 拖拽文件夹 / 双栏选中目录，下载支持远端目录右键「下载目录」，传输前通过 `prepare` 回调创建远端或本地目录；取消运行中任务：`sftp_upload` / `sftp_download` 新增可选 `transferId`，新增 `sftp_cancel` 命令与 `AppState.transfers` 取消标志表，`TransferControl` 在每块读写前后检查取消标志并返回「传输已取消」，前端任务状态新增 `cancelled` 与取消按钮、可重试；限速：`TransferControl.rate_limit` + `Throttle` 按累计字节数控制平均速率，设置新增 `sftpRateLimitKB`（0–102400 KB/s，0 不限速）；设置 → SFTP 增加「同名文件处理」分段控件与「传输限速」输入框）。U29（i18n 预留：`locales/zh-CN.ts` / `en-US.ts` 字典、`i18n.ts` 运行时 `t()` / `setLanguage` / `useI18n`，设置新增「界面语言：跟随系统 / 简体中文 / English」，主界面、全部弹窗、命令面板与通知文案已抽取；`SftpPanel` 文案后续补抽）、U30（CI 新增 `bundle` 冒烟：Ubuntu deb / macOS app / Windows nsis；新增 `scripts/package-macos.sh`、`scripts/package-linux.sh`） | 6 个弹窗均支持 Esc 与焦点圈闭；无文本符号图标；浅色 muted 对比度 ≥ 4.5:1；分屏可拖动且聚焦可见 |
| **第 4 步（发布与安全）** ✅ | D6 known_hosts 兼容、D7 钥匙串键、D8 目录权限、D9 CLI 凭据、Tauri updater（公钥 / 端点 / 设置页检查更新 / 启动静默检查）、签名配置（Windows 证书指纹 overlay、macOS 签名与公证 Secrets、Release 工作流）、跨平台打包 | 能读取既有 `~/.ssh/known_hosts` 并免确认连接；CI 产出三平台安装包；updater 可检测新版本；签名与发布密钥流程见 `docs/release.md`（占位 updater 公钥需发布前替换） |

---

## 6. 验证与验收补充

- **性能基准**：固定用例 `cat` 10MB 文本 / `yes | head -c 50M`，记录 IPC 事件数、CPU 峰值、终端写入延迟；改造 D1/D2 前后各跑一次，写入 `docs/` 或 PR 描述。
- **断线用例**：`iptables`/防火墙丢包、睡眠唤醒、远端 `kill sshd`，验证 keepalive 检测时间与重连提示。
- **安全用例**：`known_hosts` 已记录 A 指纹 → 服务端换 B → 连接必须返回 mismatch；带 `trustHostKey: true` 重试也必须失败（新增 e2e）。
- **界面回归**：100%/125%/150%/200% 缩放各截一轮主界面、连接弹窗、SFTP、设置；深浅主题各一轮。
- **前端单测**：`cwd.ts`（`resolveCdTarget` / `parseOsc7`）、`fuzzy.ts`、`keybindings.ts`（`normalizeKeyCombo` / `comboFromEvent`）、`settings.ts`（`normalizeSettings`）、`colors.ts` 优先补齐。

---

## 7. 变更记录

| 日期 | 说明 |
|---|---|
| 2026-12-19 | 首次评审：代码问题 D1–D14、界面建议 U1–U31、功能路线与排期 |
| 2026-12-19 | 完成第 1 步（稳定性）：D1（`pump_shell` 16ms/64KB 合并）、D2（`sessionBus` 单例事件路由）、D3（keepalive 10s×3、建连/握手 10s 超时、断线横幅 + 重新连接）、D5（`record` 拒绝冲突指纹 + `TrustAndRecord` 遇 mismatch 仍拒绝）；补 known_hosts 单测与 e2e |
| 2026-12-19 | 完成第 2 步（可维护性，部分）：D11（vitest + 49 条单测，CI 增加 `npm test`）、D12（`ErrorBoundary` 包裹根节点）、D4（`ssh_connect` 钥匙串读写、`ssh_forget_password`、`session_*` 会话文件、`config_load` 改用 `spawn_blocking`）、D10 第一刀（App 层纯函数抽到 `appModel.ts`，并修正 `normalizeSettings` 对 `null` 的数值强转）；Rust 拆模块与组件级 hooks 拆分留待工具链可用后继续 |
| 2026-12-19 | 完成第 3 步（界面打磨，部分）：U12（新增 `Modal.tsx`，`ConnectDialog` / `HostKeyDialog` / `PromptDialog` / `ExportDialog` / `WorkspaceDialog` / `ForwardDialog` / `SettingsDialog` 接入 Esc 与焦点圈闭，busy 时禁止遮罩关闭）、U4（新增 `Icon.tsx` 内联 SVG 图标，替换 `× ▾ ▸ ✎ ⚙ ↓ ↺` 文本符号）、U1/U2/U16（`--fs-xs/sm/md/lg/xl` 字号 token 收敛、浅色 `--muted` 改为 `#526074`、全局 `:focus-visible` 焦点环、工具栏开关补 `aria-pressed`）、U6（工具栏 `.tabbar-group` 语义分组）、U9（状态栏指纹按钮 + `.fp-popover` 详情卡：完整指纹 / 复制 / 说明，支持点外部与 Esc 关闭）、U11（空状态增加导入 MobaXterm / 查看快捷键入口）、U14 部分（连接 / 导入主按钮 busy 态）、U22（断线横幅已在前一步加入）；剩余 U8 分屏拖动、U13 菜单键盘导航、U14 传输中心、U20/U21/U23–U30 见排期表 |
| 2026-12-19 | 继续完成第 3 步：U8（分屏分隔条可拖动 / 方向键 / Home 复位，比例钳制 20%–80%，新增 `clampSplitRatio` 及单测；聚焦半屏 1px 强调色描边）、U13（新增 `Menu.tsx`：`role=menu`、自动聚焦首项、方向键循环 / Home / End、Esc 与 Tab 关闭、关闭后焦点归还；分屏 / 片段 / 标签右键 / 标签列表 / 终端右键 / SFTP 菜单全部接入）、U20（`terminalFontFamily` + `terminalLineHeight` 设置、候选字体下拉 + 自定义输入、终端即时更新并 refit，补单测）、U21（多行粘贴确认弹窗：行数统计、前 8 行预览、可勾选不再提示，`Ctrl+Shift+V` 与右键粘贴均生效）、U26（SFTP 路径输入：`Ctrl+L` 或编辑按钮切换输入框，支持 `~` 展开、粘贴后回车直达）；前端 52 条单测 + 构建（78 模块）通过 |
| 2026-12-19 | 继续完成第 3 步（第二批）：U25（新增 `IconFolder` / `IconFile` 替换 DIR / FILE 文本标记；新增 `sftpSort.ts` 纯函数 + 4 条单测，远端 / 本地列表各带名称 / 大小 / 时间排序条，目录始终在前）、U27（设置弹窗改为左侧分类导航：外观 / 终端 / SFTP / 配置，终端设置独立成组，搜索时跨分类展示命中项）、U28（快捷键冲突行高亮、显示冲突命令列表与「一键替换」按钮、自定义键位旁显示默认值）；前端 56 条单测 + 构建（79 模块）通过 |
| 2026-12-19 | 继续完成第 3 步（第三批）：U24（SFTP 本地侧对齐远端侧：Ctrl / Shift 多选、右键菜单含上传 / 打开 / 在文件管理器中显示 / 复制路径与文件名 / 新建文件夹 / 刷新 / 删除；新增 Rust 命令 `local_delete` / `local_mkdir` / `local_reveal` 并注册，需在有 cargo 的机器上编译验证）、U14 基础版（新增 `transferQueue.ts` 纯函数 + 3 条单测；SFTP 底部传输中心串行执行上传 / 下载，逐任务进度与状态、单条重试 / 移出排队 / 重试失败 / 清除已完成；状态栏「传输中 N」通过 `ferrossh-transfer-count` 事件同步）；前端 59 条单测 + 构建（80 模块）通过 |
| 2026-12-19 | 继续完成第 3 步（第四批）：U23 同名文件冲突策略（`settings.ts` 新增 `SftpConflictPolicy` 与默认 `ask`、`SFTP_CONFLICT_OPTIONS` 及归一化校验；`transferQueue.ts` 新增 `planTransfers` / `uniqueTransferName` 与 3 条单测；`SftpPanel` 上传与「直接下载到目录」前检测同名文件，按策略覆盖 / 跳过 / 重命名，询问时弹出冲突确认框（列出冲突文件、覆盖 / 跳过同名 / 自动重命名 / 取消，支持 Esc），重命名保留扩展名并避开已有名称；设置 → SFTP 增加「同名文件处理」分段控件与搜索关键词）；前端 63 条单测 + 构建（80 模块）通过 |
| 2026-12-19 | 继续完成第 3 步（第五批）：U23 整目录递归上传（新增 `uploadTree.ts`：`collectUploadTree` 通过注入的本地 / 远端列目录回调展开目录树，父目录在前的远端 mkdir 列表、空目录保留、按各目标目录标记同名冲突、最大深度 16，补 4 条单测；`SftpPanel` 上传统一走该逻辑，冲突弹窗与重命名策略兼容嵌套目录，执行前依次创建远端目录；远端工具栏新增「上传文件夹」多选入口，拖拽文件夹、双栏选中目录均可递归上传；移除「仅支持上传文件」限制）；前端 67 条单测 + 构建（81 模块）通过 |
| 2026-12-19 | 继续完成第 3 步（第六批）：U23 整目录递归下载（新增 `downloadTree.ts`：`collectDownloadTree` 展开远端目录树、生成父在前的本地 mkdir 列表、空目录保留、按各本地目录标记同名冲突、深度上限 16，补 4 条单测；`SftpPanel` 远端目录右键新增「下载目录」，`runTransferPlan` / 冲突弹窗改为接收 `prepare` 回调与目录数，上传创建远端目录、下载通过 `local_mkdir` 创建本地目录，下载完成后刷新双栏本地列表；单文件直接下载复用同一刷新逻辑）；前端 71 条单测 + 构建（82 模块）通过 |
| 2026-12-19 | 继续完成第 3 步（第七批）：U23 取消运行中任务与限速（`ssh-core/src/sftp.rs` 新增 `TransferControl`（取消标志 + 限速字节/秒）、`Throttle` 与 `download_with_control` / `upload_with_control`，旧 `*_with_progress` 委托默认控制，补单测；`lib.rs` 的 `sftp_upload` / `sftp_download` 新增可选参数 `transfer_id` / `rate_limit`，新增 `sftp_cancel` 命令并在 `AppState` 维护取消标志表，传输结束后清理；前端 `api.ts` 增加 `sftpCancel` 与传输选项，`transferQueue` 增加 `cancelled` 状态与汇总字段，`SftpPanel` 运行中任务显示取消按钮、取消后状态为「已取消」且可重试，设置新增 `sftpRateLimitKB`（0–102400 KB/s，取整钳制）与「传输限速」输入框、搜索关键词；前端 72 条单测 + 构建（82 模块）通过；Rust 改动本机无工具链待验证） |
| 2026-12-19 | 收尾：修复 `e2e.rs` 中 `bad` 值移动后复用导致的编译错误；临时安装 Rust 1.100.1 GNU 工具链与 MinGW-w64 gcc 16.2.0 后完成全量验证（`cargo test -p ssh-core` 41 单测 + 9 e2e 全绿、`cargo clippy -p ssh-core -p ssh-cli --all-targets -- -D warnings`、`cargo fmt --all -- --check`、`cargo check -p ferrossh-desktop` 均通过）；新增英文版 `README.en.md` 并在中英文 README 顶部互链；重新打包产出 `ferrossh-desktop.exe`（34 MB）、NSIS（6.58 MiB）、MSI（9.98 MiB）与便携 zip（9.7 MB） |
| 2026-12-19 | 完成第 4 步安全项：D6（`known_hosts` 兼容 OpenSSH 只读解析：`host` / `[host]:port`、逗号列表、`|1|` 哈希主机名 HMAC-SHA1、`*` / `?` 通配、`@revoked` 命中即拒绝、`@cert-authority` 忽略；自有写入格式不变并收紧为 0600；补 3 条单测）、D7（钥匙串条目键纳入 profileId：`user@host:port#<profileId>`，无 profile 回退旧键；`ssh_connect` / `ssh_forget_password` / 前端 `forgetPassword` 透传 profileId；补单测）、D8（Unix 下配置目录 0700、配置 / 会话 / known_hosts 文件 0600，`ensure_private_dir` / `restrict_private_file`；补单测）、D9（CLI `--password` / `--passphrase` 默认禁用，改用 `FERROSSH_PASSWORD` / `FERROSSH_PASSPHRASE`、交互或管道输入，确需命令行传参需加 `--insecure`）；`cargo test -p ssh-core` 46 单测 + 9 e2e 全绿，clippy / fmt 通过 |
| 2026-12-19 | 完成第 2 步 D10：后端 `lib.rs` 按域拆分为 `state.rs` 与 `commands/{ssh,sftp,forward,local,profile,config,launch}.rs`（42 个 IPC 命令统一在入口注册）；前端 `App.tsx` 2718 → 1167 行，拆出 `components/{TopBar,StatusBar,TerminalArea}.tsx`、`appCommands.ts`、`appTypes.ts`、`hooks/{useConfigFiles,useProfiles,useTasks,useWorkspaces}.ts`；`cargo check -p ferrossh-desktop`、clippy、fmt 与前端 72 条单测 + 构建通过 |
| 2026-12-19 | 完成第 3 步 U29（i18n 预留）：新增 `locales/zh-CN.ts`（源语言，`MessageKey` 类型）与 `locales/en-US.ts`（编译期校验键完整）、`i18n.ts`（`normalizeLanguagePreference` / `resolveLanguage` / `setLanguage` 订阅 / `t()` 占位符插值 / `useI18n`）；`settings.json` 新增 `language: system \| zh-CN \| en-US`（默认 `system`，中文系统用简体中文，其余英文），设置 → 外观新增「界面语言」分段控件；菜单、工具栏、状态栏、终端区、侧栏、全部弹窗、命令面板、通知与错误文案改为 `t()`，命令标题与分类改用 `cmd.*` / `category.*`；新增 `i18n.test.ts` 4 条与语言设置单测；前端 77 条单测 + 构建通过；`SftpPanel` 文案待后续补抽 |
| 2026-12-19 | 完成第 4 步发布收尾与 U30：接入 `tauri-plugin-updater` / `tauri-plugin-process`（`tauri.conf.json` 配置 `plugins.updater` 占位公钥与 GitHub Releases `latest.json` 端点，capabilities 增加 `updater:default` / `process:default`）；前端新增 `updater.ts`（`checkForUpdate` / `downloadAndInstall` + `relaunch`），启动 4 秒后静默检查并在发现新版本时通知，设置 → 配置新增「软件更新」（检查更新 / 下载并安装 / 状态与错误提示）；新增 `.github/workflows/release.yml`（tag `v*` 触发三平台构建、草稿 Release、按密钥生成 overlay 配置：updater 签名产物 + Windows 证书指纹，macOS 签名与公证通过 Secrets 注入）；CI 增加 `bundle` 打包冒烟（Ubuntu deb / macOS app / Windows nsis）；新增 `scripts/package-macos.sh` 与 `scripts/package-linux.sh`；新增 `docs/release.md` 说明版本号、updater 密钥生成与清单、Windows Authenticode、macOS 签名公证与 GitHub Secrets 清单；本机验证 `cargo test` / clippy / fmt、前端 77 条单测与构建、`npm run tauri build` 重新打包 |
