# EMKE Design Review VIS Outline and Light Theme

**Date:** 2026-08-09
**Status:** Approved design, pending implementation
**Scope:** VIS source navigation and application-wide light/dark theme behavior
**Out of scope:** API contracts, permissions, VIS source content, Markdown parsing semantics, AI review prompts, database storage, and deployment

## 1. Objective

Make the VIS standard source easy to scan and navigate when the source contains many Markdown sections, and add an application-wide white interface while retaining the existing dark interface.

The application defaults to the light theme for users who have not chosen a theme. A user's explicit theme choice persists across refreshes. Existing product behavior, role permissions, review data, bilingual copy, VIS content, and AI-source semantics remain authoritative.

## 2. Approved Direction

- Replace the flat 78-item VIS navigation with a hierarchy derived from the existing Markdown heading levels.
- Treat level-two headings as chapter groups and deeper headings as nested chapter entries.
- Keep the selected section detail view and the complete Markdown source disclosure.
- Use the existing design-token architecture for both themes and remove theme-breaking hard-coded dark surface colors from affected application UI.
- Default to light, retain dark, and expose a persistent theme switch in both desktop and mobile application chrome.
- Do not add routes, backend state, new VIS categories, or a second source of truth for the Markdown structure.

## 3. VIS Navigation

### 3.1 Outline model

The client builds a display outline from the ordered `sections` response and its existing `headingLevel` field.

- A level-two section starts a chapter group.
- Level-three through level-six sections belong to the most recent level-two chapter and retain relative indentation.
- A level-one document title is presented as document context rather than as a peer chapter.
- Sections that appear before the first level-two heading remain available in a document-introduction group.
- Unexpected or skipped heading levels remain visible and are normalized only for display indentation; source order and source data do not change.

The outline transformation is a pure helper in `src/shared/visDisplay.ts`. `VisPage` owns selection, query, and expanded chapter state.

### 3.2 Chapter presentation

The left navigation contains:

1. A sticky search area with the search input and result count.
2. Collapsible chapter headers showing the chapter number or source title, chapter name, and descendant count.
3. Nested section buttons with visible indentation, readable multi-line titles, and a distinct selected indicator.

Chapter headers use native button disclosure semantics with `aria-expanded` and `aria-controls`. Selecting a nested section updates the detail region without changing the source order.

The first chapter containing the selected section is expanded on initial load. Other chapters may be collapsed to reduce visual noise. A selected section is never hidden by a collapsed parent.

### 3.3 Search behavior

Search continues to match section title, inferred rule type, and section content case-insensitively.

- Matching sections are shown with their chapter context.
- Chapters containing matches expand automatically while a query is active.
- The search header displays the number of matching sections.
- Clearing the query restores the user's chapter expansion state.
- A no-result state replaces the outline without clearing the current detail selection.

Search does not alter server data, VIS parsing, or AI review behavior.

### 3.4 Reading region

The selected-section view adds a compact breadcrumb showing document, chapter, and section context. The section rule type remains visible as secondary metadata.

Body copy keeps source line breaks and receives a readable text width and line height. The complete source remains inside the existing collapsed disclosure and is not duplicated at the same visual hierarchy as the selected section.

### 3.5 Responsive behavior

On wide screens the outline and reading region remain side by side, with a stable outline width and independently scrollable chapter list.

On narrow screens the outline stacks above the selected section. Its height is bounded so the selected content remains reachable without scrolling through the complete chapter tree. Chapter controls and section rows meet the existing minimum touch-target requirement.

## 4. Theme System

### 4.1 Theme state

The supported themes are `light` and `dark`.

- If local storage contains a valid explicit choice, the application restores it.
- If there is no stored choice, the application uses `light` regardless of operating-system preference.
- Theme changes update the root `data-theme` attribute and matching theme class.
- Theme changes persist in local storage.
- Invalid stored values fall back to `light`.

Theme preference is local presentation state. It is not written to the server and is not tied to user roles or sessions.

### 4.2 Theme control

A reusable `ThemeSwitcher` is rendered in:

- the desktop sidebar account area, next to the existing language control;
- the mobile top-bar account area.

The switch exposes explicit light and dark options with text or accessible labels, selected state, keyboard operation, and a minimum 44-pixel touch target on mobile. It uses the installed icon library when an icon is shown.

The login screen also follows the selected theme. A user can change the theme after entering the workspace; the stored choice applies when the login screen is shown again.

### 4.3 Light visual language

The light theme uses:

- white primary surfaces;
- off-white or very light neutral application canvas;
- neutral gray borders and separators;
- dark high-emphasis text and readable gray supporting text;
- the existing primary action and semantic colors;
- restrained shadows only where surface separation cannot be communicated by border and background alone.

The change is a theme addition rather than a brand redesign. It does not introduce gradients, decorative effects, new fonts, or a new action-color hierarchy.

### 4.4 Dark compatibility

The existing dark appearance remains available. Shared components use semantic theme tokens for canvas, surfaces, text, borders, fields, overlays, and interactive states.

Hard-coded dark colors that prevent light rendering are replaced with theme tokens or theme-scoped values. Semantic colors for errors, warnings, success, workflow status, annotations, and image overlays retain sufficient contrast in both themes.

## 5. Component and Data Boundaries

- `App`: owns theme state, storage restoration, and root theme synchronization.
- `ThemeSwitcher`: renders the accessible theme control and emits a theme selection.
- `Shell`: places the theme control in desktop and mobile chrome.
- `VisPage`: owns outline selection, search query, and chapter expansion state.
- `src/shared/visDisplay.ts`: owns pure outline construction and search helpers.
- `src/styles.css`: owns semantic light/dark tokens and responsive presentation.

No global state library, new router, API endpoint, or database field is introduced.

## 6. Error Handling and Edge Cases

- A missing or loading VIS response keeps the existing loading and request-error behavior.
- An empty section array shows an empty navigation state and no invalid selection.
- Duplicate or empty section identifiers use stable client display keys without modifying the server payload.
- Skipped Markdown heading levels remain navigable.
- A search result cannot leave its containing chapter collapsed.
- Local-storage read or write failures fall back to in-memory light-theme behavior without blocking the application.
- Theme controls remain usable for every application role.

## 7. Accessibility

- Chapter disclosures expose expanded state and controlled-region relationships.
- Section selection remains a semantic button action with an exposed pressed or current state.
- Search results and empty states are conveyed in text, not color alone.
- Light and dark themes retain visible `:focus-visible` treatment.
- Text, borders, controls, and selected states meet practical contrast requirements in both themes.
- Motion respects the existing `prefers-reduced-motion` behavior.

## 8. Verification

Implementation follows test-driven development.

Automated verification covers:

- hierarchy construction from level-one through level-six headings;
- introduction sections and skipped heading levels;
- chapter descendant counts and stable source order;
- search matching with preserved chapter context;
- theme default, invalid-value fallback, restoration, and persistence;
- theme control placement and accessible state;
- VIS outline disclosure and selected-section behavior;
- existing full test suite and production build;
- React Doctor score without regression.

Browser verification covers:

- light-theme login, dashboard, new task, review detail, VIS, and settings views;
- dark-theme compatibility for the same application shell and VIS view;
- desktop VIS chapter expansion, selection, search, clearing search, and full-source disclosure;
- mobile theme switching and bounded VIS navigation;
- keyboard focus and theme persistence after refresh.

Browser, build, and automated-test evidence remain separate. Passing tests and build do not replace visual acceptance of both themes.
