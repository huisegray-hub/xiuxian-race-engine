"""修仙赛跑引擎 · 渲染
当前故事写在 active_story.txt（一行路径，如 stories/daozu.js）。

用法：
  python render.py use stories/xxx.js      切换当前故事
  python render.py check                   查故事报错、字幕长度、音效文件、JS 报错（每 0.5 s 渲一帧）
  python render.py preview 5 12 30.5       渲指定秒 -> out/check/p_XXX.XX.png
  python render.py sheet [3]               每 3 秒一帧拼成总览图 -> out/check/sheet_N.png
  python render.py audio                   只做音轨（BGM + 自动音效）-> build/audio/mix.wav
  python render.py full [--n 4]            本机整片（N ≤ 6）。正式出片用 GitHub Actions：推到 render/cloud 分支
"""
import asyncio, json, os, re, shutil, subprocess, sys, wave
from pathlib import Path

ROOT = Path(__file__).parent.resolve()
CHROME = os.environ.get("CHROME_PATH") or (r"C:\Program Files\Google\Chrome\Application\chrome.exe" if os.name == "nt" else shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser"))
if CHROME and not Path(CHROME).exists():
    CHROME = None
FFMPEG = os.environ.get("FFMPEG_PATH") or (r"C:\Program Files\ffmpeg\bin\ffmpeg.exe" if os.name == "nt" else shutil.which("ffmpeg") or "ffmpeg")
CHROME_ARGS = ["--disable-gpu", "--allow-file-access-from-files", "--force-color-profile=srgb", "--disable-lcd-text", "--hide-scrollbars"] + (["--no-sandbox", "--disable-dev-shm-usage"] if os.name != "nt" else [])
W, H, FPS = 1080, 1920, 30
BUILD = ROOT / "build"
AUDIO = BUILD / "audio"
SEG = BUILD / "segs"
SFX_DIR = ROOT / "assets" / "sfx"
SR = 44100
LUFS, TP, LRA = -14.0, -1.5, 11.0
ACTIVE = ROOT / "active_story.txt"

sys.stdout.reconfigure(encoding="utf-8", errors="replace")


STORY_OVERRIDE = None                               # --story <路径>：临时指定故事，不改 active_story.txt
if "--story" in sys.argv:
    _i = sys.argv.index("--story")
    STORY_OVERRIDE = sys.argv[_i + 1].replace("\\", "/")
    del sys.argv[_i:_i + 2]


def story_path():
    if STORY_OVERRIDE:
        return STORY_OVERRIDE
    p = ACTIVE.read_text(encoding="utf-8-sig").strip() if ACTIVE.exists() else "stories/daozu.js"
    return p.replace("\\", "/")


def _out_name():
    f = ROOT / story_path()
    m = re.search(r"""\bout\s*:\s*["']([^"']+)["']""", f.read_text(encoding="utf-8")) if f.exists() else None
    return (m.group(1) if m else f.stem) + ".mp4"


OUT_MP4 = ROOT / "out" / _out_name()
CHECK = ROOT / "out" / "check" / Path(story_path()).stem      # 预览图按故事分目录


# 云渲染脚本 tools/cloud_matrix_render.py 会调用这两个（本引擎没有精灵/空壳场景）
def refresh_sprite_manifest():
    return []


def shell_files():
    return []


def check_struct(info):
    warn = [f"故事：{e}" for e in info.get("errors", [])] + [f"字幕：{w}" for w in info.get("warnings", [])]
    names = set(info.get("sfxNames", []))
    for c in info.get("cues", []):
        if c["name"] not in names:
            warn.append(f"音效 t={c['t']}「{c['name']}」不在引擎音效表里（可用：{' '.join(sorted(names))}）")
        elif not (SFX_DIR / f"{c['name']}.wav").exists():
            warn.append(f"缺音效文件 assets/sfx/{c['name']}.wav（先跑 python tools/make_sfx.py）")
    if info.get("total", 0) <= 0:
        warn.append("片长为 0")
    return warn


# ---------------- 浏览器 ----------------
async def launch(pw):
    kw = {"args": CHROME_ARGS}
    if CHROME:
        kw["executable_path"] = CHROME
    return await pw.chromium.launch(**kw)


async def open_page(browser, errs, demo=False):
    page = await browser.new_page(viewport={"width": W, "height": H})
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") else None)
    page.on("requestfailed", lambda r: errs.append("requestfailed: " + r.url))
    await page.goto((ROOT / "index.html").as_uri() + "?story=" + story_path())
    ok = await page.evaluate("() => window.whenReady()")
    if not ok:
        errs.append("whenReady() 返回 false")
    return page


async def shot(page, t):
    await page.evaluate(f"window.renderFrame({t})")
    return await page.screenshot(type="png", clip={"x": 0, "y": 0, "width": W, "height": H})


def ff(args, capture=False):
    r = subprocess.run([FFMPEG, "-hide_banner", "-nostats", "-y"] + args, capture_output=True, text=True, errors="replace")
    if r.returncode != 0:
        print(r.stderr[-3000:])
        raise SystemExit("ffmpeg 失败")
    return r.stderr


async def cmd_check(pw):
    errs = []
    browser = await launch(pw)
    page = await open_page(browser, errs)
    info = await page.evaluate("() => M.inspect()")
    warns = check_struct(info)
    total = info["total"]
    for k in range(int(total / 0.5) + 1):
        await page.evaluate(f"window.renderFrame({min(total - 0.01, k * 0.5)})")
    await browser.close()
    print(f"故事: {story_path()}  《{info.get('title', '')}》  片长 {total} s  -> {OUT_MP4.relative_to(ROOT)}")
    for w in info.get("worlds", []):
        print(f"  世界 {w['name']}: 从 {w['t']} s 起，{w['realms']} 个境界")
    for r in info.get("racers", []):
        print(f"  人物 {r['name']}({r['id']}): " + (f"{r['td']} s 陨落" if r["td"] is not None else f"走到「{r['end']}」"))
    print(f"字幕 {len(info.get('caps', []))} 条，音效 {len(info.get('cues', []))} 条")
    for w in warns:
        print("  -", w)
    print(f"JS 报错 {len(errs)} 条" + ("：" if errs else ""))
    for e in errs[:30]:
        print("  -", e)
    ok = not errs and not warns
    print("check:", "通过" if ok else "未通过")
    return 0 if ok else 1


async def cmd_preview(pw, ts):
    errs = []
    browser = await launch(pw)
    page = await open_page(browser, errs)
    CHECK.mkdir(parents=True, exist_ok=True)
    for t in ts:
        (CHECK / f"p_{t:06.2f}.png").write_bytes(await shot(page, t))
    await browser.close()
    print("frames:", len(ts), "->", CHECK, "errors:", errs)
    return 1 if errs else 0


async def cmd_sheet(pw, step):
    """每 step 秒一帧，6×3 一张，缩成 240 宽"""
    from PIL import Image, ImageDraw
    import io
    errs = []
    browser = await launch(pw)
    page = await open_page(browser, errs)
    total = (await page.evaluate("() => M.inspect()"))["total"]
    ts = [round(k * step, 2) for k in range(int(total / step) + 1)]
    CHECK.mkdir(parents=True, exist_ok=True)
    tw, th, cols, rows = 240, 427, 6, 3
    sheets = []
    for i, t in enumerate(ts):
        if i % (cols * rows) == 0:
            sheets.append(Image.new("RGB", (cols * tw, rows * th), (0, 0, 0)))
        im = Image.open(io.BytesIO(await shot(page, t))).convert("RGB").resize((tw, th), Image.LANCZOS)
        j = i % (cols * rows)
        sheets[-1].paste(im, ((j % cols) * tw, (j // cols) * th))
        ImageDraw.Draw(sheets[-1]).text(((j % cols) * tw + 6, (j // cols) * th + 4), f"{t:.1f}s", fill=(255, 255, 0))
    await browser.close()
    for k, s in enumerate(sheets):
        s.save(CHECK / f"sheet_{k + 1}.png")
    print(f"sheets: {len(sheets)} -> {CHECK}", "errors:", errs)
    return 1 if errs else 0


# ---------------- 音频 ----------------
def read_wav(p):
    import numpy as np
    with wave.open(str(p), "rb") as w:
        assert w.getframerate() == SR and w.getsampwidth() == 2, f"{p} 需为 44.1 kHz 16 bit"
        x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768
        if w.getnchannels() == 2:
            x = x.reshape(-1, 2).mean(1)
    return x


def loud_json(stderr):
    m = re.findall(r"\{[^{}]*\"input_i\"[^{}]*\}", stderr, re.S)
    return json.loads(m[-1])


def build_audio(info):
    """BGM（循环/截断到片长，结尾 2 s 淡出）+ 音效，两遍 loudnorm 到 -14 LUFS。返回 mix.wav"""
    import numpy as np
    AUDIO.mkdir(parents=True, exist_ok=True)
    total = info["total"]
    n = int(round(total * SR))
    mix = np.zeros(n, dtype=np.float32)
    bgm = ROOT / (info.get("bgm") or "")
    if info.get("bgm") and bgm.is_file():
        tmp = AUDIO / "bgm.wav"
        ff(["-i", str(bgm), "-ac", "1", "-ar", str(SR), "-c:a", "pcm_s16le", str(tmp)])
        b = read_wav(tmp)
        b = np.tile(b, int(np.ceil(n / len(b))))[:n] * float(info.get("bgmGain", 0.8))
        f2 = min(n, 2 * SR)
        b[-f2:] *= np.linspace(1, 0, f2, dtype=np.float32)
        mix += b * 0.5
        print(f"BGM: {bgm.relative_to(ROOT)}")
    else:
        print("BGM: 无（只有音效）")
    lib = {}
    for c in info["cues"]:
        if c["name"] not in lib:
            lib[c["name"]] = read_wav(SFX_DIR / f"{c['name']}.wav")
        x = lib[c["name"]] * float(c["gain"]) * 0.6
        i0 = int(round(c["t"] * SR))
        if i0 >= n:
            continue
        L = min(len(x), n - i0)
        mix[i0:i0 + L] += x[:L]
    fade = int(0.3 * SR)
    mix[-fade:] *= np.linspace(1, 0, fade, dtype=np.float32)
    pre = AUDIO / "premix.wav"
    pk = float(np.max(np.abs(mix))) or 1.0
    pcm = (np.clip(mix * min(1.0, 0.7 / pk), -1, 1) * 32767).astype("<i2")
    with wave.open(str(pre), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
    m1 = loud_json(ff(["-i", str(pre), "-af", f"loudnorm=I={LUFS}:TP={TP}:LRA={LRA}:print_format=json", "-f", "null", "-"]))
    out = AUDIO / "mix.wav"
    ln = (f"loudnorm=I={LUFS}:TP={TP}:LRA={LRA}:measured_I={m1['input_i']}:measured_TP={m1['input_tp']}:"
          f"measured_LRA={m1['input_lra']}:measured_thresh={m1['input_thresh']}:offset={m1['target_offset']}:linear=true:print_format=json")
    ff(["-i", str(pre), "-af", ln, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s24le", str(out)])
    print(f"音轨: 音效 {len(info['cues'])} 条 -> {out}")
    return out


# ---------------- 整片 ----------------
async def worker(browser, idx, f0, f1, out, errs):
    page = await open_page(browser, errs)
    p = subprocess.Popen([FFMPEG, "-y", "-v", "error", "-f", "image2pipe", "-framerate", str(FPS), "-i", "-",
                          "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p", str(out)], stdin=subprocess.PIPE)
    for f in range(f0, f1):
        p.stdin.write(await shot(page, f / FPS))
        if (f - f0) % 150 == 0:
            print(f"[w{idx}] {f - f0}/{f1 - f0}", flush=True)
    p.stdin.close(); p.wait()
    await page.close()


async def cmd_full(pw, N):
    assert 1 <= N <= 6, "N 必须 1..6"
    errs = []
    browser = await launch(pw)
    page = await open_page(browser, errs)
    info = await page.evaluate("() => M.inspect()")
    await page.close()
    warns = check_struct(info)
    if warns or errs:
        print("拒绝渲染：先让 python render.py check 通过"); [print("  -", w) for w in warns + errs]; await browser.close(); return 2
    SEG.mkdir(parents=True, exist_ok=True)
    frames = round(info["total"] * FPS)
    bounds = [round(frames * i / N) for i in range(N + 1)]
    await asyncio.gather(*[worker(browser, i, bounds[i], bounds[i + 1], SEG / f"seg{i}.mp4", errs) for i in range(N)])
    await browser.close()
    mix = build_audio(info)
    lst = SEG / "list.txt"
    lst.write_text("".join(f"file '{(SEG / f'seg{i}.mp4').as_posix()}'\n" for i in range(N)), encoding="utf-8")
    OUT_MP4.parent.mkdir(parents=True, exist_ok=True)
    ff(["-f", "concat", "-safe", "0", "-i", str(lst), "-i", str(mix), "-map", "0:v", "-map", "1:a", "-c:v", "copy",
        "-c:a", "aac", "-b:a", "192k", "-t", str(info["total"]), "-movflags", "+faststart", str(OUT_MP4)])
    print("done:", OUT_MP4)
    return 0


async def main():
    from playwright.async_api import async_playwright
    N = 4
    if "--n" in sys.argv:
        i = sys.argv.index("--n"); N = int(sys.argv[i + 1]); del sys.argv[i:i + 2]
    mode = sys.argv[1] if len(sys.argv) > 1 else "check"
    if mode == "use":
        p = sys.argv[2].replace("\\", "/")
        if not (ROOT / p).is_file():
            print("没有这个文件：", p); return 2
        ACTIVE.write_text(p + "\n", encoding="utf-8")
        print("当前故事 ->", p); return 0
    async with async_playwright() as pw:
        if mode == "check":
            return await cmd_check(pw)
        if mode == "preview":
            return await cmd_preview(pw, [float(x) for x in sys.argv[2:]])
        if mode == "sheet":
            return await cmd_sheet(pw, float(sys.argv[2]) if len(sys.argv) > 2 else 3)
        if mode == "audio":
            errs = []
            browser = await launch(pw)
            page = await open_page(browser, errs)
            info = await page.evaluate("() => M.inspect()")
            await browser.close()
            build_audio(info); return 0
        if mode == "full":
            return await cmd_full(pw, N)
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(asyncio.run(main()) or 0)
