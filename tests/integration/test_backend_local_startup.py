"""Host-side checks for starting the backend from its own directory."""

import os
import subprocess
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class BackendLocalStartupTest(unittest.TestCase):
    def test_default_service_registry_resolves_from_backend_directory(self):
        env = os.environ.copy()
        env.pop("SERVICE_REGISTRY", None)
        result = subprocess.run(
            [
                sys.executable,
                "-c",
                "import main; assert main.load_registry()['checkout']['description']",
            ],
            cwd=ROOT / "backend",
            env=env,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
