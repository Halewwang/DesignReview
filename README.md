# EMKE Design Review Command Center

内部设计审核系统。设计师上传图片或导入 Figma Frame 后，项目依次经过 AI 初审、部门审核、运营审核和终审；终审通过后归档。上传图片是默认主路径，Figma 链接导入作为高级可选路径。AI 结果保留为审核证据，不再直接代替人工终审结论。

## Run

```bash
npm ci
cp .env.example .env
npm run dev
```

默认入口：

- Web: `http://localhost:5173`
- API: `http://localhost:8787`
- 默认访问口令：`emke.de`

## Environment

- `FIGMA_TOKEN`: 团队统一 Figma Token，只在服务端使用。
- `FINAL_REVIEW_LINK_SECRET`: 终审分享链接签名密钥。`.env.example` 的值只允许本地开发使用；Production 必须使用 `openssl rand -hex 32` 生成严格 64 位十六进制随机值。服务端只保存随机公开 ID，不保存或记录完整链接和签名。
- `FINAL_REVIEW_SOURCE_RATE_LIMIT_ID` / `FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID`: Vercel 公开终审的两条共享限流规则 ID，预设分别为 `final-review-source` 和 `final-review-source-credential`。两个 ID 必须彼此不同，且与 Vercel Firewall 已发布的 `@vercel/firewall` 规则 ID 完全相同；任一 ID 缺失、两者相同、规则未发布或服务异常时，公开终审会安全暂停并返回 `503`。非 Vercel 环境不调用该 SDK，仍使用进程内限流作为第二层保护。
- `FINAL_REVIEW_RATE_LIMIT_MAX` / `FINAL_REVIEW_IP_RATE_LIMIT_MAX` / `FINAL_REVIEW_RATE_LIMIT_WINDOW_MS`: 公开终审接口的同来源+同链接限制、同来源总限制及时间窗口，默认分别为每分钟 `120`、`600` 次与 `60000ms`。
- `FINAL_REVIEW_RATE_LIMIT_BUCKET_CAP`: 公开终审接口的内存计数桶硬上限，默认 `10000`；达到上限时确定性淘汰最旧计数桶。
- `MAX_UPLOAD_IMAGES_PER_TASK`: 单个上传或返修审核项目最多图片数，默认 `9`。
- `MAX_FRAMES_PER_TASK`: 单个 Figma 审核项目最多 Frame 数，默认 `12`。
- `API_JSON_LIMIT`: API JSON 请求体上限，默认 `240mb`，用于承载最多 9 张、单张 20MB 的上传图片 data URL。
- `AI_PROVIDER_API_KEY` 或 `OPENAI_API_KEY`: 视觉模型 API Key。也可以在管理员「系统设置」里保存运行时 Key。
- `AI_PROVIDER_BASE_URL`: 兼容 OpenAI Chat Completions 的 Provider Base URL。未配置时预设为 `https://api.derouter.ai/openai/v1`。
- `AI_MODEL`: 默认视觉模型。未配置时预设为 `claude-sonnet-4-6`。
- `BRAND_STANDARD_PATH`: EMKE VIS 标准源。未配置时优先读取管理员上传的 `data/brand-standard.md`，再读取项目根目录 `品牌设计规范.md`。
- `DATABASE_URL` / `POSTGRES_URL` / `POSTGRES_PRISMA_URL`: Postgres 连接串，读取优先级依次为 `DATABASE_URL`、`POSTGRES_URL`、`POSTGRES_PRISMA_URL`。只配置一个入口，避免旧值遮蔽正确连接。配置后 API 使用 Postgres 持久化任务、结果、日志、会话、运行时 AI 配置和线上上传的 VIS 标准源；未配置时本地 fallback 到 `data/reviews.json`。
- `REVIEWS_SESSIONS_PATH`: 仅用于本地 JSON 模式覆盖会话文件路径；未配置时使用审核数据同目录下的 `sessions.json`。Vercel Production 仍必须使用 Postgres。

未配置 AI Key 时，系统会返回开发占位审核结果，用于本地验证流程；接入真实审核必须配置视觉模型 API Key。未配置 Figma Token 时，Figma 读取会明确报错。

终审分享链接使用 `/final-review/<publicId>#<signature>`。`signature` 只位于浏览器 fragment，不进入页面或 API 的请求路径与查询参数；公开 API 路径只包含 `publicId`，签名仅通过 `X-Final-Review-Signature` 传递。只有项目设计师本人可复制、重新生成、续期或普通停用 active/expired 链接；部门负责人、运营和管理员只能读取不含签名与链接的状态资料，paused 状态也不再向设计师返回 bearer。paused 运营补充只能由运营取消。schema v1 升级到 v2 时会保守停用全部 active/paused/expired 旧 path 链接，避免 expired 分享通过续期重新启用旧 bearer；若资料另检测到遗留完整凭证或签名，也会停用可能暴露且仍可启用的链接、保留并取消未提交草稿、恢复暂停中的运营补充状态，并写入不含秘密值的任务活动记录。部署人员必须轮换 `FINAL_REVIEW_LINK_SECRET` 并重新生成链接。

