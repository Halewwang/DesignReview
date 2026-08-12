# EMKE Brand Logo and Annotation Integrity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace every application brand mark with the approved EMKE source assets while preventing unbound or insufficiently reliable AI coordinates from appearing as trustworthy canvas annotations.

**Architecture:** Add one small reusable brand-image component backed by immutable public assets, then mount it in the four actual brand surfaces and the favicon. Separately, strengthen the AI boundary by labeling every submitted image, requiring explicit annotation confidence, binding issues to exact Frames before persistence, and suppressing legacy unbound AI annotations in both the API response and the defensive UI filter.

**Tech Stack:** React 19, TypeScript 5.8, Vite 8, Express 5, Vitest 4, happy-dom, Vercel Production.

## Global Constraints

- Image 1 remains the original 2500 × 2500 JPG with its `#EBEBEB` background; do not make it transparent, recolor it, redraw it, or change its pixels.
- Image 2 remains the original 500 × 204 transparent PNG; preserve its aspect ratio and do not crop its left or right edge.
- The unauthenticated login home uses Image 2. Desktop sidebar, mobile header, standalone final-review header, and browser favicon use Image 1.
- Image 1 stays inside the existing round emblem outline in application chrome; center it at approximately `48% 50%` and scale the image content approximately `1.5` inside the clipped circle.
- AI annotations are displayable only when they have an explicit confidence of at least `0.8` and are bound to a concrete Frame.
- A single selected Frame is the only allowed fallback when the model omits `frame_name`; a multi-Frame issue with an absent, unknown, or ambiguous Frame keeps its review text but loses its annotation.
- Historical AI annotations without `frameId` are suppressed on read; manual department and final-review annotations remain unchanged.
- Do not include root-checkout tool folders, audit files, local configuration, backups, or unrelated user changes.
- Production completion means scoped commits, push to `main`, target SHA `READY`, health check, real login, authenticated workspace read, logout, and post-deploy error-log inspection.

---

### Task 1: Approved brand assets and all application brand surfaces

**Files:**
- Create: `public/brand/emke-emblem.jpg`
- Create: `public/brand/emke-wordmark.png`
- Create: `src/BrandLogo.tsx`
- Create: `tests/brand-logo-presentation.test.tsx`
- Modify: `src/AppShell.tsx`
- Modify: `src/main.tsx`
- Modify: `src/final-review/FinalReviewPage.tsx`
- Modify: `src/styles.css`
- Modify: `index.html`
- Test: `tests/app-shell.test.tsx`
- Test: `tests/access-screen.test.tsx`
- Test: `tests/final-review-page.test.tsx`

**Interfaces:**
- Consumes: public URLs `/brand/emke-emblem.jpg` and `/brand/emke-wordmark.png`.
- Produces: `BrandLogo({ variant, decorative, className })`, where `variant` is `"emblem" | "wordmark"`, `decorative` defaults to `false`, and the image has `alt=""` only when decorative.

- [ ] **Step 1: Copy the exact source assets without image transformation and record their hashes**

Run:

```bash
mkdir -p public/brand
cp '/Users/adler/Downloads/emke logo-2.jpg' public/brand/emke-emblem.jpg
cp '/Users/adler/Downloads/Heizkörper mit Spiegel & Design Flatrad MFR Vertikal _ EMKE_files/Logo_Emke_new_black_f9adfb61-f743-4f71-98b1-59d0854c056c.png' public/brand/emke-wordmark.png
shasum -a 256 '/Users/adler/Downloads/emke logo-2.jpg' public/brand/emke-emblem.jpg
shasum -a 256 '/Users/adler/Downloads/Heizkörper mit Spiegel & Design Flatrad MFR Vertikal _ EMKE_files/Logo_Emke_new_black_f9adfb61-f743-4f71-98b1-59d0854c056c.png' public/brand/emke-wordmark.png
```

