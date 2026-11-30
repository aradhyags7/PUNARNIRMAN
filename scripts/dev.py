"""Start the real local API, worker and frontend together; no AWS credentials needed."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import time
from tempfile import TemporaryDirectory
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]


def require_free_port(port: int) -> None:
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", port))
        except OSError as exc:
            raise RuntimeError(f"Port {port} is already in use or unavailable; stop the existing service or choose another port.") from exc


def read_json(url: str):
    with urlopen(url, timeout=2) as response:
        return json.load(response)


def wait_ready(url: str, processes: list, timeout: float = 60, *, expect_list: bool = False):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        check_processes(processes)
        try:
            data = read_json(url)
            ready = isinstance(data, list) if expect_list else isinstance(data, dict) and data.get("queue_mode") == "local"
            if ready:
                return data
            last_error = "expected a project list" if expect_list else "expected a local queue health response"
        except (OSError, ValueError) as exc:
            last_error = str(exc)
        time.sleep(0.5)
    raise RuntimeError(f"Health check timed out: {url}: {last_error}")


def check_processes(processes: list) -> None:
    for name, process in processes:
        if process.poll() is not None:
            raise RuntimeError(f"{name} exited with code {process.returncode}. See its output above.")


def start(name: str, command: list[str], cwd: Path, env: dict, processes: list):
    flags = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
    print(f"Starting {name}: {' '.join(command)}", flush=True)
    process = subprocess.Popen(command, cwd=cwd, env=env, **flags)
    processes.append((name, process))


def stop(processes: list) -> None:
    for _, process in reversed(processes):
        if process.poll() is not None:
            continue
        try:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
            else:
                os.killpg(process.pid, signal.SIGTERM)
        except (OSError, ProcessLookupError):
            pass
    for _, process in reversed(processes):
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            if os.name != "nt":
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            else:
                process.kill()
            process.wait()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api-port", type=int, default=8000)
    parser.add_argument("--web-port", type=int, default=5173)
    parser.add_argument("--smoke", action="store_true", help="Run the existing real optimization/replan smoke test through the frontend proxy before serving.")
    parser.add_argument("--check", action="store_true", help="Run both live smoke scenarios and stop all services on completion.")
    parser.add_argument("--backend-only", action="store_true", help="Start the API and worker behind an already running frontend.")
    args = parser.parse_args()
    processes = []
    isolated = TemporaryDirectory(prefix="punarnirman-check-") if args.check else None
    try:
        if not args.backend_only and args.api_port == args.web_port:
            raise RuntimeError("API and web ports must be different.")
        ports = (args.api_port,) if args.backend_only else (args.api_port, args.web_port)
        for port in ports:
            if not 1 <= port <= 65535:
                raise RuntimeError(f"Invalid port: {port}")
            require_free_port(port)

        venv = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        python = str(venv) if venv.is_file() else sys.executable
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
        if not args.backend_only and not npm:
            raise RuntimeError("npm is not on PATH. Install Node.js and npm.")
        if not args.backend_only and not (ROOT / "frontend/node_modules/vite").exists():
            raise RuntimeError("Frontend dependencies missing. Run npm ci in frontend/.")

        state_dir = Path(isolated.name) if isolated else ROOT / ".punarnirman"
        env = os.environ.copy()
        env.update({
            "PUNARNIRMAN_QUEUE_MODE": "local",
            "PUNARNIRMAN_OBJECT_STORAGE": "local",
            "PUNARNIRMAN_SQS_QUEUE_URL": "",
            "PUNARNIRMAN_STATE_DIR": str(state_dir),
            "PUNARNIRMAN_DB_PATH": str(state_dir / "local-dev.sqlite3"),
            "PUNARNIRMAN_SCENARIOS_DIR": str(ROOT / "data/synthetic"),
            "PUNARNIRMAN_BENCHMARKS_PATH": str(ROOT / "benchmarks/results/results.json"),
            "PUNARNIRMAN_DEV_API_TARGET": f"http://127.0.0.1:{args.api_port}",
            "VITE_API_BASE_URL": "",
            "PYTHONUNBUFFERED": "1",
        })
        subprocess.run([python, "-c", "import fastapi, uvicorn, ortools, pydantic, shapely, pyproj, rasterio"], cwd=ROOT, env=env, check=True)
        api_origin = f"http://127.0.0.1:{args.api_port}"
        web_origin = f"http://127.0.0.1:{args.web_port}"
        start("API", [python, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(args.api_port)], ROOT / "backend", env, processes)
        wait_ready(api_origin + "/api/v1/health", processes)
        start("worker", [python, "-m", "app.workers.worker"], ROOT / "backend", env, processes)
        if not args.backend_only:
            start("frontend", [npm, "run", "dev", "--", "--host", "127.0.0.1", "--port", str(args.web_port), "--strictPort"], ROOT / "frontend", env, processes)
        smoke_origin = api_origin if args.backend_only else web_origin
        wait_ready(smoke_origin + "/api/v2/projects", processes, expect_list=True)
        scenarios = read_json(smoke_origin + "/api/v1/scenarios")
        if not isinstance(scenarios, list) or not scenarios:
            raise RuntimeError("The scenario catalog is empty or invalid.")
        if args.smoke or args.check:
            subprocess.run([python, str(ROOT / "scripts/smoke_backend.py"), smoke_origin, "--spatial"], cwd=ROOT, env=env, check=True)
            subprocess.run([python, str(ROOT / "scripts/smoke_redevelopment.py"), smoke_origin], cwd=ROOT, env=env, check=True)
        if args.check:
            print("Local integration smoke checks passed; stopping services.", flush=True)
            return 0
        endpoint = api_origin if args.backend_only else web_origin
        print(f"{'Local API and worker' if args.backend_only else 'Local workspace'}: {endpoint} | Project API verified. Ctrl+C stops the services started here.", flush=True)
        if not args.smoke:
            print("Worker process is running; job execution is not yet verified. Use --smoke to test it.", flush=True)
        while True:
            check_processes(processes)
            time.sleep(0.5)
    except KeyboardInterrupt:
        return 0
    except (RuntimeError, OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"Startup failed: {exc}", file=sys.stderr, flush=True)
        return 1
    finally:
        stop(processes)
        if isolated:
            isolated.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
