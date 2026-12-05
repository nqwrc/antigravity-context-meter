# Changelog

All notable changes to the antigravity-context-meter extension will be documented in this file.

## [1.0.0] - 2026-08-27

### Fixed
- Status bar tooltip: command links are limited to the extension's own commands, and workspace and tool names are escaped before display.
- Session matching recognises POSIX paths (macOS/Linux), in addition to Windows drive paths.

### Added
- Initial release of Antigravity Context Window Meter.
- Real-time project-scoped status bar token counter.
- Reactive asynchronous file watching on session transcripts.
- Multi-window workspace-to-session disambiguation.
- QuickPick detailed inspection menu with turn and tool execution statistics.
- Direct shortcuts to open session transcripts and reveal artifact directories.
- Configurable warning thresholds and model context limits.
