"""Host-side test of the `chaospilot` CLI against the running stack. Run from the repo root:

    python3 -m pytest tests/integration/test_v2_local_cli_host.py -v

Uses only the standard library on the host, like the CLI itself.
"""

import os
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLI = REPO / "cli" / "chaospilot.py"
FIXTURES = REPO / "fixtures" / "chaospilot-fixture"


def operator_token() -> str:
    for line in (REPO / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("OPERATOR_TOKEN="):
            return line.split("=", 1)[1].strip()
    raise RuntimeError("OPERATOR_TOKEN missing from .env")


def run_cli(*args, cwd: Path, token: str | None = None, timeout=300):
    env = {**os.environ, "CHAOSPILOT_URL": "http://127.0.0.1:8000"}
    if token is not None:
        env["CHAOSPILOT_TOKEN"] = token
    else:
        env.pop("CHAOSPILOT_TOKEN", None)
    return subprocess.run(
        [sys.executable, str(CLI), *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout
    )


def project(tmp_path: Path, commit: str) -> Path:
    folder = tmp_path / "checkout-cli-test"
    if folder.exists():
        shutil.rmtree(folder)
    shutil.copytree(FIXTURES / commit, folder)
    # Things that must never be uploaded.
    (folder / ".env").write_text("STRIPE_SECRET=sk_live_do_not_send\n")
    (folder / ".git").mkdir()
    (folder / ".git" / "config").write_text("[core]\n")
    (folder / "node_modules").mkdir()
    (folder / "node_modules" / "big.js").write_text("x" * 10)
    return folder


def test_pack_skips_secrets_and_tooling(tmp_path):
    folder = project(tmp_path, "commit-a")
    result = run_cli("pack", "--list", cwd=folder)
    assert result.returncode == 0, result.stderr
    listed = result.stdout.split()
    assert "main.py" in listed and "requirements.txt" in listed
    assert not any(name.startswith((".env", ".git", "node_modules")) for name in listed)


def test_test_needs_a_token(tmp_path):
    result = run_cli("test", cwd=project(tmp_path, "commit-a"), token="")
    assert result.returncode == 2
    assert "CHAOSPILOT_TOKEN" in result.stderr


def test_unsupported_folder_is_explained(tmp_path):
    folder = tmp_path / "timer-app"
    folder.mkdir()
    (folder / "index.js").write_text("console.log('timer')\n")
    result = run_cli("test", cwd=folder, token=operator_token())
    assert result.returncode == 2
    assert "main.py" in result.stdout + result.stderr


def test_fails_the_buggy_code_then_passes_and_compares_the_fix(tmp_path):
    token = operator_token()
    before = run_cli("test", "--fault", "UNAVAILABLE", "--duration", "10", cwd=project(tmp_path, "commit-a"), token=token)
    assert before.returncode == 1, before.stdout + before.stderr
    assert "FAIL" in before.stdout
    assert "error rate rose" in before.stdout

    after = run_cli("test", "--fault", "UNAVAILABLE", "--duration", "10", cwd=project(tmp_path, "commit-b"), token=token)
    assert after.returncode == 0, after.stdout + after.stderr
    assert "PASS" in after.stdout
    assert "Compared with your previous run" in after.stdout
    assert "Resilience improved" in after.stdout


def test_install_hook_writes_a_pre_commit_hook(tmp_path):
    folder = project(tmp_path, "commit-a")
    shutil.rmtree(folder / ".git")
    subprocess.run(["git", "init", "-q"], cwd=folder, check=True)
    result = run_cli("install-hook", cwd=folder)
    assert result.returncode == 0, result.stderr
    hook = folder / ".git" / "hooks" / "pre-commit"
    assert hook.is_file()
    text = hook.read_text()
    assert "chaospilot.py" in text and " test" in text
    assert os.access(hook, os.X_OK)
