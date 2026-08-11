# Task 8 报告：内部角色分阶段审核操作

## 状态

DONE（功能、复核修正与本地验证完成）

## 实际改动

- 新增 `DepartmentReviewPanel`：部门负责人可查看 AI 原始证据、新增人工问题，并以非空原因调整、排除或恢复当前版本问题；其他角色与历史版本只读。
- 新增 `WorkflowActionPanel`：部门负责人可提交运营、退回设计师或完成部门补充；运营可连续追加多条评价、提交终审、退回部门补充、退回设计师或完成终审要求的运营补充；管理员没有业务操作。
- 新增 `FinalSharePanel`：显示分享状态、有效期、打开时间、终审姓名与最近操作；项目设计师可复制当前 active 链接与完整六行项目资料、停用或重新生成，并可为 expired 链接续期；暂停补充只能由运营带原因取消。
- 分享地址只由内部接口返回给当前项目设计师。部门、运营、管理员不会收到或渲染 `relativeUrl`；签名不会进入内部 action payload、错误文字或日志。剪贴板失败时，只有设计师主动复制后才显示可选择的完整文字。
- 当前 active 分享优先显示；没有 active/paused 分享时显示本版本最新终态，避免旧 expired 记录遮盖较新的 approved/revoked 结果。
- 终审状态从 active 刷新为 revoked 等终态时，同一次渲染立即撤下旧链接操作，避免短暂保留可复制入口。
- 工作台将设计师本人 `final_review` 任务纳入优先队列；部门、运营与管理员仍分别使用严格的阶段队列。
- 详情页按选中版本读取 Frame、结果、问题、运营评价、退回、提交时间与分享；历史版本保留展示但不挂载业务操作。
- 流程条统一为六阶段；手机端允许横向查看全部阶段。
- 新增中文与英文界面文案；复制全文严格包含品牌 EMKE、SKU、设计师、当前版本提交时间、`V{round}` 和带 fragment 的当前链接。
- 内部请求集中在 `createInternalReviewActions`，每次请求固定绑定当前载入版本，不在 `main.tsx` 分散拼接接口。

## 权限矩阵

| 场景 | 设计师 | 部门负责人 | 运营 | 管理员 |
| --- | --- | --- | --- | --- |
| 新增／调整／排除／恢复部门问题 | 只读 | 当前部门阶段可操作 | 只读 | 只读 |
| 提交运营／部门补充／退设计 | 无 | 按当前阶段可操作 | 无 | 无 |
| 追加运营评价／提交终审／退回 | 无 | 无 | 按当前阶段可操作 | 无 |
| 复制 active 终审链接 | 本人当前版本 | 无 | 无 | 无 |
| 续期 expired 分享 | 本人当前版本 | 无 | 无 | 无 |
| 取消 paused 运营补充 | 无 | 无 | 当前版本可操作 | 无 |
| 历史版本 | 只读 | 只读 | 只读 | 只读 |

## TDD 红绿证据

### 初始行为 RED

首次运行：

```sh
npx vitest run tests/internal-review-panels.test.tsx
```

新组件不存在，测试文件无法收集。建立最小空组件后再次运行，17/17 行为测试失败，覆盖四角色队列、部门问题操作、运营动作、历史只读、action helper、分享复制与权限、详情装配及中英文文案。

最小实现后同一组 17/17 通过。

### 历史版本 RED/GREEN

加入只有 submission、尚无结果或问题的旧版本测试后，实际版本列表只有 `[3]`，预期 `[1, 2, 3]`。`selectReviewRoundData` 接入服务端 `rounds` 后转为 GREEN。

### 分享终态安全 RED/GREEN

active 分享已载入后，把相同项目 props 更新为 revoked：旧实现仍在同一次渲染保留 `Copy link`，聚焦结果 1/23 失败。改为按分享版本同步重建内部状态后，终态同一渲染即撤下链接操作，23/23 通过。

### 分享历史选择 RED/GREEN

同一版本同时存在旧 expired 与较新 approved 记录时，旧优先级会错误显示 expired。新增纯函数测试先 RED；修正为 active/paused 优先、否则按建立时间选择最新终态后，最终聚焦测试 24/24 通过。

### 独立复核修正 RED/GREEN

