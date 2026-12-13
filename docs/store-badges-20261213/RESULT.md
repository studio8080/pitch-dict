# Official store badges — 2026-12-13

Owner: Codex. Request: put official Google Play and App Store download buttons on the browser homepage. No deadline specified; publish and verify during this task.

- Replaced the Japanese homepage's Android text link with the official App Store and Google Play artwork already used on the company Games & Apps page. Both images retain their proportions, 48 px height and quarter-height clear space; small screens wrap the links.
- Confirmed the two public store listings belong to Pitch Dictionary and return HTTP 200. The company page already has the same links and byte-identical assets.
- Included both local badge files in the PWA asset cache and advanced the cache version. Added Japanese and English website update entries.
- Build completed. All 44 existing regression tests passed against the current main reference. The build also reproduced unrelated, pre-existing generated-page differences; those changes were excluded from this release.
- Isolated Chromium checked 320, 390, 768 and 1280 px: images loaded with correct proportions, no page overflow, keyboard focus and Enter activation reached the expected store URL. Both links work without JavaScript. The existing English/Japan region restriction is preserved.
- Security: only two static HTTPS destination links and local images; no new scripts, permissions, analytics or third-party image requests. SVG inspected for active content.
- Balance: outside scope; no glossary content, diagrams, game rules or paid features change.
- Save data: outside scope; no storage keys, editor state or purchase state change. Service Worker keeps the existing network-first HTML behavior.

Publication evidence is recorded after deployment in the task's Studio work note.