Expected: each source/destination pair prints the same SHA-256 value.

- [ ] **Step 2: Write the failing real-render tests**

Add tests that mount the real surfaces and assert:

```tsx
expect(login.querySelector<HTMLImageElement>('img.access-brand-logo')?.src).toContain('/brand/emke-wordmark.png');
expect(shell.querySelectorAll<HTMLImageElement>('img.brand-logo--emblem')).toHaveLength(2);
expect(finalReview.querySelector<HTMLImageElement>('img.final-review-brand-logo')?.src).toContain('/brand/emke-emblem.jpg');
expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe('/brand/emke-emblem.jpg');
```

Also assert the mobile brand button has `aria-label="EMKE Review"`, adjacent-text emblem images have `alt=""`, and the login wordmark has `alt="EMKE"`.

- [ ] **Step 3: Run the focused tests and verify RED**

Run:

```bash
npx vitest run tests/brand-logo-presentation.test.tsx tests/app-shell.test.tsx tests/access-screen.test.tsx tests/final-review-page.test.tsx
```

Expected: failures report missing approved image elements and missing favicon.

- [ ] **Step 4: Implement the minimal shared brand component and mount it**

Create:

```tsx
export function BrandLogo({
  variant,
  decorative = false,
  className = ""
}: {
  variant: "emblem" | "wordmark";
  decorative?: boolean;
  className?: string;
}) {
  const emblem = variant === "emblem";
  return (
    <img
      className={`brand-logo brand-logo--${variant} ${className}`.trim()}
      src={emblem ? "/brand/emke-emblem.jpg" : "/brand/emke-wordmark.png"}
      alt={decorative ? "" : "EMKE"}
      draggable={false}
    />
  );
}
```

Replace only the brand Gauge instances in `AppShell`, replace the login H1 with the wordmark while retaining an accessible page heading, replace `EMKE REVIEW` in the final-review header with the emblem, and add to `index.html`:

```html
<link rel="icon" type="image/jpeg" href="/brand/emke-emblem.jpg" />
```

- [ ] **Step 5: Add final responsive styling**

Use these observable constraints:

```css
.brand-mark { overflow: hidden; border-radius: 999px; background: #ebebeb; }
.brand-mark .brand-logo--emblem { width: 150%; height: 150%; max-width: none; object-fit: contain; object-position: 48% 50%; }
.access-brand-logo { display: block; width: clamp(176px, 24vw, 250px); height: auto; margin: 0 auto; object-fit: contain; }
.final-review-brand-logo-wrap { width: 48px; height: 48px; overflow: hidden; border-radius: 999px; background: #ebebeb; }
```

Keep the current 48 × 48 desktop emblem and 32 × 32 mobile emblem; do not change navigation icon Gauges.

- [ ] **Step 6: Run focused and affected tests and verify GREEN**

Run:

```bash
npx vitest run tests/brand-logo-presentation.test.tsx tests/app-shell.test.tsx tests/access-screen.test.tsx tests/final-review-page.test.tsx tests/ui-refresh.test.ts tests/light-theme-readability.test.ts
```

Expected: all selected tests pass with no React warnings.

- [ ] **Step 7: Commit Task 1**

```bash
git add public/brand src/BrandLogo.tsx src/AppShell.tsx src/main.tsx src/final-review/FinalReviewPage.tsx src/styles.css index.html tests/brand-logo-presentation.test.tsx tests/app-shell.test.tsx tests/access-screen.test.tsx tests/final-review-page.test.tsx
git commit -m "feat: apply approved EMKE brand logos"
```

---

### Task 2: Frame-labelled AI requests and explicit annotation confidence

**Files:**
- Modify: `server/services/aiReview.ts`
- Test: `tests/workflow-and-filters.test.ts`
- Test: `tests/ai-review-background-api.test.ts`

