# Task 1 report: approved EMKE brand assets

## Completion

- Copied the approved emblem and wordmark directly into `public/brand` without transformation.
- Added the shared `BrandLogo` component and used it on the internal desktop/mobile brand controls, login page, and public final-review header.
- Added the approved emblem as the browser icon.
- Preserved a semantic `h1` on the login page, added the required mobile brand-button name, and marked adjacent-text emblems decorative.
- Did not alter annotation behavior or any Task 2/3 production files.

## Asset integrity

| Asset | SHA-256 |
| --- | --- |
| Source and `public/brand/emke-emblem.jpg` | `c4d4b4bbff248d5be153d0e26dd2be667a8f28ba043b07a9b5a58bb1001add98` |
| Source and `public/brand/emke-wordmark.png` | `901feabdb1b172130ed536f563b0b882388fb294abf9ee8919c5ab845f58f8b6` |

## Test-driven evidence

### RED

Command:

```bash
npx vitest run tests/brand-logo-presentation.test.tsx tests/app-shell.test.tsx tests/access-screen.test.tsx tests/final-review-page.test.tsx
```

Result: 4 files failed as intended: the login wordmark and final-review emblem selectors were absent, the AppShell contained zero emblem images instead of two, and the favicon link was absent.

The CSS acceptance test was added before its styling rule and failed as intended because the desktop brand mark had no `overflow: hidden` value.

### GREEN

```bash
npx vitest run tests/brand-logo-presentation.test.tsx tests/app-shell.test.tsx tests/access-screen.test.tsx tests/final-review-page.test.tsx tests/ui-refresh.test.ts tests/light-theme-readability.test.ts
# 6 files passed, 80 tests passed, no React warnings

npm run build
# passed
```

`git diff --check` also passed.

## Self-review

- Confirmed both destination image hashes exactly match their approved sources.
- Confirmed only the Task 1 files were changed, plus this required report.
- Confirmed the logo component defaults to meaningful `alt="EMKE"` and produces `alt=""` only when passed `decorative`.
- Confirmed the desktop emblem remains 48 x 48 and the existing mobile rule keeps it 32 x 32.
- React Doctor completed with a 62/100 repository-wide score and 27 existing diagnostics, primarily server iteration and pre-existing large-component/state warnings. No logo-specific finding was reported and no unrelated cleanup was made.

## Review fix: circular emblem crop and restrained wordmark

The browser feedback exposed two final-cascade problems. The emblem image was enlarged to `150%` without its own circular clip, and its percentage height resolved to a non-square browser box. The login wordmark rendered at `250 × 102` on desktop, which was visually too large for the card.

### TDD evidence

The focused CSS-render tests were extended before the production change. RED produced four expected failures:

- Desktop and mobile emblem images remained `150%` instead of the selected `125%` scale and had neither `border-radius: 50%` nor `clip-path: circle(50%)`.
- Desktop and mobile wordmark widths did not resolve to `196px` and `168px`.

A second RED caught the real-browser percentage-height defect: the expected square `height: auto` plus `aspect-ratio: 1 / 1` was still `height: 125%`. A third RED required wrapper-relative and image-absolute centering after the first real-browser run showed uneven visible-content padding.

Final focused result: `tests/app-shell.test.tsx` and `tests/access-screen.test.tsx` passed `9/9`.

### Real browser verification

An isolated Chrome for Testing run checked login and authenticated shell surfaces at `1440 × 900` and `390 × 844`, in both light and dark themes.

| Surface | Viewport | Exact rendered geometry | Visible source-art padding |
| --- | --- | --- | --- |
| Login wordmark | 1440 × 900 | `196 × 79.953px` | Full horizontal source; rendered ratio `2.45144`, source ratio `2.45098` |
| Login wordmark | 390 × 844 | `168 × 68.531px` | Full horizontal source; rendered ratio `2.45144`, source ratio `2.45098` |
| Desktop emblem | 1440 × 900 | wrapper `48 × 48px`; image `60 × 60px` | left `10.608`, top `9.456`, right `12.912`, bottom `9.360px` |
| Mobile emblem | 390 × 844 | wrapper `32 × 32px`; image `40 × 40px` | left `7.072`, top `6.304`, right `8.608`, bottom `6.240px` |

