// Writes a route file as the site's workflow does (tools/vault.py), so the page is tested against the real sealing.
//   seal(dir, "TST123", {...}) -> the file's path; dir is the site's data/tracks folder
const { execFileSync } = require("child_process"), path = require("path"), fs = require("fs");
module.exports = function seal(dir, id, obj) {
  fs.mkdirSync(dir, { recursive: true });
  return execFileSync("python3", ["-c", "import json, os, sys; sys.path.insert(0, sys.argv[1]); import vault; n, k = vault.derive(sys.argv[3]); p = os.path.join(sys.argv[2], n + '.bin'); open(p, 'wb').write(vault.seal(k, json.load(sys.stdin))); print(p)",
    path.join(__dirname, "..", "..", "tools"), dir, id], { input: JSON.stringify(obj) }).toString().trim();
};
