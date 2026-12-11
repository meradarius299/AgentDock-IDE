# AgentDock IDE

**Run local coding agents and review what each one changed.**

AgentDock opens a Git repository as a workspace for **Ollama and LM Studio**. Give each agent a task and a set of files, let several agents work in parallel, and accept or discard each proposal after reviewing its diff.

![Two AgentDock agents work in parallel and submit separate diffs](docs/demo.gif)

**[Download the latest source release](https://github.com/meradarius299/AgentDock-IDE/releases/latest)** · [Quick start](#quick-start) · [Highlights](#highlights) · [Privacy](#privacy) · [Build from source](#build-from-source) · [Languages](#languages-and-architecture)

## Highlights

### Run models on your machine

Pick **Ollama** or **LM Studio**, load the models available on your local server, and choose a model for each agent.

<img src="docs/screenshots/model-settings.webp" alt="The Ollama provider and a loaded model in AgentDock" width="270">

### Give each agent its own task and files

Create agents as you need them and switch between them while they run. An agent takes a snapshot of its assigned files and can propose edits to several files in one go.

### Review every file before accepting an agent's proposal

Open the agent's **Changes** tab to see the diff for each modified file. Use **Accept diff** to apply that agent's proposal or **Discard proposal** to remove it. AgentDock checks for changes to affected files before applying the proposal.

![An agent's two-file proposal with a separate documentation agent ready for review](docs/screenshots/agent-review.webp)

### See usage for the session and day

The **Session** button in the toolbar and **Today** in the project panel open the usage summary. It shows API cost, completed model responses, and the number of tokens the model server reported. Locally run models have no API charge.

<img src="docs/screenshots/session-usage.webp" alt="AgentDock usage summary for this session and today" width="500">

### Edit and navigate your project

Browse the Git file tree, search with **Ctrl+P** or **Cmd+P**, and switch between the editor and diff. Review manual edits with **Review edit**. The status bar shows the active file's language, encoding, and line endings. Use the theme button to switch between light and dark. Open **Settings** from the toolbar or the Project panel to use the system theme, configure panels, or jump to model settings.

![AgentDock in dark mode with the source editor, project tree, and agent panel](docs/screenshots/editor-dark.webp)

<img src="docs/screenshots/settings.webp" alt="The Settings dialog with appearance and workspace options" width="500">

## Download

Download the latest source archive from [GitHub Releases](https://github.com/meradarius299/AgentDock-IDE/releases/latest), or clone `main`. Follow [Build from source](#build-from-source) to run AgentDock.

## Quick start

1. **Start a local model server.** Run Ollama or start the local server in LM Studio and load a coding model.
2. **Open a Git project.** Start AgentDock with the path to your Git repository and open [the local workspace](http://127.0.0.1:4173).
3. **Choose a model.** In **Agents**, select your provider, click **Load models**, and pick a model.
4. **Assign files and send a task.** Open a tracked file or add files under **Working on**. Use **Add agent** to start a separate task while the first one runs.
5. **Review the result.** Select an agent and open **Changes**. Read the diffs, then accept or discard the proposal.

The demo uses a simulated Ollama server to make the workflow repeatable.

## Requirements

### To use it

- Git and a browser for the local workspace.
- [Ollama](https://ollama.com/) or [LM Studio](https://lmstudio.ai/) for agent tasks.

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

AgentDock sends the task and the contents of the assigned files to the selected local server. Your model and provider determine how inference runs and which terms apply.

## Privacy

AgentDock serves the workspace on loopback. Model requests go to Ollama or LM Studio on loopback as well. Proposals stay in memory during the session, and accepting a proposal writes its changes to your working tree. The browser stores theme preferences and the usage totals.

## Build from source

```sh
git clone https://github.com/meradarius299/AgentDock-IDE.git
cd AgentDock-IDE
npm ci
npm start -- /path/to/your/git-repository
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

- Pass the Git repository path after `npm start --`. The current directory is used if no path is supplied.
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
