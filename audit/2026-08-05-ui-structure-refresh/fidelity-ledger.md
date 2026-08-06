# UI structure refresh fidelity ledger

## 2026-08-06 final source-review update

The final branch-review repairs are source-verified only in this entry. No new browser run or screenshot is claimed here.

- The local AI fallback no longer adds a hard-coded canvas annotation. Annotation browser evidence must be created by isolated seeded audit data.
- Non-dashboard mobile views now render a labeled back button while retaining brand, language, and account controls.
- The new-task Figma field now provides link/access guidance, client-side `https://figma.com/(design|file)/...` validation, safe field-level feedback, and preserves its controlled input for correction.
- Upload mode now exposes a separate `Clear all / 清空全部` action that clears accepted drafts and recoverable upload errors.
- Final CSS-cascade checks cover the `24px/32px` new-task title, `12px/18px` mobile workflow and responsive ledger labels, and a dedicated `#0d66ff` primary-action token distinct from white selected controls.
- The focused automated source/behavior suite passed `78/78` after first demonstrating `8` expected RED failures.

The screenshots and browser observations below are the previous pass and predate these final repairs. They are retained as historical context, not current acceptance evidence. The annotation scenario, responsive screenshots, computed styles, Figma recovery, clear-all action, and mobile back behavior require a fresh isolated reseed and browser recapture.

## Previous verification setup (superseded)

- Accepted concepts:
  - Dashboard desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-2d810720-4238-4efc-a42f-01717084fc86.png`
  - Review detail desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-0c06f3fe-3457-43a0-a1c3-fe8b138bece7.png`
  - New task desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-221bd227-cfb6-4165-a66f-93eba2605f0f.png`
  - Review detail mobile: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-2367bbea-10db-4e53-a009-0e332fd27eee.png`
- Browser method: Browser/IAB was used for the first live pass. During the final repair pass the documented IAB selector returned unavailable and browser discovery was empty, so the required fallback used standalone Playwright Core with the installed local Chrome executable.
- Viewports and files: desktop screenshots are true PNG at exactly `1440 x 960`; mobile is true PNG at exactly `390 x 844`. PNG signatures and dimensions were verified with `file` and `sips`.
- Historical data path: isolated local JSON storage with background AI disabled; the form created the `Final browser upload audit` task, then the public local API ran the deterministic AI fallback that existed before the 2026-08-06 source correction.
- Pair inspection: all four accepted concepts and all four final implementation screenshots were inspected with `view_image` in the same QA pass.

## Eight-point comparison

| Comparison point | Concept evidence | Render evidence | Resolution |
| --- | --- | --- | --- |
| Copy and navigation | Code-native Workbench/VIS labels; settings absent for ordinary roles | Designer Settings count `0`; administrator Settings entry and page both visible; administrator VIS editor visible; designer paths unchanged | Match |
| First-viewport hierarchy | Compact metrics, dominant priority queue, ledger beneath | `dashboard-desktop.png`; one-task priority panel is content-sized and the full dashboard measured `scrollHeight=960` | Match |
| Typography | Clear display, heading, body, meta, and numeric hierarchy | Computed styles: page body `14px/22px`; detail title `23px/24.15px`; section heading `14px/22px`; supporting copy `12px/16.8px` | Match |
| Palette and borders | True black ground, charcoal panels, white copy, blue focus/primary, semantic status colors | Computed body background `rgb(0,0,0)`; decision panel background `oklch(0.199464 0 258.37)`; border `oklch(0.28 0 258.37 / 0.64)`; screenshots show blue focus/annotation and red/yellow issue states | Match |
| Container and spacing | Open working regions with no large empty panels | Dashboard single-task panel collapses to content; populated two-column new-task form, summary, and CTA all fit in `1440x960`; no desktop horizontal overflow | Match |
| Review action hierarchy | Workflow and decision before evidence; one primary action; destructive actions under More | `review-detail-desktop.png`; keyboard-opened overflow exposes Refresh/Withdraw/Void, contains ordinary buttons with no false menu role, and Tab reaches the first action | Match |
| Evidence linkage | Selected issue and annotation share state and point to the reviewed frame | Deterministic local issue includes a valid rect; locating the issue activated `.annotation-note`/`.annotation-pin`, the issue card, and `accepted.png`; screenshot shows matching annotation badge `#1` and canvas rectangle | Match |
| Mobile order | Compact workflow, decision, issues, evidence, audit, and reachable bottom action | At `390x844`: rail `y=329.86`, `h=72.30`; decision `y=414.16`, `h=66`; issues begin `y=480.16`; `scrollWidth=390`; screenshot shows the first issue above the sticky action without horizontal overflow | Match |

## Previous browser interaction matrix (superseded)

- Dashboard keyword/type filters update, reset works, and compact disclosure opens with Enter.
- New-task source switches to Figma and back to upload.
- A valid PNG and invalid GIF selected together produce both accepted and rejected feedback; the populated summary reflects title, one accepted image, submitter, and urgent priority.
- `创建并 AI 初审 (1)` becomes enabled, creates a real upload review, and the deterministic fallback completes it at score 76 / needs revision.
- `在画布中定位` selects the issue, its Frame, and active canvas annotation.
- Audit disclosure and More overflow open from the keyboard; Tab reaches an overflow action.
- Administrator Settings navigation/page, VIS editor, VIS search/section selection, and full-source disclosure via Enter all passed.

## Above-the-fold copy diff

- Concept sample identities and task names (`Hale`, `ESFTR1350X5W`) are replaced by isolated runtime evidence (`Final-QA`, `Final browser upload audit`).
- Dashboard source-native labels remain `优先处理` and `浏览全部审核`; they carry the accepted concept's `我的下一步` and `全部审核` roles without introducing new workflow semantics.
- Detail keeps the repository's AI-only workflow labels (`提交/选图`, `AI 分析`, `AI 结论`, `返修闭环`, `通过归档`) and real result metadata.
- New-task retains code-native section names and adds no unapproved copy. Its populated evidence intentionally includes an English QA description so the accepted/rejected upload and summary states remain unmistakable.

## Intentional deviations

- Counts, timestamps, identity, and task title come from isolated runtime data rather than static concept examples.
- The uploaded concept image is reused as the real review asset, so the detail canvas contains a nested command-center image; this verifies the production upload renderer and gives the annotation a visible target.
- The sticky mobile resubmit bar remains anchored to the viewport bottom as in the accepted concept; content continues beneath it and remains reachable by scrolling.

## Previous result (superseded)

The previous pass recorded all eight comparison points as `Match`. That result is not current after the final source-review repairs and must not be used as completion evidence until the required isolated browser recapture is complete.
