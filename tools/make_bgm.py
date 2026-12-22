"""Synthesize an original phonk background track for the video.

Run:    python tools/make_bgm.py
Output: assets/bgm.mp3 (44.1 kHz stereo, 192 kbps, 103.0 s).

Every sound is generated in this file: no samples, no downloads. The noise
uses a fixed seed, so the same code gives the same audio on every run.
"""
import subprocess
import tempfile
import time
import wave
from pathlib import Path

import numpy as np

SR = 44100
SEED = 20261222
LENGTH = 103.0
BPM = 128.0
STEP = 60.0 / BPM / 4          # one 16th note: 0.1171875 s
BAR = 16 * STEP                # one bar: 1.875 s
GRID0 = 4.0                    # the groove grid starts at 4.0 s
F1 = 43.65                     # F1, the 808 root in Hz
PEAK = 10 ** (-1.0 / 20.0)     # master peak at -1 dBFS
MASTER_DRIVE = 1.5             # tanh soft-clip on the master bus: lifts average level, no hard clipping
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "bgm.mp3"
FFMPEG = Path(r"C:\Program Files\ffmpeg\bin\ffmpeg.exe")

# 808 riff on a 64-step (4-bar) cycle: (16th step, semitones above F1, length in 16ths).
# F minor: Ab=3, Bb=5, C=7, Db=8, Eb=10.
RIFF = [
    (0, 0, 6), (8, 3, 4), (12, 0, 4),
    (16, 5, 6), (24, 0, 4), (28, 3, 4),
    (32, 7, 6), (40, 3, 4), (44, 0, 4),
    (48, 8, 6), (56, 10, 4), (60, 7, 4),
]
RIFF_AT = {s: (semi, length, RIFF[i - 1][1]) for i, (s, semi, length) in enumerate(RIFF)}

# Cowbell melody and counter-melody (semitones above 540 Hz) on 32-step (2-bar) cycles.
COW_AT = dict([(0, 0), (3, 0), (4, 3), (6, 0), (8, 5), (11, 0), (12, 3), (14, 7),
               (16, 8), (19, 7), (20, 5), (22, 3), (24, 0), (27, 0), (28, 3), (30, 5)])
COW2_AT = dict([(2, 7), (5, 8), (7, 10), (10, 7), (13, 5), (16, 7), (18, 8), (21, 10),
                (23, 12), (26, 10), (29, 8), (31, 7)])
KICK_STEPS = (0, 3, 8, 11)

# Pad chords in Hz: Fm, Db, Ab, Eb. One chord per bar.
CHORDS = (
    (174.61, 207.65, 261.63),
    (138.59, 174.61, 207.65),
    (103.83, 130.81, 155.56),
    (155.56, 196.00, 233.08),
)


# ---------- building blocks ----------

def _t(dur):
    """Time of each sample, in seconds, for a sound `dur` seconds long."""
    return np.arange(int(round(dur * SR))) / SR


def _add(buf, t, sig, pan=0.0):
    """Mix mono `sig` into stereo `buf` starting at time `t`. pan: -1 (left) .. +1 (right)."""
    i = int(round(t * SR))
    n = min(len(sig), len(buf) - i)
    if n <= 0:
        return
    left = np.sqrt(0.5 * (1.0 - pan))
    right = np.sqrt(0.5 * (1.0 + pan))
    buf[i:i + n, 0] += sig[:n] * left
    buf[i:i + n, 1] += sig[:n] * right


def _lowpass(x, fc):
    """Smooth FFT low-pass at cutoff `fc` Hz. For sounds of a few seconds."""
    f = np.fft.rfftfreq(len(x), 1.0 / SR)
    return np.fft.irfft(np.fft.rfft(x) / (1.0 + (f / fc) ** 4), len(x))


def _highpass(x, fc):
    return x - _lowpass(x, fc)


def _sweep_lowpass(x, fc):
    """One-pole low-pass whose cutoff follows `fc` (Hz, one value per sample).

    shortcut: per-sample Python loop, fine for the 2 s riser; switch to
    scipy.signal.lfilter if a longer sweep is needed.
    """
    a = np.exp(-2.0 * np.pi * fc / SR).tolist()
    out = []
    acc = 0.0
    for xi, ai in zip(x.tolist(), a):
        acc = (1.0 - ai) * xi + ai * acc
        out.append(acc)
    return np.array(out)


