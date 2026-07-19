# Yes is All you need!

> 把 Codex 的审批消息搬到独立屏幕，再用一个大按键完成授权。

## 项目背景

在使用 Codex 等 AI 编程 Agent 的过程中，权限审批仍然需要用户回到电脑前确认。
这个项目把 Codex 的审批消息发送到一块独立的 ESP32-S3 显示器上，让审批请求
脱离主屏幕也能被及时看到。

目标交互非常简单：

1. Codex 发起权限审批。
2. ESP32-S3 显示器展示审批来源、命令和原因。
3. 用户按下一个独立的大按键完成批准。

一期使用 Waveshare ESP32-S3-RLCD-4.2 的板载 `KEY` 验证完整链路；后续可以把
同样的按键协议接到独立的大按钮上。

## 一期行为

- 同时接收 Codex CLI 和 Codex Mac App 的审批消息。
- 所有来源进入同一个 FIFO 队列，屏幕一次只显示队首审批。
- 短按板载 `KEY`：批准当前操作一次。
- 按住 `KEY` 2 秒：当前审批支持时，批准本会话内的同类操作。
- 当前审批不支持会话授权时，长按不会发送任何批准。
- 审批在 3 小时后过期。
- Message Hub 重启后生成新的 `generation_id`，旧审批和旧按键输入全部失效。
- 只有通过 `codex-hw` 启动的 CLI 会话接受硬件输入。
- 屏幕协议只发送当前审批所需的工具名、命令和原因，不发送完整 `tool_input`。

## 架构

```mermaid
flowchart LR
    CLI["Codex CLI<br/>由 codex-hw 启动"] --> Hook["Codex Hooks"]
    App["Codex Mac App"] --> Hook
    Hook --> Hub["Message Hub<br/>内存 FIFO 队列"]
    Hub --> Serial["USB 串口桥接"]
    Serial --> ESP["ESP32-S3 RLCD"]
    ESP -->|"短按 / 长按"| Serial
    Serial --> Hub
    Hub -->|"PTY 输入"| CLI
    Hub -->|"macOS Accessibility"| App
```

未来接入飞书或其他消息时，新增消息适配器即可；ESP32 继续只面对统一的 Hub 协议。

## 当前目录

- `src/`：Message Hub、审批队列、CLI 包装器和串口桥接。
- `native/macos/`：控制 Codex Mac App 的 Accessibility 原生程序。
- `scripts/hook_bridge.py`：Codex Hook 到 Hub 的轻量转发器。
- `scripts/manage-user-hook.js`：安装或移除用户级 Codex Hook。
- `scripts/manage-launch-agent.js`：安装或移除 macOS LaunchAgent。
- `firmware/codex_hw_display/`：ESP32-S3 固件。
- `bin/`：日常使用入口。

## 已安装的本地开发环境

工具链放在被 Git 忽略的 `.arduino/` 内，不会修改系统级 Arduino 环境：

- Arduino CLI 1.5.1
- Arduino-ESP32 3.3.10
- U8g2 2.36.19
- ArduinoJson 7.4.3

重新安装环境时可执行：

```bash
mkdir -p .arduino
cd .arduino
curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh -o /tmp/arduino-install.sh
sh /tmp/arduino-install.sh 1.5.1
cd ..
./scripts/arduino.sh core update-index
./scripts/arduino.sh core install esp32:esp32@3.3.10
./scripts/arduino.sh lib install U8g2
./scripts/arduino.sh lib install ArduinoJson@7.4.3
./scripts/arduino.sh cache clean
```

## 构建

```bash
npm run build:native
npm run firmware:build
npm run check
npm test
```

当前固件构建结果约占用 475KB Flash 和 32KB 动态内存。

## 烧录

烧录会覆盖开发板当前的出厂界面。确认开发板重新出现在 `/dev/cu.usbmodem*` 后执行：

```bash
npm run firmware:upload -- /dev/cu.usbmodem1101
```

端口变化时，把命令中的路径替换成：

```bash
./scripts/arduino.sh board list
```

所显示的新端口。Waveshare 官方仓库的 `03_Firmware/` 中保留了出厂固件，可用于恢复。

## 首次启动

1. 构建 macOS 控制器：

   ```bash
   npm run build:native
   ```

2. 安装用户级 Hook、全局 `codex-hw` 命令、开机自启动服务，并请求
   macOS 辅助功能权限：

   ```bash
   npm run setup:mac
   ```

   安装器会：

   - 将 codex-hw handlers 合并到 `~/.codex/hooks.json`，保留已有 Hook；
   - 在覆盖已有配置前创建带时间戳的备份；
   - 创建 `~/.local/bin/codex-hw` 全局入口；
   - 请求 `codex-ax-controller` 的 macOS 辅助功能权限；
   - 安装并启动 `com.codex-hw.message-hub` LaunchAgent；
   - 自动发现唯一的 `/dev/cu.usbmodem*` 设备，并在断线后重试。

   辅助功能授权必须由运行 Hub 的 LaunchAgent 发起。只给 Terminal 授权不足以
   控制 Codex Mac App。在打开的“系统设置 → 隐私与安全性 → 辅助功能”中启用
   系统新增的控制器条目，然后验证：

   ```bash
   npm run check:accessibility
   ```

   输出中的 `trusted` 必须为 `true`。