The visible black/teal art bounds were measured from the unchanged source JPG pixels (`x 692–1708`, `y 644–1856` in the `2500 × 2500` source), then projected into the rendered image. The selected `125%` scale keeps the mark clear while preserving positive padding on every side. Both wrappers resolve to `overflow: hidden` and `border-radius: 999px`; both images resolve to `border-radius: 50%` and `clip-path: circle(50%)`.

All eight browser scenarios had the correct page title and theme, meaningful page content, zero application console errors, and zero framework error overlays. Screenshots were inspected for round edges, spacing, complete wordmark rendering, and light/dark contrast.

### Final verification

```bash
npx vitest run tests/brand-logo-presentation.test.tsx tests/app-shell.test.tsx tests/access-screen.test.tsx tests/final-review-page.test.tsx tests/ui-refresh.test.ts tests/light-theme-readability.test.ts
# 6 files passed, 84 tests passed

npm run build
# passed

npx tsc --noEmit
# passed

git diff --check
# passed
```

Both approved asset SHA-256 values still match their sources after the review fix.

React Doctor completed at `62/100` with 26 repository-wide diagnostics. It reported no brand-fix-specific finding; unrelated existing diagnostics were left untouched.

## Review fix: dark-mode wordmark contrast

The final mobile dark-mode review showed that the unchanged transparent wordmark placed its `#0f0f0f` lettering directly over the dark card, making the black strokes nearly disappear. The existing render tests covered source, size, aspect ratio, and cropping, but did not cover the final effective background or contrast.

### TDD evidence

Two real-component render tests were added before production code. They mount the login screen with the actual stylesheet and stored theme, then inspect the final cascade. The dark-mode test requires an `#ebebeb` support background, computes WCAG contrast against the source's `#0f0f0f` stroke color, and requires at least `4.5:1`. The light-mode test requires a transparent support background. Both tests preserve the original `/brand/emke-wordmark.png` source and reject an image filter.

Focused RED:

```text
tests/access-screen.test.tsx: 2 failed, 4 passed
AssertionError: expected null not to be null
```

Both failures were expected because `.access-brand-logo-support` did not yet exist. The minimal fix wraps the unchanged wordmark in a support element with `10px 14px` padding and a `14px` radius. Its background stays transparent in light mode and becomes `#ebebeb` only in dark mode. No asset, image color, inversion, filter, crop, or wordmark width changed.

Focused GREEN:

```text
tests/access-screen.test.tsx: 6 passed
```

### Real browser verification

An isolated Chrome for Testing run checked the final cascade at `1440 × 900` and `390 × 844` in both themes. The standard browser session was already occupied, so the isolated browser was used to avoid changing the user's active browser state.

| Theme | Viewport | Support geometry/background | Wordmark geometry | Contrast / overflow |
| --- | --- | --- | --- | --- |
| Dark | `1440 × 900` | `224 × 99.953px`, `rgb(235, 235, 235)`, padding `10px 14px`, radius `14px` | `196 × 79.953px`; rendered ratio `2.451436`; source ratio `2.450980` | `16.079:1`; horizontal overflow `0px` |
| Dark | `390 × 844` | `196 × 88.531px`, `rgb(235, 235, 235)`, padding `10px 14px`, radius `14px` | `168 × 68.531px`; rendered ratio `2.451436`; source ratio `2.450980` | `16.079:1`; horizontal overflow `0px` |
| Light | `1440 × 900` | `224 × 99.953px`, transparent | `196 × 79.953px`; complete source | support and image inside card; horizontal overflow `0px` |
| Light | `390 × 844` | `196 × 88.531px`, transparent | `168 × 68.531px`; complete source | support and image inside card; horizontal overflow `0px` |

