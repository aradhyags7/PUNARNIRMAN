@echo off
setlocal EnableExtensions

cd /d "%~dp0"

set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" (
    where python >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] Python not found at .venv\Scripts\python.exe or on PATH.
        pause
        exit /b 1
    )
    set "PY=python"
)

if not exist "frontend\node_modules\vite" (
    echo [PUNARNIRMAN] Installing frontend dependencies...
    call npm --prefix frontend install
    if errorlevel 1 (
        echo [ERROR] npm install failed in frontend\.
        pause
        exit /b 1
    )
)

echo [PUNARNIRMAN] Starting API, optimization worker, and frontend...
"%PY%" -c "import socket, subprocess, sys, threading, time, urllib.request, webbrowser; exec(\"def free(p):\n for x in range(p, p+50):\n  with socket.socket() as s:\n   try: s.bind(('127.0.0.1', x)); return x\n   except OSError: pass\n raise RuntimeError('No free port near ' + str(p))\nargs = sys.argv[1:]\nif '--api-port' not in args: args = ['--api-port', str(free(8000))] + args\nif '--web-port' not in args and '--backend-only' not in args: args = ['--web-port', str(free(5173))] + args\nif '--check' not in args and '--backend-only' not in args:\n wp = args[args.index('--web-port') + 1]\n def watch():\n  url = f'http://127.0.0.1:{wp}'\n  for _ in range(120):\n   try:\n    with urllib.request.urlopen(url + '/api/v2/projects', timeout=1) as r:\n     if r.status == 200: webbrowser.open(url); return\n   except Exception: pass\n   time.sleep(0.5)\n threading.Thread(target=watch, daemon=True).start()\nraise SystemExit(subprocess.call([sys.executable, 'scripts/dev.py', *args]))\")" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] PUNARNIRMAN exited with code %EXIT_CODE%.
    pause
    exit /b %EXIT_CODE%
)

exit /b 0
