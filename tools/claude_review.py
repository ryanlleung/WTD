"""Has Claude review the code, paid with the API credits behind ANTHROPIC_API_KEY (.github/workflows/review.yml).

    AREA="Position and offline" MODEL=opus BUDGET=10 python tools/claude_review.py report.md

Claude gets the files and nothing else: no shell, no web, no other secrets. It writes each finding down as it goes, so a
run that reaches its budget still leaves a report. The log is public: it gets the cost and, when a run fails, why."""
import json, os, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODELS = {"opus": "claude-opus-5-6", "fable": "claude-fable-5-2"}
MOST = 50          # dollars; the form can't ask for more
MINUTES = 80
AREAS = {
    "Position and offline": "where the aircraft is and what time it is (GPS, entered positions, takeoff, landing, pace), and flying without a "
                            "connection: site/app.js (current, follow, locate, takeFix, hereUse, startWorld, keepOffline), site/sw.js, replay/",
    "Map, globe and profile": "what is drawn and whether it is true to the forecast: the flat map, globe, 3D view, altitude profile, "
                              "sliders and layers in site/app.js. Look for wrong places, times, altitudes or colours, faults that only show on some phones, leaks and slow steps",
    "Forecast and data": "the numbers themselves: gtg_route.py and tools/. Look for wrong units, times, grid positions and signs, "
                         "stale data passed off as fresh, and what happens when a source is late, partial or broken",
    "Airports, weather and search": "flight search, the Airports, Weather and Position sheets, runway choice, time zones and routes near airports: "
                                    "site/app.js, site/index.html, tools/flown_routes.py, tools/airport_wx.py, tools/city_wx.py",
    "Security and privacy": "tokens, sealed flights (tools/vault.py), what the public workflows, logs and site give away, data from outside put into the page as HTML, "
                            "and what someone who is not the owner could start or change: .github/workflows/, tools/, site/",
}
PROMPT = """Review this repository for real faults in one area: {area}.
In scope: {scope}.

Read CLAUDE.md first: it says how the app works and what its owner already decided. Don't report those decisions, style, missing tests, or ideas for features.
Read the code in scope in full, not only what a search finds. For each suspect, follow the values through the code and try to prove yourself wrong. Keep only faults you can give a concrete case for: these inputs, this wrong result.

You can't run anything. Write to the file {report}, and add each finding as soon as you are sure of it, because the run stops at once when its budget is spent. For each one:
### <what goes wrong, in plain words>
`file:line`, how bad (high, medium, low), how sure (sure, likely)
The case that goes wrong and why, in two to four sentences, then the smallest fix.

The report is public. Never put a flight number with a date, a registration, a key or a token in it. For a security fault name the place and the fix, not how to use it.
When the area is covered, put the findings in order with the worst first, and add a last line saying what you read and what you didn't get to."""


def budget(text):
    n = float(text)
    if not 0 < n <= MOST:      # also refuses nan
        raise ValueError(f"the budget must be between 0 and {MOST} dollars")
    return n


def clean(text):
    """Nothing that looks like a key gets out, whatever Claude or an error message says."""
    return re.sub(r"sk-ant-[\w-]+", "(key removed)", text)


def command(area, model, dollars, report):
    return ["claude", "-p", PROMPT.format(area=area, scope=AREAS[area], report=report), "--model", MODELS[model], "--effort", "high",
            "--max-budget-usd", f"{dollars:g}", "--restricted", "--strict-mcp-config", "--tools", "Read,Grep,Glob,Write,Edit",
            "--permission-mode", "acceptEdits", "--no-session-persistence", "--output-format", "json"]


def main():
    area, model, dollars = os.environ["AREA"], os.environ["MODEL"], budget(os.environ["BUDGET"])
    if not os.environ.get("ANTHROPIC_API_KEY"):
        sys.exit("::error::No key: add the secret ANTHROPIC_API_KEY first (Settings, Environments, claude)")
    out, draft = Path(sys.argv[1]).resolve(), ROOT / "review-report.md"      # Claude can only write inside the repository's folder
    draft.unlink(missing_ok=True)
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "LANG", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL")}
    env.update(DISABLE_AUTOUPDATER="1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")
    end = {}
    try:
        run = subprocess.run(command(area, model, dollars, draft.name), cwd=ROOT, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=MINUTES * 60)
        try:
            end = json.loads(run.stdout)
        except ValueError:
            end = {"is_error": True, "result": (run.stderr or run.stdout)[-300:]}
        why = "" if end.get("subtype") == "success" and not end.get("is_error") else "budget reached" if end.get("subtype") == "error_max_budget_usd" else "stopped early"
    except subprocess.TimeoutExpired:
        why = f"stopped after {MINUTES} min"
    spent = f"about ${end['total_cost_usd']:.2f}" if "total_cost_usd" in end else "cost unknown"
    print(f"::notice title=Claude review::{area}, {model}: {spent}{', ' + why if why else ''}")
    text = draft.read_text().strip() if draft.exists() else ""
    if not text:
        said = " ".join(clean(str(end.get("result") or why or "no report")).split())[:300]
        sys.exit(f"::error::No report. Claude said: {said}")
    out.write_text(clean(f"_{area}, {MODELS[model]}, {spent}{', ' + why + ', so not everything was read' if why else ''}._\n\n{text}")[:60000] + "\n")


if __name__ == "__main__":
    main()
