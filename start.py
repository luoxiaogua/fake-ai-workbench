"""Local-only launcher. No dependencies; serve only the application's public files."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, unquote
from urllib.request import urlopen, Request
from urllib.error import HTTPError
from importlib.util import find_spec
from importlib.metadata import PackageNotFoundError, version
import argparse
import webbrowser
import json
import sys
import os
import shutil
import subprocess
try:
    import winreg
except ImportError:
    winreg = None

ROOT = Path(__file__).resolve().parent
PUBLIC = {'/', '/index.html', '/styles.css', '/app-icon.svg', '/manifest.webmanifest', '/sw.js', '/wechat-authorization.html', '/wechat-authorization.js', '/chat.html', '/chat.js', '/workbench.html', '/workbench.css'}
PUBLIC.update({'/team.html', '/team.css', '/cloud.html', '/legacy.html'})
PUBLIC.update('/src/' + path.name for path in (ROOT / 'src').glob('*.js'))
WECHAT_STATUS = '/api/v1/wechat/status'
SOCIAL_STATUS = '/api/v1/social/status'
DEFAULT_PORT = 4185


def wechat_status():
    node_version = ''
    node = shutil.which('node')
    if node:
        try:
            node_version = subprocess.run([node, '--version'], capture_output=True, text=True, timeout=2, check=True).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            pass
    openclaw_version = ''
    try:
        openclaw_package = json.loads((ROOT / 'node_modules' / 'openclaw' / 'package.json').read_text(encoding='utf-8'))
        openclaw_version = str(openclaw_package.get('version', ''))
    except (OSError, json.JSONDecodeError):
        pass
    weixin_plugin = (ROOT / 'node_modules' / '@tencent-weixin' / 'openclaw-weixin' / 'package.json').is_file()
    account_dir = ROOT / 'data' / 'openclaw-local' / 'openclaw-weixin' / 'accounts'
    weixin_connected = account_dir.exists() and any(account_dir.glob('*.json'))
    client_version = ''
    for hive in ((winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE) if winreg else ()):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(hive, r'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\微信', 0, winreg.KEY_READ | view) as key:
                    client_version = str(winreg.QueryValueEx(key, 'DisplayVersion')[0])
                    break
            except OSError:
                continue
        if client_version:
            break

    window_detected = False
    if sys.platform == 'win32':
        try:
            import ctypes
            window_detected = bool(ctypes.windll.user32.FindWindowW(None, '微信'))
        except (AttributeError, OSError):
            pass

    packages = []
    for package, distribution in (('wxauto4', 'wxauto4'), ('wxautox4', 'wxautox4')):
        try:
            if find_spec(package):
                try:
                    installed = version(distribution)
                except PackageNotFoundError:
                    installed = 'installed'
                packages.append({'name': package, 'version': installed})
        except (ImportError, ValueError):
            pass

    def parsed_version(value):
        try:
            return tuple(int(part) for part in value.split('.'))
        except ValueError:
            return ()

    free_compatible = bool(client_version and parsed_version(client_version) <= (4, 1, 8, 107))
    return {
        'os': 'windows' if sys.platform == 'win32' else sys.platform,
        'python': sys.version.split()[0],
        'nodeVersion': node_version,
        'openclawVersion': openclaw_version,
        'weixinPluginInstalled': weixin_plugin,
        'clientVersion': client_version,
        'clientDetected': bool(client_version),
        'clientRunning': window_detected,
        'adapterPackages': packages,
        'connected': weixin_connected,
        'readOnlyStage': 'not_started',
        'requirements': {
            'freeVersionCompatible': free_compatible,
            'plusPathRequired': bool(client_version and not free_compatible),
            'pythonVersionCompatibleWithPlus': sys.version_info[:2] >= (3, 9) and sys.version_info[:2] <= (3, 13),
        },
        'message': '只检查微信窗口和已安装信息，不读取聊天。' if window_detected else '微信窗口尚未运行；只检查已安装信息，不会自动打开客户端。',
    }


def start_wechat_sidecar():
    node = shutil.which('node')
    script = ROOT / 'wechat-channel-server.mjs'
    if not node or not script.is_file() or not (ROOT / 'node_modules' / '@tencent-weixin' / 'openclaw-weixin' / 'package.json').is_file():
        return None
    try:
        request = Request('http://127.0.0.1:4174/api/status', headers={'Host': '127.0.0.1:4174'})
        with urlopen(request, timeout=1) as response:
            if response.status == 200:
                return None
    except Exception:
        pass
    data_root = ROOT / 'data' / 'openclaw-local'
    profile = data_root / 'profile'
    temp = data_root / 'tmp'
    profile.mkdir(parents=True, exist_ok=True)
    temp.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env.update({
        'USERPROFILE': str(profile),
        'HOME': str(profile),
        'OPENCLAW_HOME': str(profile),
        'OPENCLAW_STATE_DIR': str(data_root),
        'OPENCLAW_CONFIG_PATH': str(data_root / 'openclaw.json'),
        'OPENCLAW_LOG_LEVEL': 'WARN',
        'TEMP': str(temp),
        'TMP': str(temp),
    })
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    return subprocess.Popen([node, str(script)], cwd=str(ROOT), env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)


def start_social_inbox_sidecar():
    if sys.platform != 'win32':
        return None
    python = ROOT / '.venv' / 'Scripts' / 'python.exe'
    script = ROOT / 'social-inbox-server.py'
    if not python.is_file() or not script.is_file():
        return None
    try:
        request = Request('http://127.0.0.1:4176/api/status', headers={'Host': '127.0.0.1:4176'})
        with urlopen(request, timeout=1) as response:
            if response.status == 200 and response.headers.get('X-Personal-OS-Social') == 'local-inbox':
                return None
    except Exception:
        pass
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    return subprocess.Popen([str(python), str(script)], cwd=str(ROOT), stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)


def start_qq_sidecar():
    try:
        with urlopen('http://127.0.0.1:4177/api/status', timeout=4) as response:
            if response.headers.get('X-Personal-OS-QQ') == 'local-inbox':
                return None
    except Exception:
        pass
    return subprocess.Popen([sys.executable, str(ROOT / 'qq-inbox-server.py')], cwd=str(ROOT),
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))


class LocalServer(ThreadingHTTPServer):
    # HTTPServer enables SO_REUSEADDR by default. On Windows that can allow
    # a second process to bind the same port instead of reusing the first one.
    allow_reuse_address = False
    allow_reuse_port = False


def is_public_asset(path):
    # New application modules remain available after code updates, without exposing
    # arbitrary paths, nested directories, credentials or data files.
    if path in PUBLIC:
        return True
    if not path.startswith('/src/'):
        return False
    name = path.removeprefix('/src/')
    return bool(name and '/' not in name and '\\' not in name and not name.startswith('.')
                and name.endswith('.js') and (ROOT / 'src' / name).is_file())


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        # The chat-first workbench is the default entry; the classic dashboard stays at /index.html.
        if path == '/' and (ROOT / 'workbench.html').is_file():
            self.path = '/workbench.html'
            path = '/workbench.html'
        if path.startswith('/api/v3/'):
            self.proxy_data_service()
            return
        if path in {'/api/status', '/api/messages'}:
            self.proxy_wechat_channel()
            return
        if path == SOCIAL_STATUS:
            self.proxy_social_inbox()
            return
        if path == WECHAT_STATUS:
            port = self.server.server_port
            if self.headers.get('Host', '') not in {f'127.0.0.1:{port}', f'localhost:{port}'}:
                self.send_error(403)
                return
            body = json.dumps(wechat_status(), ensure_ascii=False).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if not is_public_asset(path):
            self.send_error(404)
            return
        super().do_GET()

    def do_POST(self):
        path = unquote(urlsplit(self.path).path)
        if path.startswith('/api/v3/'):
            self.proxy_data_service()
            return
        if path in {'/api/v1/social/scan/start', '/api/v1/social/scan/stop',
                    '/api/v1/social/conversation/open', '/api/v1/social/messages/send'}:
            origin = self.headers.get('Origin', '')
            app_port = self.server.server_port
            if self.headers.get('Host', '') not in {f'127.0.0.1:{app_port}', f'localhost:{app_port}'} or origin not in {f'http://127.0.0.1:{app_port}', f'http://localhost:{app_port}'}:
                self.send_error(403)
                return
            self.proxy_social_inbox()
            return
        if path not in {'/api/login/start', '/api/login/wait', '/api/messages/start', '/api/messages/stop'}:
            self.send_error(404)
            return
        origin = self.headers.get('Origin', '')
        app_port = self.server.server_port
        if self.headers.get('Host', '') not in {f'127.0.0.1:{app_port}', f'localhost:{app_port}'} or origin not in {f'http://127.0.0.1:{app_port}', f'http://localhost:{app_port}'}:
            self.send_error(403)
            return
        self.proxy_wechat_channel()

    def proxy_data_service(self):
        port = self.server.server_port
        origins = {f'http://127.0.0.1:{port}', f'http://localhost:{port}'}
        if self.headers.get('Host') not in {f'127.0.0.1:{port}', f'localhost:{port}'} or self.headers.get('Origin') not in origins | {None} or (self.command == 'POST' and self.headers.get('Origin') not in origins):
            self.send_error(403)
            return
        body = None
        try:
            if self.command == 'POST':
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 12 * 1024 * 1024:
                    self.send_error(413)
                    return
                body = self.rfile.read(length)
            data_dir = Path(os.environ.get('PERSONAL_OS_DATA_DIR', str(ROOT / 'data' / 'personal-os-v3')))
            token = (data_dir / 'api-token').read_text(encoding='utf-8').strip()
            request = Request('http://127.0.0.1:' + os.environ.get('PERSONAL_OS_API_PORT', '4188') + self.path, data=body,
                              headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}, method=self.command)
            try:
                path_only = unquote(urlsplit(self.path).path)
                if path_only.startswith(('/api/v3/ai/', '/api/v3/agent/')):
                    timeout = 120
                elif path_only.startswith('/api/v3/ledger/') and path_only.endswith(('/orchestrate', '/finalize')):
                    # Multi-expert orchestration runs several real model turns; the proxy must outlast them.
                    timeout = 300
                elif path_only.startswith('/api/v3/ledger/'):
                    timeout = 60
                elif path_only.startswith('/api/v3/mausbot/'):
                    timeout = 20
                else:
                    timeout = 10
                response = urlopen(request, timeout=timeout)
            except HTTPError as error:
                response = error
            with response:
                data = response.read(12 * 1024 * 1024 + 1)
                if len(data) > 12 * 1024 * 1024:
                    raise ValueError('response too large')
                self.send_response(response.status)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(data)
        except Exception:
            self.send_error(503, 'Data service unavailable; legacy storage remains active')

    def proxy_social_inbox(self):
        path = unquote(urlsplit(self.path).path)
        app_port = self.server.server_port
        if self.headers.get('Host', '') not in {f'127.0.0.1:{app_port}', f'localhost:{app_port}'}:
            self.send_error(403)
            return
        from urllib.request import Request
        body = None
        if self.command == 'POST':
            try:
                length = int(self.headers.get('Content-Length', '0') or 0)
            except ValueError:
                length = 4097
            if length > 20_000:
                self.send_error(413)
                return
            body = self.rfile.read(length) if length else b''
        route = '/api/status' if self.command == 'GET' else '/api' + path.removeprefix('/api/v1/social')
        if route not in {'/api/status', '/api/scan/start', '/api/scan/stop',
                         '/api/conversation/open', '/api/messages/send'}:
            self.send_error(404)
            return
        upstream = Request(f'http://127.0.0.1:4176{route}', data=body,
                           headers={'Host': '127.0.0.1:4176', 'Origin': 'http://127.0.0.1:4176'},
                           method=self.command)
        try:
            with urlopen(upstream, timeout=15) as response:
                data = response.read(1_000_000)
                self.send_response(response.status)
                self.send_header('Content-Type', response.headers.get('Content-Type', 'application/json; charset=utf-8'))
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(data)
        except HTTPError as error:
            data = error.read(1_000_000)
            self.send_response(error.code)
            self.send_header('Content-Type', error.headers.get('Content-Type', 'application/json; charset=utf-8'))
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)
        except Exception:
            self.send_error(502, '本机消息识别服务暂不可用')

    def proxy_wechat_channel(self):
        path = unquote(urlsplit(self.path).path)
        app_port = self.server.server_port
        if self.headers.get('Host', '') not in {f'127.0.0.1:{app_port}', f'localhost:{app_port}'}:
            self.send_error(403)
            return
        from urllib.request import Request
        body = None
        if self.command == 'POST':
            try:
                length = int(self.headers.get('Content-Length', '0') or 0)
            except ValueError:
                length = 4097
            if length > 4096:
                self.send_error(413)
                return
            body = self.rfile.read(length) if length else b''
        headers = {'Host': '127.0.0.1:4174'}
        if self.command == 'POST':
            headers.update({'Origin': 'http://127.0.0.1:4174', 'Content-Length': str(len(body or b''))})
        upstream = Request(f'http://127.0.0.1:4174{path}', data=body, headers=headers, method=self.command)
        try:
            with urlopen(upstream, timeout=50) as response:
                data = response.read(1_000_000)
                self.send_response(response.status)
                self.send_header('Content-Type', response.headers.get('Content-Type', 'application/json; charset=utf-8'))
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(data)
        except HTTPError as error:
            data = error.read(1_000_000)
            self.send_response(error.code)
            self.send_header('Content-Type', error.headers.get('Content-Type', 'application/json; charset=utf-8'))
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)
        except Exception:
            self.send_error(502, '本机微信通道服务暂不可用')

    def do_HEAD(self):
        if not is_public_asset(unquote(urlsplit(self.path).path)):
            self.send_error(404)
            return
        super().do_HEAD()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Personal-OS-Build', 'workspace-v5.5-engines')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Personal-OS', 'local-workbench')
        if unquote(urlsplit(self.path).path) == '/wechat-authorization.html':
            self.send_header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'")
        super().end_headers()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--no-browser', action='store_true')
    parser.add_argument('--port', type=int, default=DEFAULT_PORT)
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        raise SystemExit('Port must be between 1024 and 65535.')
    url = f'http://127.0.0.1:{args.port}/'
    try:
        server = LocalServer(('127.0.0.1', args.port), Handler)
    except OSError:
        try:
            with urlopen(url, timeout=2) as response:
                if response.headers.get('X-Personal-OS') != 'local-workbench':
                    raise RuntimeError(f'Port {args.port} is used by another application.')
        except Exception as error:
            raise SystemExit(f'Cannot start Personal OS: {error}') from error
        print('Personal OS is already running: ' + url)
        if not args.no_browser:
            webbrowser.open(url)
        return
    print('Personal OS: ' + url, flush=True)
    print('Keep this window open. Press Ctrl+C to stop.', flush=True)
    sidecars = []  # Isolated Agent Team development; do not start social integrations.
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        for sidecar in sidecars:
            if sidecar and sidecar.poll() is None:
                sidecar.terminate()
                try:
                    sidecar.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    sidecar.kill()


if __name__ == '__main__':
    main()
