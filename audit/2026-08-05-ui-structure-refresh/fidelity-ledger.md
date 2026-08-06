# UI structure refresh fidelity ledger

## Verification setup

- Accepted references:
  - Dashboard desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-2d810720-4238-4efc-a42f-01717084fc86.png`
  - Review detail desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-0c06f3fe-3457-43a0-a1c3-fe8b138bece7.png`
  - New task desktop: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-221bd227-cfb6-4165-a66f-93eba2605f0f.png`
  - Review detail mobile: `/Users/murcus/.codex/generated_images/019fd231-01d8-7ef3-89ae-9be966b86859/exec-2367bbea-10db-4e53-a009-0e332fd27eee.png`
- Screenshot method: Codex in-app Browser using its Playwright-backed DOM and `tab.screenshot()` APIs. File chooser automation was deliberately avoided; a temporary upload review was created through the public local API and completed with the local AI fallback.
- Native viewports: desktop `1440 x 960`; mobile `390 x 844`.
- Data isolation: `REVIEWS_DB_PATH=/tmp/emke-ui-audit-reviews.json`, background AI disabled, local admin code scoped to this dev-server process.
- Accepted implementation screenshots are the four PNG files beside this ledger.

## Interaction and permission checks

- Designer login can see its own seeded task, open the priority card, and reach the review detail.
- The single primary action stays visible; `More` exposes refresh, withdraw, and void without creating a second primary action.
- `在画布中定位` activates both the issue card and its frame; the active Frame and canvas remain synchronized.
- Supporting history disclosures open and close independently; the audit log expanded from a 38 px summary to a 194 px content panel.
- At `390 x 844`, the action strip begins at y=613, and the opened `More` menu fits inside the viewport (`x=195`, `right=359`, `bottom=783`) with no horizontal overflow.
- Administrator detail exposes the `通过` action. Administrator VIS exposes the source editor; designer VIS remains read-only (`0` editor regions, `1` reader, `78` section buttons).

## Visual comparison

1. **Application shell and hierarchy** — The implementation preserves the accepted black command-center shell, fixed desktop rail, compact brand block, language switcher, account controls, and mobile top bar. Content begins on a consistent 24-28 px inset rather than floating in oversized containers.
2. **Dashboard command center** — KPI strip, priority queue, collapsed secondary lanes, filters, and ledger follow the accepted reading order. After visual QA, the one-item priority panel was reduced from about 350 px to 211 px and the complete dashboard now fits in the 960 px viewport.
3. **Decision-first review detail** — Workflow steps and the decision strip lead the page, followed by the canvas/evidence split. There is one prominent resubmit or admin-approve action and one compact overflow control, matching the accepted action hierarchy.
4. **Evidence-to-canvas relationship** — Issue severity, category, verdict, location, rationale, recommendation, and VIS basis are grouped in the right evidence rail; locating an issue synchronizes the selected Frame and active issue state. Audit material is collapsed below the working canvas.
5. **New task composition** — The desktop form now uses two balanced columns for basic information and assets, with submission summary and CTA spanning the width. The whole empty form fits at `1440 x 960` (`scrollHeight=960`) while touch targets remain at least 40-44 px.
6. **Responsive detail** — At `390 x 844`, the sidebar becomes a compact header, title and metadata wrap without horizontal overflow, workflow steps stack, the action strip remains reachable in the first viewport, and evidence/canvas/audit continue in a single reading column.
7. **Typography and rhythm** — Display, heading, body, meta, and numeric roles use the approved type tokens with tighter headings and more relaxed supporting copy. Status, score, and issue count remain visually distinct without competing with the page title or primary action.

## Above-the-fold copy differences

- Dashboard reference uses a sample identity (`Hi, Hale`) and sample queue labels (`我的下一步`, `全部审核`). The implementation uses the authenticated local identity (`Hi,EMKE-Hale`) and product-source terms (`优先处理`, `浏览全部审核`) while preserving the same information architecture.
- Detail reference uses the sample project `ESFTR1350X5W`. The implementation uses the seeded task `Amazon A+ Hero 视觉复审`, its real round/status/score, and the existing AI-only workflow labels.
- New-task reference includes a longer introductory sentence. The implementation keeps the title plus compact section labels and moves actionable guidance beside the controls, reducing duplicate copy and keeping the summary/CTA in the first desktop viewport.

## Accepted deviations

- Counts, timestamps, issue quantity, and names reflect isolated runtime data rather than the reference mock data.
- The desktop dashboard keeps one priority task as a readable full-width row instead of synthesizing multiple sample rows; its panel now collapses to content height, so this no longer wastes the remaining viewport.
- The review canvas displays the uploaded accepted reference image used to seed the audit task. This creates a nested UI image inside the canvas but exercises the real upload-image rendering path.
- Mobile preserves the production workflow labels and the actual three-line title wrap. No clipping, horizontal overflow, or unreachable actions were observed.

## Result

Faithful verification passed for the core review loop: dashboard -> task detail -> decision/action strip -> issue selection -> canvas location -> supporting history, plus administrator approval visibility and VIS role gating.
