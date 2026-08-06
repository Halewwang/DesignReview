# UI structure refresh fidelity ledger

## Final acceptance — 2026-08-06

The final browser pass validates the post-review source at `e012256` against the four accepted concepts. Browser/IAB was available for the initial inspection; when its selector later became unavailable, the permitted fallback used standalone Playwright Core with the installed local Chrome. The final run used only isolated JSON storage at `/tmp/emke-ui-audit-reviews.json`, with background AI disabled. A manual annotation was seeded into that isolated file after task creation; no production fallback or production data was changed.

### Evidence set

- Accepted concepts: dashboard desktop `exec-2d810720-4238-4efc-a42f-01717084fc86.png`; review detail desktop `exec-0c06f3fe-3457-43a0-a1c3-fe8b138bece7.png`; new task desktop `exec-221bd227-cfb6-4165-a66f-93eba2605f0f.png`; review detail mobile `exec-2367bbea-10db-4e53-a009-0e332fd27eee.png`.
- Rendered files: `dashboard-desktop.png`, `review-detail-desktop.png`, `new-task-desktop.png`, and `review-detail-mobile.png` in this directory.
- `file`, PNG signature checks, and `sips` confirmed true PNG output: three desktop files at exactly `1440 x 960`, mobile at exactly `390 x 844`.
- All four rendered screenshots were visually inspected after the final source fixes.

## Eight-point comparison

| Comparison point | Concept evidence | Final render evidence | Resolution |
| --- | --- | --- | --- |
| Copy and navigation | Persistent product identity and role-aware navigation | Designer Settings count `0`; administrator Settings and VIS are visible; mobile detail retains labeled Back, brand, language, and account controls; `Reference archive` is localized | Match |
| First-viewport hierarchy | Compact metrics, priority queue, then searchable ledger | `dashboard-desktop.png`; single-task dashboard is exactly one `1440x960` viewport; at mobile, workflow starts at `y=354`, decision at `y=462`, and issues at `y=528` | Match |
| Typography | Distinct display, section, body, and metadata levels | New-task title `24px/32px`; body `14px/22px`; detail title `23px/24.15px`; section heading `14px/22px`; responsive workflow/ledger labels are covered by `12px/18px` cascade contracts | Match |
| Palette and borders | Black ground, charcoal panels, white copy, blue primary/focus, semantic status colors | Body `rgb(0,0,0)`; decision surface `oklch(0.199464 0 258.37)`; primary CTA `rgb(13,102,255)` with white text; selected controls remain `rgb(245,245,245)` with dark text | Match |
| Container and spacing | Dense working regions without oversized empty modules | Priority panel collapses to content; desktop new-task form, upload queue, summary, priority, and CTA fit at `1440x960`; no horizontal overflow | Match |
| Action hierarchy | One primary path with secondary/destructive actions separated | Create/resubmit uses dedicated blue treatment; selected controls no longer look primary; More overflow contains ordinary buttons, opens by keyboard, and Tab reaches its first action | Match |
| Evidence linkage | Active issue should identify the corresponding canvas region | Isolated manual rect annotation activates from `在画布中定位`; the selected issue, badge `#1`, canvas marker, and blue rectangle share state in `review-detail-desktop.png` | Match |
| Mobile order | Navigation, identity, workflow, decision, issues, then evidence/audit | At `390x844`: no horizontal overflow (`scrollWidth=390`); decision and issues begin in the first viewport; 44px+ Back target works; sticky resubmit action remains reachable | Match |

## Final browser interaction matrix

All 31 checks passed:

- Dashboard keyword/type filters update, reset works, and compact disclosure opens with Enter.
- New-task source switches between upload and Figma. An invalid non-Figma URL sets field-level `aria-invalid`, retains the user's input, clears after correction, and shows access guidance.
- Mixed valid PNG/invalid GIF selection shows both accepted and rejected feedback. `清空全部` clears the accepted queue and recoverable errors and disables submission; adding a valid file restores the enabled `创建并 AI 初审 (1)` state.
- The UI creates an actual isolated upload task and local AI review. `在画布中定位` activates the isolated annotation.
- Audit disclosure and More overflow open from the keyboard; the overflow has no false menu role and Tab reaches an action.
- Mobile Back is visible, at least `44 x 44`, returns to the dashboard, and does not displace brand/language/account access.
- Administrator Settings, VIS editor, VIS search/section selection, and full-source keyboard disclosure all work.

## Above-the-fold copy diff

- Concept sample identities and task names are replaced by isolated runtime evidence (`Final-Review-v4`, `Final browser upload audit v4`).
- Dashboard keeps source-native labels `优先处理` and `浏览全部审核`, preserving the concept's information roles without introducing new workflow semantics.
- Detail keeps the repository's AI-only workflow labels: `提交/选图`, `AI 分析`, `AI 结论`, `返修闭环`, and `通过归档`.
- New-task copy adds only actionable Figma access/validation guidance and the requested clear-all control.

## Intentional deviations

- Counts, timestamps, identity, and task title come from isolated runtime data rather than static concept examples.
- The accepted detail concept image is reused as the real upload asset, so the review canvas contains a nested command-center image; this deliberately exercises production upload rendering and annotation positioning.
- The sticky mobile resubmit bar remains anchored to the viewport bottom as in the concept; underlying content remains reachable by scrolling.

## Result

All eight comparison points are **Match**. Final screenshots, computed styles, geometry, source contracts, and the browser interaction matrix agree on the accepted UI structure and behavior.
