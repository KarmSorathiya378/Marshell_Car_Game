/*
 * Velocity X procedural audio. Load as a classic script and call start() from a user gesture.
 * Engine presets (create({ carType }) or setCarType(type)):
 *   0 APEX GT   8800  Smooth V6-style midrange with a progressive rev climb.
 *   1 VELOCE R  9100  Fast-revving track engine with a sharper upper register.
 *   2 TITAN X  10500  Low V8-style exhaust note with a strong subharmonic.
 * A car selection uses the preset's top speed. The legacy maxSpeed option applies until a car is selected.
 */
(function (root) {
  'use strict';

  /** @typedef {'menu' | 'running' | 'paused'} GameState */
  /**
   * @typedef {object} AudioEngine
   * @property {() => void} start Create or resume the audio context from a user gesture.
   * @property {(state: GameState) => void} setState Set the driving audio state.
   * @property {(type: number) => void} setCarType Select preset 0, 1, or 2. Ignore invalid types.
   * @property {(speed: number, throttle: number, skid: number, boost: number, dt: number) => void} update
   *   Pass simulation speed, three 0–1 intensities, and elapsed seconds.
   * @property {(muted: boolean) => void} setMuted
   * @property {(volume: number) => void} setVolume
   * @property {() => void} playCountdownBeep
   * @property {() => void} playUIClick
   * @property {() => void} playUIChime
   * @property {(force: number) => void} playImpact Pass a 0–1 impact intensity.
   * @property {() => void} playNearMiss
   * @property {() => void} dispose Permanently release this instance's audio resources.
   */

  // The mix weights follow the voice order below: body, edge, subharmonic, upper harmonic.
  const CAR_PRESETS = [
    {
      topSpeed: 8800, idleRpm: 820, maxRpm: 7200, rpmCurve: 1.02, pitchTime: 0.065,
      pulsesPerRev: 3, mix: [0.51, 0.24, 0.09, 0.16], pulseDepth: 0.024,
      cutoff: 360, revCutoff: 1050, loadCutoff: 1350, resonance: 0.7, intakeHz: 680,
    },
    {
      topSpeed: 9100, idleRpm: 1100, maxRpm: 9400, rpmCurve: 0.73, pitchTime: 0.039,
      pulsesPerRev: 3, mix: [0.25, 0.48, 0.02, 0.25], pulseDepth: 0.015,
      cutoff: 540, revCutoff: 1800, loadCutoff: 2000, resonance: 1.05, intakeHz: 1220,
    },
    {
      topSpeed: 10500, idleRpm: 690, maxRpm: 6100, rpmCurve: 1.19, pitchTime: 0.095,
      pulsesPerRev: 2, mix: [0.39, 0.26, 0.28, 0.07], pulseDepth: 0.047,
      cutoff: 190, revCutoff: 590, loadCutoff: 1000, resonance: 0.84, intakeHz: 420,
    },
  ];

  /** @param {number | undefined} type */
  function carPreset(type) {
    return type === 0 || type === 1 || type === 2 ? CAR_PRESETS[type] : undefined;
  }

  /** @param {number} value */
  function unit(value) {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  }

  /** @param {() => void} action */
  function safely(action) {
    try {
      action();
    } catch {
      // Audio is optional on browsers and devices that block or lack Web Audio.
    }
  }

  /** @param {BaseAudioContext} context @param {number} level */
  function gain(context, level) {
    const node = context.createGain();
    node.gain.value = level;
    return node;
  }

  /** @param {BaseAudioContext} context @param {BiquadFilterType} type @param {number} hz @param {number} q */
  function filter(context, type, hz, q) {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = hz;
    node.Q.value = q;
    return node;
  }

  /** @param {BaseAudioContext} context @param {OscillatorType} type @param {number} hz */
  function oscillator(context, type, hz) {
    const node = context.createOscillator();
    node.type = type;
    node.frequency.value = hz;
    return node;
  }

  /** @param {BaseAudioContext} context @param {AudioBuffer} buffer @param {boolean} loop */
  function noiseSource(context, buffer, loop) {
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.loop = loop;
    return node;
  }

  /** @param {AudioContext} context @param {number} masterLevel */
  function buildGraph(context, masterLevel) {
    const master = gain(context, masterLevel);
    const driving = gain(context, 0);
    driving.connect(master);
    master.connect(context.destination);

    const engineFilter = filter(context, 'lowpass', 220, 0.7);
    const engineLevel = gain(context, 0);
    const engineVoices = [
      { source: oscillator(context, 'triangle', 32), ratio: 1, cents: 0, level: gain(context, 0) },
      { source: oscillator(context, 'sawtooth', 32), ratio: 1, cents: 6, level: gain(context, 0) },
      { source: oscillator(context, 'sine', 16), ratio: 0.5, cents: 0, level: gain(context, 0) },
      { source: oscillator(context, 'sine', 64), ratio: 2, cents: -3, level: gain(context, 0) },
    ];
    for (const { source, cents, level } of engineVoices) {
      source.detune.value = cents;
      source.connect(level);
      level.connect(engineFilter);
    }
    // Modulate the filtered mix to give the engine a subtle firing pulse.
    const firing = oscillator(context, 'sine', 16);
    const firingDepth = gain(context, 0);
    firing.connect(firingDepth);
    firingDepth.connect(engineLevel.gain);
    engineFilter.connect(engineLevel);
    engineLevel.connect(driving);

    const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) samples[i] = Math.random() * 2 - 1;
    const noise = noiseSource(context, buffer, true);
    const intakeFilter = filter(context, 'bandpass', 680, 0.85);
    const intakeLevel = gain(context, 0);
    noise.connect(intakeFilter);
    intakeFilter.connect(intakeLevel);
    intakeLevel.connect(engineLevel);
    const wind = { filter: filter(context, 'lowpass', 180, 0.4), level: gain(context, 0) };
    const skid = { filter: filter(context, 'bandpass', 900, 1.15), level: gain(context, 0) };
    const boost = { filter: filter(context, 'bandpass', 340, 0.85), level: gain(context, 0) };
    for (const layer of [wind, skid, boost]) {
      noise.connect(layer.filter);
      layer.filter.connect(layer.level);
      layer.level.connect(driving);
    }

    const sources = [...engineVoices.map(({ source }) => source), firing, noise];
    for (const source of sources) source.start();
    return {
      master, driving, engineFilter, engineLevel, engineVoices, firing, firingDepth,
      intakeFilter, intakeLevel, buffer, sources, wind, skid, boost,
    };
  }

  /** @param {AudioContext} context */
  function closeContext(context) {
    safely(() => { void context.close().catch(() => {}); });
  }

  /** @param {{maxSpeed?: number, carType?: number}} [options] @returns {AudioEngine} */
  function create({ maxSpeed = 10500, carType } = {}) {
    const selectedPreset = carPreset(carType);
    let preset = selectedPreset || CAR_PRESETS[0];
    let topSpeed = selectedPreset?.topSpeed ?? (Number.isFinite(maxSpeed) && maxSpeed > 0 ? maxSpeed : 10500);
    let engineSpeed = 0;
    let engineLoad = 0;
    /** @type {GameState} */
    let state = 'menu';
    let volume = 0.75;
    let muted = false;
    let disposed = false;
    let boostSweep = 0;
    /** @type {AudioContext | undefined} */
    let context;
    /** @type {ReturnType<typeof buildGraph> | undefined} */
    let graph;

    function applyVolume() {
      if (!context || !graph) return;
      graph.master.gain.setTargetAtTime(muted ? 0 : volume, context.currentTime, 0.025);
    }

    function applyState() {
      if (!context || !graph) return;
      graph.driving.gain.setTargetAtTime(state === 'running' ? 1 : 0, context.currentTime, 0.045);
    }

    /** @param {ReturnType<typeof buildGraph>} nodes @param {number} now */
    function applyPreset(nodes, now) {
      for (const [index, { level }] of nodes.engineVoices.entries()) {
        level.gain.setTargetAtTime(preset.mix[index], now, 0.06);
      }
      nodes.engineFilter.Q.setTargetAtTime(preset.resonance, now, 0.06);
      applyEngine(nodes, unit(engineSpeed / topSpeed), now);
    }

    /** @param {ReturnType<typeof buildGraph>} nodes @param {number} speedRatio @param {number} now */
    function applyEngine(nodes, speedRatio, now) {
      // Road speed holds the revs on overrun, while throttle adds some headroom at low speed.
      const roadRev = speedRatio ** preset.rpmCurve;
      const rev = roadRev * (0.92 + 0.08 * engineLoad) + (1 - roadRev) * 0.18 * engineLoad;
      const rpm = preset.idleRpm + (preset.maxRpm - preset.idleRpm) * rev;
      // TITAN's exhaust emphasizes half the full V8 firing order.
      const fundamental = rpm * preset.pulsesPerRev / 60;
      for (const { source, ratio } of nodes.engineVoices) {
        source.frequency.setTargetAtTime(fundamental * ratio, now, preset.pitchTime);
      }
      nodes.firing.frequency.setTargetAtTime(fundamental * 0.5, now, preset.pitchTime);
      nodes.firingDepth.gain.setTargetAtTime(preset.pulseDepth * (0.7 + 0.3 * engineLoad), now, 0.06);
      const cutoff = preset.cutoff + preset.revCutoff * rev + preset.loadCutoff * engineLoad;
      nodes.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.045);
      nodes.engineLevel.gain.setTargetAtTime(0.17 + 0.21 * engineLoad + 0.1 * rev, now, 0.045);
      nodes.intakeFilter.frequency.setTargetAtTime(preset.intakeHz * (1 + 0.7 * rev), now, 0.06);
      nodes.intakeLevel.gain.setTargetAtTime(0.035 + 0.07 * rev + 0.21 * engineLoad, now, 0.06);
    }

    function start() {
      if (disposed) return;
      safely(() => {
        if (!context) {
          const AudioContext = root.AudioContext || root.webkitAudioContext;
          if (typeof AudioContext !== 'function') return;
          const nextContext = new AudioContext();
          try {
            graph = buildGraph(nextContext, muted ? 0 : volume);
          } catch {
            closeContext(nextContext);
            return;
          }
          context = nextContext;
          applyPreset(graph, context.currentTime);
          applyState();
        }
        if (context.state !== 'running') void context.resume().catch(() => {});
      });
    }

    /** @type {AudioEngine['update']} */
    function update(speed, throttle, skid, boost, dt) {
      const audio = context;
      const nodes = graph;
      if (!audio || !nodes || state !== 'running') return;
      engineSpeed = Math.abs(speed);
      engineLoad = unit(throttle);
      const speedRatio = unit(engineSpeed / topSpeed);
      const slip = unit(skid);
      const nitro = unit(boost);
      const elapsed = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
      const sweepTime = nitro > boostSweep ? 0.15 : 0.1;
      boostSweep += (nitro - boostSweep) * -Math.expm1(-elapsed / sweepTime);
      safely(() => {
        const now = audio.currentTime;
        applyEngine(nodes, speedRatio, now);
        nodes.wind.filter.frequency.setTargetAtTime(180 + 1550 * speedRatio, now, 0.09);
        nodes.wind.level.gain.setTargetAtTime(0.22 * speedRatio ** 1.7, now, 0.09);
        nodes.skid.filter.frequency.setTargetAtTime(900 + 1500 * speedRatio + 500 * slip, now, 0.04);
        nodes.skid.level.gain.setTargetAtTime(0.34 * slip ** 1.3, now, 0.035);
        nodes.boost.filter.frequency.setTargetAtTime(340 + 2250 * boostSweep, now, 0.045);
        nodes.boost.level.gain.setTargetAtTime(0.36 * boostSweep, now, 0.04);
      });
    }

    /**
     * @param {AudioScheduledSourceNode} source @param {AudioContext} audio @param {GainNode} master
     * @param {number} at @param {number} duration @param {number} peak @param {BiquadFilterNode} [shaping]
     */
    function burst(source, audio, master, at, duration, peak, shaping) {
      const envelope = gain(audio, 0);
      source.connect(shaping || envelope);
      if (shaping) shaping.connect(envelope);
      envelope.connect(master);
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(peak, at + 0.007);
      envelope.gain.exponentialRampToValueAtTime(peak * 0.001, at + duration);
      source.onended = () => safely(() => {
        source.disconnect();
        shaping?.disconnect();
        envelope.disconnect();
      });
      source.start(at);
      source.stop(at + duration);
    }

    /**
     * @param {OscillatorType} type @param {number} from @param {number} to
     * @param {number} duration @param {number} peak @param {number} [delay]
     */
    function tone(type, from, to, duration, peak, delay = 0) {
      const audio = context;
      const nodes = graph;
      if (!audio || !nodes || audio.state !== 'running') return;
      safely(() => {
        const at = audio.currentTime + delay;
        const source = oscillator(audio, type, from);
        source.frequency.setValueAtTime(from, at);
        source.frequency.exponentialRampToValueAtTime(to, at + duration);
        burst(source, audio, nodes.master, at, duration, peak);
      });
    }

    /** @param {number} from @param {number} to @param {number} duration @param {number} peak */
    function rush(from, to, duration, peak) {
      const audio = context;
      const nodes = graph;
      if (!audio || !nodes || audio.state !== 'running') return;
      safely(() => {
        const at = audio.currentTime;
        const shaping = filter(audio, 'bandpass', from, 0.9);
        shaping.frequency.setValueAtTime(from, at);
        shaping.frequency.exponentialRampToValueAtTime(to, at + duration);
        burst(noiseSource(audio, nodes.buffer, false), audio, nodes.master, at, duration, peak, shaping);
      });
    }

    return {
      start,
      update,
      setCarType(type) {
        const nextPreset = carPreset(type);
        if (disposed || !nextPreset || (preset === nextPreset && topSpeed === nextPreset.topSpeed)) return;
        preset = nextPreset;
        topSpeed = preset.topSpeed;
        const audio = context;
        const nodes = graph;
        if (audio && nodes) safely(() => applyPreset(nodes, audio.currentTime));
      },
      setState(nextState) {
        if (nextState !== 'menu' && nextState !== 'running' && nextState !== 'paused') return;
        state = nextState;
        safely(applyState);
      },
      setMuted(value) {
        muted = Boolean(value);
        safely(applyVolume);
      },
      setVolume(value) {
        volume = unit(value);
        safely(applyVolume);
      },
      playCountdownBeep() { tone('triangle', 860, 820, 0.16, 0.26); },
      playUIClick() { tone('triangle', 1150, 420, 0.045, 0.13); },
      playUIChime() {
        tone('sine', 660, 660, 0.19, 0.18);
        tone('triangle', 880, 880, 0.28, 0.16, 0.075);
      },
      playImpact(force) {
        const intensity = unit(force);
        if (intensity === 0) return;
        tone('sine', 115 + 70 * intensity, 38, 0.18, 0.33 * intensity);
        rush(420 + 1050 * intensity, 110, 0.23, 0.48 * intensity);
      },
      playNearMiss() {
        rush(2600, 470, 0.24, 0.34);
        tone('sine', 710, 260, 0.14, 0.09);
      },
      dispose() {
        disposed = true;
        if (graph) {
          const { master, sources } = graph;
          safely(() => master.disconnect());
          for (const source of sources) safely(() => source.stop());
          graph = undefined;
        }
        if (context) closeContext(context);
        context = undefined;
      },
    };
  }

  root.VelocityXAudio = { create };
})(typeof window === 'undefined' ? globalThis : window);

