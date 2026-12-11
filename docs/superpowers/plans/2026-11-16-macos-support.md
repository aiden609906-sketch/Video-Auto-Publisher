# macOS compatibility implementation plan

**Goal:** Run the existing Windows publisher on macOS from the same source.
**Architecture:** Keep Node, React, Playwright and existing publish adapters. Add platform-specific browser discovery, keyboard handling, and a detached Mac service launcher.
**Constraints:** Preserve Windows batch entrypoints and manual final publishing. Do not migrate login profiles between operating systems. Download source into the user-selected project directory.

- [x] Download original upstream main source snapshot; inspect Windows-only behavior.
- [x] Add failing Mac tests for browser detection, manual application names, and profile channel recognition.
- [x] Implement macOS browser paths and keyboard modifiers; retain Windows behavior.
- [x] Add executable start/stop `.command` files and PID-based service management.
- [x] Fix missing multer build typings; make browser tests select an installed browser and canonicalize macOS temp paths.
- [x] Verify build, full regression suite, actual Mac service lifecycle and Chrome smoke check.
- [x] Document usage and practical verification limits.

Review focus: Chinese/space-containing paths; Edge missing but Chrome present; user-level browser installations; repeated startup; stale PID or occupied port.

Validation: npm run build passed; npm test passed 152/152; real Chrome smoke and Mac command lifecycle passed. Review found concurrent startup race; fixed with exclusive lock and a RED→GREEN integration test.
