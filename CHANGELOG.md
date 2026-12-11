# Changelog

## 0.3.2

- Publish an installer for Windows x64 and an AppImage and Debian package for Linux x64.
- Open the local IDE in the default browser from installed shortcuts.
- Test packaged builds before publishing and include SHA-256 checksums in each release.

## 0.3.1

- Redesign Welcome with recent-project shortcuts, model connection status, and a layout that adapts to narrow windows.
- Update the README walkthrough to show Welcome in both light and dark mode and follow an agent proposal through verification and approval.

## 0.3.0

- Open and switch local Git projects from a welcome screen with recent projects.
- Organize Settings into seven tabs and connect OpenRouter, DeepSeek, Gemini, and Mistral with session API keys.
- Set agent skills and instructions, switch conversations, and open each file's diff on its own.
- Run configured build, test, and sanitizer commands before accepting a proposal.

## 0.2.0

- Show session and daily API cost and reported token counts.
- Open workspace settings from the toolbar or Project panel. Choose light, dark, or system appearance.

- Add workspace commands, sidebars, agent cancellation, Git status, and file metadata in the status bar.

- Run multiple local agents in parallel, review their file changes separately, and accept or discard each proposal.

- Build the interface from TypeScript and run the local backend in Rust.
- Show added and removed line counts from the C++23 diff analyzer.
- Exercise Ollama, LM Studio, and manual edits using Python integration tests.

## 0.1.0

- Browse and edit tracked text files in a local Git repository.
- Connect to Ollama or LM Studio to propose single-file edits.
- Preview a unified diff and apply changes explicitly, with a stale-file check.
