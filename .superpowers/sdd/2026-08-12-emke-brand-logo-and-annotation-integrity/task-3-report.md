# Task 3 Report: Verified Frame Binding and Annotation Suppression

## Outcome

- AI issues now resolve to a selected Frame only when the returned `frame_name` is an exact, unique match, with a single-selected-Frame fallback.
- Multi-Frame responses with missing, unknown, or duplicate Frame names retain issue text and suggestions while dropping Frame identity and visual coordinates.
- Internal review detail and public final-review payloads suppress historical AI annotations unless they have a concrete `frameId` and explicit `confidence >= 0.8`.
- Department issues with `origin: "department"` and independent final-review annotations remain exempt from the AI confidence gate and retain their original coordinates and behavior.
- Internal and public canvases use the same strict Frame-aware presentation helper; unbound AI annotations are never painted on an active Frame.
- Geometry characterization confirms that the existing percentage overlay remains stable at 50%, 100%, and 220% zoom, so CSS/zoom is not the coordinate-error cause.

## TDD Evidence

### RED

Focused command:

```bash
npx vitest run tests/ai-review-background-api.test.ts tests/workflow-and-filters.test.ts tests/review-detail-presentation.test.tsx tests/review-canvas.test.tsx
```

Observed before implementation: 4 files, 111 tests, 105 passed and 6 failed.

The failures proved:

1. a sole selected Frame remained unbound when `frame_name` was omitted;
2. a multi-Frame issue without `frame_name` kept its annotation;
3. an unknown Frame name leaked into the saved issue;
4. a duplicated exact Frame name bound to the first match;
5. an unbound historical AI annotation remained in the internal detail API;
6. the strict UI helper did not exist.

Public-path RED command:

```bash
npx vitest run tests/final-review-api.test.ts tests/final-review-page.test.tsx
```

Observed before implementation: 2 files, 118 tests, 116 passed and 2 failed. The public `safeIssue` path returned an unbound AI annotation, and the public canvas painted it on the selected Frame.

An additional RED characterization verified that a historical `origin: "ai"` annotation marked `source: "manual"` is still suppressed when it lacks a concrete `frameId`.

### GREEN

Affected tests:

```text
7 test files passed
274 tests passed
0 failed
```

Full suite:

```text
41 test files passed
547 tests passed
0 failed
```

### Review Fix: `issue.origin` Overrides Annotation Source

Independent review identified that a bound issue with `origin: "ai"` could still bypass the explicit-confidence rule when its nested annotation carried `source: "manual"`. The rule is now determined only by the issue origin: every AI-origin annotation requires a concrete `frameId` and explicit `confidence >= 0.8`.

Review-fix RED command:

```bash
npx vitest run tests/ai-review-background-api.test.ts tests/final-review-api.test.ts tests/review-detail-presentation.test.tsx tests/final-review-page.test.tsx
```

Observed before the review fix: 4 files, 159 tests, 155 passed and 4 failed. The failures independently exercised the internal detail API, public `safeIssue` payload, internal canvas filter, and public canvas. In each path, bound `origin: "ai"` records with nested `source: "manual"` incorrectly retained missing or `0.79` confidence annotations.

After the two-line production fix, the same command passed 159/159. Explicit `confidence: 0.8` remained visible, a true `origin: "department"` annotation without confidence remained visible, and independent `finalAnnotations` remained unchanged.

React Doctor scoped to the review-fix diff completed with score 84/100 and no findings.

## Verification

| Check | Result |
| --- | --- |
| Focused and affected Vitest command from the brief | 274/274 passed |
| Full `npm test` | 547/547 passed |
| `npx tsc --noEmit` | passed |
| `npm run build` | passed; 85 modules transformed |
| `git diff --check` | passed |
| React Doctor scoped to changes since `HEAD` | completed; one existing `ReviewDetail` use-state architecture warning, no new annotation-helper finding |

## Scope and Compatibility Notes

- The public page needed two additional presentation/type files beyond the brief's initial file list because its actual canvas is implemented in `src/final-review/FinalReviewPresentation.tsx`, not `src/main.tsx`.
- `tests/api-storage.test.ts` received concrete Frame IDs in legacy fixtures so its original assertion continues to test bound, precise annotations rather than the newly forbidden unbound case.
- Existing Task 1 brand files and Task 2 provider tuning, timeouts, URL, and image-detail behavior were not modified by Task 3.
- No migration rewrites historical records. Unsafe coordinates are removed only from responses; issue text and stored audit evidence remain intact.
- Nested annotation `source` cannot reclassify an AI-origin issue; only `issue.origin` determines whether the AI confidence gate applies.

## Remaining Concern

- React Doctor reports the pre-existing large `ReviewDetail` component as a candidate for reducer-based state organization. That architectural refactor is unrelated to Frame binding and was intentionally left outside this task.
