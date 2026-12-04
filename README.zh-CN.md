# Pit Wall Plus

[English](README.md) · **简体中文**

Pit Wall Plus 是 Orca 的侧栏插件。多个 Agent 同时跑任务时，可以在这里查看哪些会话需要你介入、哪些在运行，以及各工作区和 PR 的状态。本项目基于 Juanpe Catalán 的 [Pit Wall v0.4.2](https://github.com/Juanpe/orca-pit-wall/releases/tag/v0.4.2)，由 [Jayden72Huang](https://github.com/Jayden72Huang) 维护。

## 快速安装

需要 **Orca 桌面版 1.4.259 或更新版本**。打开终端，按以下三步操作。

1. **安装 Pit Wall Plus。**

   ```sh
   orca plugin install Jayden72Huang/orca-pit-wall-plus@v0.5.1
   ```

2. **核对权限。** Orca 会列出插件需要的权限，并给出带有 `--approve` 指纹的安装命令。同意后，复制并运行 Orca 给出的完整命令。 [权限说明](#权限说明)
3. **打开右侧面板。**

   ```sh
   orca plugin open jayden72huang.pit-wall-plus --panel pit-wall-plus
   ```

也可以[下载 ZIP](https://github.com/Jayden72Huang/orca-pit-wall-plus/archive/refs/tags/v0.5.1.zip)，解压后执行 `orca plugin install "/解压后的插件目录"`。目录里应有 `orca-plugin.json`。

以后更新插件时，运行 `orca plugin update jayden72huang.pit-wall-plus`。

## 三步上手

1. 打开项目图下方的 **Overview → What to do now**。有会话等你处理时，优先打开 **Waiting on you**。**To do** 默认按完成时间从新到旧排，**Working** 显示正在运行的会话。
2. 点击会话标题打开会话，点击工作区路径打开工作区。**PRs** 右侧的 **Bots** 集中显示 Bot 会话和待回答的问题。
3. 点 **Filter** 旁的排序按钮切换 **To do** 的顺序。**Filter** 可以按来源筛选 **To do** 和 **Working**。

首次打开面板会出现六步引导，可以随时跳过，或点右上角 **?** 重看。齿轮里可以设置引导语言和项目图的默认展开状态，旁边的星标会打开 GitHub 仓库。

## 面板说明

| 标签 | 用途 |
| --- | --- |
| **Overview** | 查看统计、项目关系图和待处理队列。项目图默认展开，点击 **Project map** 可折叠。 |
| **Sessions** | 查看等待介入、已完成或空闲、正在工作的会话。已查看的会话收在折叠区。 |
| **Worktrees** | 按项目查看工作区、分支、PR 和检查状态。 |
| **PRs** | 按处理优先级查看 PR，检查失败的排在前面。 |
| **Bots** | 查看 Bot 会话和等你回答的问题。 |

会话卡片显示状态、时间、创建来源和工作区路径。已识别的厂商以名称显示。打开已完成的会话后，它会从待查看列表移出。权限请求和问题会持续显示，直到你处理。

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `trusted-worker` | 在独立 Node.js 进程中读取 Orca 状态，并运行 `orca worktree ps` 获取补充信息。 |
| `workspace:read`、`agent:read` | 读取工作区和会话，监听状态变化。 |
| `workspace:write` | 点击卡片时切换工作区或聚焦终端。 |
| `storage:own` | 保存已查看的会话和来源筛选偏好。 |

会话跟随高亮和本地启动历史依赖 macOS 上 Orca 的本地数据，插件通过只读查询获取这些信息。无法确认会话来源时会显示 **Unknown**。会话和工作区数据在本机处理。

## 反馈与许可

欢迎在 [GitHub Issues](https://github.com/Jayden72Huang/orca-pit-wall-plus/issues) 反馈。项目采用 [MIT 许可证](LICENSE)。

## 致谢

感谢 [Juanpe Catalán](https://github.com/Juanpe) 开源 [Pit Wall](https://github.com/Juanpe/orca-pit-wall)。我平时同时跑几个 Orca Agent 时，它能帮我快速看出哪些会话需要介入。Plus 版在原作基础上补充了会话来源、厂商信息，以及 **To do / Waiting on you / Working** 三类视图。