def _grid(t0, t1):
    """(step, time) for each 16th-note grid point in [t0, t1). Steps may be negative."""
    k = int(np.ceil((t0 - GRID0) / STEP - 1e-9))
    while GRID0 + k * STEP < t1 - 1e-9:
        yield k, GRID0 + k * STEP
        k += 1


# ---------- instruments ----------

def _kick():
    """Punchy kick: a sine that drops from about 158 Hz to 48 Hz, lightly saturated."""
    t = _t(0.35)
    f = 48.0 + 110.0 * np.exp(-t / 0.025)
    body = np.sin(2.0 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.13)
    return np.tanh(1.8 * body) / np.tanh(1.8)


def _clap(rng, body_hz=0.0, length=0.22):
    """Clap: band-passed noise in three quick bursts. With body_hz, a snare body tone is added."""
    t = _t(length)
    noise = rng.standard_normal(len(t))
    band = _lowpass(noise, 4500.0) - _lowpass(noise, 900.0)
    env = np.zeros(len(t))
    for d in (0.0, 0.011, 0.023):
        env += np.where(t >= d, np.exp(-(t - d) / 0.035), 0.0)
    sig = band * env
    if body_hz:
        sig = sig + 0.5 * np.sin(2.0 * np.pi * body_hz * t) * np.exp(-t / 0.05)
    return sig / np.max(np.abs(sig))


def _hat(rng, length=0.06):
    """Closed hi-hat: high-passed noise with a 18 ms decay."""
    t = _t(length)
    noise = rng.standard_normal(len(t))
    sig = _highpass(noise, 7000.0) * np.exp(-t / 0.018)
    return sig / np.max(np.abs(sig))


def _crash(rng, length=2.0):
    """Crash-like burst: high-passed noise with a 0.6 s decay."""
    t = _t(length)
    noise = rng.standard_normal(len(t))
    sig = _highpass(noise, 3000.0) * np.exp(-t / 0.6)
    return sig / np.max(np.abs(sig))


def _bass_note(f_from, f_to, length, glide=0.04):
    """Distorted 808 note. Pitch glides from f_from to f_to over `glide` seconds."""
    t = _t(length + 0.5)
    f = f_to + (f_from - f_to) * np.exp(-t / glide)
    sig = np.sin(2.0 * np.pi * np.cumsum(f) / SR)
    env = (np.minimum(1.0, t / 0.003) * np.exp(-t / 0.45)
           * np.clip((t[-1] - t) / 0.03, 0.0, 1.0))
    return np.tanh(2.5 * sig) * env / np.tanh(2.5)


def _cowbell(semi):
    """Phonk cowbell: a square tone at 540 Hz and a triangle at 800 Hz, fast decay."""
    t = _t(0.30)
    r = 2.0 ** (semi / 12.0)
    square = np.tanh(2.5 * np.sin(2.0 * np.pi * 540.0 * r * t))
    tri = (2.0 / np.pi) * np.arcsin(np.sin(2.0 * np.pi * 800.0 * r * 1.004 * t))
    env = np.exp(-t / 0.05) * np.minimum(1.0, t / 0.001)
    return (0.6 * square + 0.4 * tri) * env * 0.5


def _pad_chunk(freqs, length):
    """Dark pad: nine detuned saw-like voices, low-passed at 900 Hz, with slow tremolo."""
    t = _t(length)
    out = np.zeros(len(t))
    for f0 in freqs:
        for detune in (0.997, 1.0, 1.003):
            f = f0 * detune
            for k in range(1, 9):
                out += np.sin(2.0 * np.pi * k * f * t) / k
    out = _lowpass(out, 900.0) / (3 * len(freqs) * 2.0)
    return out * (0.85 + 0.15 * np.sin(2.0 * np.pi * 0.4 * t))