**Interfaces:**
- Produces: `buildVisionContent(prompt: string, frames: ReviewFrame[]): OpenAI.Chat.Completions.ChatCompletionContentPart[]`.
- Produces: normalized AI issues where `annotation_suggestion` exists only when `confidence` is explicitly numeric and at least `0.8`.
- Consumes later: Task 3 persists the normalized annotation only after Frame binding succeeds.

- [ ] **Step 1: Write failing confidence-boundary tests**

Add literal cases to `tests/workflow-and-filters.test.ts`:

```ts
expect(normalizeAiReview(reviewWithAnnotation(undefined)).issues[0].annotation_suggestion).toBeUndefined();
expect(normalizeAiReview(reviewWithAnnotation(0.79)).issues[0].annotation_suggestion).toBeUndefined();
expect(normalizeAiReview(reviewWithAnnotation(0.8)).issues[0].annotation_suggestion).toEqual(expect.objectContaining({ confidence: 0.8 }));
```

The fixture must include valid five-dimension scores so the failure is solely the annotation confidence behavior.

- [ ] **Step 2: Write the failing frame-labelled message test**

Call `buildVisionContent("audit", [heroFrame, detailFrame])` and assert the exact sequence:

```ts
expect(content.map((part) => part.type)).toEqual(["text", "text", "image_url", "text", "image_url"]);
expect(content[1]).toEqual({ type: "text", text: "FRAME 1 | id=frame-hero | name=hero.png" });
expect(content[3]).toEqual({ type: "text", text: "FRAME 2 | id=frame-detail | name=detail.png" });
```

Assert each image URL is unchanged and still uses `detail: "high"` by default.

- [ ] **Step 3: Run the focused tests and verify RED**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ai-review-background-api.test.ts
```

Expected: missing confidence is currently promoted to 0.7 and image captions are absent.

- [ ] **Step 4: Implement the minimal provider-boundary changes**

Replace the current bare image mapping with `buildVisionContent`. Add to the prompt:

```text
每张图片前都有唯一 FRAME 标签。任何包含 annotation_suggestion 的 issue 都必须返回与标签 name 完全一致的 frame_name，并显式返回 0-1 的 confidence。无法确认所属图片或位置时，不得返回 annotation_suggestion。
```

Change normalization so missing/non-numeric confidence returns no annotation and set the threshold to `0.8`; do not alter textual issue normalization.

- [ ] **Step 5: Run focused and provider regression tests and verify GREEN**

Run:

```bash
npx vitest run tests/workflow-and-filters.test.ts tests/ai-review-background-api.test.ts tests/core.test.ts
```

Expected: all selected tests pass, provider timeouts and GPT-5 request tuning remain unchanged.

- [ ] **Step 6: Commit Task 2**

```bash
git add server/services/aiReview.ts tests/workflow-and-filters.test.ts tests/ai-review-background-api.test.ts
git commit -m "fix: require reliable AI annotation coordinates"
```

---

### Task 3: Exact Frame binding and legacy unbound-annotation suppression

**Files:**
- Modify: `server/services/aiReview.ts`
- Modify: `server/index.ts`
- Modify: `server/services/finalReviewShare.ts`
- Modify: `src/review/issuePresentation.ts`
- Modify: `src/main.tsx`
- Test: `tests/ai-review-background-api.test.ts`
- Test: `tests/workflow-and-filters.test.ts`
- Test: `tests/review-detail-presentation.test.tsx`
- Test: `tests/review-canvas.test.tsx`
- Test: `tests/final-review-api.test.ts`
- Test: `tests/final-review-page.test.tsx`

**Interfaces:**
- Produces: `resolveAiIssueFrame(rawIssue: Record<string, unknown>, frames: ReviewFrame[]): ReviewFrame | undefined`.
- Produces: `visibleAnnotatedIssuesForFrame(issues, frame)` which returns only annotations bound by `frameId` or exact `frameName` to the active Frame; AI annotations additionally require explicit `confidence >= 0.8`.
- Preserves: manual annotations and textual AI issue content.

- [ ] **Step 1: Write failing integration tests for Frame binding**

Use the real background job completion path with controlled AI responses:

```ts
// one selected frame, omitted frame_name
expect(savedIssue).toMatchObject({ frameId: "frame-only", frameName: "only.png" });
expect(savedIssue.annotationSuggestion).toBeDefined();

