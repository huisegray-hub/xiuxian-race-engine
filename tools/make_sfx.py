"""Synthesize the game's sound effects as 44.1 kHz, 16-bit, mono WAV files.

Run:    python tools/make_sfx.py
Output: assets/sfx/<name>.wav, next to the tools folder.
Deterministic: every sound draws its noise from a fixed seed.
"""
import wave
from pathlib import Path

import numpy as np

SR = 44100
SEED = 20241221
PEAK_DBFS = -3.0
OUT_DIR = Path(__file__).resolve().parent.parent / "assets" / "sfx"


# ---------- building blocks ----------

def _time(dur):
    """Return (t, u): seconds from the start, and position 0..1 within the sound."""
    n = int(round(dur * SR))
    t = np.arange(n) / SR
    return t, t / dur


def _rng():
    return np.random.default_rng(SEED)


def _lowpass(x, fc):
    """One-pole low-pass. `fc` is a cutoff in Hz: a scalar or one value per sample.

    shortcut: pure-Python loop per sample, fine for clips of a few seconds;
    switch to scipy.signal.lfilter if clips get much longer.
    """
    fc = np.broadcast_to(np.asarray(fc, dtype=float), x.shape)
    a = np.exp(-2.0 * np.pi * fc / SR).tolist()
    out = []
    acc = 0.0
    for xi, ai in zip(x.tolist(), a):
        acc = (1.0 - ai) * xi + ai * acc
        out.append(acc)
    return np.array(out)


def _highpass(x, fc):
    return x - _lowpass(x, fc)


def _bandpass(x, f_lo, f_hi):
    """High-pass at f_lo, then low-pass at f_hi. Cutoffs may vary per sample."""
    return _lowpass(_highpass(x, f_lo), f_hi)


def _sine_sweep(freq):
    """Sine whose instantaneous frequency (Hz, one value per sample) is `freq`."""
    return np.sin(2.0 * np.pi * np.cumsum(freq) / SR)


def _unit(x):
    """Scale to peak 1 so components can be mixed by their stated weights."""
    return x / np.max(np.abs(x))


def _finish(x):
    """Apply a 2 ms fade-in and 20 ms fade-out, then normalize the peak to -3 dBFS."""
    n_in = int(round(0.002 * SR))
    n_out = int(round(0.020 * SR))
    env = np.ones(len(x))
    env[:n_in] = np.linspace(0.0, 1.0, n_in)
    env[-n_out:] = np.linspace(1.0, 0.0, n_out)
    x = x * env
    peak = np.max(np.abs(x))
    if peak == 0:
        raise ValueError("sound is silent")
    return x * (10 ** (PEAK_DBFS / 20) / peak)


def _swish(dur, lo, hi, power):
    """Noise band sweeping lo -> hi -> lo Hz (log scale) under a swell envelope."""
    t, u = _time(dur)
    noise = _rng().standard_normal(len(t))
    centre = lo * (hi / lo) ** np.sin(np.pi * u)
    band = _bandpass(noise, centre * 0.6, centre * 1.6)
    return _unit(band) * np.sin(np.pi * u) ** power


# ---------- the sounds ----------

def whoosh():
    """Air swish: a noise band sweeping 300 Hz -> 4 kHz -> 300 Hz."""
    return _swish(0.5, 300.0, 4000.0, 1.5)


def dash():
    """Faster, brighter swish for sprinting: 900 Hz -> 7 kHz -> 900 Hz."""
    return _swish(0.35, 900.0, 7000.0, 0.8)


def thunder():
    """Sharp crack (30 ms white-noise burst), then a low rumble that decays."""
    t, _ = _time(1.6)
    rng = _rng()
    crack = rng.standard_normal(len(t)) * np.exp(-t / 0.008)
    rumble = _lowpass(_lowpass(rng.standard_normal(len(t)), 180.0), 180.0)
    rumble = _unit(rumble) * np.exp(-t / 0.45) * (1.0 - np.exp(-t / 0.02))
    return _unit(crack) + 0.9 * _unit(rumble)


def ding():
    """Bright bell: inharmonic partials on an 880 Hz base, each decaying exponentially."""
    t, _ = _time(1.2)
    # (frequency ratio, amplitude, decay rate per second); higher partials die first.
    partials = [(1.0, 1.0, 2.5), (2.756, 0.5, 4.0), (5.404, 0.25, 6.0), (8.933, 0.12, 9.0)]
    out = np.zeros_like(t)
    for ratio, amp, decay in partials:
        out += amp * np.sin(2.0 * np.pi * 880.0 * ratio * t) * np.exp(-decay * t)
    return out


def levelup():
    """Quick rising three-note arpeggio (C5, E5, G5), sine mixed with a soft square."""
    t, _ = _time(0.6)
    out = np.zeros_like(t)
    for i, freq in enumerate((523.25, 659.25, 783.99)):
        start = int(round(i * 0.12 * SR))
        tn = t[start:] - start / SR
        phase = 2.0 * np.pi * freq * tn
        soft_square = np.tanh(3.0 * np.sin(phase)) / np.tanh(3.0)
        env = (1.0 - np.exp(-tn / 0.004)) * np.exp(-tn / 0.15)
        out[start:] += (0.7 * np.sin(phase) + 0.3 * soft_square) * env
    return out