def _pad(buf, t0, t1, g0, g1=None):
    """Pad over [t0, t1), one chord per bar, gain ramping from g0 to g1."""
    g1 = g0 if g1 is None else g1
    b = int(np.floor((t0 - GRID0) / BAR + 1e-9))
    t = t0
    while t < t1 - 1e-9:
        end = min(GRID0 + (b + 1) * BAR, t1)
        length = end - t
        tt = _t(length)
        sig = _pad_chunk(CHORDS[b % 4], length)
        env = np.interp(t + tt, [t0, t1], [g0, g1])
        fade = np.minimum(1.0, np.minimum(tt, length - tt) / 0.04)
        _add(buf, t, sig * env * fade)
        t = end
        b += 1


def _riser(buf, rng, t0, t1):
    """Rising noise sweep: a low-pass whose cutoff climbs from 250 Hz to 12 kHz."""
    t = _t(t1 - t0)
    u = t / (t1 - t0)
    noise = rng.standard_normal(len(t))
    _add(buf, t0, _sweep_lowpass(noise, 250.0 * 48.0 ** u) * 0.9 * u ** 1.5)


def _reverse_swell(buf, rng, t0, t1):
    """Reverse swell: filtered noise that rises in level and stops at t1."""
    t = _t(t1 - t0)
    noise = _lowpass(rng.standard_normal(len(t)), 5000.0)
    _add(buf, t0, noise * np.exp(-((t1 - t0) - t) / 0.3) * 0.6)


def _roll(buf, sample, t0, t1, spacing, g0, g1):
    """Roll: `sample` retriggered every `spacing` seconds, gain ramping g0 -> g1."""
    for i in range(int(np.ceil((t1 - t0) / spacing))):
        t = t0 + i * spacing
        _add(buf, t, sample * (g0 + (g1 - g0) * (t - t0) / (t1 - t0)))


def _hit(buf, snd, t, bass=1.0):
    """Heavy hit: kick, a sustained 808 and a crash-like noise burst."""
    _add(buf, t, snd["kick"])
    _add(buf, t, _bass_note(F1 * 1.12, F1, 1.2) * bass)
    _add(buf, t, snd["crash"] * 0.6)


def _groove(buf, snd, t0, t1, *, drums=True, bass=1.0, hats=1, cow=True, counter=False):
    """Groove on the 16th-note grid over [t0, t1).

    hats: 0 off, 1 16ths with a triplet roll on the last beat, 2 adds 32nd hats.
    bass: 808 gain, 0 for off.
    """
    for k, t in _grid(t0, t1):
        s = k % 16
        if drums:
            if s in KICK_STEPS:
                _add(buf, t, snd["kick"] * 0.9)
            if s in (4, 12):
                _add(buf, t, snd["snare"] * 0.5)
        if hats:
            _add(buf, t, snd["hat"] * (0.28 if s % 2 == 0 else 0.16),
                 pan=0.3 if s % 2 else -0.3)
            if s == 14:
                for j in range(3):
                    _add(buf, t + j * STEP / 3, snd["hat"] * 0.14)
            if hats == 2:
                _add(buf, t + STEP / 2, snd["hat"] * 0.14, pan=-0.3 if s % 2 else 0.3)
        if bass:
            hit = RIFF_AT.get(k % 64)
            if hit:
                semi, length, prev = hit
                _add(buf, t, _bass_note(F1 * 2.0 ** (prev / 12.0),
                                        F1 * 2.0 ** (semi / 12.0),
                                        length * STEP) * bass)
        if cow and (k % 32) in COW_AT:
            _add(buf, t, _cowbell(COW_AT[k % 32]), pan=-0.3)
        if counter and (k % 32) in COW2_AT:
            _add(buf, t, _cowbell(COW2_AT[k % 32]) * 0.8, pan=0.35)


# ---------- arrangement ----------