// two selected frames, omitted or unknown frame_name
expect(savedIssue.description).toBe("Keep this review text");
expect(savedIssue.frameId).toBeUndefined();
expect(savedIssue.annotationSuggestion).toBeUndefined();

// two selected frames, exact frame_name
expect(savedIssue).toMatchObject({ frameId: "frame-detail", frameName: "detail.png" });
```

All annotations in these fixtures use explicit `confidence: 0.8` so Task 2 does not mask Frame-binding behavior.

- [ ] **Step 2: Write failing defensive UI and legacy-response tests**

Add a pure-function assertion:

```ts
expect(visibleAnnotatedIssuesForFrame([unboundAiIssue], heroFrame)).toEqual([]);
expect(visibleAnnotatedIssuesForFrame([detailIssue], heroFrame)).toEqual([]);
expect(visibleAnnotatedIssuesForFrame([detailIssue], detailFrame)).toEqual([detailIssue]);
```

Add internal-detail and public-final-review API fixtures for historical `origin:"ai"` issues. An AI annotation must be omitted whenever it lacks `frameId` or explicit `confidence >= 0.8`; description and suggestion remain. Manual department and final-review annotations remain unchanged.

- [ ] **Step 3: Run the focused tests and verify RED**

Run:

```bash
npx vitest run tests/ai-review-background-api.test.ts tests/workflow-and-filters.test.ts tests/review-detail-presentation.test.tsx tests/review-canvas.test.tsx
```

Expected: sole Frame remains unbound, multi-Frame unbound annotation persists, and the UI includes unbound annotations for every Frame.

- [ ] **Step 4: Implement exact binding and downgrade behavior**

Implement:

```ts
export function resolveAiIssueFrame(rawIssue: Record<string, unknown>, frames: ReviewFrame[]) {
  const requestedName = typeof rawIssue.frame_name === "string"
    ? rawIssue.frame_name
    : typeof rawIssue.frameName === "string" ? rawIssue.frameName : "";
  const matches = requestedName ? frames.filter((frame) => frame.frameName === requestedName) : [];
  if (matches.length === 1) return matches[0];
  return frames.length === 1 ? frames[0] : undefined;
}
```

After `toReviewIssue`, set `frameId/frameName` only from the resolved Frame. If no Frame resolves, remove `annotationSuggestion` while keeping the issue. During both internal-detail and public-final-review response normalization, remove an AI annotation when it lacks a concrete `frameId` or explicit `confidence >= 0.8`, so existing Production records are safe immediately without changing manual annotations.

- [ ] **Step 5: Replace the permissive UI filter**

Use `visibleAnnotatedIssuesForFrame` instead of:

```ts
!issue.frameName || !activeFrame?.frameName || issue.frameName === activeFrame.frameName
```

The helper must require a concrete active Frame and never treat an absent Frame binding as “visible everywhere.”

- [ ] **Step 6: Add the geometry characterization test**

For a rendered image box of 733 × 1802 with annotation `x=33,y=66,w=26,h=8`, assert the normalized CSS box is approximately `(242,1189,191,144)` and remains at the same relative percentages for zoom 50, 100, and 220. This test documents that image/overlay geometry is not corrected by arbitrary CSS offsets.

- [ ] **Step 7: Run focused and affected tests and verify GREEN**

Run:

```bash
npx vitest run tests/ai-review-background-api.test.ts tests/workflow-and-filters.test.ts tests/review-detail-presentation.test.tsx tests/review-canvas.test.tsx tests/api-storage.test.ts tests/final-review-api.test.ts tests/final-review-page.test.tsx
```

Expected: all selected tests pass; manual final-review drawing and department annotations remain operational.

- [ ] **Step 8: Commit Task 3**

```bash
git add server/services/aiReview.ts server/index.ts server/services/finalReviewShare.ts src/review/issuePresentation.ts src/main.tsx tests/ai-review-background-api.test.ts tests/workflow-and-filters.test.ts tests/review-detail-presentation.test.tsx tests/review-canvas.test.tsx tests/final-review-api.test.ts tests/final-review-page.test.tsx
git commit -m "fix: bind review annotations to verified frames"
```

---

### Task 4: Complete verification, visual QA, review, and Production release

**Files:**
- Create: `design-qa.md`
- Modify only if a verified P0/P1/P2 finding requires it: files already listed in Tasks 1–3 and their tests.

**Interfaces:**
- Consumes: all Task 1–3 behavior and the design spec.
- Produces: a passing visual comparison report, clean release commits, updated `main`, and a verified Production deployment.

- [ ] **Step 1: Run fresh complete automated verification**

Run and record exact counts:

```bash
npm test
./node_modules/.bin/tsc --noEmit
npm run build
npx -y react-doctor@latest . --verbose --diff
git diff --check origin/main..HEAD
git status --short
```

Expected: zero test failures, zero TypeScript errors, successful build, no new React Doctor error, clean diff check, and only intended files.

- [ ] **Step 2: Start the isolated local application and inspect real browser states**

Verify these states at 1440 × 1000 and 390 × 844 in light and dark themes:

- login home wordmark Image 2: complete, proportional, no horizontal crop;
- desktop sidebar Image 1: gray JPG background retained inside the round outline;
- mobile header Image 1: 32 × 32 visual, 44 px control, no overflow;
- standalone final-review header Image 1 in loading and terminal states;
- favicon request returns Image 1;
- issue list text remains visible while an unbound historical AI annotation is absent from the canvas;
- a Frame-bound manual or high-confidence AI annotation stays aligned through zoom.

Check the console after each main route and record any new error.

- [ ] **Step 3: Produce the blocking visual comparison report**

Open both source logo files and the matching browser captures, compare them in the same visual board, and write `design-qa.md` with:

```text
source paths
implementation screenshot paths
viewport and theme
font/copy, spacing, color, image fidelity, accessibility checks
comparison history for every P0/P1/P2 fix
final result: passed
```

Do not continue to release while `final result` is `blocked`.

- [ ] **Step 4: Run independent whole-branch review and resolve findings**

Review the complete range from the original base `d5c2345` to `HEAD` for scope, logo fidelity, annotation safety, test quality, accessibility, and release readiness. Any Critical or Important finding must be fixed with a failing regression test and re-reviewed before release.

- [ ] **Step 5: Commit verification evidence**

```bash
git add design-qa.md
git commit -m "test: verify EMKE brand and annotation integrity"
```

- [ ] **Step 6: Push the reviewed branch to main and deploy the exact SHA**

```bash
git push origin HEAD:main
vercel deploy . --prod -y
```

Record the pushed SHA and wait until the Production deployment for that SHA is `READY`.

- [ ] **Step 7: Verify Production end to end**

Check:

```text
GET /api/health → 200 with durable storage/session readiness
POST /api/access → 200 using a real allowed role
GET /api/reviews with the returned session → 200
DELETE /api/session → success
Production browser → approved logos, no wrong OM04DB historical marker
post-deploy runtime logs → no new 5xx or uncaught error
```

Keep credentials and full session values out of logs, screenshots, commits, and the final response.

- [ ] **Step 8: Finish with a clean status**

Run:

```bash
git status --short
git rev-parse HEAD
git rev-parse origin/main
```

Expected: worktree clean and local `HEAD` equals `origin/main` and the deployed target SHA.
