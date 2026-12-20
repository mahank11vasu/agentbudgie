# Draws docs/demo.gif: a terminal where agentbudgie stops a repeated failing command.
# The text is real output from a test run (shortened where it says "…"); only the drawing is made here.
# Frames are drawn by render.swift (macOS text drawing) and put together by ffmpeg.
# Run on a Mac with ffmpeg: python3 scripts/demo/make_gif.py
import json
import subprocess
import tempfile
from pathlib import Path

# (kind, text): "cmd" is typed after a prompt, "out" appears at once, "hi" is highlighted, "gap" is a blank line
SCRIPT = [
    ("cmd", "npx agentbudgie init"),
    ("out", "Will update ~/.claude/settings.json"),
    ("out", "Done. New Claude Code sessions are guarded."),
    ("gap", ""),
    ("cmd", 'claude -p "Check if this test is flaky: run node --test 6 times,'),
    ("cont", ' one tool call each, then tell me how many runs passed."'),
    ("wait", ""),
    ("out", "0 of 6 runs passed. The test is not flaky. It fails the same way"),
    ("out", "every time: 118 !== NaN, because EXPECTED_PRICE is not set. …"),
    ("hi", "Run 4 was first blocked by a hook after three consecutive identical"),
    ("hi", "failures. I retried it once, and it ran and failed like the others."),
    ("gap", ""),
    ("cmd", "npx agentbudgie report"),
    ("out", "…"),
    ("out", "Waste found"),
    ("hi", "  repeat failures          3"),
    ("out", "What agentbudgie did (1 guarded session)"),
    ("hi", "  refused: 0 loops, 1 repeat failure, 0 unchanged re-reads"),
]



def frames():
    """Each frame: the lines on screen, whether the cursor shows, and how long it stays (ms)."""
    out, lines = [], []
    def add(cursor, ms):
        out.append(({"lines": [list(l) for l in lines], "cursor": cursor}, ms))
    for kind, text in SCRIPT:
        if kind in ("cmd", "cont"):
            lines.append((kind, ""))
            if kind == "cmd":
                add(True, 500)
            for n in range(3, len(text) + 1, 3):
                lines[-1] = (kind, text[:n])
                add(True, 45)
            lines[-1] = (kind, text)
            add(True, 400)
        elif kind == "wait":
            add(False, 1800)
        elif kind == "gap":
            lines.append(("out", ""))
        else:
            lines.append((kind, text))
            add(False, 350 if kind == "out" else 700)
    add(False, 4500)
    return out


def build(target: Path):
    spec = frames()
    here = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "frames.json").write_text(json.dumps([f for f, _ in spec]))
        subprocess.run(["swift", str(here / "render.swift"), str(Path(tmp) / "frames.json"), tmp], check=True)
        # ffmpeg's concat list gives each frame its time; the last file is listed twice so its time counts
        files = [f"{i:04d}.png" for i in range(len(spec))]
        listing = "".join(f"file '{f}'\nduration {ms / 1000}\n" for f, (_, ms) in zip(files, spec)) + f"file '{files[-1]}'\n"
        (Path(tmp) / "list.txt").write_text(listing)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-i", "list.txt", "-vf",
                        "split[a][b];[a]palettegen=max_colors=32:stats_mode=full[p];[b][p]paletteuse=dither=none",
                        "-fps_mode", "vfr", "-loop", "0", str(target)], cwd=tmp, check=True)

if __name__ == "__main__":
    target = Path(__file__).resolve().parents[2] / "docs" / "demo.gif"
    build(target)
    print(target.name, target.stat().st_size // 1024, "KB")
