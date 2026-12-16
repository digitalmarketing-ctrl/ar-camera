#!/usr/bin/env python3
"""
Local test server for the AR Camera site.

    python3 serve.py            # HTTPS on port 8443, reachable from your phone on the same Wi-Fi
    python3 serve.py --http     # plain HTTP on port 8000 (camera works only on this computer, via localhost)

Phones only allow the camera on HTTPS pages, so by default this creates a self-signed
certificate (once, in ./.local-cert/) and serves the folder over HTTPS. Your phone will
warn that the certificate is not trusted: that is expected for a local test, choose
"Advanced" > "Proceed" (Android) or "Show Details" > "visit this website" (iPhone).

It also supports byte-range requests, which iPhones need to play videos.
Nothing here is uploaded to GitHub Pages' runtime; it is only for testing.
"""
import argparse
import datetime
import http.server
import ipaddress
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
CERT_DIR = os.path.join(ROOT, ".local-cert")


def lan_ips():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # no packet is sent; this just picks the outgoing interface
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    return sorted(ip for ip in ips if not ip.startswith("127."))


def make_cert(ips):
    os.makedirs(CERT_DIR, exist_ok=True)
    cert = os.path.join(CERT_DIR, "cert.pem")
    key = os.path.join(CERT_DIR, "key.pem")
    stamp = os.path.join(CERT_DIR, "ips.txt")
    wanted = ",".join(ips)
    if os.path.exists(cert) and os.path.exists(key) and os.path.exists(stamp) and open(stamp).read() == wanted:
        return cert, key

    # 1) Python "cryptography" package, if installed
    try:
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import NameOID

        k = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "AR Camera local test")])
        san = [x509.DNSName("localhost")] + [x509.IPAddress(ipaddress.ip_address(i)) for i in ips + ["127.0.0.1"]]
        now = datetime.datetime.now(datetime.timezone.utc)
        c = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(k.public_key())
             .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1))
             .not_valid_after(now + datetime.timedelta(days=365))
             .add_extension(x509.SubjectAlternativeName(san), critical=False)
             .sign(k, hashes.SHA256()))
        with open(key, "wb") as f:
            f.write(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
                                    serialization.NoEncryption()))
        with open(cert, "wb") as f:
            f.write(c.public_bytes(serialization.Encoding.PEM))
        open(stamp, "w").write(wanted)
        return cert, key
    except ImportError:
        pass

    # 2) The openssl command (macOS, Linux, and Git for Windows include it)
    openssl = shutil.which("openssl")
    if not openssl:
        sys.exit("Could not create a certificate. Install either OpenSSL or the Python package:\n"
                 "    python3 -m pip install cryptography\n"
                 "then run this script again.")
    san = ",".join(["DNS:localhost", "IP:127.0.0.1"] + [f"IP:{i}" for i in ips])
    base = [openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
            "-days", "365", "-subj", "/CN=AR Camera local test"]
    try:
        subprocess.run(base + ["-addext", f"subjectAltName={san}"], check=True, capture_output=True)
    except subprocess.CalledProcessError:
        subprocess.run(base, check=True, capture_output=True)  # very old OpenSSL without -addext
    open(stamp, "w").write(wanted)
    return cert, key


class Handler(http.server.SimpleHTTPRequestHandler):
    """Static files with no caching and HTTP Range support (needed for video on iPhone)."""

    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
                      ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    def send_head(self):
        rng = self.headers.get("Range")
        path = self.translate_path(self.path)
        if not rng or os.path.isdir(path) or not os.path.isfile(path):
            return super().send_head()
        m = re.match(r"bytes=(\d*)-(\d*)$", rng.strip())
        size = os.path.getsize(path)
        if not m or (not m.group(1) and not m.group(2)):
            return super().send_head()
        if m.group(1):
            start = int(m.group(1))
            end = int(m.group(2)) if m.group(2) else size - 1
        else:
            start = max(0, size - int(m.group(2)))
            end = size - 1
        end = min(end, size - 1)
        if start > end or start >= size:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return None
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        self._range_left = end - start + 1
        return f

    def copyfile(self, source, outputfile):
        left = getattr(self, "_range_left", None)
        if left is None:
            return super().copyfile(source, outputfile)
        try:
            while left > 0:
                chunk = source.read(min(65536, left))
                if not chunk:
                    break
                outputfile.write(chunk)
                left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            self._range_left = None

    def log_message(self, fmt, *args):
        if "200" in str(args[1:2]) or "206" in str(args[1:2]) or "304" in str(args[1:2]):
            return  # keep the console quiet; only show problems
        super().log_message(fmt, *args)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--http", action="store_true", help="serve plain HTTP (camera works only via localhost)")
    ap.add_argument("--port", type=int, default=None)
    args = ap.parse_args()

    port = args.port or (8000 if args.http else 8443)
    server = http.server.ThreadingHTTPServer(("0.0.0.0", port), Handler)
    ips = lan_ips()
    scheme = "http" if args.http else "https"
    if not args.http:
        cert, key = make_cert(ips)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        server.socket = ctx.wrap_socket(server.socket, server_side=True)

    print("\nAR Camera test server is running. Press Ctrl+C to stop.\n")
    print(f"  On this computer:  {scheme}://localhost:{port}/")
    for ip in ips:
        print(f"  On your phone:     {scheme}://{ip}:{port}/      (same Wi-Fi)")
        for page in sorted(f for f in os.listdir(ROOT) if f.startswith("manage-") and f.endswith(".html")):
            print(f"  Private admin:     {scheme}://{ip}:{port}/{page}")
    if not args.http:
        print("\n  Your phone will warn about the certificate. That is expected for a local test:")
        print("  Android/Chrome: Advanced > Proceed.   iPhone/Safari: Show Details > visit this website.")
    else:
        print("\n  Plain HTTP: phones will NOT allow the camera. Run without --http for phone testing.")
    print()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
