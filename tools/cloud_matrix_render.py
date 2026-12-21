"""GitHub Actions matrix parallel render helper wrapping render.py."""
import asyncio, json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import render  # noqa: E402


async def cmd_prepare(info_out: Path) -> int:
    from playwright.async_api import async_playwright
    render.refresh_sprite_manifest()
    if render.shell_files():
        print("Shell scenes found:", render.shell_files()); return 2
    errs = []
    async with async_playwright() as pw:
        browser = await render.launch(pw)
        page = await render.open_page(browser, errs)
        info = await page.evaluate("() => M.inspect()")
        await browser.close()
    warns = render.check_struct(info)
    if warns or errs:
        for w in warns + errs:
            print("ERROR:", w)
        return 2
    info_out.parent.mkdir(parents=True, exist_ok=True)
    info_out.write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
    print(f"Prepared: total={info['total']}s, frames={round(info['total'] * render.FPS)}, scenes={len(info['scenes'])}, cues={len(info['cues'])}")
    return 0


async def cmd_shard(shard: int, shards: int, workers: int, info_path: Path) -> int:
    from playwright.async_api import async_playwright
    info = json.loads(info_path.read_text(encoding="utf-8"))
    frames = round(info["total"] * render.FPS)
    total_w = shards * workers
    bounds = [round(frames * i / total_w) for i in range(total_w + 1)]
    render.refresh_sprite_manifest()
    render.SEG.mkdir(parents=True, exist_ok=True)
    s0, s1 = shard * workers, (shard + 1) * workers
    errs, sub = [], [render.SEG / f"w_{k}.mp4" for k in range(s0, s1)]
    async with async_playwright() as pw:
        browser = await render.launch(pw)
        await asyncio.gather(*[render.worker(browser, k, bounds[k], bounds[k + 1], render.SEG / f"w_{k}.mp4", errs) for k in range(s0, s1)])
        await browser.close()
    if errs:
        print("JS errors during shard render:", errs[:10]); return 1
    lst = render.SEG / f"shard_{shard}.txt"
    lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in sub), encoding="utf-8")
    out = render.SEG / f"shard_{shard}.mp4"
    render.ff(["-f", "concat", "-safe", "0", "-i", str(lst), "-c:v", "copy", str(out)])
    print(f"Shard {shard}/{shards} done ({bounds[s0]}..{bounds[s1]}) -> {out}")
    return 0


def cmd_merge(shards: int, info_path: Path, out_path: Path) -> int:
    info = json.loads(info_path.read_text(encoding="utf-8"))
    mix = render.build_audio(info)
    shard_files = [render.SEG / f"shard_{s}.mp4" for s in range(shards)]
    if any(not p.exists() for p in shard_files):
        print("Missing shards:", [str(p) for p in shard_files if not p.exists()]); return 2
    lst = render.SEG / "shards_list.txt"
    lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in shard_files), encoding="utf-8")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    render.ff([
        "-f", "concat", "-safe", "0", "-i", str(lst), "-i", str(mix),
        "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-t", str(info["total"]), "-movflags", "+faststart", str(out_path),
    ])
    print("Merged final video:", out_path)
    return 0


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "prepare":
        sys.exit(asyncio.run(cmd_prepare(Path(sys.argv[2]))))
    if cmd == "shard":
        sys.exit(asyncio.run(cmd_shard(int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), Path(sys.argv[5]))))
    if cmd == "merge":
        sys.exit(cmd_merge(int(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4])))
    sys.exit(2)