def boom():
    """Deep impact: sine dropping from 120 Hz to 40 Hz, plus a low noise thud."""
    t, _ = _time(1.0)
    freq = 40.0 + 80.0 * np.exp(-t / 0.12)
    body = _sine_sweep(freq) * np.exp(-t / 0.35)
    thud = _lowpass(_rng().standard_normal(len(t)), 300.0) * np.exp(-t / 0.08)
    return _unit(body) + 0.5 * _unit(thud)


def stamp():
    """Dull seal-stamp thud: a low noise burst with fast decay and a short low body."""
    t, _ = _time(0.4)
    noise = _lowpass(_lowpass(_rng().standard_normal(len(t)), 900.0), 900.0)
    burst = _unit(noise) * np.exp(-t / 0.035)
    body = np.sin(2.0 * np.pi * 110.0 * t) * np.exp(-t / 0.06)
    return _unit(burst) + 0.6 * body


def gong():
    """Big Chinese gong: many inharmonic partials from 100 to 600 Hz, slow decay, shimmer."""
    t, _ = _time(3.0)
    rng = _rng()
    ratios = [1.00, 1.47, 1.79, 2.31, 2.66, 3.12, 3.58, 4.09, 4.52, 5.02, 5.47, 6.00]
    shimmer = 1.0 + 0.08 * np.sin(2.0 * np.pi * 5.5 * t)
    out = np.zeros_like(t)
    for k, ratio in enumerate(ratios):
        f = 100.0 * ratio
        amp = 1.0 / (k + 1) ** 0.8
        decay = np.exp(-t / (2.5 / (1.0 + 0.3 * k)))
        phase = rng.uniform(0.0, 2.0 * np.pi)
        # Two copies 1.3 Hz apart beat against each other: that beating is the shimmer.
        pair = np.sin(2.0 * np.pi * f * t + phase) + np.sin(2.0 * np.pi * (f + 1.3) * t + phase)
        out += amp * decay * 0.5 * pair
    strike = _lowpass(rng.standard_normal(len(t)), 2000.0) * np.exp(-t / 0.02)
    return out * shimmer + 0.3 * _unit(strike)


def shield():
    """Energy shield hum: a rising, filtered sawtooth near 200 Hz with tremolo."""
    t, u = _time(0.9)
    phase = 2.0 * np.pi * np.cumsum(200.0 * (1.0 + 0.2 * u)) / SR
    # Additive sawtooth; 40 harmonics stay below Nyquist for this pitch range.
    saw = sum(np.sin(k * phase) / k for k in range(1, 41))
    saw = _lowpass(saw, np.linspace(600.0, 1400.0, len(t)))
    tremolo = 0.75 + 0.25 * np.sin(2.0 * np.pi * 7.0 * t)
    return _unit(saw) * tremolo


def pop():
    """Soft pop for a speech bubble: a quick downward pitch blip, 400 Hz -> 150 Hz."""
    t, _ = _time(0.12)
    freq = 150.0 + 250.0 * np.exp(-t / 0.012)
    return _sine_sweep(freq) * np.exp(-t / 0.03)


def riser():
    """Rising swell for a scene change: noise sweeping up plus a tone rising to 800 Hz.

    It ends at full level, then the 20 ms fade-out cuts it off.
    """
    t, u = _time(1.5)
    noise = _rng().standard_normal(len(t))
    centre = 200.0 * (8000.0 / 200.0) ** u
    band = _unit(_bandpass(noise, centre * 0.5, centre * 2.0))
    tone = _unit(_sine_sweep(200.0 * 4.0 ** u))
    return (band + 0.5 * tone) * u ** 3


def sparkle():
    """Magic glitter: 24 short, high sine pings at random times, pitches and levels."""
    t, _ = _time(0.8)
    rng = _rng()
    out = np.zeros_like(t)
    for _ in range(24):
        start = int(rng.uniform(0.0, 0.7) * SR)
        freq = np.exp(rng.uniform(np.log(2000.0), np.log(6000.0)))
        level = rng.uniform(0.4, 1.0)
        tau = rng.uniform(0.02, 0.04)
        tp = np.arange(min(int(0.15 * SR), len(t) - start)) / SR
        out[start:start + len(tp)] += level * np.sin(2.0 * np.pi * freq * tp) * np.exp(-tp / tau)
    return out


SOUNDS = {
    "whoosh": whoosh,
    "dash": dash,
    "thunder": thunder,
    "ding": ding,
    "levelup": levelup,
    "boom": boom,
    "stamp": stamp,
    "gong": gong,
    "shield": shield,
    "pop": pop,
    "riser": riser,
    "sparkle": sparkle,
}


def write_wav(path, x):
    """Write float samples (-1..1) as 16-bit PCM mono at SR."""
    pcm = np.clip(np.round(x * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, make in SOUNDS.items():
        x = _finish(make())
        write_wav(OUT_DIR / f"{name}.wav", x)
        peak_dbfs = 20.0 * np.log10(np.max(np.abs(x)))
        print(f"{name + '.wav':14s} {len(x) / SR:5.3f} s  peak {peak_dbfs:6.2f} dBFS")


if __name__ == "__main__":
    main()
