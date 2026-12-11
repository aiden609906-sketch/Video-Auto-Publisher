# macOS verification — 2026-11-16

- npm run build: passed.
- npm test: 152 passed, 0 failed, 0 skipped.
- Mac .command entrypoints: start, repeated start, stop, restart passed.
- Launcher integration: simultaneous start rejected; unrelated recorded process survives stop.
- Real Chrome: persistent profile context, local interface, Command+A replacement, Chinese/space-containing file path passed.
- Environment API: macOS reported supported; installed Google Chrome detected.
- Source snapshot: all 78 upstream files present; original Windows batch files retained.
- Independent review: concurrent start race found and fixed with exclusive launcher lock.

Limits: no live account login or upload to creator platforms performed. Windows was not run on a Windows host; existing Windows paths and batch entrypoints are retained and Windows-specific launch naming tests pass. This is a local web tool with executable Mac scripts, not a signed app bundle.
