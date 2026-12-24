# data/profiles.example

这里是**可提交到 GitHub 的占位示例数据**，用来演示私有目录 `data/profiles/` 的结构。

- 首次运行（`data/profiles/` 不存在）时，后端会自动把本目录复制为 `data/profiles/`；已存在则绝不覆盖。
- 真实的人物画像、聊天记录、认知日志、会话、Cookie 请只放在 `data/profiles/`（已被 `.gitignore` 忽略）。
- 本目录里的角色（小满、阿禾）与行业（示例 · 私有人设小组）都是虚构占位，可随意修改或删除。
- 提交前可以用 `git status` 确认 `data/profiles/` 没有被跟踪。

目录说明：

| 路径 | 用途 |
| --- | --- |
| `agents/` | 私有角色人设（覆盖或补充 `data/agents/`） |
| `industries.local.json` | 私有行业包（与 `data/industries.json` 按 id 合并） |
| `cognition/` | 角色认知档案 `*.md` 与认知日志 `*.journal.jsonl` |
| `feeding/` | 投喂档案 `profiles.json` 与运行时状态 `state.json` |
| `map/` | 地图台词库 `voices.json` 与触碰记录 `state.json` |
| `kb/` | 私有行业知识库 `<行业id>.md` |
| `sessions.json` | 会话与聊天记录 |
| `quota.json` | 模型额度控制台 Cookie（示例中为空，真实 Cookie 不要提交） |
| `notes.json` | 团队白板便签（运行时生成） |
