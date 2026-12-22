#!/usr/bin/env python3
"""What the site knows about flights, kept where only their flight number (or the list's key) opens it.

The repository and the site are public, so neither says which flights are followed. It all lives on the branch
"state", which always holds a single commit:

    list                    the flights followed, sealed with a key made from the repository secret in FLIGHTS_KEY
    tracks/<name>.bin       one flight's past routes: the name and the key are both worked out from the flight number,
                            so the page finds and opens the file when that number is typed (trackKey in site/app.js)
    tracks/<name>.bin       for a pair of airports ("LHR-JFK"), the number of the flight followed on it

A sealed file is 12 random bytes, then AES-256-GCM over gzipped JSON. The branch is also the backup of the past
routes: the forecast run copies tracks/ from it to the site, so a bad deploy can't lose them.

    python tools/vault.py export OUT_DIR      # copy tracks/ from the branch, for the site
"""
import gzip
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request

SALT, ROUNDS = b"wtd-tracks-1", 200_000     # as in site/app.js
BRANCH = "state"


def derive(text):
    """(file name, key) for a flight number, a pair of airports or a secret."""
    b = hashlib.pbkdf2_hmac("sha512", text.encode(), SALT, ROUNDS, 48)
    return b[:12].hex(), b[16:]


def seal(key, obj):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    nonce = os.urandom(12)
    return nonce + AESGCM(key).encrypt(nonce, gzip.compress(json.dumps(obj, separators=(",", ":")).encode(), 9, mtime=0), None)


def unseal(key, data):
    """The object, or None if the key doesn't open it."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    try:
        return json.loads(gzip.decompress(AESGCM(key).decrypt(data[:12], data[12:], None)))
    except Exception:
        return None


def git(*args, data=None, repo="."):
    return subprocess.run(["git", "-C", repo, *args], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout


def pull(repo=".", remote="origin"):
    """(the branch's commit or None if there is no such branch, {path: bytes})."""
    ref = f"refs/heads/{BRANCH}"
    for wait in (3, 10, 0):
        try:
            there = git("ls-remote", remote, ref, repo=repo).strip()
            break
        except subprocess.CalledProcessError:
            if not wait:
                raise
            time.sleep(wait)
    if not there:
        return None, {}
    git("fetch", "--depth", "1", remote, ref, repo=repo)
    sha = git("rev-parse", "FETCH_HEAD", repo=repo).decode().strip()
    names = git("ls-tree", "-r", "--name-only", sha, repo=repo).decode().split()
    return sha, {n: git("cat-file", "blob", f"{sha}:{n}", repo=repo) for n in names}


def push(files, old, repo=".", remote="origin"):
    """Replace the branch by one commit with these files. False if someone else changed it since `old`."""
    def tree(items):
        rows, dirs = [], {}
        for path, body in items.items():
            head, _, rest = path.partition("/")
            if rest:
                dirs.setdefault(head, {})[rest] = body
            else:
                rows.append(f"100644 blob {git('hash-object', '-w', '--stdin', data=body, repo=repo).decode().strip()}\t{head}")
        rows += [f"040000 tree {tree(sub)}\t{name}" for name, sub in dirs.items()]
        return git("mktree", data=("\n".join(rows) + "\n").encode(), repo=repo).decode().strip()
    who = ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com"]
    commit = git(*who, "commit-tree", tree(files), "-m", "Saved state", repo=repo).decode().strip()
    try:
        git("push", f"--force-with-lease=refs/heads/{BRANCH}:{old or ''}", remote, f"{commit}:refs/heads/{BRANCH}", repo=repo)
        return True
    except subprocess.CalledProcessError as e:
        if b"stale info" in e.stderr or b"rejected" in e.stderr or b"failed to push" in e.stderr:
            return False
        raise


class Vault:
    """The followed flights and their past routes: `flights` is [{flight, from, to, callsign, auto}], in the order added."""

    def __init__(self, secret, files=None):
        self.key = derive(secret)[1]
        self.files = dict(files or {})
        got = unseal(self.key, self.files["list"]) if "list" in self.files else []
        self.lost = got is None               # the secret has changed: the list starts again, the routes stay
        self.flights = got or []

    def get(self, name):
        n, key = derive(name)
        data = self.files.get(f"tracks/{n}.bin")
        return unseal(key, data) if data else None

    def put(self, name, obj):
        """Store one flight's routes; a file whose content is the same stays as it is."""
        n, key = derive(name)
        path = f"tracks/{n}.bin"
        if path not in self.files or unseal(key, self.files[path]) != obj:
            self.files[path] = seal(key, obj)

    def drop(self, f):
        """Forget a flight taken off the list (save_list points its airports at another flight, if there is one)."""
        for name in (f["flight"], f"{f['from']}-{f['to']}"):
            self.files.pop(f"tracks/{derive(name)[0]}.bin", None)

    def save_list(self):
        """Seal the list, and point each pair of airports at the first flight followed on it."""
        self.files["list"] = seal(self.key, self.flights)
        pairs = {}
        for f in self.flights:
            pairs.setdefault(f"{f['from']}-{f['to']}", f["flight"])
        for pair, flight in pairs.items():
            self.put(pair, {"flight": flight})


def export(out_dir, repo="."):
    """Copy the sealed route files of the state branch to out_dir; how many."""
    sha, files = pull(repo)
    os.makedirs(out_dir, exist_ok=True)
    n = 0
    for path, body in files.items():
        if path.startswith("tracks/"):
            with open(os.path.join(out_dir, os.path.basename(path)), "wb") as f:
                f.write(body)
            n += 1
    return sha, n


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "export":
        raise SystemExit(__doc__)
    sha, n = export(sys.argv[2])
    if sha is None:                        # until track.yml has moved the openly published routes to the branch, don't deploy without them
        try:
            urllib.request.urlopen(os.environ.get("WTD_SITE", "").rstrip("/") + "/data/tracks/index.json", timeout=20)
        except Exception:
            pass
        else:
            raise SystemExit("The site has past routes that aren't on the state branch yet: track.yml moves them, then starts this again.")
    print(f"past routes: {n} sealed files" if sha else "past routes: nothing saved yet")
