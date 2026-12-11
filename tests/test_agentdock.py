"""Exercise the local server against a throwaway repo and both model protocols."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BINARY = ROOT / "backend" / "target" / "debug" / ("agentdock.exe" if os.name == "nt" else "agentdock")
BINARY = Path(os.environ.get("AGENTDOCK_TEST_BINARY", DEFAULT_BINARY)).resolve()


class MockModel(BaseHTTPRequestHandler):
    rendezvous = None

    def log_message(self, *_):
        pass

    def send_json(self, result, status=200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())

    def do_GET(self):
        if self.path == "/api/tags":
            self.send_json({"models": [{"name": "test-coder"}]})
        elif self.path == "/v1/models":
            self.send_json({"data": [{"id": "test-coder"}]})
        else:
            self.send_json({}, 404)

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        task = json.loads(payload["messages"][1]["content"])
        if "files" in task:
            self.multi_file_reply(task)
            return
        if task["task"] == "Parallel B" and self.rendezvous is not None:
            try:
                self.rendezvous.wait(timeout=3)
            except threading.BrokenBarrierError:
                self.send_json({}, 503)
                return
            self.send_json({"message": {"content": "parallel B\n"}})
            return
        if payload["model"] != "test-coder" or task["file"] != "sample.txt" or task["content"] != "before\n":
            self.send_json({}, 400)
        elif self.path == "/api/chat":
            self.send_json({"message": {"content": "ollama revision\n"}, "prompt_eval_count": 24, "eval_count": 6})
        elif self.path == "/v1/chat/completions":
            self.send_json({"choices": [{"message": {"content": "lmstudio revision\n"}}], "usage": {"prompt_tokens": 18, "completion_tokens": 5}})
        else:
            self.send_json({}, 404)


    def multi_file_reply(self, task):
        if task["task"] == "Parallel A" and self.rendezvous is not None:
            try:
                self.rendezvous.wait(timeout=3)
            except threading.BrokenBarrierError:
                self.send_json({}, 503)
                return
        edits = [
            {"file": source["file"], "content": task["task"] + " " + source["content"]}
            for source in task["files"]
        ]
        if task["task"] == "Out of scope":
            edits[0]["file"] = "unassigned.txt"
        self.send_json({"message": {"content": json.dumps({"edits": edits})}, "prompt_eval_count": 49, "eval_count": 21})


class AgentDockTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.repo = Path(temp.name)
        cls.file = cls.repo / "sample.txt"
        cls.file.write_bytes(b"before\n")
        cls.extra = cls.repo / "second.txt"
        cls.extra.write_bytes(b"second\n")
        subprocess.run(["git", "init", "-q", str(cls.repo)], check=True)
        subprocess.run(["git", "-C", str(cls.repo), "add", "."], check=True)

        for port in (11434, 1234):
            model = ThreadingHTTPServer(("127.0.0.1", port), MockModel)
            threading.Thread(target=model.serve_forever, daemon=True).start()
            cls.addClassCleanup(model.server_close)
            cls.addClassCleanup(model.shutdown)

        app = subprocess.Popen(
            [str(BINARY), str(cls.repo)], env={**os.environ, "AGENTDOCK_PORT": "0"},
            stdout=subprocess.PIPE, text=True, encoding="utf-8"
        )
        cls.addClassCleanup(app.stdout.close)
        cls.addClassCleanup(cls.stop_app, app)
        cls.origin = app.stdout.readline().strip().split(" · ")[-1]
        assert urlsplit(cls.origin).hostname == "127.0.0.1", cls.origin
        for _ in range(25):
            try:
                cls.request("/api/project")
                break
            except URLError:
                time.sleep(0.1)
        else:
            raise RuntimeError("The AgentDock server did not become ready.")

    @staticmethod
    def stop_app(app):
        app.terminate()
        app.wait(timeout=5)

    @classmethod
    def request(cls, path, body=None, expected=200, caller=None, project=None):
        data = None if body is None else json.dumps(body).encode()
        headers = {} if body is None else {
            "Content-Type": "application/json",
            "Origin": caller or cls.origin,
        }
        if project is not None:
            headers["X-AgentDock-Project"] = project
        try:
            response = urlopen(Request(cls.origin + path, data=data, headers=headers), timeout=5)
        except HTTPError as error:
            response = error
        with response:
            if response.status != expected:
                raise AssertionError((path, response.status, response.read()))
            content = response.read()
            return json.loads(content) if response.headers.get_content_type() == "application/json" else content

    def setUp(self):
        self.file.write_bytes(b"before\n")
        self.extra.write_bytes(b"second\n")

    def test_ui_and_both_model_protocols(self):
        self.assertIn(b"AgentDock IDE", self.request("/"))
        self.assertIn(b"/api/", self.request("/app.js"))
        self.assertIn("sample.txt", self.request("/api/project")["files"])
        self.assertEqual(self.request("/api/source?file=sample.txt")["content"], "before\n")
        for provider in ("ollama", "lmstudio"):
            with self.subTest(provider=provider):
                self.file.write_bytes(b"before\n")
                self.assertEqual(self.request("/api/models?provider=" + provider)["models"], ["test-coder"])
                proposal = self.request("/api/propose", {
                    "file": "sample.txt", "provider": provider, "model": "test-coder", "task": "Edit the example"
                })
                self.assertIn("+" + provider + " revision", proposal["diff"])
                self.assertEqual((proposal["added"], proposal["removed"]), (1, 1))
                input_tokens, output_tokens = (24, 6) if provider == "ollama" else (18, 5)
                self.assertEqual(proposal["usage"], {
                    "input_tokens": input_tokens, "output_tokens": output_tokens, "api_cost_cents": 0
                })
                self.assertEqual(self.file.read_bytes(), b"before\n")
                self.request("/api/apply", {"id": proposal["id"]})
                self.assertEqual(self.file.read_bytes(), (provider + " revision\n").encode())
                self.request("/api/apply", {"id": proposal["id"]}, expected=404)

    def test_manual_edit_rejects_cross_origin_and_stale_changes(self):
        proposal = self.request("/api/propose", {"file": "sample.txt", "replacement": "manual\n"})
        self.request("/api/apply", {"id": proposal["id"]}, expected=403, caller="http://example.test")
        self.file.write_bytes(b"external\n")
        self.request("/api/apply", {"id": proposal["id"]}, expected=409)
        self.assertEqual(self.file.read_bytes(), b"external\n")
        proposal = self.request("/api/propose", {"file": "sample.txt", "replacement": "manual\n"})
        self.request("/api/apply", {"id": proposal["id"]})
        self.assertEqual(self.file.read_bytes(), b"manual\n")
        self.request("/api/source?file=untracked.txt", expected=404)


    def agent_proposal(self, task, files=("sample.txt", "second.txt"), expected=200):
        return self.request("/api/agent-proposal", {
            "files": files, "provider": "ollama", "model": "test-coder", "task": task
        }, expected=expected)

    def test_agents_run_in_parallel_and_review_independently(self):
        MockModel.rendezvous = threading.Barrier(2)
        try:
            with ThreadPoolExecutor(2) as workers:
                first = workers.submit(self.agent_proposal, "Parallel A")
                second = workers.submit(self.agent_proposal, "Parallel B", ("sample.txt",))
                first, second = first.result(), second.result()
        finally:
            MockModel.rendezvous = None

        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual([file["file"] for file in first["files"]], ["sample.txt", "second.txt"])
        self.assertEqual([file["file"] for file in second["files"]], ["sample.txt"])
        self.assertEqual(self.file.read_bytes(), b"before\n")
        self.assertEqual(self.extra.read_bytes(), b"second\n")
        self.request("/api/apply-agent", {"id": second["id"]})
        self.assertEqual(self.file.read_bytes(), b"parallel B\n")
        self.request("/api/apply-agent", {"id": first["id"]}, expected=409)
        self.assertEqual(self.extra.read_bytes(), b"second\n")

    def test_accept_whole_batch_and_reject_unassigned_paths(self):
        self.agent_proposal("Out of scope", expected=502)
        proposal = self.agent_proposal("Update")
        self.request("/api/apply", {"id": proposal["id"]}, expected=400)
        self.assertEqual(proposal["usage"], {"input_tokens": 49, "output_tokens": 21, "api_cost_cents": 0})
        applied = self.request("/api/apply-agent", {"id": proposal["id"]})
        self.assertEqual(len(applied["files"]), 2)
        self.assertEqual(self.file.read_bytes(), b"Update before\n")
        self.assertEqual(self.extra.read_bytes(), b"Update second\n")
        discarded = self.agent_proposal("Next")
        self.request("/api/discard-proposal", {"id": discarded["id"]})
        self.request("/api/apply-agent", {"id": discarded["id"]}, expected=404)


    def test_project_switch_keeps_proposals_and_requests_in_their_workspace(self):
        original = self.request("/api/project")
        candidate = self.request("/api/propose", {"file": "sample.txt", "replacement": "old workspace\n"})
        with tempfile.TemporaryDirectory() as name:
            other = Path(name)
            other_file = other / "sample.txt"
            other_file.write_bytes(b"second workspace\n")
            subprocess.run(["git", "init", "-q", name], check=True)
            subprocess.run(["git", "-C", name, "add", "."], check=True)
            try:
                opened = self.request("/api/open-project", {"path": name})
                self.assertNotEqual(opened["id"], original["id"])
                self.request("/api/source?file=sample.txt", project=original["id"], expected=409)
                self.assertEqual(self.request("/api/source?file=sample.txt", project=opened["id"])["content"], "second workspace\n")
                self.request("/api/apply-agent", {"id": candidate["id"]}, project=opened["id"], expected=404)
                self.assertEqual(other_file.read_bytes(), b"second workspace\n")
            finally:
                self.request("/api/open-project", {"path": str(self.repo)})

    def test_checks_run_with_proposed_edits_in_a_separate_copy(self):
        proposal = self.request("/api/propose", {"file": "sample.txt", "replacement": "candidate\n"})
        result = self.request("/api/verify-proposal", {"id": proposal["id"], "checks": [
            {"name": "Build", "command": [sys.executable, "-c",
             "from pathlib import Path; assert Path('sample.txt').read_text().strip() == 'candidate'; print('Verified proposal')"]},
            {"name": "Tests", "command": [sys.executable, "-c", "raise SystemExit(4)"]},
        ]})
        self.assertEqual([check["passed"] for check in result["checks"]], [True, False])
        self.assertIn("Verified proposal", result["checks"][0]["output"])
        self.assertEqual(self.file.read_bytes(), b"before\n")
        self.file.write_bytes(b"changed\n")
        self.request("/api/verify-proposal", {"id": proposal["id"], "checks": [
            {"name": "Build", "command": [sys.executable, "-V"]},
        ]}, expected=409)

    def test_provider_keys_are_reported_by_name_only(self):
        self.request("/api/models?provider=openrouter", expected=400)
        key = "test-key-not-a-credential"
        try:
            self.assertEqual(self.request("/api/provider-keys", {"provider": "openrouter", "key": key}), {"configured": ["openrouter"]})
            self.assertEqual(self.request("/api/provider-keys"), {"configured": ["openrouter"]})
        finally:
            self.request("/api/provider-keys", {"provider": "openrouter", "key": None})
        self.assertEqual(self.request("/api/provider-keys"), {"configured": []})


if __name__ == "__main__":
    unittest.main()