All four scenarios resolved `/brand/emke-wordmark.png`, `object-fit: contain`, and `filter: none`. The image stayed inside the support and the support stayed inside the card. Screenshot inspection confirmed that the dark support only surrounds the wordmark, the black strokes remain clearly visible, the card hierarchy is unchanged, and light mode shows no abrupt background block. Each scenario had the correct title and theme, meaningful content, zero application console errors, and zero framework error overlays.

### Final review-fix verification

```bash
npx vitest run tests/brand-logo-presentation.test.tsx tests/app-shell.test.tsx tests/access-screen.test.tsx tests/final-review-page.test.tsx tests/ui-refresh.test.ts tests/light-theme-readability.test.ts
# 6 files passed, 86 tests passed

npx tsc --noEmit
# passed

npm run build
# passed

git diff --check
# passed
```

Both approved source/destination SHA-256 pairs still match exactly. React Doctor remained `62/100` with the same 26 repository-wide diagnostics and no finding introduced by this fix.

## Review fix: mobile brand touch target

Final mobile browser QA found that the logo slot was correctly `32 × 32px`, but its button measured only `32 × 40px`. The final mobile cascade had `min-width: 0`, `min-height: 40px`, no resolved width or height, and no horizontal centering rule.

### TDD evidence

A real `AppShell` render test using the complete stylesheet was added before the CSS change. It requires the mobile button to resolve to `44 × 44px` with matching minimum dimensions and centered content, while keeping the logo slot `32 × 32px` and retaining `aria-label="EMKE Review"`.

Focused RED:

```text
tests/app-shell.test.tsx: 1 failed, 5 passed
Expected width/height/minimums 44px and centered content.
Received width "", height "", min-width 0, min-height 40px, justify-content "".
```

The minimal production change is confined to the existing `@media (max-width: 760px)` `.mobile-brand` rule: the control uses a fixed `44px` flex basis and width/height, `44px` minimums, and centered content. The inner emblem rule remains unchanged at `32 × 32px`.

Focused GREEN:

```text
tests/app-shell.test.tsx: 6 passed
```

### Real browser verification

Chrome for Testing checked the authenticated shell in dark and light themes.

| Theme / viewport | Brand control | Logo slot / rendered image | Header and page overflow |
| --- | --- | --- | --- |
| Dark `390 × 844` | `44 × 44px` at `x=12`, `y=9.5`; centered; `aria-label="EMKE Review"` | slot `32 × 32px`; image `40 × 40px`; `overflow: hidden`; radius `999px`; image radius `50%`; clip `circle(50%)` | header `390 × 64px`; header overflow `0px`; document overflow `0px`; navigation, control, and account all inside |
| Light `390 × 844` | `44 × 44px` at `x=12`, `y=9.5`; centered; `aria-label="EMKE Review"` | slot `32 × 32px`; image `40 × 40px`; `overflow: hidden`; radius `999px`; image radius `50%`; clip `circle(50%)` | header `390 × 64px`; header overflow `0px`; document overflow `0px`; navigation, control, and account all inside |
| Dark `1440 × 900` | desktop control unchanged at `178 × 73px` | desktop slot unchanged at `48 × 48px`; image `60 × 60px`; circular crop unchanged | document overflow `0px` |
| Light `1440 × 900` | desktop control unchanged at `178 × 73px` | desktop slot unchanged at `48 × 48px`; image `60 × 60px`; circular crop unchanged | document overflow `0px` |

All four scenarios loaded `/brand/emke-emblem.jpg`, had the correct theme and page title, zero application console errors, and zero framework error overlays. Screenshot inspection confirmed that the 32px visual remains centered in the larger invisible touch target, the header hierarchy is unchanged, and desktop presentation is unaffected.

### Final touch-target verification

```bash
npx vitest run tests/brand-logo-presentation.test.tsx tests/app-shell.test.tsx tests/access-screen.test.tsx tests/final-review-page.test.tsx tests/ui-refresh.test.ts tests/light-theme-readability.test.ts
# 6 files passed, 87 tests passed

npx tsc --noEmit
# passed

npm run build
# passed

git diff --check
# passed
```
