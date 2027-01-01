# Draws docs/vitals/demo.gif: `budgie vitals report` on the made-up logs from scripts/vitals/sample-logs.mjs, where a new
# CLI version arrives in the last week and fails more tool calls.
# The report text is real: this script writes the sample logs, runs the built CLI on them and shows its
# output (some table rows left out where it says "…"). Only the drawing is made here.
# Frames are drawn by render.swift (macOS text drawing) and put together by ffmpeg.
# Run on a Mac with ffmpeg, after `npm run build`: python3 scripts/vitals/demo/make_gif.py
import json
import os
import subprocess
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
KEEP = ("signal ", "read before edit", "blind edits", "tool errors", "edits undone")


def report_lines() -> list:
    """The Claude Code part of a real report on the sample logs."""
    with tempfile.TemporaryDirectory() as home:
        subprocess.run(["node", str(REPO / "scripts" / "vitals" / "sample-logs.mjs"), home], check=True, capture_output=True)
        env = {**os.environ, "CLAUDE_CONFIG_DIR": f"{home}/.claude", "CODEX_HOME": f"{home}/.codex",
               "GEMINI_CLI_HOME": f"{home}/g", "ANTIGRAVITY_CLI_HOME": f"{home}/a", "VITALS_HOME": f"{home}/v"}
        out = subprocess.run(["node", str(REPO / "build" / "src" / "cli.js"), "vitals", "report"], env=env, check=True,
                             capture_output=True, text=True).stdout.splitlines()
    claude = out[: next(i for i, l in enumerate(out) if l.startswith("Codex"))]
    lines, cut = [], False
    for l in claude:
        if not l.strip():
            continue
        row = not l.startswith("  ") and (l.startswith(KEEP[0]) or "%" in l or "per " in l or "for context" in l)
        if row and not l.startswith(KEEP):
            if not cut:
                lines.append(("out", "…"))
                cut = True
            continue
        cut = False
        hi = "(worse)" in l or "(better)" in l or l.startswith("  version") or l.startswith("  effort")
        lines.append(("hi" if hi else "out", l.rstrip()))
        if l.startswith("This week"):
            lines.append(("out", ""))
    return lines


def script() -> list:
    return [("cmd", "budgie vitals report"), ("wait", "")] + report_lines()


def frames(spec):
    """Each frame: the lines on screen, whether the cursor shows, and how long it stays (ms)."""
    out, lines = [], []

    def add(cursor, ms):
        out.append(({"lines": [list(l) for l in lines], "cursor": cursor}, ms))
    for kind, text in spec:
        if kind == "cmd":
            lines.append((kind, ""))
            add(True, 500)
            for n in range(3, len(text) + 1, 3):
                lines[-1] = (kind, text[:n])
                add(True, 45)
            lines[-1] = (kind, text)
            add(True, 400)
        elif kind == "wait":
            add(False, 1200)
        else:
            lines.append((kind, text))
            add(False, 250 if kind == "out" else 700)
    add(False, 5000)
    return out


def build(target: Path):
    spec = frames(script())
    here = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "frames.json").write_text(json.dumps([f for f, _ in spec]))
        subprocess.run(["swift", str(here / "render.swift"), str(Path(tmp) / "frames.json"), tmp, "budgie vitals demo"], check=True)
        files = [f"{i:04d}.png" for i in range(len(spec))]
        listing = "".join(f"file '{f}'\nduration {ms / 1000}\n" for f, (_, ms) in zip(files, spec)) + f"file '{files[-1]}'\n"
        (Path(tmp) / "list.txt").write_text(listing)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-i", "list.txt", "-vf",
                        "split[a][b];[a]palettegen=max_colors=32:stats_mode=full[p];[b][p]paletteuse=dither=none",
                        "-fps_mode", "vfr", "-loop", "0", str(target)], cwd=tmp, check=True)


if __name__ == "__main__":
    target = REPO / "docs" / "vitals" / "demo.gif"
    build(target)
    print(target.name, target.stat().st_size // 1024, "KB")
