# Login Preferences Popover Design

**Date:** 2026-08-10

**Status:** Approved approach A

**Scope:** Login screen language and appearance controls only

## Goal

Move the language and light/dark mode controls out of the login card and expose them from a fixed gear trigger in the lower-left corner of the page. The result should reduce visual weight inside the login form while preserving discoverability, accessibility, persistence, and responsive behavior.

## Confirmed product decision

The login-page popover contains only:

- Language: Chinese / English
- Appearance: Light / Dark

It does not show the authenticated account actions, user identity, role switching, or logout.

## Chosen approach

Create a dedicated login preferences surface that reuses the existing account-settings interaction primitives:

- `LanguageSwitcherControl`
- `ThemeSwitcher`
- `useAccountSettingsOverlay` behavior for positioning, outside-click dismissal, Escape dismissal, focus placement, and focus restoration
- Existing settings-panel visual tokens and mobile bottom-sheet treatment

The unauthenticated panel remains a separate component rather than adding conditional visibility flags to `AccountSettingsPanel`. This keeps login preferences independent from session-only account actions.

## Layout and visual behavior

### Login card

- Remove the current top-aligned language and appearance controls from `.access-card`.
- Do not leave an empty row or compensating spacer.
- Keep the title, description, form fields, validation message, and submit action in their existing order.

### Fixed trigger

- Place one icon-only gear button at the viewport's lower-left corner, outside the login card.
- Use a minimum interactive size of 44 by 44 pixels.
- Offset it from the viewport edge using the existing spacing scale and `env(safe-area-inset-left)` / `env(safe-area-inset-bottom)` where applicable.
- The button exposes `aria-label`, `aria-expanded`, and `aria-controls`.
- The expanded state uses the same hover/selected language as the authenticated settings trigger.

### Desktop popover

- Anchor the panel to the gear trigger and prefer opening above and to the right.
- Clamp the panel inside the viewport with a 12-pixel minimum margin.
- Use the existing surface, border, radius, shadow, and preference-row styles so it reads as the same settings system.
- The header contains a localized preferences title and a close button; it contains no avatar or account text.

### Mobile popover

- At the existing mobile breakpoint, present the panel as the same bottom sheet used by account settings.
- Respect bottom safe-area insets.
- Keep all options at least 44 pixels high and allow vertical scrolling if the available height is constrained.
- Use the existing dimmed backdrop to separate the modal surface from the login form.

## Interaction and accessibility

- Clicking the gear toggles the panel.
- Opening focuses the first interactive control.
- Clicking outside, pressing Escape, or activating the close button closes the panel.
- Closing restores focus to the gear trigger.
- Language and theme buttons retain their current `aria-pressed` semantics and localized accessible names.
- Theme and language updates remain immediate and continue using their current local-storage persistence paths.
- The controls remain operable with keyboard, pointer, and touch input.

## Component structure

- Add a focused `AccessPreferencesPanel` component for the unauthenticated surface.
- Use the current shared switcher components inside two labeled preference rows.
- Reuse the overlay hook; if its account-specific naming prevents clean reuse, extract or alias the generic behavior without changing authenticated behavior.
- Keep `AccountSettingsPanel` and authenticated account actions unchanged.
- `AccessScreen` owns the open state, reads language and its change handler from `useI18n`, and continues receiving the existing theme value and change handler.

## Responsive and edge cases

- The fixed trigger must not overlap the login card at narrow desktop widths or mobile sizes.
- The panel must stay within the visible viewport after resize, zoom, orientation change, or captured scroll.
- Long localized labels must not force the switchers outside the panel.
- The gear remains visible in both themes and has a clear focus ring.
- Switching language while the panel is open updates all labels without closing it.
- Switching theme while the panel is open must not cause position or focus loss.

## Testing and acceptance criteria

Implementation is accepted when all of the following are verified:

1. No language or theme control remains inside the login card.
2. A lower-left gear trigger opens a panel containing only language and appearance controls.
3. Language and theme changes apply immediately and persist after reload.
4. The panel closes through close button, outside pointer interaction, and Escape, then restores trigger focus.
5. Desktop placement stays inside the viewport; mobile uses the existing safe-area-aware bottom-sheet layout.
6. Every icon-only trigger and option meets the 44-by-44-pixel minimum target.
7. Authenticated account settings retain user identity, role switching, logout, and existing responsive behavior.
8. Targeted component tests, responsive overlay tests, the existing UI test suite, build, and React Doctor complete without new failures.

## Out of scope

- Changing authentication, roles, session persistence, or database behavior
- Redesigning the login form typography or field layout
- Changing the authenticated account-settings information architecture
- Adding system-theme detection or additional language choices