/* SELF-TEST: node audio-engine.js (Node only, skipped when loaded by the browser). */
if (typeof module !== 'undefined' && typeof require === 'function' && require.main === module) {
  const assert = require('node:assert/strict');
  const param = () => ({
    value: 0,
    setValueAtTime(value) { this.value = value; },
    setTargetAtTime(value) { this.value = value; },
    linearRampToValueAtTime(value) { this.value = value; },
    exponentialRampToValueAtTime(value) { assert.ok(value > 0); this.value = value; },
  });
  let instances = 0;
  let started = 0;
  let stopped = 0;
  let closed = 0;
  let disconnected = 0;
  const gains = [];
  const filters = [];
  const oscillators = [];
  const node = () => ({
    connect() {},
    disconnect() { disconnected += 1; },
    start() { started += 1; },
    stop() { stopped += 1; this.onended?.(); },
    frequency: param(),
    detune: param(),
    Q: param(),
  });
  class MockAudioContext {
    currentTime = 1;
    sampleRate = 8000;
    state = 'suspended';
    destination = node();
    constructor() { instances += 1; }
    createGain() { const result = { ...node(), gain: param() }; gains.push(result.gain); return result; }
    createBiquadFilter() { const result = node(); filters.push(result); return result; }
    createOscillator() { const result = node(); oscillators.push(result); return result; }
    createBufferSource() { return node(); }
    createBuffer(channels, length) { return { getChannelData: () => new Float32Array(length) }; }
    async resume() { this.state = 'running'; }
    async close() { closed += 1; }
  }

  function exercise(audio) {
    const calls = [
      ['setVolume', 0.4], ['setMuted', true], ['setState', 'running'], ['start'], ['start'],
      ['update', 1200, 0.7, 0.5, 1, 1 / 60], ['setMuted', false],
      ['playCountdownBeep'], ['playImpact', 0.8], ['playNearMiss'], ['setState', 'paused'],
      ['playUIClick'], ['playUIChime'], ['setState', 'menu'], ['dispose'], ['dispose'], ['start'],
    ];
    for (const [method, ...args] of [...calls, ['setCarType', 2], ...calls]) {
      assert.equal(typeof audio[method], 'function', method);
      assert.doesNotThrow(() => audio[method](...args), method);
    }
  }

  const { create } = globalThis.VelocityXAudio;
  exercise(create());
  globalThis.AudioContext = MockAudioContext;
  exercise(create({ maxSpeed: 2400 }));
  assert.equal(instances, 1, 'Repeated starts should reuse one context');
  assert.equal(started, 14, 'Six continuous sources and eight one-shot sources should start');
  assert.equal(stopped, started, 'Every scheduled source should stop');
  assert.ok(disconnected > 0, 'Nodes should disconnect');
  assert.equal(closed, 1, 'The context should close exactly once');
  assert.equal(gains[0].value, 0.4, 'Unmuting should restore the master volume');
  assert.equal(gains[1].value, 0, 'Menu should silence the driving bus');
  assert.equal(filters[2].frequency.value, 955, 'Legacy maxSpeed should normalize wind to half speed');

  const oscillatorOffset = oscillators.length;
  const filterOffset = filters.length;
  const gainOffset = gains.length;
  const audio = create({ carType: 1, maxSpeed: 2400 });
  audio.start();
  audio.setState('running');
  const pitch = oscillators[oscillatorOffset].frequency;
  const cutoff = filters[filterOffset].frequency;
  const windCutoff = filters[filterOffset + 2].frequency;
  const subGain = gains[gainOffset + 5];
  assert.equal(pitch.value, 55, 'The configured car should set the initial idle pitch');

  function sample(topSpeed, redlinePitch) {
    audio.update(topSpeed / 2, 1, 0, 0, 1 / 60);
    assert.equal(windCutoff.value, 955, 'Half the selected top speed should give the same wind cutoff');
    const underLoad = { pitch: pitch.value, cutoff: cutoff.value, subGain: subGain.value };
    audio.update(topSpeed / 2, 0, 0, 0, 1 / 60);
    assert.ok(pitch.value > underLoad.pitch * 0.65 && pitch.value < underLoad.pitch, 'Coasting should retain road-driven revs');
    assert.ok(cutoff.value < underLoad.cutoff, 'Lifting off the throttle should soften the tone');
    audio.update(topSpeed, 1, 0, 0, 1 / 60);
    assert.ok(Math.abs(pitch.value - redlinePitch) < 0.001, 'The selected top speed should reach redline');
    return underLoad;
  }

  const veloce = sample(9100, 470);
  audio.setCarType(0);
  assert.equal(pitch.value, 360, 'Switching live should retune the active engine immediately');
  const apex = sample(8800, 360);
  audio.setCarType(2);
  audio.setCarType(-1);
  audio.setCarType(1.5);
  const titan = sample(10500, 6100 * 2 / 60);
  assert.ok(veloce.pitch > apex.pitch && apex.pitch > titan.pitch, 'Presets should have distinct pitches');
  assert.ok(veloce.cutoff > apex.cutoff && apex.cutoff > titan.cutoff, 'Presets should have distinct filter shaping');
  assert.ok(titan.subGain > apex.subGain && apex.subGain > veloce.subGain, 'TITAN should emphasize the subharmonic');
  assert.equal(instances, 2, 'Live preset changes should reuse the active context');
  audio.dispose();
  assert.equal(stopped, started, 'Every source should stop after disposing the preset test engine');

  globalThis.AudioContext = class { constructor() { throw new Error('Audio blocked'); } };
  exercise(create());
  console.log('VelocityXAudio self-test passed');
}
