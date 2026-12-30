"""Serves the synthetic site from make_fixture.py at http://127.0.0.1:<port>/WTD/, like GitHub Pages.

/WTD/data/wafs/ comes from the run that is live. GET /__ctl?phase=A, B or cut switches it:
"cut" serves run B's index.json but drops the connection on every B forecast file after the
first `keep` (default 3), as when the phone loses signal part way through a refresh.

    python tests/offline/serve.py /tmp/wtd-offline 8765
"""
import os, sys, threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/wtd-offline"
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8765
state = {"phase": "A", "keep": 3, "served": 0, "dropped": 0}
lock = threading.Lock()


class H(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass

    def end_headers(self):
        self.send_header("Cache-Control", "max-age=600"); self.send_header("Access-Control-Allow-Origin", "*")   # as GitHub Pages
        super().end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/__ctl":
            q = parse_qs(u.query)
            with lock:
                if "phase" in q: state.update(phase=q["phase"][0], served=0, dropped=0)
                if "keep" in q: state["keep"] = int(q["keep"][0])
                body = repr(state).encode()
            self.send_response(200); self.send_header("Content-Type", "text/plain"); self.end_headers(); self.wfile.write(body); return
        if not u.path.startswith("/WTD/"):
            self.send_error(404); return
        rel = u.path[len("/WTD/"):] or "index.html"
        if rel.startswith("data/wafs/"):
            name = rel[len("data/wafs/"):]
            run = "A" if state["phase"] == "A" else "B"
            p = os.path.join(OUT, "runs", run, name)
            if state["phase"] == "cut" and name.endswith(".gz"):
                with lock:
                    drop = state["served"] >= state["keep"]
                    state["dropped" if drop else "served"] += 1
                if drop:                       # signal lost: no answer at all
                    self.close_connection = True
                    self.connection.shutdown(2); return
            return self.send_file(p)
        return self.send_file(os.path.join(OUT, "WTD", rel))

    def send_file(self, p):
        if not os.path.isfile(p): self.send_error(404); return
        body = open(p, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(p) if not p.endswith(".gz") else "application/octet-stream")
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)


class Server(ThreadingHTTPServer):
    request_queue_size = 128                   # Python's 5 is too few with every check running at once: connections were dropped, and the page then waits out its time limit


if __name__ == "__main__":
    Server(("127.0.0.1", PORT), H).serve_forever()
