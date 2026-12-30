#!/usr/bin/env python3
"""Give the page to be published its version: a fingerprint of its own files, so a changed page always gets a new one
and nobody has to count by hand. The phone fetches a page again exactly when this changes (site/sw.js).

    python tools/stamp.py DIR "2030-01-15T00:00:00+00:00"     # a copy of site/, and when the commit was made
WTD_HOME in the environment is the site's own address, once it has one other than github.io (moveAsk in site/app.js).
"""
import hashlib
import os
import re
import sys


def stamp(folder, built):
    read = lambda n: open(os.path.join(folder, n), encoding="utf-8").read()
    home = os.environ.get("WTD_HOME", "").strip().rstrip("/")
    home = home if not home or "://" in home else "https://" + home
    if home and not re.fullmatch(r"https?://[\w.:-]+", home):      # typed by hand: a slip must not stop the forecast
        print("::warning title=WTD_HOME::should look like https://example.com; left out")
        home = ""
    h = hashlib.sha256(home.encode())
    for name in sorted(os.listdir(folder)):
        if os.path.isfile(os.path.join(folder, name)):
            with open(os.path.join(folder, name), "rb") as f:
                h.update(name.encode() + b"\0" + f.read())
    v = h.hexdigest()[:10]
    for name, old, new in (("sw.js", r'const V = "dev"', f'const V = "{v}"'), ("index.html", r"app\.js\?v=dev", f"app.js?v={v}"),
                           ("app.js", "__BUILD_UTC__", built), ("app.js", "__HOME__", home)):
        text, n = re.subn(old, new, read(name))
        if not n:
            raise SystemExit(f"{name}: nothing to stamp")
        with open(os.path.join(folder, name), "w", encoding="utf-8") as f:
            f.write(text)
    return v


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    print("page version", stamp(sys.argv[1], sys.argv[2]))
