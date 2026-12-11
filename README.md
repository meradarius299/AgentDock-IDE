# AgentDock IDE

AgentDock is a local coding workspace for reviewing edits from Ollama and LM Studio. Open a Git repository, assign tracked files to an agent, describe a change, and review the diff before applying it.

## Watch two agents work in parallel

![Two AgentDock agents work on separate proposals, with one editing two files and the other editing documentation](docs/demo.gif)

The recording uses the AgentDock interface and a simulated Ollama server so the demo is repeatable. Use the theme button in the top bar to switch between light and dark.

## Run agents in parallel

1. Open a file in **Project** or assign files under **Working on**. An agent can use up to 12 tracked UTF-8 files within a 160 KB total input.
2. Select the model and send the task. Click **Add agent** to configure and start another while the first is running.
3. Select an agent under **Agents** and open its **Changes** tab. Review the diff for each file, then choose **Accept diff** or **Discard proposal** for that agent.

Agents work from snapshots of their assigned files. Accepting a proposal writes the changed files into the working tree. If another agent or editor already changed one of those files, AgentDock rejects the proposal so you can generate it again.

## Workspace controls

- Use the top bar to see the Git branch, inspect the active file, review waiting proposals, and run or stop the selected agent.
- Use the left rail to open the project, editor, Git status, or file search. Press **Ctrl+P** or **Cmd+P** to jump to file search.
- Use the right rail to show or hide agents, check their activity, assign files, and open model settings.
- The status bar shows pending proposals, running agents, cursor position, file encoding, line endings, and language.

## Run locally

To build and run AgentDock, install Git, Node.js 22+, stable Rust with Cargo, and a C++23 compiler. For model-assisted edits, start Ollama on port 11434 or LM Studio's local server on port 1234.

```sh
npm ci
npm start -- /path/to/your/git-repository
```

Open [AgentDock](http://127.0.0.1:4173). For Ollama, download a coding model first, for example `ollama pull qwen2.5-coder:7b`. Select **Ollama**, click **Load models**, and choose the model. For LM Studio, start its OpenAI-compatible local server and load a model before connecting.

The server binds to loopback. Set `AGENTDOCK_PORT` to change the interface port. Use **Review edit** to preview a manual edit without a model server.

## Languages and architecture

| Language | Role |
| --- | --- |
| [TypeScript](src/app.ts) | File browser, editor, model controls and diff review in the local web interface |
| [Rust](backend/src) | Local HTTP server, Git and filesystem operations, model connectors and proposal lifecycle |
| [C++23](core/diff_stats.cpp) | Unified diff analysis and added/removed line counts, compiled into the Rust backend |
| [Python](tests/test_agentdock.py) | End-to-end tests with a temporary Git repository and simulated Ollama and LM Studio servers |

Agent proposals stay in memory for the current session until accepted or discarded.

## Development

From a clean checkout, run `npm ci` and `npm run build:ui`. Then run `npm run check` for TypeScript, Rust formatting and Rust unit tests. Run `npm test` with Python 3 to build the app and exercise the local workflow.

See [CHANGELOG.md](CHANGELOG.md) for release history.

## License

MIT. Copyright (c) 2026 meradarius299. See [LICENSE](LICENSE).