def build(rng):
    """Render the whole track into a stereo float array. Sections are placed by absolute time."""
    n = int(round(LENGTH * SR))
    buf = np.zeros((n, 2))
    snd = {
        "kick": _kick(),
        "snare": _clap(rng, body_hz=190.0),
        "clap": _clap(rng),
        "hat": _hat(rng),
        "crash": _crash(rng),
    }

    # 0-4 s: intro, pad and muffled cowbell, no drums. Filtered on its own buffer.
    intro = np.zeros((int(round(4.5 * SR)), 2))
    _pad(intro, 0.0, 4.0, 0.22)
    _groove(intro, snd, 0.0, 4.0, drums=False, bass=0.0, hats=0, cow=True)
    intro = np.stack([_lowpass(intro[:, 0], 800.0), _lowpass(intro[:, 1], 800.0)], axis=1)
    buf[:len(intro)] += intro

    # 4-31 s: main groove.
    _groove(buf, snd, 4.0, 31.0)

    # 31-33 s: drum fill, a snare roll that rises into the hit.
    _roll(buf, snd["snare"], 31.0, 33.0, STEP, 0.25, 0.8)

    # 33.0 s: heavy hit. The groove continues with the counter-melody.
    _hit(buf, snd, 33.0)
    _groove(buf, snd, 33.0, 56.0, counter=True)

    # 56-58 s: rising noise sweep and snare roll. Drop at exactly 58.0 s.
    _riser(buf, rng, 56.0, 58.0)
    _roll(buf, snd["clap"], 56.0, 58.0, STEP / 2, 0.2, 0.9)
    _hit(buf, snd, 58.0, bass=1.35)
    _groove(buf, snd, 58.0, 84.0, bass=1.35, hats=2, counter=True)

    # 84.0-86.5 s: break. Only a low pad swell and a reverse swell into 86.5 s.
    _pad(buf, 84.0, 86.5, 0.25, 0.55)
    _reverse_swell(buf, rng, 85.5, 86.5)

    # 86.5 s: huge hit, then the full groove to 99 s.
    _hit(buf, snd, 86.5, bass=1.2)
    _groove(buf, snd, 86.5, 99.0, counter=True)

    # 99-103 s: outro, drums out. Cowbell and pad, then fade (see master fade below).
    _pad(buf, 99.0, 103.0, 0.35)
    _groove(buf, snd, 99.0, 103.0, drums=False, bass=0.0, hats=0, cow=True)

    # Master: 10 ms fade-in, cosine fade from 99 s to silence at 103 s, peak to -1 dBFS.
    t = np.arange(n) / SR
    fade = np.minimum(1.0, t / 0.01)
    fade *= np.where(t < 99.0, 1.0, 0.5 * (1.0 + np.cos(np.pi * (t - 99.0) / 4.0)))
    buf *= fade[:, None]
    buf /= np.max(np.abs(buf))
    buf = np.tanh(MASTER_DRIVE * buf) / np.tanh(MASTER_DRIVE)
    buf *= PEAK / np.max(np.abs(buf))
    return buf


def _report(buf):
    """Print RMS per 5-second window and for the named story spans."""
    def rms_db(a, b):
        seg = buf[int(round(a * SR)):int(round(b * SR))]
        return 20.0 * np.log10(np.sqrt(np.mean(seg ** 2)) + 1e-12)

    print("RMS per 5-second window (both channels):")
    for a in range(0, int(LENGTH), 5):
        b = min(a + 5.0, LENGTH)
        print(f"  {a:>5.1f}-{b:<6.1f} s  {rms_db(a, b):7.1f} dBFS")
    print("Named spans:")
    for name, a, b in (("intro", 0, 4), ("groove", 4, 31), ("drop", 58, 84),
                       ("break", 84, 86.5), ("groove2", 86.5, 99), ("outro", 99, 103)):
        print(f"  {name:<8} {a:>5.1f}-{b:<6.1f} s  {rms_db(a, b):7.1f} dBFS")


def _write_wav(path, buf):
    pcm = np.round(np.clip(buf, -1.0, 1.0) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def _encode_mp3(wav, mp3):
    exe = str(FFMPEG) if FFMPEG.exists() else "ffmpeg"
    subprocess.run([exe, "-y", "-v", "error", "-i", str(wav),
                    "-codec:a", "libmp3lame", "-b:a", "192k", str(mp3)], check=True)


def main():
    start = time.perf_counter()
    buf = build(np.random.default_rng(SEED))
    _report(buf)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "bgm.wav"
        _write_wav(wav, buf)
        _encode_mp3(wav, OUT)
    print(f"wrote {OUT} in {time.perf_counter() - start:.1f} s")


if __name__ == "__main__":
    main()