首轮独立复核指出四项重要问题。增加真实渲染与交互测试后，26 条聚焦测试中 4 条失败：身份或任务状态变化后手动复制区仍保留旧签名链接、自然过期后仍显示 active、清除已有画面标记并未传到服务端、部门人工问题混入原始 AI 证据。修正后四项全部通过。

根级复核继续补充历史版本只读与可追溯性检查。以最小实现收集行为证据时，33 条聚焦测试中 6 条失败：编辑器在权限恢复后重新出现、调整记录缺少 before/after、空坐标被当作 0、旧版本仍可暴露任务操作、切换版本未清空 Frame 状态、流程文案仍为 `AI analysis`。修正后 33/33 通过。

复核修正还包含：

- 自然过期响应会立即转为 expired，并显示设计师续期入口。
- 身份、所有者、任务状态或分享终态变化时会销毁旧手动复制内容，非设计师 DOM 不保留签名地址。
- 原始 AI 证据只显示 AI 来源；没有可靠名称时隐藏可见标题，仅保留无障碍名称。
- 部门调整记录展示原因及服务端返回的 before/after 差异；坐标要求有限值并限制在画面范围内。
- 切换版本会清空当前 Frame、问题与 Frame 筛选；Frame 在客户端再次按版本过滤。
- V2 任务查看 V1 时，重提、撤回、作废、名称编辑、阶段提交与分享操作均不可用；标题版本徽标显示所选版本。
- 六阶段第二阶段统一显示为中文“AI 初审”、英文“AI pre-review”。

## 验证结果

聚焦测试：

```text
npx vitest run tests/internal-review-panels.test.tsx
1 个测试文件，33/33 通过
```

角色、流程、导航、运营、文案与样式受影响回归：

```text
7 个测试文件，163/163 通过
```

完整验证：

```text
npm test                                          31 个测试文件，405/405 通过
./node_modules/.bin/tsc --noEmit                  通过，无输出
npm run build                                     通过，77 个模块完成转换
git diff --check                                  通过，无输出
react-doctor --scope changed --base 7dd23f6 \
  --include-untracked                             扫描 10 个文件，1 条既有 useState 结构建议
```

React Doctor 首次包含未跟踪新组件扫描时指出 5 条问题：组件文件导出非组件 helper、props 变化后 effect 同步状态及 effect 依赖。抽离分享显示 helper，并修正分享状态更新后，首轮复检为 `No issues found`。独立复核修正再次触及既有 `ReviewDetail` 后，最终检查只报告该大型既有组件使用多个相关 `useState` 的结构建议；本轮没有新增 state，也没有无障碍、渲染期状态修改、不稳定列表键或错误级问题。

## 一次性 405 观察

首次并行验证中，既有 final-review 无会话断言曾观察到一次 405、预期 401；服务端没有 405 生成点，本任务未修改认证中间件或放宽 401 断言。

系统化复现结果：

- 目标 case 连续 5 次通过。
- `final-review-api` 整文件 74/74 通过。
- `final-review-env-isolation + final-review-api` 相邻组合连续 15 次、每次 75/75 通过。
- 后续完整测试连续 5 次全部通过。
- Vitest 固定单 worker、关闭文件并行；目标文件每例恢复环境变量、临时资料目录、fake timer 与限流状态。

该观察无法稳定复现，因此没有把它描述为已找到或已修正的根因，也没有为掩盖它增加重试或改变状态码契约。

## 独立复核

首轮复核结论为 `Spec ❌ / Quality Not Approved`，提出的 4 项 Important 与 2 项 Minor 已全部纳入上述行为测试和修正。

修正后对 `c19cc1f..998f626` 进行第二次只读复核，最终结论：

- `Spec ✅`
- `Quality Approved`
- Critical：0
- Important：0
- Minor：0

复核者独立运行受影响测试 163/163、完整测试 405/405、TypeScript、Production build 与 `git diff --check c19cc1f`，全部通过；未发现权限绕过、历史轮写操作、签名泄露、跨轮数据混用、无障碍回退或中英文缺失。

## 提交

- 提交信息：`feat: add internal staged review controls`
- 复核修正：`fix: address internal staged review findings`

## 范围边界

- 没有修改 Task 6 的公开签名 header、HMAC、owner 权限或公开接口认证边界。
- 没有部署、推送、建立发布或更新 Vercel Production。
