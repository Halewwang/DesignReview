# Workflow Action Group Alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the four desktop workflow actions a single right-aligned row with identical vertical alignment and 8px spacing.

**Architecture:** Keep the existing `DecisionStrip` and `WorkflowUtilityActions` component boundaries. Correct only the scoped layout cascade: the utility wrapper must size to its contents instead of expanding, and all wide utility buttons must remove inherited margins. Preserve the existing More disclosure below 1181px.

**Tech Stack:** React 19, TypeScript, CSS, Vitest, existing CSS cascade test helpers, local browser preview.

## Global Constraints

- Desktop width greater than `1180px`: four visible buttons form one continuous right-aligned row.
- All four buttons use `36px` height and `8px` border radius.
- Every adjacent horizontal gap is exactly `8px`.
- Button top and bottom coordinates must match exactly.
- Button widths remain content-sized; the primary action stays blue and the other actions retain their current colors.
- At `1180px` and below, Refresh, Withdraw, and Void remain inside More.
- Mobile primary and More controls retain at least `44px` height.
- Do not change labels, icons, permissions, click behavior, confirmations, or workflow state.

---

### Task 1: Make the four workflow actions a continuous aligned group

**Files:**
- Modify: `tests/review-workflow-utilities.test.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: `.decision-strip-actions`, `.workflow-utilities`, `.workflow-utility-actions--wide`, `.workflow-utility-actions--wide button`, and the existing `resolveCssDeclarations` cascade helper.
- Produces: a desktop action row whose four visible buttons share one baseline and whose three adjacent gaps are `8px`; existing More behavior remains unchanged.

- [ ] **Step 1: Replace the incorrect centering assertions with a failing continuous-group contract**

Add these declarations and assertions to the existing desktop layout test in `tests/review-workflow-utilities.test.tsx`:

```tsx
const actionRow = resolveCssDeclarations(stylesSource, ".decision-strip-actions", 1440);
const wideUtilities = resolveCssDeclarations(stylesSource, ".workflow-utilities", 1440);
const wideActions = resolveCssDeclarations(stylesSource, ".workflow-utility-actions--wide", 1440);
const utilityButton = resolveCssDeclarations(stylesSource, ".workflow-utility-actions--wide button", 1440);

expect(actionRow["align-items"]).toBe("center");
expect(resolveCssValue(stylesSource, actionRow.gap, 1440)).toBe("8px");
expect(wideUtilities.flex).toBe("0 0 auto");
expect(wideUtilities.display).toBe("block");
expect(wideActions["justify-content"]).toBe("flex-start");
expect(utilityButton.margin).toBe("0");
```

Retain the existing assertions that wide actions are visible at `1440px`, More is visible at `900px`, mobile More is at least `44px`, and all buttons share height and radius.

- [ ] **Step 2: Run the focused test and confirm the current layout fails**

Run:

```bash
npx vitest run tests/review-workflow-utilities.test.tsx
```

Expected: FAIL because `.workflow-utilities` currently expands with `flex: 1 1 0`, the wide group uses `justify-content: center`, and the inherited danger margin is not reset.

- [ ] **Step 3: Apply the minimal scoped CSS correction**

Change the existing rules in `src/styles.css` to:

```css
.workflow-utilities {
  flex: 0 0 auto;
  min-width: 0;
  display: block;
}

.workflow-utility-actions--wide {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--space-2);
}

.workflow-utility-actions--wide button {
  margin: 0;
}
```

Do not change `.decision-strip-actions` desktop `justify-content: flex-end`, its `8px` gap, or the existing responsive rules.

- [ ] **Step 4: Run focused layout regressions**

Run:

```bash
npx vitest run tests/review-workflow-utilities.test.tsx tests/ui-refresh.test.ts tests/review-detail-presentation.test.tsx
```

Expected: all tests PASS.

- [ ] **Step 5: Verify exact browser geometry at desktop and responsive widths**

In the existing local preview at `http://localhost:5173/`, read the bounding rectangles of the four visible `.decision-strip-actions button` elements at the normal desktop viewport.

Expected desktop geometry:

```text
top[0] = top[1] = top[2] = top[3]
bottom[0] = bottom[1] = bottom[2] = bottom[3]
height[0] = height[1] = height[2] = height[3] = 36
left[1] - right[0] = 8
left[2] - right[1] = 8
left[3] - right[2] = 8
border-radius = 8px for all four buttons
```

Temporarily set the viewport to `900 × 1000` and confirm:

```text
.workflow-utility-actions--wide is hidden
.workflow-overflow is visible
```

Reset the viewport after verification.

- [ ] **Step 6: Run complete verification**

Run:

```bash
npm test
./node_modules/.bin/tsc --noEmit
npm run build
npx -y react-doctor@latest . --verbose --scope changed --base 7ea3c82
git diff --check
```

Expected: all tests pass, TypeScript reports no errors, build succeeds, React Doctor reports no new issue in the changed scope, and diff check is clean.

- [ ] **Step 7: Commit the correction**

```bash
git add src/styles.css tests/review-workflow-utilities.test.tsx docs/superpowers/plans/2026-08-12-workflow-action-group-alignment.md
git commit -m "fix: align workflow action group"
```