3. 在 Codex CLI 中打开 `/hooks`，检查来源为 `~/.codex/hooks.json`，并信任
   三条新的用户级 Hook。Codex Mac App 会读取同一份用户配置，但 App 输入框
   不会执行 `/hooks` 管理命令。Hook 信任按定义哈希保存，只需在配置变化时
   重新确认。信任后新建 App 或 CLI 任务；已有任务不会重新加载 Hook。

4. 需要 CLI 时，始终通过包装器启动：

   ```bash
   codex-hw
   ```

   可以在任意代码仓库中运行，其他参数原样透传，例如：

   ```bash
   codex-hw --cd /path/to/project
   ```

### LaunchAgent 管理

查看服务状态：

```bash
launchctl print "gui/$(id -u)/com.codex-hw.message-hub"
npm run status
```

查看日志：

```bash
tail -f ~/Library/Logs/codex-hw/service.log
tail -f ~/Library/Logs/codex-hw/service.error.log
```

重新安装或重载：

```bash
npm run setup:launch-agent
```

卸载：

```bash
npm run remove:launch-agent
npm run remove:user-hook
```

LaunchAgent 使用固定 socket：

```text
~/Library/Caches/codex-hw/hub.sock
```

不要同时手工运行 `codex-hw-service` 和 LaunchAgent，否则两个 Hub 会争用同一个 socket 和串口。需要前台调试时，先执行 `npm run remove:launch-agent`。

## 真实联调验收

### CLI

不要只用“进程启动了”或“终端输出了 ANSI 字符”判断包装器成功。完整成功标准是：

1. Codex TUI 在终端中完整渲染，输入和 `/exit` 都能正常工作。
2. 审批界面出现后，`npm run status` 显示：
   - `pendingCount` 为 `1`；
   - `current.source.kind` 为 `cli`；
   - `current.capabilities.known` 为 `true`。
3. 等待一段时间、经历 TUI 动画重绘后再次查询，审批能力仍然存在。
4. 短按实体 `KEY` 后，命令实际执行，不能只看屏幕提示。
5. 命令完成或 CLI 退出后，`pendingCount` 回到 `0`，没有残留审批。

这组检查同时验证了 PTY、终端状态解析、Hub、串口、实体按键和 CLI 输入，不会把“画面看起来正常”误认为链路已经打通。

### Codex Mac App

1. 在输入框下方的权限菜单选择 **Ask for approval**，不要使用 **Approve for me** 或 **Full access**。
2. 切换后新建一个项目任务；已经运行的任务可能继续使用创建时的审核上下文。
3. 从已经载入项目 Hook 的新任务触发一条真实审批。
4. `npm run status` 中确认 `current.source.kind` 为 `app`，并核对屏幕上的命令。
5. 将焦点切换到其他应用，确保验证不依赖 Codex 位于前台。
6. 短按实体 `KEY`，确认 App 中对应审批被允许一次，工具实际执行。
7. 对支持会话授权的审批重复测试长按 2 秒，并确认后续同类操作不再询问。
8. 工具完成后确认 Hub 队列清空。

如果当前 Codex 任务启用了自动审核，安全操作可能直接执行而不产生审批；这种情况不能用于 App 实体按键验收，应换到会显示审批的普通任务。

## 日常诊断

查看 Hub 当前队列：

```bash
npm run status
```

不用实体板测试协议：

```bash
npm run hub
npm run mock-device
```

Mock Device 中：

- `a`：批准一次。
- `s`：会话内批准同类操作。
- `q`：退出。

## 已知边界

- 用户级 Hook 只接入所有 Codex 项目，不会自动接入飞书或其他普通 App；这些来源仍需单独实现消息适配器。
- 新安装或修改的用户级 Hook 必须在新任务的 `/hooks` 中人工信任一次；已经运行的任务不会重新加载 Hook。
- Codex Mac App 控制依赖其 Accessibility 结构和中英文按钮名称；App UI 大版本更新后可能需要同步适配。
- “会话内批准同类操作”使用 Codex 当前审批界面实际提供的能力，不会绕过 Codex 自身的授权模型。
- “允许类似命令”的匹配范围由 Codex 生成；实测完全相同的命令会直接执行，但修改路径等参数后仍可能再次询问。
- Mac App 硬件操作会短暂激活 Codex 窗口来完成坐标点击，随后恢复原来的前台应用。
- 自动发现要求系统中只有一个 `/dev/cu.usbmodem*`；存在多个设备时，在 LaunchAgent 中显式设置 `CODEX_HW_SERIAL_PORT`。
