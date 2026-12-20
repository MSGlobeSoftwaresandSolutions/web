from __future__ import annotations

import os
import shutil
import sqlite3
import subprocess
import sys
import time
import webbrowser
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parent
TEST_DATA = ROOT / ".python-test-data"
DATABASE = TEST_DATA / "tijori.db"
API_URL = "http://127.0.0.1:4000/health"
APP_URL = "http://127.0.0.1:5173/"


def npm_command(arguments: list[str]) -> list[str]:
    npm_path = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    node_path = shutil.which("node")
    if npm_path is None or node_path is None:
        raise RuntimeError("Node.js and npm were not found. Install Node.js and add it to PATH.")

    npm_entry = Path(npm_path).resolve()
    npm_cli = (
        npm_entry
        if npm_entry.suffix.lower() == ".js"
        else npm_entry.parent / "node_modules" / "npm" / "bin" / "npm-cli.js"
    )
    if not npm_cli.is_file():
        raise RuntimeError("The npm CLI script could not be found. Repair the Node.js installation and try again.")
    return [node_path, str(npm_cli), *arguments.split()]


def build_environment() -> dict[str, str]:
    TEST_DATA.mkdir(exist_ok=True)
    sqlite3.connect(DATABASE).close()
    environment = os.environ.copy()
    environment.update(
        {
            "DATABASE_URL": f"file:{DATABASE.as_posix()}",
            "HOST": "127.0.0.1",
            "PORT": "4000",
        }
    )
    return environment


def apply_migrations(environment: dict[str, str]) -> None:
    node_path = shutil.which("node")
    prisma_cli = ROOT / "node_modules" / "prisma" / "build" / "index.js"
    if node_path is None or not prisma_cli.is_file():
        raise RuntimeError("Dependencies are missing. Run `npm install` before starting the test app.")

    subprocess.run(
        [
            node_path,
            str(prisma_cli),
            "migrate",
            "deploy",
            "--schema",
            str(ROOT / "prisma" / "schema.prisma"),
        ],
        cwd=ROOT,
        env=environment,
        check=True,
    )


def start_process(arguments: list[str], environment: dict[str, str]) -> subprocess.Popen[bytes]:
    return subprocess.Popen(
        npm_command(arguments),
        cwd=ROOT,
        env=environment,
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
    )


def wait_for_url(url: str, process: subprocess.Popen[bytes], label: str) -> None:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"{label} stopped before it was ready (exit code {process.returncode}).")

        try:
            with urlopen(url, timeout=1):
                return
        except (OSError, URLError):
            time.sleep(0.5)

    raise RuntimeError(f"{label} did not become ready within 60 seconds.")


def stop_process(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return

    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/PID", str(process.pid), "/T", "/F"],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
    else:
        process.terminate()

    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()


def main() -> int:
    processes: list[subprocess.Popen[bytes]] = []
    try:
        environment = build_environment()
        apply_migrations(environment)

        api_process = start_process(["run", "dev:api"], environment)
        processes.append(api_process)
        wait_for_url(API_URL, api_process, "The API server")

        web_process = start_process(
            ["run", "dev", "--", "--host", "127.0.0.1", "--strictPort"],
            environment,
        )
        processes.append(web_process)
        wait_for_url(APP_URL, web_process, "The Vite server")

        print(f"Tijori test app is ready at {APP_URL}")
        print(f"Isolated test database: {DATABASE}")
        webbrowser.open(APP_URL)

        while all(process.poll() is None for process in processes):
            time.sleep(0.5)
        return 1
    except KeyboardInterrupt:
        return 0
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"Unable to start the Tijori test app: {error}", file=sys.stderr)
        return 1
    finally:
        for process in reversed(processes):
            stop_process(process)


if __name__ == "__main__":
    raise SystemExit(main())
