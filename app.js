/* ================================================================
   COLOR LAB: MIX & PLAY — app.js
   ================================================================
   Architecture (all IIFE / global — file:// protocol safe):
     1. Utilities       — hex/rgb helpers, math
     2. ColorEngine     — RYB subtractive mixing for 8 colors
     3. AudioEngine     — Web Audio API synthesis (no external files)
     4. CursorController— Custom floating cursor matching active tool
     5. CanvasController— 5-medium physics drawing engine + undo/stamps
     6. BowlController  — % bars, swipe, stir animation, RYB output
     7. GloopController — Challenges, win/lose, pupil tracking
     8. ConfettiController — Canvas particle burst
     9. App             — Coordinator, event wiring, bootstrap
   ================================================================ */

(function () {
  'use strict';

  /* ================================================================
     §1  UTILITIES
     ================================================================ */

  /** Parse a 6-digit hex string → {r,g,b} (0–255 each). */
  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    return {
      r: parseInt(h.substring(0, 2), 16),
      g: parseInt(h.substring(2, 4), 16),
      b: parseInt(h.substring(4, 6), 16),
    };
  }

  /** Encode {r,g,b} → '#rrggbb'. */
  function rgbToHex({ r, g, b }) {
    return '#' +
      Math.max(0, Math.min(255, Math.round(r))).toString(16).padStart(2, '0') +
      Math.max(0, Math.min(255, Math.round(g))).toString(16).padStart(2, '0') +
      Math.max(0, Math.min(255, Math.round(b))).toString(16).padStart(2, '0');
  }

  /** Linear interpolation between two numbers. */
  function lerp(a, b, t) { return a + (b - a) * t; }

  /** Linear interpolation between two [r,g,b] arrays. */
  function lerpRgb(A, B, t) {
    return [lerp(A[0], B[0], t), lerp(A[1], B[1], t), lerp(A[2], B[2], t)];
  }

  /** Clamp value between lo and hi. */
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /**
   * Convert {r,g,b} (0–255) → {h:0–360, s:0–1, l:0–1}.
   * Used for colour naming.
   */
  function rgbToHsl({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
        case g: h = ((b - r) / d + 2) / 6; break;
        case b: h = ((r - g) / d + 4) / 6; break;
      }
    }
    return { h: h * 360, s, l };
  }

  /** Blend two hex colours at ratio (0 = all A, 1 = all B). */
  function blendHex(hexA, hexB, ratio) {
    const a = hexToRgb(hexA), b = hexToRgb(hexB);
    return rgbToHex({
      r: lerp(a.r, b.r, ratio),
      g: lerp(a.g, b.g, ratio),
      b: lerp(a.b, b.b, ratio),
    });
  }

  /** Convert hex to rgba() string. */
  function hexToRgba(hex, alpha) {
    const { r, g, b } = hexToRgb(hex);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  /** Euclidean distance in RGB space between two hex colours. */
  function hexDist(hexA, hexB) {
    const a = hexToRgb(hexA), b = hexToRgb(hexB);
    return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
  }

  /* ================================================================
     §2  COLOR ENGINE — RYB Subtractive Mixing (8-color palette)
     ================================================================
     Method: Gossett–Chen trilinear interpolation of the RYB cube
     corners mapped into RGB space, extended for secondary colours
     (Orange, Green, Purple) by decomposing them into their RYB
     primary equivalents, then applying tint (White) and shade
     (Black) as linear blends after the cube interpolation.
     ================================================================ */
  const ColorEngine = (() => {

    /**
     * Each named paint colour expressed as a weighted mix of
     * the three RYB primaries.  Values are [r, y, b] each 0–1.
     * Orange = R+Y, Green = Y+B, Purple = R+B.
     */
    const PAINT_TO_RYB = {
      red: [1.00, 0.00, 0.00],
      yellow: [0.00, 1.00, 0.00],
      blue: [0.00, 0.00, 1.00],
      orange: [0.85, 0.85, 0.00],   // warm orange: high R+Y
      green: [0.00, 0.70, 0.70],   // mid green:  Y+B
      purple: [0.60, 0.00, 0.90],   // cool purple: mostly B, some R
    };

    /**
     * RYB → RGB trilinear interpolation via the Gossett–Chen (2004)
     * RYB cube-corner table mapped to RGB.
     *
     * The 8 corners of the RYB unit cube [r,y,b] ∈ {0,1}³ are mapped
     * to known RGB colours based on the Itten/Munsell wheel.
     * All intermediate values are obtained by trilinear interpolation.
     *
     * @param {number} r - Red   pigment proportion  [0,1]
     * @param {number} y - Yellow pigment proportion [0,1]
     * @param {number} b - Blue  pigment proportion  [0,1]
     * @returns {{r,g,b}} RGB 0–255
     */
    function rybToRgb(r, y, b) {
      // RYB cube corners → RGB (Gossett–Chen extended table)
      // Layout:  c[r_bit][y_bit][b_bit] = [R, G, B] fractions 0–1
      const c000 = [1.000, 1.000, 1.000]; // white (empty)
      const c001 = [0.163, 0.373, 0.600]; // blue
      const c010 = [1.000, 1.000, 0.000]; // yellow
      const c011 = [0.000, 0.660, 0.200]; // green  (Y+B)
      const c100 = [1.000, 0.000, 0.000]; // red
      const c101 = [0.500, 0.000, 0.500]; // violet (R+B)
      const c110 = [1.000, 0.500, 0.000]; // orange (R+Y)
      const c111 = [0.200, 0.094, 0.000]; // dark brown (R+Y+B)

      // Trilinear interpolation:  first along b, then y, then r
      const i00 = lerpRgb(c000, c001, b);
      const i10 = lerpRgb(c010, c011, b);
      const i01 = lerpRgb(c100, c101, b);
      const i11 = lerpRgb(c110, c111, b);

      const j0 = lerpRgb(i00, i10, y);
      const j1 = lerpRgb(i01, i11, y);

      const [fr, fg, fb] = lerpRgb(j0, j1, r);
      return { r: fr * 255, g: fg * 255, b: fb * 255 };
    }

    /**
     * Apply White (tint) and Black (shade) to a base RGB.
     * Tinting adds white; shading multiplies toward black.
     */
    function applyTintShade(rgb, whiteFrac, blackFrac) {
      return {
        r: clamp(rgb.r * (1 - blackFrac) + 255 * whiteFrac, 0, 255),
        g: clamp(rgb.g * (1 - blackFrac) + 255 * whiteFrac, 0, 255),
        b: clamp(rgb.b * (1 - blackFrac) + 255 * whiteFrac, 0, 255),
      };
    }

    /**
     * Extensive colour name dictionary keyed by HSL proximity.
     * Each entry: { name, hLo, hHi, sMin, lLo, lHi }
     * hHi may exceed 360 only when wrapping around (reds).
     */
    const NAME_TABLE = [
      { name: 'Red', hLo: 340, hHi: 380, sMin: 0.55, lLo: 0.30, lHi: 0.65 },
      { name: 'Red', hLo: 0, hHi: 14, sMin: 0.55, lLo: 0.30, lHi: 0.65 },
      { name: 'Yellow', hLo: 46, hHi: 70, sMin: 0.65, lLo: 0.42, lHi: 0.76 },
      { name: 'Blue', hLo: 200, hHi: 242, sMin: 0.45, lLo: 0.28, lHi: 0.66 },
      { name: 'Orange', hLo: 15, hHi: 45, sMin: 0.60, lLo: 0.38, lHi: 0.72 },
      { name: 'Green', hLo: 88, hHi: 162, sMin: 0.40, lLo: 0.26, lHi: 0.66 },
      { name: 'Purple', hLo: 270, hHi: 310, sMin: 0.40, lLo: 0.22, lHi: 0.64 },
      { name: 'Violet', hLo: 252, hHi: 272, sMin: 0.40, lLo: 0.22, lHi: 0.65 },
      { name: 'Magenta', hLo: 295, hHi: 325, sMin: 0.55, lLo: 0.32, lHi: 0.68 },
      { name: 'Red-Orange', hLo: 5, hHi: 24, sMin: 0.65, lLo: 0.36, lHi: 0.68 },
      { name: 'Yellow-Orange', hLo: 34, hHi: 52, sMin: 0.65, lLo: 0.44, lHi: 0.72 },
      { name: 'Yellow-Green', hLo: 65, hHi: 92, sMin: 0.42, lLo: 0.34, lHi: 0.68 },
      { name: 'Blue-Green', hLo: 158, hHi: 198, sMin: 0.42, lLo: 0.26, lHi: 0.62 },
      { name: 'Blue-Violet', hLo: 240, hHi: 256, sMin: 0.38, lLo: 0.22, lHi: 0.62 },
      { name: 'Red-Violet', hLo: 320, hHi: 342, sMin: 0.42, lLo: 0.28, lHi: 0.64 },
      { name: 'Teal', hLo: 172, hHi: 196, sMin: 0.45, lLo: 0.24, lHi: 0.58 },
      { name: 'Cyan', hLo: 178, hHi: 202, sMin: 0.55, lLo: 0.38, lHi: 0.68 },
      { name: 'Indigo', hLo: 228, hHi: 248, sMin: 0.45, lLo: 0.18, lHi: 0.48 },
      { name: 'Brown', hLo: 14, hHi: 42, sMin: 0.30, lLo: 0.15, lHi: 0.40 },
      { name: 'Maroon', hLo: 338, hHi: 360, sMin: 0.45, lLo: 0.12, lHi: 0.32 },
      { name: 'Olive', hLo: 48, hHi: 82, sMin: 0.28, lLo: 0.18, lHi: 0.40 },
      { name: 'Pink', hLo: 330, hHi: 380, sMin: 0.35, lLo: 0.60, lHi: 0.90 },
      { name: 'Light Blue', hLo: 198, hHi: 238, sMin: 0.35, lLo: 0.58, lHi: 0.90 },
      { name: 'Light Green', hLo: 88, hHi: 160, sMin: 0.35, lLo: 0.56, lHi: 0.88 },
      { name: 'Peach', hLo: 14, hHi: 42, sMin: 0.45, lLo: 0.62, lHi: 0.86 },
      { name: 'Lavender', hLo: 240, hHi: 290, sMin: 0.25, lLo: 0.60, lHi: 0.90 },
      { name: 'Lime Green', hLo: 72, hHi: 115, sMin: 0.50, lLo: 0.36, lHi: 0.70 },
    ];

    /** Look up the closest human-readable name for an RGB triplet. */
    function nameColor(rgb) {
      const hsl = rgbToHsl(rgb);

      // Near-achromatic checks first
      if (hsl.s < 0.07) {
        if (hsl.l > 0.90) return 'White';
        if (hsl.l < 0.12) return 'Black';
        return 'Grey';
      }

      let bestName = null, bestScore = Infinity;
      const hNorm = hsl.h % 360;

      for (const e of NAME_TABLE) {
        // Hue check (handle wrap-around > 360)
        const hLo = e.hLo % 360;
        const hHi = e.hHi % 360 || 360;
        const inHue = e.hHi > 360
          ? (hNorm >= hLo || hNorm <= e.hHi - 360)
          : (hNorm >= hLo && hNorm <= hHi);
        if (!inHue) continue;
        if (hsl.s < e.sMin * 0.5) continue;

        const lPenalty = hsl.l < e.lLo ? (e.lLo - hsl.l) * 12
          : hsl.l > e.lHi ? (hsl.l - e.lHi) * 12 : 0;
        const score = lPenalty;
        if (score < bestScore) { bestScore = score; bestName = e.name; }
      }

      if (bestName && bestScore < 3) return bestName;

      // Hue-band fallback
      const bands = [
        [0, 14, 'Red'], [14, 38, 'Red-Orange'], [38, 55, 'Yellow-Orange'],
        [55, 72, 'Yellow'], [72, 100, 'Yellow-Green'], [100, 162, 'Green'],
        [162, 196, 'Teal'], [196, 242, 'Blue'], [242, 272, 'Blue-Violet'],
        [272, 310, 'Purple'], [310, 326, 'Magenta'], [326, 360, 'Red-Violet'],
      ];
      for (const [lo, hi, name] of bands) {
        if (hNorm >= lo && hNorm < hi) return name;
      }
      return 'Mystery Color';
    }

    /**
     * Main public API.
     * Accepts the 8-colour bowl percentages (raw, not normalised),
     * computes the final mixed RGB hex and a human-readable name.
     *
     * @param {{ red,yellow,blue,orange,green,purple,white,black }} pcts
     *   — Raw percentage values (0–100 each, un-normalised)
     * @returns {{ hex:string, rgb:{r,g,b}, name:string }}
     */
    function mix(pcts) {
      // Convert raw pcts → weight per primary RYB component
      // Secondary colours are dissolved into their RYB primaries.
      let rAcc = 0, yAcc = 0, bAcc = 0, wAcc = 0, kAcc = 0, total = 0;

      for (const [key, val] of Object.entries(pcts)) {
        if (val <= 0) continue;
        total += val;
        if (key === 'white') { wAcc += val; continue; }
        if (key === 'black') { kAcc += val; continue; }
        const ryb = PAINT_TO_RYB[key];
        if (!ryb) continue;
        rAcc += ryb[0] * val;
        yAcc += ryb[1] * val;
        bAcc += ryb[2] * val;
      }

      if (total === 0) return { hex: '#CCCCCC', rgb: { r: 204, g: 204, b: 204 }, name: 'Empty' };

      // Pigment totals (excludes white/black for RYB normalisation)
      const pigTotal = total - wAcc - kAcc || 1;
      const r = clamp(rAcc / pigTotal, 0, 1);
      const y = clamp(yAcc / pigTotal, 0, 1);
      const b = clamp(bAcc / pigTotal, 0, 1);

      // Get pigment weight fraction (vs. total including W/B)
      const pigFrac = (total - wAcc - kAcc) / total;

      let rgb;
      if (pigFrac < 0.01) {
        // Almost pure white/black mixture → grey
        const grey = 255 * (wAcc / total);
        rgb = { r: grey, g: grey, b: grey };
      } else {
        rgb = rybToRgb(r, y, b);
      }

      // Apply tint & shade (normalised against full total)
      const whiteFrac = clamp(wAcc / total, 0, 1);
      const blackFrac = clamp(kAcc / total, 0, 1);
      rgb = applyTintShade(rgb, whiteFrac * pigFrac, blackFrac);

      const hex = rgbToHex(rgb);
      const name = nameColor(rgb);
      return { hex, rgb, name };
    }

    return { mix, nameColor, hexDist };
  })();

  /* ================================================================
     §3  AUDIO ENGINE — Web Audio API (all sounds synthesised)
     ================================================================
     All sounds generated procedurally via oscillators and noise
     buffers — no external audio files required.
     ================================================================ */
  const AudioEngine = (() => {
    let ctx = null;
    let masterGain = null;
    let fxEnabled = true;
    let bgmEnabled = true;
    let masterVol = 0.45;

    // BGM state
    let bgmTimeout = null;
    let bgmRunning = false;
    const BGM_NOTES = [261.63, 293.66, 329.63, 392.00, 440.00, 523.25, 587.33];
    let bgmNoteIdx = 0;
    let bgmPattern = [0, 2, 4, 2, 1, 3, 4, 3, 2, 4, 5, 4]; // Pentatonic melody pattern

    // Spray paint continuous nodes
    let sprayNode = null;
    let sprayGain = null;

    function getCtx() {
      if (!ctx) {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        masterGain = ctx.createGain();
        masterGain.gain.value = masterVol;
        masterGain.connect(ctx.destination);
      }
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    }

    /** Create a buffer of white noise with optional fade-out envelope. */
    function makeNoiseBuffer(durationSec, fadeOut = true) {
      const ac = getCtx();
      const len = Math.ceil(ac.sampleRate * durationSec);
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * (fadeOut ? 1 - i / len : 1);
      }
      return buf;
    }

    /** Generic play utility: oscillator with ADSR envelope. */
    function playTone(freq, type, attackT, decayT, sustainLevel, releaseT, vol = 0.3) {
      const ac = getCtx();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.connect(gain);
      gain.connect(masterGain);
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ac.currentTime);
      gain.gain.setValueAtTime(0, ac.currentTime);
      gain.gain.linearRampToValueAtTime(vol, ac.currentTime + attackT);
      gain.gain.linearRampToValueAtTime(sustainLevel * vol, ac.currentTime + attackT + decayT);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + attackT + decayT + releaseT);
      osc.start(ac.currentTime);
      osc.stop(ac.currentTime + attackT + decayT + releaseT + 0.01);
    }

    /* ── Crayon / Pencil — scratchy bandpass noise ── */
    function playScratch(isCrayon = true) {
      if (!fxEnabled) return;
      const ac = getCtx();
      const src = ac.createBufferSource();
      src.buffer = makeNoiseBuffer(0.09, true);
      const bpf = ac.createBiquadFilter();
      bpf.type = 'bandpass';
      bpf.frequency.value = isCrayon ? 2800 : 4200;
      bpf.Q.value = isCrayon ? 0.4 : 0.7;
      const gain = ac.createGain();
      gain.gain.value = isCrayon ? 0.1 : 0.06;
      src.connect(bpf); bpf.connect(gain); gain.connect(masterGain);
      src.start(); src.stop(ac.currentTime + 0.095);
    }

    /* ── Oil Paint — wet squelchy plop ── */
    function playWetStroke() {
      if (!fxEnabled) return;
      const ac = getCtx();
      // Squelch: low-freq noise burst + pitch-dropping sine
      const src = ac.createBufferSource();
      src.buffer = makeNoiseBuffer(0.15, true);
      const lpf = ac.createBiquadFilter();
      lpf.type = 'lowpass'; lpf.frequency.value = 350;
      const noiseGain = ac.createGain(); noiseGain.gain.value = 0.14;
      src.connect(lpf); lpf.connect(noiseGain); noiseGain.connect(masterGain);
      src.start(); src.stop(ac.currentTime + 0.16);

      // Pitch-drop sine for "squish" feel
      const osc = ac.createOscillator();
      const oscG = ac.createGain();
      osc.connect(oscG); oscG.connect(masterGain);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(280, ac.currentTime);
      osc.frequency.exponentialRampToValueAtTime(80, ac.currentTime + 0.18);
      oscG.gain.setValueAtTime(0.15, ac.currentTime);
      oscG.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.19);
      osc.start(ac.currentTime); osc.stop(ac.currentTime + 0.20);
    }

    /* ── Water Paint — gentle drip ── */
    function playWaterDrop() {
      if (!fxEnabled) return;
      const ac = getCtx();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.connect(gain); gain.connect(masterGain);
      osc.type = 'sine';
      // Frequency drops like a drip
      osc.frequency.setValueAtTime(900, ac.currentTime);
      osc.frequency.exponentialRampToValueAtTime(450, ac.currentTime + 0.12);
      gain.gain.setValueAtTime(0.12, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.18);
      osc.start(ac.currentTime); osc.stop(ac.currentTime + 0.19);
    }

    /* ── Spray Paint — start/stop continuous hiss ── */
    function startSpray() {
      if (!fxEnabled) return;
      if (sprayNode) return; // already running
      const ac = getCtx();
      // Loop long noise buffer for continuous hiss
      const buf = makeNoiseBuffer(2, false);
      sprayNode = ac.createBufferSource();
      sprayNode.buffer = buf;
      sprayNode.loop = true;
      const hpf = ac.createBiquadFilter();
      hpf.type = 'highpass'; hpf.frequency.value = 5500;
      sprayGain = ac.createGain();
      sprayGain.gain.value = 0.07;
      sprayNode.connect(hpf); hpf.connect(sprayGain); sprayGain.connect(masterGain);
      sprayNode.start();
    }

    function stopSpray() {
      if (!sprayNode) return;
      try { sprayNode.stop(); } catch (e) { /* already stopped */ }
      sprayNode = null; sprayGain = null;
    }

    /* ── UI click ── */
    function playClick() {
      if (!fxEnabled) return;
      playTone(620, 'sine', 0.005, 0.02, 0.2, 0.05, 0.1);
    }

    /* ── Stir swirl (descending swoosh) ── */
    function playStir() {
      if (!fxEnabled) return;
      const ac = getCtx();
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.connect(g); g.connect(masterGain);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ac.currentTime);
      osc.frequency.linearRampToValueAtTime(330, ac.currentTime + 0.35);
      osc.frequency.linearRampToValueAtTime(660, ac.currentTime + 0.65);
      g.gain.setValueAtTime(0.12, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.7);
      osc.start(ac.currentTime); osc.stop(ac.currentTime + 0.72);
    }

    /* ── Victory sparkle (rising arpeggio) ── */
    function playVictory() {
      if (!fxEnabled) return;
      const notes = [523.25, 659.25, 783.99, 1046.50, 1318.51]; // C5 E5 G5 C6 E6
      notes.forEach((f, i) => {
        setTimeout(() => playTone(f, 'triangle', 0.02, 0.05, 0.7, 0.3, 0.25), i * 100);
      });
    }

    /* ── Yuck (descending sawtooth) ── */
    function playYuck() {
      if (!fxEnabled) return;
      const ac = getCtx();
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.connect(g); g.connect(masterGain);
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, ac.currentTime);
      osc.frequency.linearRampToValueAtTime(80, ac.currentTime + 0.4);
      g.gain.setValueAtTime(0.2, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.42);
      osc.start(ac.currentTime); osc.stop(ac.currentTime + 0.43);
    }

    /* ── Colour selection plop ── */
    function playColorPick(freq = 440) {
      if (!fxEnabled) return;
      playTone(freq, 'sine', 0.01, 0.06, 0.4, 0.15, 0.2);
    }

    /* ── Canvas clear swish ── */
    function playClear() {
      if (!fxEnabled) return;
      const ac = getCtx();
      const buf = makeNoiseBuffer(0.35, true);
      const src = ac.createBufferSource();
      src.buffer = buf;
      const hpf = ac.createBiquadFilter();
      hpf.type = 'highpass'; hpf.frequency.value = 1800;
      const g = ac.createGain(); g.gain.value = 0.2;
      src.connect(hpf); hpf.connect(g); g.connect(masterGain);
      src.start(); src.stop(ac.currentTime + 0.36);
    }

    /* ── Background music — pentatonic melody loop ── */
    function bgmPlayNext() {
      if (!bgmEnabled || !bgmRunning) return;
      const ac = getCtx();
      const noteNum = bgmPattern[bgmNoteIdx % bgmPattern.length];
      bgmNoteIdx++;
      const freq = BGM_NOTES[noteNum];

      // Lead melody (triangle)
      const leadOsc = ac.createOscillator();
      const leadGain = ac.createGain();
      leadOsc.connect(leadGain); leadGain.connect(masterGain);
      leadOsc.type = 'triangle';
      leadOsc.frequency.value = freq;
      leadGain.gain.setValueAtTime(0, ac.currentTime);
      leadGain.gain.linearRampToValueAtTime(0.055, ac.currentTime + 0.03);
      leadGain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.55);
      leadOsc.start(ac.currentTime); leadOsc.stop(ac.currentTime + 0.56);

      // Pad chord (soft sine, half frequency)
      const padOsc = ac.createOscillator();
      const padGain = ac.createGain();
      padOsc.connect(padGain); padGain.connect(masterGain);
      padOsc.type = 'sine';
      padOsc.frequency.value = freq * 0.5;
      padGain.gain.setValueAtTime(0.025, ac.currentTime);
      padGain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.75);
      padOsc.start(ac.currentTime); padOsc.stop(ac.currentTime + 0.76);

      bgmTimeout = setTimeout(bgmPlayNext, 430);
    }

    function startBGM() {
      if (bgmRunning) return;
      bgmRunning = true;
      getCtx(); // ensure context is alive
      bgmPlayNext();
    }

    function stopBGM() {
      bgmRunning = false;
      clearTimeout(bgmTimeout);
    }

    function setVolume(v) {
      masterVol = v;
      if (masterGain) masterGain.gain.value = v;
    }

    function toggleBGM() {
      bgmEnabled = !bgmEnabled;
      if (bgmEnabled) { startBGM(); } else { stopBGM(); }
      return bgmEnabled;
    }

    function toggleFX() {
      fxEnabled = !fxEnabled;
      if (!fxEnabled) stopSpray();
      return fxEnabled;
    }

    // Tool → sound dispatch
    function playDrawSound(tool) {
      if (!fxEnabled) return;
      switch (tool) {
        case 'crayon': playScratch(true); break;
        case 'pencil': playScratch(false); break;
        case 'oilpaint': playWetStroke(); break;
        case 'waterpaint': playWaterDrop(); break;
        // spray uses startSpray/stopSpray lifecycle
      }
    }

    return {
      startBGM, stopBGM, toggleBGM, toggleFX,
      setVolume,
      playClick, playStir, playVictory, playYuck, playColorPick, playClear,
      playDrawSound, startSpray, stopSpray,
    };
  })();

  /* ================================================================
     §4  CURSOR CONTROLLER — floating custom cursor
     ================================================================ */
  const CursorController = (() => {
    const cursor = document.getElementById('custom-cursor');
    const shapes = {
      crayon: document.getElementById('cur-crayon'),
      pencil: document.getElementById('cur-pencil'),
      oilpaint: document.getElementById('cur-oilpaint'),
      waterpaint: document.getElementById('cur-waterpaint'),
      spray: document.getElementById('cur-spray'),
    };
    let visible = false;

    /** Move the cursor element to the pointer position. */
    function move(x, y) {
      cursor.style.left = x + 'px';
      cursor.style.top = y + 'px';
    }

    /** Switch to the given tool's cursor shape. */
    function setTool(tool) {
      Object.values(shapes).forEach(s => s.classList.remove('active'));
      if (shapes[tool]) shapes[tool].classList.add('active');
    }

    function show() {
      if (!visible) { cursor.style.display = 'block'; visible = true; }
    }
    function hide() {
      if (visible) { cursor.style.display = 'none'; visible = false; }
    }

    // Track mouse globally
    document.addEventListener('mousemove', (e) => {
      move(e.clientX, e.clientY);
    });

    return { setTool, show, hide, move };
  })();

  /* ================================================================
     §5  CANVAS CONTROLLER — 5-medium physics drawing engine
     ================================================================
     Supported media with distinct physics:
       crayon     — wax grain texture via random ellipses
       pencil     — thin overlapping low-opacity strokes
       oilpaint   — thick, smudging blend with existing canvas pixels
       waterpaint — soft radial bleed spreading outward
       spray      — Gaussian particle scatter, speed-sensitive radius
     ================================================================ */
  const CanvasController = (() => {
    const canvasEl = document.getElementById('drawing-canvas');
    const ctx = canvasEl.getContext('2d');
    const wrap = document.getElementById('canvas-wrap');

    // State
    let isDrawing = false;
    let lastX = 0, lastY = 0;
    let tool = 'crayon';
    let brushSize = 16;
    let activeHex = '#FF3B3B';
    let rainbowHue = 0;       // used by rainbow trail (not a separate tool here, but usable)
    let stampMode = null;    // null | stamp key string
    let prevSpeed = 0;       // for spray speed-based radius

    // Undo history — stores ImageData snapshots (max 25)
    const MAX_UNDO = 25;
    const history = [];

    // Sound throttle (avoid flooding audio)
    let soundThrottle = 0;
    const SOUND_INTERVAL_MS = { crayon: 80, pencil: 70, oilpaint: 120, waterpaint: 140, spray: 0 };

    /* ── Canvas Initialisation ── */
    function resize() {
      const dpr = window.devicePixelRatio || 1;
      const rect = wrap.getBoundingClientRect();
      const w = Math.max(rect.width, 200);
      const h = Math.max(rect.height, 200);

      canvasEl.style.width = w + 'px';
      canvasEl.style.height = h + 'px';
      canvasEl.width = Math.round(w * dpr);
      canvasEl.height = Math.round(h * dpr);
      ctx.scale(dpr, dpr);

      // Fresh white background
      ctx.fillStyle = '#FFFDF8';
      ctx.fillRect(0, 0, w, h);
      history.length = 0; // reset undo on resize
    }

    /* ── Snapshot for Undo ── */
    function snapshot() {
      if (history.length >= MAX_UNDO) history.shift();
      history.push(ctx.getImageData(0, 0, canvasEl.width, canvasEl.height));
    }

    /* ── Coordinate helper (CSS → canvas pixel coords) ── */
    function getPos(e) {
      const rect = canvasEl.getBoundingClientRect();
      const src = e.touches ? e.touches[0] : e;
      return {
        x: (src.clientX - rect.left),
        y: (src.clientY - rect.top),
      };
    }

    /* ────────────────────────────────────────────────────────
       MEDIUM DRAWING ALGORITHMS
       ──────────────────────────────────────────────────────── */

    /**
     * CRAYON — simulates wax texture by overlapping random ellipses
     * along the stroke path. Some are semi-transparent for grain.
     */
    function drawCrayon(x, y) {
      const dist = Math.hypot(x - lastX, y - lastY);
      const steps = Math.max(1, Math.ceil(dist / 2));
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';

      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const px = lerp(lastX, x, t);
        const py = lerp(lastY, y, t);

        // Core opaque stroke
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + 0.1, py + 0.1); // ensure tiny draw even if stationary
        ctx.strokeStyle = activeHex;
        ctx.lineWidth = brushSize;
        ctx.globalAlpha = 0.88;
        ctx.stroke();

        // Grain dots — random offset around the path
        const grainCount = Math.ceil(brushSize * 0.7);
        for (let i = 0; i < grainCount; i++) {
          const angle = Math.random() * Math.PI * 2;
          const radius = Math.random() * brushSize * 0.55;
          const gx = px + Math.cos(angle) * radius;
          const gy = py + Math.sin(angle) * radius;
          const alpha = Math.random() * 0.38 + 0.08;

          ctx.globalAlpha = alpha;
          ctx.fillStyle = activeHex;
          ctx.beginPath();
          ctx.ellipse(
            gx, gy,
            Math.random() * brushSize * 0.22 + 0.8,
            Math.random() * brushSize * 0.14 + 0.4,
            Math.random() * Math.PI, 0, Math.PI * 2
          );
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }

    /**
     * PENCIL — very thin, slightly translucent overlapping strokes
     * with fine crosshatch noise for graphite texture.
     */
    function drawPencil(x, y) {
      const dist = Math.hypot(x - lastX, y - lastY);
      const steps = Math.max(1, Math.ceil(dist / 1.5));

      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const px = lerp(lastX, x, t);
        const py = lerp(lastY, y, t);

        // Primary thin stroke
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + 0.1, py);
        ctx.strokeStyle = activeHex;
        ctx.lineWidth = Math.max(1, brushSize * 0.28);
        ctx.lineCap = 'round';
        ctx.globalAlpha = 0.45;
        ctx.stroke();

        // Fine noise micro-lines for pencil grain
        for (let i = 0; i < 3; i++) {
          const ox = (Math.random() - 0.5) * brushSize * 0.5;
          const oy = (Math.random() - 0.5) * brushSize * 0.5;
          ctx.beginPath();
          ctx.moveTo(px + ox, py + oy);
          ctx.lineTo(px + ox + (Math.random() - 0.5) * 3, py + oy + (Math.random() - 0.5) * 3);
          ctx.strokeStyle = activeHex;
          ctx.lineWidth = 0.5;
          ctx.globalAlpha = Math.random() * 0.18 + 0.05;
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }

    /**
     * OIL PAINT — thick strokes with colour smudging.
     * Reads the existing canvas pixel at the brush tip, blends it
     * with the active colour, then paints a thick stroke. Creates
     * a drag/smear effect characteristic of oil painting.
     */
    function drawOilPaint(x, y) {
      // Sample existing colour at current point
      const pxData = ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
      const existHex = rgbToHex({ r: pxData[0], g: pxData[1], b: pxData[2] });

      // Is there a pre-existing painted pixel here?
      const hasExisting = pxData[3] > 30;

      // If there's existing paint, smudge-blend it with the new colour
      const paintHex = hasExisting ? blendHex(existHex, activeHex, 0.62) : activeHex;

      ctx.beginPath();
      ctx.moveTo(lastX, lastY);
      ctx.lineTo(x, y);
      ctx.strokeStyle = paintHex;
      ctx.lineWidth = brushSize;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.92;
      ctx.stroke();

      // Smear edge: paint a slightly offset thinner stroke in the
      // existing colour (dragged forward), simulating the "wake" of oil
      if (hasExisting) {
        const smearLen = brushSize * 0.6;
        const angle = Math.atan2(y - lastY, x - lastX);
        ctx.beginPath();
        ctx.moveTo(
          lastX + Math.cos(angle) * smearLen,
          lastY + Math.sin(angle) * smearLen
        );
        ctx.lineTo(x + Math.cos(angle) * smearLen, y + Math.sin(angle) * smearLen);
        ctx.strokeStyle = existHex;
        ctx.lineWidth = brushSize * 0.55;
        ctx.globalAlpha = 0.28;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    /**
     * WATER PAINT — radial bleed: multiple translucent gradient
     * blobs spawned around the brush path, spreading outward like
     * wet pigment soaking into paper.
     */
    function drawWaterPaint(x, y) {
      const dist = Math.hypot(x - lastX, y - lastY);
      const steps = Math.max(1, Math.ceil(dist / 4));
      const R = brushSize * 1.5; // spread radius

      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const cx = lerp(lastX, x, t);
        const cy = lerp(lastY, y, t);

        // Core wet spot — radial gradient fading to transparent
        const blobs = Math.ceil(brushSize * 0.5);
        for (let i = 0; i < blobs; i++) {
          const bAngle = Math.random() * Math.PI * 2;
          const bRadius = Math.random() * R * 0.6;
          const bx = cx + Math.cos(bAngle) * bRadius;
          const by = cy + Math.sin(bAngle) * bRadius;
          const bR = R * (0.4 + Math.random() * 0.7);

          const grad = ctx.createRadialGradient(bx, by, 0, bx, by, bR);
          grad.addColorStop(0, hexToRgba(activeHex, 0.18));
          grad.addColorStop(0.5, hexToRgba(activeHex, 0.07));
          grad.addColorStop(1, hexToRgba(activeHex, 0.00));

          ctx.beginPath();
          ctx.arc(bx, by, bR, 0, Math.PI * 2);
          ctx.fillStyle = grad;
          ctx.globalAlpha = 1;
          ctx.fill();
        }
      }
    }

    /**
     * SPRAY PAINT — Gaussian particle scatter.
     * Uses the Box–Muller transform to approximate a 2D Gaussian
     * distribution of paint particles. Speed increases spread radius.
     *
     * @param {number} x - current X
     * @param {number} y - current Y
     * @param {number} speed - movement speed in px/frame
     */
    function drawSpray(x, y, speed) {
      const baseRadius = brushSize * 1.2;
      const radius = baseRadius + speed * 0.4;
      const density = Math.ceil(brushSize * 1.8);

      ctx.fillStyle = activeHex;

      for (let i = 0; i < density; i++) {
        // Box–Muller transform for Gaussian-distributed offset
        const u1 = Math.random() || 0.0001;
        const u2 = Math.random();
        const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        const d = Math.abs(z) * radius * 0.42;
        const a = Math.random() * Math.PI * 2;
        const px = x + Math.cos(a) * d;
        const py = y + Math.sin(a) * d;

        // Opacity falls with distance from centre
        const falloff = 1 - clamp(d / radius, 0, 1);
        ctx.globalAlpha = (Math.random() * 0.55 + 0.25) * falloff;
        ctx.beginPath();
        ctx.arc(px, py, Math.random() * 1.4 + 0.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    /* ────────────────────────────────────────────────────────
       STAMP DRAWING
       ──────────────────────────────────────────────────────── */
    const STAMP_SIZE = 55; // half-size from centre

    /**
     * Draw a stamp shape at (x, y) using canvas path primitives.
     * All shapes defined analytically — no external image assets.
     */
    function drawStamp(type, x, y) {
      const s = STAMP_SIZE;
      ctx.save();
      ctx.fillStyle = activeHex;
      ctx.strokeStyle = activeHex;
      ctx.globalAlpha = 1;
      ctx.translate(x, y);

      switch (type) {
        case 'star': {
          ctx.beginPath();
          for (let i = 0; i < 10; i++) {
            const angle = (i * Math.PI / 5) - Math.PI / 2;
            const r = i % 2 === 0 ? s : s * 0.42;
            i === 0
              ? ctx.moveTo(r * Math.cos(angle), r * Math.sin(angle))
              : ctx.lineTo(r * Math.cos(angle), r * Math.sin(angle));
          }
          ctx.closePath();
          ctx.fill();
          // White centre gleam
          ctx.fillStyle = 'rgba(255,255,255,0.2)';
          ctx.beginPath();
          ctx.arc(0, -s * 0.2, s * 0.18, 0, Math.PI * 2);
          ctx.fill();
          break;
        }
        case 'heart': {
          ctx.beginPath();
          // Start at the top center dip of the heart
          ctx.moveTo(0, -s * 0.4);

          // Left lobe curve (brought inward from 1.1 to 0.75 for a better width)
          ctx.bezierCurveTo(-s * 0.45, -s * 0.85, -s * 0.75, -s * 0.4, -s * 0.75, 0);

          // Left edge diving sharply and straight down into a crisp bottom point (0, s)
          ctx.bezierCurveTo(-s * 0.75, s * 0.4, -s * 0.3, s * 0.7, 0, s);

          // Right edge pulling sharply up from the crisp bottom point
          ctx.bezierCurveTo(s * 0.3, s * 0.7, s * 0.75, s * 0.4, s * 0.75, 0);

          // Right lobe curve returning to the center dip
          ctx.bezierCurveTo(s * 0.75, -s * 0.4, s * 0.45, -s * 0.85, 0, -s * 0.4);

          ctx.closePath();
          ctx.fill();
          break;
        }
        case 'flower': {
          // 5 petals + centre
          for (let p = 0; p < 5; p++) {
            ctx.save();
            ctx.rotate((p * 2 * Math.PI) / 5);
            ctx.beginPath();
            ctx.ellipse(0, -s * 0.55, s * 0.32, s * 0.52, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
          ctx.fillStyle = '#FFD700';
          ctx.beginPath();
          ctx.arc(0, 0, s * 0.28, 0, Math.PI * 2);
          ctx.fill();
          break;
        }
        case 'lightning': {
          ctx.beginPath();
          ctx.moveTo(s * 0.22, -s);
          ctx.lineTo(-s * 0.28, s * 0.08);
          ctx.lineTo(s * 0.08, s * 0.08);
          ctx.lineTo(-s * 0.22, s);
          ctx.lineTo(s * 0.38, -s * 0.10);
          ctx.lineTo(-s * 0.04, -s * 0.10);
          ctx.closePath();
          ctx.fill();
          break;
        }
        case 'moon': {
          ctx.beginPath();
          ctx.arc(0, 0, s, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#FFFDF8'; // canvas background colour
          ctx.beginPath();
          ctx.arc(s * 0.35, -s * 0.1, s * 0.78, 0, Math.PI * 2);
          ctx.fill();
          break;
        }
      }
      ctx.restore();
      AudioEngine.playClick();
    }

    /* ────────────────────────────────────────────────────────
       EVENT HANDLERS
       ──────────────────────────────────────────────────────── */
    function onPointerDown(e) {
      e.preventDefault();
      const pos = getPos(e);

      if (stampMode) {
        snapshot();
        drawStamp(stampMode, pos.x, pos.y);
        return;
      }

      snapshot();
      isDrawing = true;
      lastX = pos.x; lastY = pos.y;
      prevSpeed = 0;

      if (tool === 'spray') AudioEngine.startSpray();

      // Paint a dot on click (no move yet)
      ctx.globalAlpha = 1;
      ctx.fillStyle = activeHex;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, brushSize / 2, 0, Math.PI * 2);
      ctx.fill();
    }

    function onPointerMove(e) {
      e.preventDefault();
      if (!isDrawing) return;
      const pos = getPos(e);
      const speed = Math.hypot(pos.x - lastX, pos.y - lastY);
      prevSpeed = speed;

      // Sound throttle per medium
      const now = Date.now();
      if (now - soundThrottle > (SOUND_INTERVAL_MS[tool] || 80)) {
        AudioEngine.playDrawSound(tool);
        soundThrottle = now;
      }

      switch (tool) {
        case 'crayon': drawCrayon(pos.x, pos.y); break;
        case 'pencil': drawPencil(pos.x, pos.y); break;
        case 'oilpaint': drawOilPaint(pos.x, pos.y); break;
        case 'waterpaint': drawWaterPaint(pos.x, pos.y); break;
        case 'spray': drawSpray(pos.x, pos.y, speed); break;
      }

      lastX = pos.x; lastY = pos.y;
    }

    function onPointerUp() {
      isDrawing = false;
      if (tool === 'spray') AudioEngine.stopSpray();
    }

    // Bind canvas pointer events
    canvasEl.addEventListener('mousedown', onPointerDown, { passive: false });
    canvasEl.addEventListener('mousemove', onPointerMove, { passive: false });
    canvasEl.addEventListener('mouseup', onPointerUp);
    canvasEl.addEventListener('mouseleave', onPointerUp);
    canvasEl.addEventListener('touchstart', onPointerDown, { passive: false });
    canvasEl.addEventListener('touchmove', onPointerMove, { passive: false });
    canvasEl.addEventListener('touchend', onPointerUp);
    canvasEl.addEventListener('touchcancel', onPointerUp);

    // Custom cursor: show/hide based on whether pointer is over canvas
    canvasEl.addEventListener('mouseenter', () => CursorController.show());
    canvasEl.addEventListener('mouseleave', () => CursorController.hide());

    /* ── Public methods ── */
    function undo() {
      if (history.length === 0) return;
      ctx.putImageData(history.pop(), 0, 0);
      AudioEngine.playClick();
    }

    function clear() {
      snapshot();
      const dpr = window.devicePixelRatio || 1;
      const w = canvasEl.width / dpr;
      const h = canvasEl.height / dpr;
      ctx.fillStyle = '#FFFDF8';
      ctx.fillRect(0, 0, w, h);

      // Screen shake
      document.body.classList.remove('shaking');
      void document.body.offsetWidth;
      document.body.classList.add('shaking');
      setTimeout(() => document.body.classList.remove('shaking'), 500);

      AudioEngine.playClear();
    }

    function save() {
      const link = document.createElement('a');
      link.download = 'colorlab-masterpiece.png';
      link.href = canvasEl.toDataURL('image/png');
      link.click();
      AudioEngine.playClick();
    }

    function setTool(t) {
      if (tool === 'spray' && isDrawing) AudioEngine.stopSpray();
      tool = t;
      CursorController.setTool(t);
    }

    function setColor(hex) { activeHex = hex; }
    function setBrushSize(sz) { brushSize = sz; }
    function setStamp(s) { stampMode = s; }
    function getStamp() { return stampMode; }

    return {
      resize, undo, clear, save,
      setTool, setColor, setBrushSize, setStamp, getStamp,
    };
  })();

  /* ================================================================
     §6  BOWL CONTROLLER — percentage bars, swipe, stir animation
     ================================================================ */
  const BowlController = (() => {
    // Internal state: raw percentages (0–100 each, independent)
    const pcts = { red: 0, yellow: 0, blue: 0, orange: 0, green: 0, purple: 0, white: 0, black: 0 };
    let stirred = false;
    let stirActive = false; // prevents double-stir animation
    let currentResult = { hex: '#CCCCCC', name: 'Empty Bowl' };

    // DOM elements
    const resultSwatch = document.getElementById('result-swatch');
    const resultName = document.getElementById('result-name');
    const liquidRect = document.getElementById('bowl-liquid-rect');
    const stirStick = document.getElementById('stir-stick');

    const FILLS = {
      red: { fill: document.getElementById('sfill-red'), pct: document.getElementById('spct-red') },
      yellow: { fill: document.getElementById('sfill-yellow'), pct: document.getElementById('spct-yellow') },
      blue: { fill: document.getElementById('sfill-blue'), pct: document.getElementById('spct-blue') },
      orange: { fill: document.getElementById('sfill-orange'), pct: document.getElementById('spct-orange') },
      green: { fill: document.getElementById('sfill-green'), pct: document.getElementById('spct-green') },
      purple: { fill: document.getElementById('sfill-purple'), pct: document.getElementById('spct-purple') },
      white: { fill: document.getElementById('sfill-white'), pct: document.getElementById('spct-white') },
      black: { fill: document.getElementById('sfill-black'), pct: document.getElementById('spct-black') },
    };

    function totalPct() {
      return Object.values(pcts).reduce((s, v) => s + v, 0);
    }

    /** Recompute and return the mixed colour result. */
    function recompute() {
      currentResult = ColorEngine.mix(pcts);
      return currentResult;
    }

    /** Update all visual bars and bowl liquid. */
    function updateUI() {
      for (const [key, val] of Object.entries(pcts)) {
        if (FILLS[key]) {
          FILLS[key].fill.style.width = val + '%';
          FILLS[key].pct.textContent = val + '%';
        }
      }

      const tot = totalPct();
      if (tot === 0) {
        liquidRect.setAttribute('opacity', '0');
        resultSwatch.style.background = 'transparent';
        resultName.textContent = 'Empty Bowl';
        resultName.style.color = 'rgba(255,255,255,0.8)';
        return;
      }

      const result = recompute();
      liquidRect.setAttribute('fill', result.hex);
      liquidRect.setAttribute('opacity', Math.min(0.92, 0.3 + (tot / 800) * 0.62).toString());
      resultSwatch.style.background = result.hex;
      resultName.textContent = stirred ? result.name : '? Stir to reveal!';
      resultName.style.color = result.hex;

      // Update global active colour preview dot
      App.updateColorDisplay(result.hex, stirred ? result.name : '?');
    }

    /** Adjust a colour's percentage by delta (clamped 0–100). */
    function adjust(color, delta) {
      pcts[color] = clamp((pcts[color] || 0) + delta, 0, 100);
      stirred = false;
      updateUI();
    }

    /** Reset bowl to empty. */
    function reset() {
      for (const k in pcts) pcts[k] = 0;
      stirred = false;
      updateUI();
      AudioEngine.playClick();
    }

    /**
     * Animate a wooden stir stick rotating around the bowl,
     * then resolve the mix. Runs for 2 seconds.
     */
    function stir() {
      if (totalPct() === 0 || stirActive) return;
      stirActive = true;
      AudioEngine.playStir();

      let angle = 0;
      const FPS = 60;
      const DURATION_MS = 1800;
      const start = Date.now();

      stirStick.style.display = 'block';

      function tick() {
        const elapsed = Date.now() - start;
        if (elapsed >= DURATION_MS) {
          stirStick.style.display = 'none';
          stirStick.removeAttribute('transform');
          stirActive = false;
          stirred = true;
          const result = recompute();
          updateUI();
          // Announce discovered colour
          App.updateColorDisplay(result.hex, result.name);
          SpeechEngine.speak(`Wow! You made ${result.name}!`);
          return;
        }
        angle += 8; // degrees per frame
        stirStick.setAttribute('transform', `rotate(${angle}, 60, 55)`);
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }

    /* ── Swipe support on bar tracks ── */
    /* ── Tap, Click, and Drag Support for Color Bars ── */
    function initBarInteraction(rowEl, color) {
      const track = rowEl.querySelector('.srow-track');
      if (!track) return;

      let isDragging = false;

      // Helper function to calculate percentage from coordinate positioning
      function updateBarFromCoords(clientX) {
        const rect = track.getBoundingClientRect();
        // Calculate offset relative to the track's left side
        const offsetX = clientX - rect.left;
        // Turn it into a percentage between 0 and 100
        const percentage = Math.round((offsetX / rect.width) * 100);

        // Clamp value cleanly between 0 and 100
        pcts[color] = Math.max(0, Math.min(100, percentage));
        stirred = false;
        updateUI();
      }

      // Fires instantly on initial tap or click down anywhere on the track
      track.addEventListener('pointerdown', (e) => {
        isDragging = true;
        track.setPointerCapture(e.pointerId); // Locks the pointer to this element so dragging works even if the finger wanders slightly off the bar
        updateBarFromCoords(e.clientX);
        AudioEngine.playClick();
      });

      // Tracks moving coordinates while holding down
      track.addEventListener('pointermove', (e) => {
        if (!isDragging) return;
        updateBarFromCoords(e.clientX);
      });

      // Stops tracking when released
      function stopDrag(e) {
        if (!isDragging) return;
        isDragging = false;
        track.releasePointerCapture(e.pointerId);
      }

      track.addEventListener('pointerup', stopDrag);
      track.addEventListener('pointercancel', stopDrag); // Handles system interruptions like scrolling
    }

    return {
      adjust, reset, stir, updateUI, initBarInteraction,
      get result() { return currentResult; },
      get stirred() { return stirred; },
      get hasContent() { return totalPct() > 0; },
    };
  })();

  /* ================================================================
     §7  GLOOP CONTROLLER — challenges, win/lose, pupil tracking
     ================================================================ */
  const GloopController = (() => {
    // Challenge database
    // 20 unique shades made from exactly 3 ingredients each
    const CHALLENGES = [
      { name: 'Coral Pink', hex: '#FF7F7F', ingredients: ['red', 'white', 'yellow'], msg: "Can you make a warm Coral Pink? 🪸" },
      { name: 'Sky Blue', hex: '#87CEEB', ingredients: ['blue', 'white', 'green'], msg: "I want a bright Sky Blue! 🌤️" },
      { name: 'Mint Green', hex: '#98FF98', ingredients: ['green', 'white', 'yellow'], msg: "Mix me some fresh Mint Green! 🌿" },
      { name: 'Warm Orange', hex: '#FF6B00', ingredients: ['orange', 'red', 'yellow'], msg: "Gimme a fiery Warm Orange! 🍊" },
      { name: 'Lavender', hex: '#E6E6FA', ingredients: ['purple', 'white', 'blue'], msg: "Dreamy Lavender for me... 🪻" },
      { name: 'Lime Green', hex: '#32CD32', ingredients: ['green', 'yellow', 'white'], msg: "Bright Lime Green, please! 🍋" },
      { name: 'Turquoise', hex: '#40E0D0', ingredients: ['blue', 'green', 'white'], msg: "I crave a tropical Turquoise! 🌊" },
      { name: 'Peach', hex: '#FFDAB9', ingredients: ['orange', 'white', 'yellow'], msg: "Yum! Peach sounds delicious! 🍑" },
      { name: 'Olive Green', hex: '#808000', ingredients: ['green', 'yellow', 'black'], msg: "Mysterious Olive Green! 🫒" },
      { name: 'Plum Purple', hex: '#DDA0DD', ingredients: ['purple', 'red', 'white'], msg: "Plum Purple looks tasty! 🍇" },
      { name: 'Teal', hex: '#008080', ingredients: ['blue', 'green', 'black'], msg: "Deep Teal, like the ocean! 🐬" },
      { name: 'Maroon', hex: '#800000', ingredients: ['red', 'black', 'purple'], msg: "Dark, rich Maroon! 🍒" },
      { name: 'Creamy Yellow', hex: '#FFFDD0', ingredients: ['yellow', 'white', 'orange'], msg: "Vanilla Creamy Yellow! 🍦" },
      { name: 'Milk Chocolate Brown', hex: '#7B3F00', ingredients: ['orange', 'black', 'red'], msg: "Sweet Chocolate Brown! 🍫" },
      { name: 'Lilac', hex: '#C8A2C8', ingredients: ['purple', 'white', 'red'], msg: "Pretty Lilac flower color! 🌸" },
      { name: 'Terracotta', hex: '#E2725B', ingredients: ['orange', 'red', 'white'], msg: "Earthy Terracotta clay! 🧱" },
      { name: 'Slate Gray', hex: '#708090', ingredients: ['white', 'black', 'blue'], msg: "Cool Slate Gray! 🌫️" },
      { name: 'Mustard Yellow', hex: '#E1AD01', ingredients: ['yellow', 'orange', 'black'], msg: "Tangy Mustard Yellow! 🌭" },
      { name: 'Forest Green', hex: '#228B22', ingredients: ['green', 'black', 'yellow'], msg: "Deep Forest Green! 🌲" },
      { name: 'Apricot', hex: '#FBCEB1', ingredients: ['orange', 'yellow', 'white'], msg: "Sweet Apricot color! 🧃" }
    ];

    const gloop = document.getElementById('gloop');
    const speechText = document.getElementById('speech-text');
    const targetSwatch = document.getElementById('target-swatch');
    const targetLabel = document.getElementById('target-label');

    let currentChallenge = null;
    let streak = parseInt(localStorage.getItem('colorlab-streak') || '0', 10);

    function setState(state) {
      // Remove all state classes and add the new one
      gloop.className = state;
    }

    /** Move Gloop's pupils toward (x,y) on screen. */
    function lookAt(mx, my) {
      const rect = gloop.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const angle = Math.atan2(my - cy, mx - cx);
      // Native JavaScript clamping using Math.min and Math.max
      const rawDist = Math.hypot(mx - cx, my - cy) * 0.06;
      const dist = Math.max(0, Math.min(5, rawDist));
      const px = Math.cos(angle) * dist;
      const py = Math.sin(angle) * dist;
      gloop.querySelectorAll('.g-pupil').forEach(p => {
        p.style.transform = `translateX(calc(-50% + ${px}px)) translateY(${py}px)`;
      });
    }

    /** Load a new random challenge. */
    function newChallenge() {
      const idx = Math.floor(Math.random() * CHALLENGES.length);
      currentChallenge = CHALLENGES[idx];
      setState('gloop-idle');
      speechText.innerHTML = currentChallenge.msg;
      targetSwatch.style.background = currentChallenge.hex;
      targetLabel.textContent = `Make: ${currentChallenge.name}`;
      SpeechEngine.speak(currentChallenge.msg, 0.9, 1.2);
      AudioEngine.playClick();
    }


    /** Generates a precise hint listing the 3 required base color bars */
    function getHint() {
      if (!currentChallenge || !currentChallenge.ingredients) return "Hint: Try mixing different colors!";

      // Capitalize the names for clean display (e.g., 'red' -> 'Red')
      const readableIngredients = currentChallenge.ingredients.map(
        name => name.charAt(0).toUpperCase() + name.slice(1)
      );

      return `Hint: Use exactly 3 colors: <b>${readableIngredients.join(', ')}</b>! Adjust percentages to balance it!`;
    }

    /** Evaluate bowl result against current challenge with 30% distance flexibility */
    function evaluate(resultHex, resultName) {
      if (!currentChallenge) return;

      const dist = hexDist(resultHex, currentChallenge.hex);

      // 30% color distance tolerance flexibility (High distance max is roughly 441 in RGB space, 30% is ~132)
      // If your hexDist function returns a normalized 0-100 scale, use 30. If it returns standard Euclidean RGB distance (0-441), use 132.
      const maxTolerance = currentChallenge.tolerance || 132;

      if (dist <= maxTolerance) {
        win(resultName);
      } else {
        lose(resultName, getHint());
      }
    }

    function win(colorName) {
      setState('gloop-happy');
      streak++;
      localStorage.setItem('colorlab-streak', streak);
      document.getElementById('streak-num').textContent = streak;
      document.getElementById('header-streak-val').textContent = streak;
      speechText.innerHTML = `🎉 YUMMY! Perfect ${colorName}!<br>I LOVE IT! 🥳`;
      AudioEngine.playVictory();
      SpeechEngine.speak(`Yummy! That's perfect ${colorName}! I love it!`, 0.88, 1.3);
      App.triggerConfetti();
      setTimeout(() => newChallenge(), 4000);
    }

    function lose(colorName, hintText) {
      setState('gloop-yuck');
      streak = 0;
      localStorage.setItem('colorlab-streak', streak);
      document.getElementById('streak-num').textContent = 0;
      document.getElementById('header-streak-val').textContent = 0;

      // Clear, readable error layout with your smart 3-bar hint below it
      speechText.innerHTML = `🤢 Ewww! That's ${colorName}!<br>I wanted ${currentChallenge.name}!<br><span style="display:block; margin-top:10px; color:#FFD700; font-size: 0.95em;">${hintText}</span>`;

      AudioEngine.playYuck();

      // Text-to-speech reads the core message and the helpful hint aloud
      const cleanHintSpeech = hintText.replace(/<\/?[^>]+(>|$)/g, ""); // strip HTML tags for clear speech
      SpeechEngine.speak(`Ewww! That's ${colorName}! I wanted ${currentChallenge.name}. Here is a hint: ${cleanHintSpeech}`, 0.9, 1.2);

      setTimeout(() => {
        if (gloop.className === 'gloop-yuck') setState('gloop-idle');
      }, 4000); // Extended slightly so kids have time to read the full hint text
    }

    /** Allows the kid to ask Gloop for a hint on demand */
    function askForHint() {
      if (!currentChallenge) return;

      const demandHint = getHint();

      // Update the speech bubble dynamically
      speechText.innerHTML = `${currentChallenge.msg}<br><span style="display:block; margin-top:10px; color:#FFD700; font-size: 0.95em;">🔍 ${demandHint}</span>`;

      // Speak the hint out loud
      const cleanHintSpeech = demandHint.replace(/<\/?[^>]+(>|$)/g, "");
      SpeechEngine.speak(`Here is your hint: ${cleanHintSpeech}`, 0.9, 1.2);

      // Make Gloop bounce or look happy momentarily when tapped
      const oldClass = gloop.className;
      setState('gloop-happy');
      setTimeout(() => {
        // Return to old state if it hasn't changed to yuck/idle via another action
        if (gloop.className === 'gloop-happy') setState(oldClass);
      }, 1200);

      AudioEngine.playClick();
    }

    // Load saved streak
    document.getElementById('streak-num').textContent = streak;
    document.getElementById('header-streak-val').textContent = streak;

    return { newChallenge, evaluate, lookAt, askForHint };
  })();

  /* ================================================================
     §8  CONFETTI CONTROLLER — canvas particle burst
     ================================================================ */
  const ConfettiController = (() => {
    const canvas = document.getElementById('confetti-canvas');
    const ctx = canvas.getContext('2d');
    let particles = [];
    let animId = null;

    const COLORS = [
      '#FF4757', '#FFD32A', '#2E86DE', '#A29BFE', '#00B894',
      '#FF6B81', '#FFEAA7', '#FD79A8', '#55EFC4', '#6C5CE7'
    ];

    function fitCanvas() {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }
    window.addEventListener('resize', fitCanvas);
    fitCanvas();

    function burst() {
      fitCanvas();
      // Spawn particles from top edge across the full width
      for (let i = 0; i < 160; i++) {
        particles.push({
          x: Math.random() * canvas.width,
          y: -10 - Math.random() * 40,
          vx: (Math.random() - 0.5) * 10,
          vy: Math.random() * 7 + 2,
          size: Math.random() * 11 + 4,
          color: COLORS[Math.floor(Math.random() * COLORS.length)],
          rot: Math.random() * Math.PI * 2,
          rotV: (Math.random() - 0.5) * 0.25,
          life: 1.0,
          shape: Math.random() > 0.45 ? 'rect' : 'circle',
        });
      }
      canvas.classList.add('active');
      if (!animId) animate();
    }

    function animate() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      particles.forEach(p => {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.18; // gravity
        p.rot += p.rotV;
        p.life -= 0.007;

        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;

        if (p.shape === 'rect') {
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      });

      particles = particles.filter(p => p.life > 0 && p.y < canvas.height + 60);

      if (particles.length > 0) {
        animId = requestAnimationFrame(animate);
      } else {
        animId = null;
        canvas.classList.remove('active');
      }
    }

    return { burst };
  })();

  /* ================================================================
     §8.5  SPEECH ENGINE — Web Speech API wrapper
     ================================================================ */
  const SpeechEngine = (() => {
    function speak(text, rate = 0.92, pitch = 1.1) {
      if (!window.speechSynthesis) return;
      window.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(text);
      utt.rate = rate;
      utt.pitch = pitch;
      utt.volume = 0.88;
      const voices = window.speechSynthesis.getVoices();
      const pref = voices.find(v =>
        /zira|samantha|karen|moira|fiona|child|junior/i.test(v.name)
      ) || voices.find(v => /en-?US/i.test(v.lang)) || voices[0];
      if (pref) utt.voice = pref;
      window.speechSynthesis.speak(utt);
    }
    // Ensure voices are loaded
    if (window.speechSynthesis && window.speechSynthesis.onvoiceschanged !== undefined) {
      window.speechSynthesis.onvoiceschanged = () => { };
    }
    return { speak };
  })();

  /* ================================================================
     §9  APP — Main coordinator & event wiring
     ================================================================ */
  const App = (() => {

    // Canvas colour palette hex values (mirrors the HTML data-color)
    const PALETTE_HEX = {
      red: '#FF3B3B',
      yellow: '#FFD700',
      blue: '#1E90FF',
      orange: '#FF8C00',
      green: '#32CD32',
      purple: '#9400D3',
      white: '#FFFFFF',
      black: '#1A1A2E',
    };
    // Rough pitch per colour for pick sound
    const PALETTE_PITCH = {
      red: 300, yellow: 550, blue: 240,
      orange: 380, green: 420, purple: 190,
      white: 800, black: 150,
    };

    let activeHex = '#FF3B3B';
    let activeName = 'Red';

    function updateColorDisplay(hex, name) {
      activeHex = hex;
      activeName = name;
      document.getElementById('active-color-dot').style.background = hex;
      document.getElementById('active-color-label').textContent = name;
    }

    function triggerConfetti() {
      ConfettiController.burst();
    }

    function init() {
      /* ── Resize canvas on load & window resize ── */
      CanvasController.resize();
      window.addEventListener('resize', () => {
        CanvasController.resize();
      });

      /* ── Colour palette buttons ── */
      document.querySelectorAll('.color-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          const key = btn.dataset.color;
          const hex = PALETTE_HEX[key];
          if (!hex) return;

          // Visual selection
          document.querySelectorAll('.color-btn').forEach(b => b.classList.remove('active-color'));
          btn.classList.add('active-color');

          CanvasController.setColor(hex);
          updateColorDisplay(hex, btn.getAttribute('aria-label'));
          AudioEngine.playColorPick(PALETTE_PITCH[key] || 440);

          // Ripple
          addRipple(e.clientX, e.clientY, hex);
        });
      });

      /* ── Mixing bowl: [−] and [+] buttons ── */
      document.querySelectorAll('.srow').forEach(row => {
        const color = row.dataset.color;
        if (!color) return;
        BowlController.initBarInteraction(row, color);

        row.querySelectorAll('.adj-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            const dir = parseInt(btn.dataset.dir, 10);
            const delta = dir * 10;
            BowlController.adjust(color, delta);
            AudioEngine.playClick();
          });
        });
      });

      /* ── Bowl action buttons ── */
      document.getElementById('btn-stir').addEventListener('click', () => {
        BowlController.stir();
      });
      document.getElementById('btn-bowl-reset').addEventListener('click', () => {
        BowlController.reset();
      });
      document.getElementById('btn-use-color').addEventListener('click', () => {
        if (!BowlController.hasContent || !BowlController.stirred) {
          SpeechEngine.speak('Stir the bowl first to reveal the colour!');
          return;
        }
        const { hex, name } = BowlController.result;
        CanvasController.setColor(hex);
        updateColorDisplay(hex, name);
        AudioEngine.playColorPick(440);
      });

      /* ── Tool buttons ── */
      document.querySelectorAll('.tool-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          const t = btn.dataset.tool;
          CanvasController.setTool(t);
          // Deactivate any active stamp
          document.querySelectorAll('.stamp-btn').forEach(s => s.classList.remove('active'));
          CanvasController.setStamp(null);
          AudioEngine.playClick();
        });
      });

      /* ── Brush size slider ── */
      const sizeSlider = document.getElementById('brush-size');
      const sizeDisplay = document.getElementById('brush-size-display');
      sizeSlider.addEventListener('input', () => {
        const sz = parseInt(sizeSlider.value, 10);
        CanvasController.setBrushSize(sz);
        sizeDisplay.textContent = sz + 'px';
      });

      /* ── Canvas action buttons ── */
      document.getElementById('btn-undo').addEventListener('click', () => {
        CanvasController.undo();
      });
      document.getElementById('btn-clear').addEventListener('click', () => {
        CanvasController.clear();
      });
      document.getElementById('btn-save').addEventListener('click', () => {
        CanvasController.save();
      });

      /* ── Stamp buttons ── */
      document.querySelectorAll('.stamp-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.stamp;
          const isActive = btn.classList.contains('active');
          document.querySelectorAll('.stamp-btn').forEach(s => s.classList.remove('active'));
          if (isActive) {
            // Deactivate stamp → back to drawing
            CanvasController.setStamp(null);
          } else {
            btn.classList.add('active');
            CanvasController.setStamp(key);
          }
          AudioEngine.playClick();
        });
      });

      /* ── Gloop feed & new challenge ── */
      document.getElementById('btn-feed-gloop').addEventListener('click', () => {
        if (!BowlController.hasContent || !BowlController.stirred) {
          document.getElementById('speech-text').textContent = '⚠️ Mix & stir a colour first!';
          AudioEngine.playYuck();
          return;
        }
        const { hex, name } = BowlController.result;
        GloopController.evaluate(hex, name);
        BowlController.reset();
      });

      document.getElementById('btn-new-challenge').addEventListener('click', () => {
        GloopController.newChallenge();
      });

      /* ── Gloop pupil tracking ── */
      document.addEventListener('mousemove', (e) => {
        GloopController.lookAt(e.clientX, e.clientY);
      });

      /* ── Audio controls ── */
      const btnBGM = document.getElementById('btn-bgm');
      const btnFX = document.getElementById('btn-fx');
      const volSlider = document.getElementById('master-vol');
      const bgmState = document.getElementById('bgm-state');
      const fxState = document.getElementById('fx-state');

      btnBGM.addEventListener('click', () => {
        const on = AudioEngine.toggleBGM();
        bgmState.textContent = on ? 'ON' : 'OFF';
        bgmState.className = 'state-badge ' + (on ? 'on' : 'off');
        btnBGM.setAttribute('aria-pressed', String(on));
      });

      btnFX.addEventListener('click', () => {
        const on = AudioEngine.toggleFX();
        fxState.textContent = on ? 'ON' : 'OFF';
        fxState.className = 'state-badge ' + (on ? 'on' : 'off');
        btnFX.setAttribute('aria-pressed', String(on));
      });

      volSlider.addEventListener('input', () => {
        AudioEngine.setVolume(parseFloat(volSlider.value));
      });

      /* ── Start BGM on first interaction ── */
      function startAudioOnInteraction() {
        AudioEngine.startBGM();
        document.removeEventListener('pointerdown', startAudioOnInteraction);
        document.removeEventListener('keydown', startAudioOnInteraction);
      }
      document.addEventListener('pointerdown', startAudioOnInteraction);
      document.addEventListener('keydown', startAudioOnInteraction);

      /* ── First Gloop challenge ── */
      setTimeout(() => GloopController.newChallenge(), 600);

      /* ── Set initial cursor ── */
      CursorController.setTool('crayon');
      CursorController.hide(); // hidden until mouse enters canvas

      /* ── Click on Gloop for On-Demand Hint ── */
      const gloopEl = document.getElementById('gloop');
      if (gloopEl) {
        gloopEl.addEventListener('click', () => {
          GloopController.askForHint();
        });
        // Style adjustment to let desktop users know it's clickable
        gloopEl.style.cursor = 'pointer';
      }

    }

    /** Ripple effect at a pointer position */
    function addRipple(cx, cy, color) {
      const el = document.createElement('div');
      el.className = 'ripple';
      el.style.cssText = `
        left: ${cx - 20}px; top: ${cy - 20}px;
        width: 40px; height: 40px;
        background: ${color};
      `;
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 700);
    }

    return { init, updateColorDisplay, triggerConfetti };
  })();

  /* ── Bootstrap on DOMContentLoaded ── */
  document.addEventListener('DOMContentLoaded', () => App.init());

})(); // End IIFE