## Deploy on Vercel

项目包含 `vercel.json` 和 `api/index.ts`，同一个 Vercel 项目会部署 Vite 前端和 `/api/*` Serverless Function。

1. 在 Supabase 创建项目，复制 **Transaction Pooler** 连接串。Shared Pooler 应使用 pooler 主机和 `6543` 端口；不要把默认依赖 IPv6 的 Direct 连接用于 Vercel Function。
2. 在 Vercel 的 **Production** 环境只配置一个数据库入口，推荐使用 `DATABASE_URL`。环境变量新增或修改后必须重新部署，旧部署不会自动获得新值。
3. 在 Vercel 环境变量中配置 `REVIEW_ACCESS_CODE`、`FINAL_REVIEW_LINK_SECRET`、`FINAL_REVIEW_SOURCE_RATE_LIMIT_ID`、`FINAL_REVIEW_CREDENTIAL_RATE_LIMIT_ID`、`FIGMA_TOKEN`、`AI_PROVIDER_API_KEY`、`AI_PROVIDER_BASE_URL`、`AI_MODEL`、`MAX_UPLOAD_IMAGES_PER_TASK`、`MAX_FRAMES_PER_TASK`。`FINAL_REVIEW_LINK_SECRET` 不能使用 `.env.example` 的本地开发值，且必须是严格 64 位十六进制随机值；缺失、格式错误、明显重复占位或使用示例值时，Production 会拒绝生成和验证终审链接。
4. 在 Vercel Firewall 建立两条 `@vercel/firewall` Rate Limit 规则：`final-review-source` 按来源每 `60` 秒 `600` 次，`final-review-source-credential` 按来源与链接组合每 `60` 秒 `120` 次。Rate Limit ID 必须与上述两个环境变量完全一致。完成 **Review Changes** 后必须点选 **Publish**，仅设置环境变量或安装 SDK 不会启用规则。Preview 环境也要配置两个 ID，并在 Task 10 实测正常放行、两层超限和规则缺失时的安全暂停。
5. 推送到 GitHub 后通过项目现有 GitHub Actions 部署；如果改用 Vercel Git 集成，应关闭其中一条 Production 自动部署路径，避免同一提交重复部署。
6. 部署后访问 `/api/health`，确认 HTTP 状态为 `200`、`storageMode` 为 `postgres`、`durableStorage` 为 `true`，再实际登录一次确认会话写入正常。Task 10 必须在 Preview/Production 实测 Firewall 正常放行、超限 `429`、规则缺失时安全暂停，以及 Postgres 多实例并发；本任务不会代为 Publish 或配置 Dashboard。

## MVP Scope

- 访问口令 + 设计师/管理员身份选择 + 姓名输入
- 工作台、新建任务、Frame 选择、AI 审核详情
- 上传图片创建审核项目，单个项目最多 9 张图，返修上传复用同一限制
- Figma URL 解析、文件结构读取、顶层 Frame 缩略图、选中 Frame 导出
- AI 初审 JSON 结果、五维评分、问题清单、一票否决列表字段、区域标注建议
- 审核通过规则：总分 `>=85` 且无一票否决。五维权重为品牌一致性 25、排版规范 25、电商表达 25、交付规范 15、设计系统纪律 10；所有维度均以 EMKE VIS 标准源为最高依据。
- 重新提交后重新读取 Figma，并在 AI 阶段带入上一轮问题清单用于比对
- VIS 标准源上传、章节解析、展示，并作为模型审核的唯一规则源
- 管理员可切换 OpenAI 兼容模型接口、Base URL、模型名和运行时 Key；设计师负责提交、返修、撤回和删除本人任务
- 本地 JSON 基础记录，路径为 `data/reviews.json`

## Final-review shares

- 终审链接只允许访问一个项目的当前提交版本，不需要内部账号，也不会公开工作台、其他项目、访问口令、系统设置或 AI Provider 配置。
- 链接默认有效 7 天；项目设计师本人可在终审阶段重新生成、停用，或在过期后续期同一链接。续期保留认领人与草稿；紧急停用带草稿链接时必须填写原因，草稿会保留为已取消历史，不会阻塞新链接。等待运营补充时，只有运营可以取消该次补充和暂停链接。
- 第一次认领会锁定终审人员姓名。终审批注先以草稿保存，正式提交后才进入审核历史。
- 要求运营补充时，原链接暂停；运营完成补充后恢复同一链接，并从恢复时间重新计算 7 天。
- 终审通过会在同一次保存中写入结论、归档项目并完成链接；必须修改会在同一次保存中建立设计返修记录并停用当前终审。
- 公开终审写入只接受 UTF-8 `application/json`，请求体限制为 32KB，并按来源 IP 与链接组合限制短时请求频率；响应与页面禁止缓存、索引及发送 Referrer。
