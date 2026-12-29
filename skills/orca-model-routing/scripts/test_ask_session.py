"""Exercise the CLI with synthetic sessions and no real external commands."""

from __future__ import annotations

import io
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

if __package__:
    from . import ask_session as helper
else:
    import ask_session as helper


def result(stdout="", stderr="", code=0):
    return subprocess.CompletedProcess([], code, stdout, stderr)


def session(sid, **fields):
    return dict(id=sid, source="codex", ended_at="2026-01-02", title="Review " + sid, **fields)


def payload(*candidates, text="synthetic transcript"):
    return {"candidates": list(candidates), "messages": [{"role": "user", "text": text}]}


class AskSessionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = pathlib.Path(temp.name)
        self.sessions = self.home / ".pi/agent/sessions"
        self.sessions.mkdir(parents=True)
        self.mock(patch.object(pathlib.Path, "home", return_value=self.home))
        self.mock(patch.dict(os.environ, {}, clear=True))
        self.which = self.mock(patch.object(helper.shutil, "which", side_effect=lambda name: "/bin/" + name))
        self.run_cli = self.mock(patch.object(helper.subprocess, "run", return_value=result("answer")))

    def mock(self, patcher):
        mock = patcher.start()
        self.addCleanup(patcher.stop)
        return mock

    def invoke(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with patch.object(sys, "argv", ["ask_session.py", *argv]), redirect_stdout(out), redirect_stderr(err):
            try:
                code = helper.main()
            except SystemExit as exc:
                code = exc.code
        return code, out.getvalue(), err.getvalue()

    def test_pi_ambiguity_reports_all_files_and_never_starts_pi(self):
        for name in ("a-part.jsonl", "b-part-extra.jsonl"):
            (self.sessions / name).touch()
        code, _, err = self.invoke("ask", "pi:part", "question")
        self.assertEqual(code, 3)
        self.assertIn("a-part.jsonl", err)
        self.assertIn("b-part-extra.jsonl", err)
        self.run_cli.assert_not_called()

    def test_exact_pi_stem_or_name_wins_and_question_is_piped(self):
        target = self.sessions / "exact.jsonl"
        target.touch()
        (self.sessions / "prefix-exact.jsonl").touch()
        for sid in ("exact", "exact.jsonl", "pi:exact"):
            self.assertEqual(helper.find_pi_session_file(sid), target)
        self.assertIsNone(helper.find_pi_session_file("codex:exact"))
        self.assertIsNone(helper.find_pi_session_file("*"))
        code, _, _ = self.invoke("ask", "exact", "audit question", "--model", "demo/fast")
        self.assertEqual(code, 0)
        cmd = self.run_cli.call_args.args[0]
        self.assertEqual(cmd[cmd.index("--fork") + 1], str(target))
        self.assertNotIn("audit question", " ".join(cmd))
        self.assertIn("audit question", self.run_cli.call_args.kwargs["input"])

    def test_duplicate_exact_pi_stems_are_ambiguous(self):
        for project in ("one", "two"):
            (self.sessions / project).mkdir()
            (self.sessions / project / "same.jsonl").touch()
        code, _, err = self.invoke("ask", "same", "question")
        self.assertEqual(code, 3)
        self.assertEqual(err.count("same.jsonl"), 2)
        self.run_cli.assert_not_called()

    def test_sql_ambiguous_suffix_lists_candidates_without_pi(self):
        data = payload(session("one:part"), session("two:part"))
        with patch.object(helper, "run_obelisk_query", return_value=data) as query:
            code, _, err = self.invoke("ask", "part", "question")
        self.assertEqual(code, 3)
        for sid in ("one:part", "two:part"):
            self.assertIn(f"machine=local id={sid} source=codex ended_at=2026-01-02 title=Review {sid}", err)
        js = query.call_args.args[0]
        self.assertLess(js.index("WHERE id = ?"), js.index("if (!candidates.length)"))
        self.assertLess(js.index("if (!candidates.length)"), js.index("WHERE id LIKE ?"))
        self.assertIn("ESCAPE '!'", js)
        self.assertIn("LIMIT 10", js)
        self.run_cli.assert_not_called()

    def test_duplicate_ids_across_machines_require_explicit_selection(self):
        data = {
            "first": payload(session("demo"), text="first record"),
            "second": payload(session("demo"), text="second record"),
        }
        args = ("ask", "demo", "question", "--archive", "--model", "demo/fast")
        with patch.object(helper, "run_obelisk_query", return_value=data):
            code, _, err = self.invoke(*args)
            self.assertEqual(code, 3)
            self.assertIn("machine=first", err)
            self.assertIn("machine=second", err)
            self.assertEqual(self.invoke(*args, "--machine", "missing")[0], 2)
            self.run_cli.assert_not_called()
            code, out, _ = self.invoke(*args, "--machine", "second")
        self.assertEqual(code, 0)
        self.assertIn("codex @ second", out)
        prompt = self.run_cli.call_args.kwargs["input"]
        self.assertIn("second record", prompt)
        self.assertNotIn("first record", prompt)

    def test_machine_filter_bypasses_native_fork_and_exact_beats_other_hosts_suffix(self):
        data = {"first": payload(session("other:demo")), "second": payload(session("demo"))}
        (self.sessions / "demo.jsonl").touch()
        args = ("ask", "demo", "question", "--model", "demo/fast")
        with patch.object(helper, "run_obelisk_query", return_value=data):
            code, out, _ = self.invoke(*args, "--archive")
            self.assertEqual(code, 0)
            self.assertIn("codex @ second", out)
            code, out, _ = self.invoke(*args, "--machine", "first")
            self.assertEqual(code, 0)
            self.assertIn("other:demo", out)
        self.assertNotIn("--fork", self.run_cli.call_args.args[0])

    def test_archive_never_falls_back_to_local_binary(self):
        self.which.side_effect = lambda name: None if name == "obelisk-history" else "/bin/" + name
        code, _, err = self.invoke("search", "demo", "--archive")
        self.assertEqual(code, 1)
        self.assertIn("obelisk-history not found", err)
        self.which.assert_called_once_with("obelisk-history")
        self.run_cli.assert_not_called()

    def test_archive_flag_probe_and_override(self):
        for help_text, override, expected in (
            ("options: --air", None, ["--air"]),
            ("--air and --archive", None, ["--archive"]),
            ("--archive-dir only", None, []),
            ("--air", "--other", ["--other"]),
            ("--archive", "", []),
        ):
            with self.subTest(help_text=help_text, override=override):
                self.run_cli.reset_mock()
                os.environ.pop("ORCA_OBELISK_ARCHIVE_FLAG", None)
                if override is None:
                    self.run_cli.side_effect = [result(stderr=help_text), result("{}")]
                else:
                    os.environ["ORCA_OBELISK_ARCHIVE_FLAG"] = override
                    self.run_cli.side_effect = [result("{}")]
                self.assertEqual(self.invoke("search", "demo", "--archive")[0], 0)
                self.assertEqual(self.run_cli.call_count, 2 if override is None else 1)
                if override is None:
                    self.assertEqual(self.run_cli.call_args_list[0].args[0], ["/bin/obelisk-history", "--help"])
                argv = self.run_cli.call_args.args[0]
                self.assertEqual(argv[:-1], ["/bin/obelisk-history", *expected, "--query"])

    def test_model_requires_preferred_id_or_explicit_selection(self):
        (self.sessions / "demo.jsonl").touch()
        config = self.home / ".pi/agent/models.json"
        providers = {"other": {"models": [{"id": "arbitrary"}]}}
        config.write_text(json.dumps({"providers": providers}), encoding="utf-8")
        code, _, err = self.invoke("ask", "demo", "question")
        self.assertEqual(code, 1)
        self.assertIn("--model <provider>/<model-id>", err)
        self.run_cli.assert_not_called()
        providers["preferred"] = {"models": [{"id": "glm-5.3-flash"}]}
        config.write_text(json.dumps({"providers": providers}), encoding="utf-8")
        self.assertEqual(helper.detect_default_model(), "preferred/glm-5.3-flash")
        os.environ["ORCA_ASK_SESSION_MODEL"] = "demo/explicit"
        self.assertEqual(helper.detect_default_model(), "demo/explicit")

    def test_project_basename_and_transcript_stay_out_of_argv(self):
        project = str(self.home / "parent" / "demo")
        record = payload(session("id", project_path=project), text="Review " + project + "/README.md")
        with patch.object(helper, "run_obelisk_query", return_value=record):
            code, _, _ = self.invoke("ask", "id", "audit question", "--model", "demo/fast")
        self.assertEqual(code, 0)
        cmd = self.run_cli.call_args.args[0]
        prompt = self.run_cli.call_args.kwargs["input"]
        self.assertIn("project=demo,", prompt)
        self.assertIn("Review demo/README.md", prompt)
        self.assertNotIn(str(self.home), prompt)
        self.assertNotIn("audit question", " ".join(cmd))
        self.assertNotIn("README.md", " ".join(cmd))
        self.assertIn("--no-context-files", cmd)

    def test_subprocess_errors_are_bounded_and_redact_home(self):
        (self.sessions / "demo.jsonl").touch()
        self.run_cli.return_value = result(stderr=f"{self.home}/failed " + "x" * 1200, code=1)
        for args in (("search", "demo"), ("ask", "demo", "question", "--model", "demo/fast")):
            with self.subTest(args=args):
                code, _, err = self.invoke(*args)
                self.assertEqual(code, 1)
                self.assertNotIn(str(self.home), err)
                self.assertIn("~/failed", err)
                self.assertLessEqual(len(err.strip()), 500)


if __name__ == "__main__":
    unittest.main()
