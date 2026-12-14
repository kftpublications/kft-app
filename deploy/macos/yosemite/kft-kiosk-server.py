#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Krishnamurti Foundation kiosk web build: tiny local web server for OS X 10.10 Yosemite (no Electron build runs there).

Serves the locked-down web build (the folder made by `npm run web`) on http://127.0.0.1:8080/ only, for a kiosk browser
(Chromium Legacy or Firefox Dynasty in kiosk mode). Works with the Python 2.7 that ships with Yosemite and with Python 3.
Nothing else is installed. Same rules as the app: no external links, no analytics; the page's own Content-Security-Policy
allows only the YouTube embed, its thumbnails and Podbean audio.

Usage:  python kft-kiosk-server.py /path/to/web [port]
"""
import os
import sys
import posixpath

try:  # Python 3
    from http.server import HTTPServer, SimpleHTTPRequestHandler
    from urllib.parse import unquote, urlsplit
    from socketserver import ThreadingMixIn
except ImportError:  # Python 2.7 (built into OS X 10.10)
    from BaseHTTPServer import HTTPServer
    from SimpleHTTPServer import SimpleHTTPRequestHandler
    from urllib import unquote
    from urlparse import urlsplit
    from SocketServer import ThreadingMixIn

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'web'))
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8080
TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
    '.gz': 'application/octet-stream', '.pack': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
}


class Handler(SimpleHTTPRequestHandler):
    server_version = 'kft-kiosk'
    sys_version = ''

    def log_message(self, *args):  # quiet
        pass

    def path_for(self):
        path = unquote(urlsplit(self.path).path)
        path = posixpath.normpath(path).lstrip('/')
        if path in ('', '.'):
            path = 'index.html'
        full = os.path.abspath(os.path.join(ROOT, *path.split('/')))
        if full != ROOT and not full.startswith(ROOT + os.sep):
            return None
        if os.path.isdir(full):
            full = os.path.join(full, 'index.html')
        return full

    def headers_common(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'strict-origin-when-cross-origin')
        self.send_header('Cache-Control', 'no-cache')

    def do_HEAD(self):
        self.serve(False)

    def do_GET(self):
        self.serve(True)

    def do_POST(self):
        self.send_error(405)

    def serve(self, body):
        full = self.path_for()
        if not full or not os.path.isfile(full):
            self.send_error(404)
            return
        size = os.path.getsize(full)
        ctype = TYPES.get(os.path.splitext(full)[1].lower(), 'application/octet-stream')
        start, end, status = 0, size - 1, 200
        rng = self.headers.get('Range')
        if rng and rng.startswith('bytes=') and ',' not in rng:
            a, _, b = rng[6:].partition('-')
            try:
                if a == '':
                    start, end = max(0, size - int(b)), size - 1
                else:
                    start, end = int(a), (min(int(b), size - 1) if b else size - 1)
                status = 206
            except ValueError:
                start, end, status = 0, size - 1, 200
            if status == 206 and (start > end or start >= size):
                self.send_response(416)
                self.send_header('Content-Range', 'bytes */%d' % size)
                self.end_headers()
                return
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(end - start + 1))
        self.send_header('Accept-Ranges', 'bytes')
        if status == 206:
            self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, size))
        self.headers_common()
        self.end_headers()
        if not body:
            return
        with open(full, 'rb') as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(65536, left))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except Exception:
                    return
                left -= len(chunk)


class Server(ThreadingMixIn, HTTPServer):
    daemon_threads = True


if __name__ == '__main__':
    if not os.path.isfile(os.path.join(ROOT, 'index.html')):
        sys.stderr.write('No index.html in %s (pass the web build folder)\n' % ROOT)
        sys.exit(1)
    httpd = Server(('127.0.0.1', PORT), Handler)  # loopback only: not reachable from the network
    sys.stdout.write('serving %s on http://127.0.0.1:%d/\n' % (ROOT, PORT))
    sys.stdout.flush()
    httpd.serve_forever()
