# 像素团队办公室 · Pixel Team Office

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Vue](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vue.js&logoColor=white)](https://vuejs.org/)
[![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)](https://vitejs.dev/)
[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

一个带 Web 界面的多角色 AI 协作办公室：每个成员都是一个有性格、有提示词、有工具和 MCP 的像素小宠物，在同一个办公室里以群聊形式协作。

![像素团队办公室](docs/screenshots/office.png)

## 功能特性

- **像素办公室**：角色以像素小宠物形式坐在房间里，支持点击发言、`@角色`、`@所有人` 和流式群聊。
- **多角色协同**：角色在回复中写 `[[SEND:角色id|任务]]`，系统自动把任务转交给对应角色并继续对话。
- **行业包**：内置 9 个行业团队（软件研发、建筑施工、智能制造、餐饮连锁、PCB 制造、哲学、心理学、经济学、思想顾问），每个行业有独立成员、主导角色、知识库和快捷提问。
- **角色配置**：可视化编辑人设、外观、模型、温度、内置工具、MCP、技能和提示词模板，支持试跑。
- **工具与 MCP**：内置时间、计算器、知识库检索、白板便签、沙盒文件、只读命令、配色生成、技能读取等工具；支持外部 stdio MCP 服务和示例 PCB MES 模拟服务。
- **知识库与白板**：团队知识库自动注入角色上下文，支持 `search_kb` 检索；团队白板和沙盒文件可在页面查看。
- **模型网关**：统一调用 Anthropic `/v1/messages` 兼容网关，支持模型回退链、按角色指定模型，以及三家模型平台的剩余额度查询。
- **互动玩法**：投喂小厨房与像素小镇地图（示例数据），按角色记忆、兴趣和当前状态生成反馈并写入认知日志。
- **隐私分层**：公开种子数据与私有数据分离，私有画像、聊天记录、Cookie 和密钥默认不进入 Git。

## 界面预览

| 像素小镇地图 | 行业管理 |
| --- | --- |
| ![像素小镇地图](docs/screenshots/map.png) | ![行业管理](docs/screenshots/industries.png) |

| 角色编辑 |
| --- |
| ![角色编辑](docs/screenshots/agents.png) |

> 截图使用公开种子数据与 `data/profiles.example/` 中的虚构示例角色生成，不包含真实个人数据。

## 系统架构

```mermaid
flowchart LR
    U[浏览器 / Vue 3 前端] -->|REST + SSE| S[Node HTTP 服务]
    S --> Q[会话与任务队列]
    Q --> R[Agent 执行循环]
    R -->|/v1/messages| GW[模型网关]
    R --> T[内置工具]
    R --> M[MCP stdio 服务]
    R --> D[(公开数据 data/ + 私有数据 data/profiles/)]
    R --> F[最终输出审校]
    F -->|SSE 流式推送| U
```

一次对话的处理流程：

1. 前端提交用户消息，后端创建或复用会话组，并根据 `@` 提及和主导角色确定本轮发言角色。
2. `runner` 组装系统提示词（人设、行业知识、认知档案、交流规范、技能），调用模型网关。
3. 模型返回工具调用时，后端执行内置工具或 MCP 工具，并把结果回填给模型继续推理。
4. 角色回复中的 `[[SEND:角色id|任务]]` 会被解析为新的协作任务，自动派发给对应角色。
5. 面向用户的回复经过可选审校后，通过 SSE 流式推送到前端；会话和认知日志按需持久化到 `data/profiles/`。

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 前端 | Vue 3、Vite 6、Element Plus、Pinia、Vue Router、markdown-it |
| 后端 | Node.js 原生 `http`（零第三方依赖）、SSE 流式输出、JSON 文件存储 |
| 模型协议 | Anthropic `/v1/messages` 兼容网关 |
| 扩展能力 | 内置工具、MCP stdio 客户端、Agent Skills（`SKILL.md`） |
| 数据 | 公开 JSON/Markdown 种子数据 + 私有 `data/profiles/` 目录 |

## 快速开始

### 环境要求

- Node.js 18+
- pnpm（仅前端构建和开发需要）

### 安装与启动

```bash
# 1. 安装前端依赖并构建
pnpm --dir src/web install
pnpm --dir src/web build

# 2. 配置模型网关（可选，复制模板后填写）
cp .env.example .env

# 3. 启动后端（默认 http://localhost:7900）
node src/backend/src/server.js
```

Windows 也可以直接双击 `start.bat`，脚本会在缺少前端构建产物时自动安装依赖并构建。

### 开发模式

```bash
# 终端 1：启动后端
node src/backend/src/server.js

# 终端 2：启动前端开发服务器（http://localhost:5177，自动代理 /api）
pnpm --dir src/web dev
```

首次运行会自动把 `data/profiles.example/` 复制为 `data/profiles/`，其中包含虚构示例角色和示例行业，可直接体验全部功能。

## 配置说明

### 环境变量

复制 `.env.example` 为 `.env` 后按需填写。`.env` 已被 `.gitignore` 忽略。

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `TEAM_GATEWAY_URL` | 模型网关地址 | `http://127.0.0.1:7865` |
| `TEAM_GATEWAY_KEY` | 模型网关密钥 | 空，回退到 `~/.claude/settings.json` |
| `TEAM_PORT` | 后端端口 | `7900` |
| `TEAM_DATA_DIR` | 数据目录 | `data` |
| `TEAM_FALLBACK_MODELS` | 免费模型回退链（逗号分隔） | 读取 `config/models.json` |
| `TEAM_LOCAL_MODELS` | 本地兜底模型 | 读取 `config/models.json` |
| `TEAM_HUMANIZE_MODEL` | 最终输出审校模型 | `intern/deepseek-v4.1-flash-1017` |
| `TEAM_FINALIZE_TIMEOUT_MS` | 审校超时时间（毫秒） | `45000` |
| `CLAUDE_CONFIG_DIR` | Claude Code 配置目录 | `~/.claude` |

### 配置文件

| 文件 | 是否提交 | 说明 |
| --- | --- | --- |
| `.env.example` | 是 | 环境变量模板 |
| `.env` | 否 | 本地真实密钥与网关地址 |
| `config/config.example.json` | 是 | 服务端口、监听地址、网关地址默认值 |
| `config/config.json` | 否 | 本地配置覆盖 |
| `config/models.json` | 是 | 默认模型、回退链与生成参数，只保存模型名称和参数 |

## 目录结构

```text
pixel-team-office/
├─ docs/screenshots/            # README 截图
├─ config/
│  ├─ config.example.json       # 默认配置模板
│  └─ models.json               # 模型名称、回退链与参数
├─ data/
│  ├─ agents/                   # 公开角色（86 个 JSON）
│  ├─ industries.json           # 公开行业包
│  ├─ kb/                       # 公开行业知识库
│  ├─ feeding/foods.json        # 投喂食物库
│  ├─ skills/                   # 自建技能
│  ├─ mcp.json                  # MCP 配置
│  ├─ kb.md                     # 团队知识库
│  ├─ communication-policy.md   # 全局交流规范
│  ├─ profiles.example/         # 可提交的占位示例数据
│  └─ profiles/                 # 私有数据（已忽略）
├─ src/
│  ├─ backend/                  # Node 后端（REST + SSE + Agent 运行时）
│  │  ├─ src/
│  │  └─ team-template.json
│  ├─ web/                      # Vue 3 + Vite 前端
│  │  └─ src/
│  └─ mcp-servers/pcb-mes/      # 示例 MCP 服务
├─ .env.example
├─ .gitignore
├─ LICENSE
├─ package.json
├─ start.bat
└─ README.md
```

## 数据与隐私

仓库把数据分为三类，默认只提交公开种子数据和占位示例：

| 内容 | 位置 | 是否提交 |
| --- | --- | --- |
| 公开角色、行业、知识库、工具配置 | `data/agents/`、`data/industries.json`、`data/kb/`、`data/mcp.json`、`data/kb.md`、`data/communication-policy.md`、`data/feeding/foods.json`、`data/skills/` | 是 |
| 示例占位数据 | `data/profiles.example/` | 是 |
| 人物画像、聊天记录、认知日志、私有行业包、会话、Cookie | `data/profiles/` | 否（`.gitignore`） |
| 真实密钥 | `.env`、`config/config.json` | 否（`.gitignore`） |

`data/profiles/` 包含：

- `agents/`：私有角色人设
- `industries.local.json`：私有行业包
- `cognition/`：认知档案与认知日志
- `feeding/`：投喂档案与状态
- `map/`：地图台词库与触碰记录
- `kb/`：私有行业知识库
- `sessions.json`：会话与聊天记录
- `quota.json`：模型额度控制台 Cookie
- `notes.json`：团队白板

首次运行若 `data/profiles/` 不存在，后端会自动从 `data/profiles.example/` 复制一份虚构占位数据；已存在则不会覆盖。

提交前建议检查：

```bash
git status --ignored          # 确认 data/profiles/、.env 等处于 ignored
git ls-files data/profiles    # 应无输出
```

## 扩展指南

- **新增角色**：在「角色」页面点击「新建角色」，或直接在 `data/agents/` 放入 JSON 文件（公开角色）或在 `data/profiles/agents/` 放入 JSON 文件（私有角色）。
- **新增行业**：在「行业」页面新建，公开行业写入 `data/industries.json`，私有行业写入 `data/profiles/industries.local.json`。
- **新增技能**：遵循 Agent Skills 格式，在 `data/skills/<技能名>/SKILL.md` 编写；也可在项目根目录执行 `npx skills add <GitHub 仓库>` 安装。
- **新增 MCP**：在「MCP 工具」页面添加 stdio MCP 服务，或编辑 `data/mcp.json`。
- **新增工具**：在 `src/backend/src/tools.js` 中实现，并在 `src/backend/src/runner.js` 中注册。

## 第三方资源

- [humanizer-zh](https://github.com/op7418/Humanizer-zh)：中文去 AI 味写作技能，MIT License，位于 `.agents/skills/humanizer-zh/`。

## License

[MIT](LICENSE)
