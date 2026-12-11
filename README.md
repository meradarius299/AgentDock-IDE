# AgentDock IDE

**Run local coding agents and review what each one changed.**

AgentDock opens a Git repository as a workspace for **Ollama and LM Studio**. Give each agent a task and a set of files, let several agents work in parallel, and accept or discard each proposal after reviewing its diff.

**[Download for Windows and Linux](#download)** · [Walkthrough](#walkthrough) · [Quick start](#quick-start) · [Highlights](#highlights) · [Privacy](#privacy) · [Build from source](#build-from-source) · [Languages](#languages-and-architecture)

## Walkthrough

![AgentDock walkthrough showing Welcome in light and dark mode, model connections, two parallel agents, passing checks, and diff approval](docs/welcome-tour.gif)

From **Welcome**, check your model connections, switch themes, and open a recent Git project. Set up verification in **Settings → Toolchain**, then assign the formatter and its test to one agent and the README to another. Review their diffs separately, run the checks, and apply the verified changes. The recording uses sample repositories and a simulated Ollama server.

## Highlights

### Open and switch Git projects

Start AgentDock without a path to open Welcome. Choose a recent project or use **Open project** to select a different local Git repository. Welcome also shows the availability of Ollama and LM Studio and whether you saved any cloud API keys for this session.

![AgentDock Welcome in light mode with recent projects, model connections, and the Toolchain shortcut](docs/screenshots/welcome.webp)

<details>
<summary>Welcome in dark mode</summary>

![AgentDock Welcome in dark mode](docs/screenshots/welcome-dark.webp)

</details>

### Run models on your machine

Pick **Ollama** or **LM Studio**, load the models available on your local server, and choose a model for each agent.

<img src="docs/screenshots/model-settings.webp" alt="The Ollama provider and a loaded model in AgentDock" width="270">

### Configure agents and keys

**Settings** includes tabs for Agents & Keys, Skills, Appearance, Shortcuts, Toolchain, Languages, and About. Use **Agents & Keys** to connect local models or supply a session API key for OpenRouter, DeepSeek, Gemini, or Mistral. Use **Skills** to set instructions for the selected agent and the Agents panel to toggle built-in skills.

![Settings with local model controls and cloud provider key fields](docs/screenshots/agents-keys.webp)

### Give each agent its own task and files

Create agents as you need them and switch between them while they run. An agent takes a snapshot of its assigned files and can propose edits to several files in one go.

### Review every file before accepting an agent's proposal

Open the agent's **Changes** tab to see the diff for each modified file. Use **Accept diff** to apply that agent's proposal or **Discard proposal** to remove it. AgentDock checks for changes to affected files before applying the proposal.

![An agent's two-file proposal with a separate documentation agent ready for review](docs/screenshots/agent-review.webp)

### Verify proposals before applying them

In **Settings → Toolchain**, configure build, test, or sanitizer commands as JSON arrays of arguments. Run the checks when reviewing a proposal or enable **Verify when proposals finish**. Commands run on a temporary copy of tracked files with the proposed edits, using your local user permissions.

![A proposed change with passing build and test checks](docs/screenshots/verification.webp)

### See usage for the session and day

The **Session** button in the toolbar and **Today** in the project panel open the usage summary. It shows reported API costs, completed model responses, and reported tokens. Locally run models have no API charge. Cloud responses only contribute to the displayed cost when the provider supplies a price.

<img src="docs/screenshots/session-usage.webp" alt="AgentDock usage summary for this session and today" width="500">

### Edit and navigate your project

Browse the Git file tree, search with **Ctrl+P** or **Cmd+P**, and switch between the editor and diff. Review manual edits with **Review edit**. The status bar shows the active file's language, encoding, and line endings. Use the theme button to switch between light and dark. Open **Settings** from the toolbar or the Project panel to use the system theme, configure panels, or jump to model settings.

![AgentDock in dark mode with the source editor, project tree, and agent panel](docs/screenshots/editor-dark.webp)

<img src="docs/screenshots/settings.webp" alt="The Settings dialog with appearance and workspace options" width="500">

## Download

| System | Download | Start |
| --- | --- | --- |
| Windows 10 or 11 (x64) | [Windows installer (.exe)](https://github.com/meradarius299/AgentDock-IDE/releases/latest/download/AgentDock-windows-x64-setup.exe) | Run the installer and open **AgentDock IDE** from Start. |
| Debian 12 or Ubuntu 22.04 and newer (x64) | [Debian package (.deb)](https://github.com/meradarius299/AgentDock-IDE/releases/latest/download/agentdock-linux-amd64.deb) | Run `sudo apt install ./agentdock-linux-amd64.deb`, then open AgentDock IDE from the app menu. |
| Other recent Linux distributions (x64, glibc 2.35+) | [AppImage](https://github.com/meradarius299/AgentDock-IDE/releases/latest/download/AgentDock-linux-x86_64.AppImage) | Run `chmod +x AgentDock-linux-x86_64.AppImage` and then `./AgentDock-linux-x86_64.AppImage` from a terminal. |

The packaged app starts the local server and opens AgentDock in your browser. Keep its terminal open while you work. Install Git to open repositories and start Ollama or LM Studio if you plan to use local models. The Windows installer is unsigned.

If the AppImage reports a FUSE error, run `./AgentDock-linux-x86_64.AppImage --appimage-extract-and-run`.

[SHA-256 checksums](https://github.com/meradarius299/AgentDock-IDE/releases/latest/download/SHA256SUMS.txt) · [All releases and source archives](https://github.com/meradarius299/AgentDock-IDE/releases)

## Quick start

1. **Connect a model.** Start Ollama or LM Studio and load a coding model, or add a cloud key in **Settings → Agents & Keys**.
2. **Open a Git project.** Start AgentDock and open [the local workspace](http://127.0.0.1:4173). Choose a project from the welcome screen or pass its path at launch.
3. **Choose a model.** In **Agents**, select your provider, click **Load models**, and pick a model.
4. **Assign files and send a task.** Open a tracked file or add files under **Working on**. Use **Add agent** to start a separate task while the first one runs.
5. **Review the result.** Select an agent and open **Changes**. Use **Open diff** to inspect a file and **Run checks** if you've configured verification. Choose **Accept diff** or **Discard proposal** for that agent.

## Requirements

### To use it

- Git and a browser for the local workspace.
- [Ollama](https://ollama.com/), [LM Studio](https://lmstudio.ai/), or an API key for one of the cloud providers listed below.

### To build it

- Node.js 22+ and npm.
- Stable Rust and Cargo.
- A C++23 compiler.
- Python 3 for the integration tests.

## Providers and terms

| Provider | Local endpoint | Setup |
| --- | --- | --- |
| [Ollama](https://docs.ollama.com/) | `127.0.0.1:11434` | Download a model and keep Ollama running. |
| [LM Studio](https://lmstudio.ai/docs/developer) | `127.0.0.1:1234` | Load a model and start the OpenAI-compatible local server. |

The supported cloud providers are [OpenRouter](https://openrouter.ai/), [DeepSeek](https://api-docs.deepseek.com/), [Gemini](https://ai.google.dev/gemini-api/docs/openai), and [Mistral](https://docs.mistral.ai/). Their API terms and pricing apply when you select a cloud model.

## Privacy

AgentDock serves the workspace on loopback. Local models receive their requests on loopback. Cloud models receive the task, assigned file contents, and agent instructions over HTTPS at the selected provider. The backend keeps API keys in memory for the server session. The browser stores theme preferences, recent project paths, verification settings, and usage totals.

## Build from source

```sh
git clone https://github.com/meradarius299/AgentDock-IDE.git
cd AgentDock-IDE
npm ci
npm start
```

Open [the workspace](http://127.0.0.1:4173) in your browser. `npm start` compiles the interface and launches the Rust backend.

For development and tests:

```sh
npm run build:ui
npm run check
npm test
```

`npm run check` checks TypeScript, Rust formatting, and unit tests. `npm test` builds the app and runs Python integration tests with simulated local model servers.

## Project configuration

- Run `npm start` for the project picker or `npm start -- /path/to/repository` to open a project directly.
- Set `AGENTDOCK_PORT` to use a port other than `4173`.
- Assign up to 12 tracked UTF-8 files to an agent, with a combined input limit of 160 KB.

## Languages and architecture

| Language | What it does | Source |
| --- | --- | --- |
| **Rust** | Local HTTP server, Git and filesystem operations, model connectors, and the proposal lifecycle | [backend/src](backend/src) |
| **TypeScript** | Project tree, editor, agent controls, usage display, and diff review | [src/app.ts](src/app.ts) |
| **C++23** | Unified diff analysis and counts of added and removed lines | [core/diff_stats.cpp](core/diff_stats.cpp) |
| **Python** | End-to-end tests with a temporary Git repository and simulated Ollama and LM Studio servers | [tests/test_agentdock.py](tests/test_agentdock.py) |

The browser sends workspace requests to Rust. The backend builds diffs and calls the C++ core to count changed lines. The interface displays each agent's proposal separately.

## Release history

See [CHANGELOG.md](CHANGELOG.md) for recent changes and [GitHub Releases](https://github.com/meradarius299/AgentDock-IDE/releases) for tagged versions.

## License

[MIT](LICENSE) © 2026 meradarius299.
