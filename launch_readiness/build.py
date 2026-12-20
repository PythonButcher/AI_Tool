"""Build both sites with matching links. Run in a dedicated build checkout."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess

from backend.datastream_local import port_number


ROOT = Path(__file__).resolve().parents[1]
HUB = ROOT / "frontend/frontend"
PORTAL = ROOT / "publishing_portal"
PORTS = HUB / "build/staging-ports.json"


def build(hub, portal):
    if hub == portal:
        raise ValueError("Choose distinct Hub and Portal ports.")
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not npm:
        raise RuntimeError("Install Node.js 22.12+ with npm.")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("REACT_APP_", "VITE_"))}
    # Keep existing CRA lint warnings visible without promoting them to errors in CI.
    env.update(CI="false", GENERATE_SOURCEMAP="false", REACT_APP_API_URL=".",
               REACT_APP_DATASTREAM_PORTAL_PORT=str(portal), VITE_DATASTREAM_HUB_PORT=str(hub))
    for site in (HUB, PORTAL):
        for args in (["ci", "--no-audit", "--no-fund"], ["run", "build"]):
            print(site.relative_to(ROOT), "npm", *args, flush=True)
            subprocess.run([npm, *args], cwd=site, env=env, check=True)
    PORTS.write_text(json.dumps({"hub": hub, "portal": portal}), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hub", type=port_number, default=13000)
    parser.add_argument("--portal", type=port_number, default=15174)
    args = parser.parse_args()
    build(args.hub, args.portal)
