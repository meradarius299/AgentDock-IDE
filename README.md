# AgentDock IDE

AgentDock is a local coding workspace for reviewing edits from Ollama and LM Studio. Open a Git repository, select a tracked file, describe a change, and review the diff before applying it.

## Watch a local edit

![AgentDock demo: open a tracked file, load an Ollama model, submit a task, inspect the diff, and apply the change](docs/demo.gif)

The recording uses the AgentDock interface and a simulated Ollama response so the demo is repeatable.

1. Open a tracked file from the **Files** panel.
2. Select **Ollama**, click **Load**, and choose a model.
3. Enter a task and click **Propose changes**.
4. Review the diff under **Changes**, then click **Apply changes** to write the edit to your working tree.

## Run locally

Requirements are Git and Node.js 22 or later. For model-assisted edits, start Ollama on port 11434 or LM Studio's local server on port 1234.

```sh
npm start -- /path/to/your/git-repository
```

Open [AgentDock](http://127.0.0.1:4173). For Ollama, download a coding model first, for example `ollama pull qwen2.5-coder:7b`. Select **Ollama**, click **Load**, and choose the model. For LM Studio, start its OpenAI-compatible local server and load a model before connecting.

The server binds to loopback. Set `AGENTDOCK_PORT` to change the interface port. Use **Review edit** to preview a manual edit without a model server.

## Version 0.1.0

This release supports single-file edits for tracked UTF-8 files. Proposals stay in memory until applied. AgentDock writes accepted changes to the current working tree and rejects proposals if the file changed during review. It does not create commits, run terminal commands proposed by the model, or execute the changed code.

The version in `package.json` is used by the interface. Record releases in [CHANGELOG.md](CHANGELOG.md) and tag each release with the matching version, such as `v0.1.0`.

## License

MIT. Copyright (c) 2026 meradarius299. See [LICENSE](LICENSE).
