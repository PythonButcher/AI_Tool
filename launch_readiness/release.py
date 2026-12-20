"""Run the launch checks in a disposable checkout with the release requirements installed."""

import os
import subprocess
import sys
from time import monotonic

from launch_readiness.build import ROOT, build


def check(*suites, show_output=False):
    command = [sys.executable, "-m", "pytest", "-q", *(["-s"] if show_output else []), *suites]
    print(" ".join(command), flush=True)
    subprocess.run(command, cwd=ROOT, check=True)


def main():
    start = monotonic()
    for key in list(os.environ):
        if key.startswith(("DATASTREAM_", "REACT_APP_", "VITE_")) or key in {
            "OPENAI_API_KEY", "OPEN_AI_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "POSTGRES_PASSWORD",
        }:
            del os.environ[key]
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"
    try:
        check("tests/test_datastream_local.py", "tests/test_devstream_portal_integration.py",
              "tests/test_publishing_portal_reports.py", "tests/launch_checks")
        build(13000, 15174)
        check("tests/launch_checks/smoke.py", "tests/launch_checks/local_http.py", show_output=True)
    except subprocess.CalledProcessError as error:
        print(f"Failed after {monotonic() - start:.1f}s", file=sys.stderr)
        return error.returncode
    print(f"Release checks passed in {monotonic() - start:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
