/* Sunridge browser renderer. Gameplay runs in wasm/velocityx.wasm, compiled
 * from web-src/race.cpp. World layout and palette follow DriveCircuit.cpp and
 * create_drive_assets.py; the coupe and ridges are the original Blender assets. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const names = ['APEX GT', 'VELOCE R', 'TITAN X'];
  const keys = new Set();
  let api, memory, scene, camera, renderer, car, sun, sky, bodyMaterial, carContact, checkpointMarker;
  let ready = false, paused = false, panel = 'main-menu', cameraMode = 0, quality = 1, renderDirty = true;
  let lastFrame = 0, wheelSpin = 0, persistedBest = 0, audio, muted = false;
  let lastCountdownBeep = 0, nearMissPending = false;
  let state, snapCamera = true, gamepadPrevious = [], transient = '', transientUntil = 0;
  const wheels = [];
  const bestKey = 'velocityx.sunridge.best.v1';
  const palette = {
    Asphalt: [[.57,.60,.64],.94,0], Sand: [[.76,.64,.49],.98,0], Rock: [[.34,.23,.155],.91,0],
    White: [[.67,.65,.58],.8,0], Red: [[.48,.04,.025],.76,0], Concrete: [[.31,.29,.26],.94,0],
    Dark: [[.025,.032,.037],.43,.3], Cyan: [[.024,.29,.23],.55,.12,.55], Trunk: [[.19,.105,.052],.95,0],
    Leaves: [[.15,.23,.085],.9,0], Paint: [[.012,.39,.31],.21,.65], Glass: [[.018,.032,.051],.15,.34],
    Rubber: [[.014,.017,.018],.94,0], Metal: [[.45,.49,.53],.27,.82],
    WhiteGlow: [[.72,.89,1],.22,.12,3], RedGlow: [[.57,.005,.002],.24,.12,1.6],
    PitWall: [[.34,.28,.21],.85,0], Roof: [[.14,.17,.17],.58,.38],
    PitWindow: [[.17,.27,.32],.24,.35,.3], WarmWindow: [[.43,.25,.104],.38,.18,.7],
    Beacon: [[.06,.38,.32],.36,.15,.35],
    CheckerLight: [[.64,.65,.62],.93,0], CheckerDark: [[.024,.027,.03],.94,0]
  };
  const materials = {};
  const worldMeshes = [], performanceMaterials = new Map();
  const sunDirection = [-80,140,-90];
  const sceneryBatches = [];
  const point = a => new THREE.Vector3(400 * Math.cos(a), 0, 240 * Math.sin(a));
  const tangent = a => new THREE.Vector3(-400 * Math.sin(a), 0, 240 * Math.cos(a)).normalize();
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  function readState() {
    const s = new Float32Array(memory.buffer, api.vx_state(), 24);
    return { x:s[0], y:s[1], yaw:s[2], speed:s[3], steering:s[4], boost:s[5], raceTime:s[6],
      lapTime:s[7], bestLap:s[8], lastLap:s[9], countdown:s[10], noticeTime:s[11], lap:s[12],
      nextGate:s[13], carType:s[14], started:!!s[15], finished:!!s[16], offroad:!!s[17], boosting:!!s[18], notice:s[21] };
  }
  function formatTime(seconds) {
    if (!(seconds > 0)) return '—:—.---';
    const ms = Math.floor(seconds * 1000);
    return `${Math.floor(ms / 60000).toString().padStart(2,'0')}:${Math.floor(ms / 1000 % 60).toString().padStart(2,'0')}.${(ms % 1000).toString().padStart(3,'0')}`;
  }
  function showPanel(id) {
    panel = id;
    $('overlay').hidden = !id;
    for (const name of ['main-menu','pause-menu','results']) $(name).hidden = name !== id;
    document.body.classList.toggle('racing', !id);
    if (id === 'pause-menu') $('resume-button').focus({ preventScroll:true });
    if (id === 'results') $(Net.racing ? 'results-menu-button' : 'again-button').focus({ preventScroll:true });
  }
  function clearInput() {
    keys.clear();
    document.querySelectorAll('[data-key]').forEach(button => button.classList.remove('active'));
  }
  function startRace() {
    if (!ready || (state.started && !state.finished)) return;
    clearInput();
    api.vx_start(); state = readState(); paused = false;
    lastCountdownBeep = 0; nearMissPending = false;
    showPanel(null); startAudio();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  function start() {
    if (!ready || (state.started && !state.finished) || Net.racing) return;
    Net.leave();
    startRace();
  }
  function setPaused(value) {
    if (!ready || !state.started || state.finished) return;
    paused = value; clearInput(); showPanel(value ? 'pause-menu' : null);
    $('pause-button').setAttribute('aria-label', value ? 'Resume game' : 'Pause game');
    if (value) {
      try { audio?.setState('paused'); } catch { /* Audio is optional. */ }
    } else startAudio();
  }
  function restart(toMenu = false) {
    if (!ready || (Net.racing && !toMenu)) return;
    Net.leave();
    clearInput(); paused = false;
    api.vx_reset(state.carType, state.bestLap); state = readState(); snapCamera = true;
    showPanel('main-menu');
    try { audio?.setState('menu'); } catch { /* Audio is optional. */ }
    if (!toMenu) start();
  }
  function selectCar(type) {
    if (!ready || state.started || Net.carLocked) return;
    api.vx_select(type); state = readState();
    renderDirty=true;
    bodyMaterial.color.setRGB(...palette[['Paint','Red','White'][type]][0]);
    document.querySelectorAll('[data-car]').forEach(button => {
      const selected = Number(button.dataset.car) === type;
      button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected));
    });
  }
  function recover() {
    if (!ready || !state.started || state.finished || paused) return;
    api.vx_recover();state = readState();snapCamera = true;
    nearMissPending = false;
  }
  function changeCamera() { cameraMode = (cameraMode + 1) % 3; snapCamera = true; }
  function notify(text) { transient = text; transientUntil = performance.now() + 2400; }
  function changeQuality() {
    if (!ready) return;
    quality = (quality + 1) % 3;
    applyRenderQuality();
    renderDirty=true;
    notify(['PERFORMANCE','BALANCED','HIGH'][quality] + ' / GRAPHICS');
  }
  function startAudio(mode = 'running') {
    try {
      if (!audio) {
        if (!window.VelocityXAudio) return;
        audio = window.VelocityXAudio.create({ maxSpeed: 10500 });
      }
      audio.setMuted(muted);
      audio.setState(mode);
      audio.start();
    } catch { /* Audio availability never blocks driving. */ }
  }
  function distanceFromTrack({ x, y }) {
    // Match the ellipse used by the WASM barrier in simulation units.
    const angle = Math.atan2(y / 24000, x / 40000);
    return Math.hypot(x - 40000 * Math.cos(angle), y - 24000 * Math.sin(angle));
  }
  function updateBarrierAudio(previous) {
    const distance = distanceFromTrack(state);
    const previousDistance = distanceFromTrack(previous);
    const speed = Math.abs(state.speed), previousSpeed = Math.abs(previous.speed);
    // The barrier clamps at 1320 and reduces speed to 55% on impact.
    if (distance >= 1315 && previousDistance < 1315 && previousSpeed - speed > 400 && speed < previousSpeed * .7) {
      nearMissPending = false;
      audio.playImpact(clamp((previousSpeed - speed) / 4500, 0, 1));
    } else if (distance >= 1240 && previousDistance < 1240 && speed > 1200) {
      nearMissPending = true;
    } else if (nearMissPending && distance < 1190) {
      nearMissPending = false;
      audio.playNearMiss();
    }
  }
  function updateAudio(delta, [throttle], previous) {
    if (!audio) return;
    try {
      if (state.finished && !previous.finished) audio.setState('menu');
      if (!state.started || state.finished || paused) return;
      audio.update(state.speed, throttle, state.offroad ? 1 : 0, state.boosting ? 1 : 0, delta);
      if (state.countdown > 0) {
        const count = Math.ceil(state.countdown);
        if (count !== lastCountdownBeep) {
          lastCountdownBeep = count;
          audio.playCountdownBeep();
        }
      } else if (state.offroad || nearMissPending) {
        updateBarrierAudio(previous);
      }
    } catch { /* Audio availability never blocks driving. */ }
  }
  function bindInput() {
    const handled = new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','ShiftLeft','ShiftRight','Enter','Escape','KeyP','KeyC','KeyR','F1','F5','Digit1','Digit2','Digit3']);
    document.addEventListener('keydown', event => {
      if(event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.defaultPrevented || event.target.closest?.('#online input, #online button')) return;
      if (!handled.has(event.code)) return;
      event.preventDefault();keys.add(event.code);
      if (event.repeat || !ready) return;
      switch (event.code) {
        case 'Enter': if (paused) setPaused(false); else start(); break;
        case 'Escape': case 'KeyP': setPaused(!paused); break;
        case 'KeyC': changeCamera(); break;
        case 'KeyR': recover(); break;
        case 'F5': restart(); break;
        case 'F1': changeQuality(); break;
        case 'Digit1': case 'Digit2': case 'Digit3': selectCar(Number(event.code.at(-1))-1); break;
      }
    });
    document.addEventListener('keyup', event => {
      if (handled.has(event.code) && !event.target.closest?.('#online input, #online button')) event.preventDefault();
      keys.delete(event.code);
    });
    const loseFocus = () => { clearInput();if (ready && state.started && !state.finished && !Net.racing) setPaused(true); };
    window.addEventListener('blur', loseFocus);
    document.addEventListener('visibilitychange', () => { if (document.hidden) loseFocus(); });
    document.querySelectorAll('[data-key]').forEach(button => {
      button.addEventListener('pointerdown', event => {
        event.preventDefault();button.setPointerCapture(event.pointerId);keys.add(button.dataset.key);button.classList.add('active');
      });
      const release = () => { keys.delete(button.dataset.key);button.classList.remove('active'); };
      button.addEventListener('pointerup', release);button.addEventListener('pointercancel', release);button.addEventListener('lostpointercapture', release);
    });
    document.querySelectorAll('[data-car]').forEach(button => button.addEventListener('click', () => selectCar(Number(button.dataset.car))));
    $('drive-button').addEventListener('click', start);
    Net.bind();
    $('resume-button').addEventListener('click', () => setPaused(false));
    $('restart-button').addEventListener('click', () => restart());
    $('again-button').addEventListener('click', () => restart());
    $('menu-button').addEventListener('click', () => restart(true));
    $('results-menu-button').addEventListener('click', () => restart(true));
    $('pause-button').addEventListener('click', () => setPaused(!paused));
    $('camera-button').addEventListener('click', changeCamera);
    $('recover-button').addEventListener('click', recover);
    $('sound-button').addEventListener('click', () => {
      muted = !muted;
      try { audio?.setMuted(muted); } catch { /* Audio is optional. */ }
      $('sound-button').textContent = muted ? 'MUTED' : 'SOUND';
      $('sound-button').setAttribute('aria-pressed', String(muted));
    });
    $('fullscreen-button').addEventListener('click', async () => {
      try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
      catch { notify('FULLSCREEN IS UNAVAILABLE IN THIS BROWSER'); }
    });
    if (!document.documentElement.requestFullscreen) $('fullscreen-button').hidden = true;
    function updateOrientation() {
      const overlay = $('orientation-overlay');
      if (!overlay) return;
      if (window.matchMedia && window.matchMedia('(orientation: portrait)').matches) {
        overlay.style.display = 'flex';
      } else {
        overlay.style.display = 'none';
      }
    }
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    if (window.matchMedia) {
      const portraitMql = window.matchMedia('(orientation: portrait)');
      if (portraitMql.addEventListener) portraitMql.addEventListener('change', updateOrientation);
      else if (portraitMql.addListener) portraitMql.addListener(updateOrientation);
    }
  }
  function readInput() {
    const down = (...codes) => codes.some(code => keys.has(code));
    let throttle = down('KeyW','ArrowUp') ? 1 : 0, brake = down('KeyS','ArrowDown') ? 1 : 0;
    let steer = Number(down('KeyD','ArrowRight')) - Number(down('KeyA','ArrowLeft'));
    let hand = down('Space'), nitro = down('ShiftLeft','ShiftRight');
    const pad = navigator.getGamepads?.()?.find(p => p?.connected);
    if (pad) {
      throttle = Math.max(throttle,pad.buttons[7]?.value || 0);brake = Math.max(brake,pad.buttons[6]?.value || 0);
      if (Math.abs(pad.axes[0]) > .15) steer = pad.axes[0];
      hand ||= !!pad.buttons[1]?.pressed;nitro ||= !!pad.buttons[2]?.pressed;
      const pressed = index => pad.buttons[index]?.pressed && !gamepadPrevious[index];
      if (pressed(0)) { if (paused) setPaused(false); else start(); }
      if (pressed(9)) setPaused(!paused);
      if (pressed(8)) recover();if (pressed(11)) changeCamera();
      gamepadPrevious = pad.buttons.map(b => b.pressed);
    } else gamepadPrevious = [];
    return [throttle,brake,steer,Number(hand),Number(nitro)];
  }

  const Net = (() => {
    const url = window.VX_WS_URL || 'ws://127.0.0.1:3000';
    const snapshotsEvery = 75;
    const players = new Map(), finishers = new Map(), remoteCars = new Map();
    let socket, room, entry, retryTimer, replyTimer, snapshotTimer;
    let retryDelay = 500, creating = false, starting = false, racing = false;

    function renderRoom() {
      const waiting = !!entry;
      const host = !!room && room.playerId === room.hostId;
      $('online-form').hidden = !!room;
      $('room-lobby').hidden = !room && !waiting;
      $('online-room').hidden = !room;
      $('room-code').textContent = room?.roomCode || '';
      $('start-room').hidden = !host || racing;
      $('start-room').disabled = starting;
      $('create-room').disabled = $('join-room').disabled = !ready || waiting;
      $('leave-room').textContent = waiting ? 'Cancel' : 'Leave room';
      document.querySelectorAll('[data-car]').forEach(button => { button.disabled = !!room || waiting; });
      $('race-roster').hidden = !racing;
      $('result-players').hidden = !racing;
      $('pause-status').textContent = racing ? 'Your online race is still running.' : 'Your race is paused.';
      $('restart-button').hidden = $('again-button').hidden = racing;

      function rosterRow(player) {
        const row = document.createElement('li');
        const name = document.createElement('span'), status = document.createElement('span');
        const finish = finishers.get(player.id);
        name.textContent = player.name + (player.id === room?.playerId ? ' (you)' : '');
        name.title = name.textContent;
        const tags = player.id === room?.hostId ? ['Host'] : [];
        tags.push(finish ? `Finished ${formatTime(finish.raceTime)}` : player.ready ? 'Ready' : 'Waiting');
        status.textContent = tags.join(' · ');
        row.append(name, status);
        return row;
      }
      const roster = [...players.values()];
      $('lobby-players').replaceChildren(...roster.map(rosterRow));
      $('race-players').replaceChildren(...roster.map(rosterRow));
      const results = new Map([...players, ...finishers]);
      $('result-players').replaceChildren(...[...results.values()].map(rosterRow));
    }

    function removeCar(id) {
      const remote = remoteCars.get(id);
      if (!remote) return;
      scene.remove(remote.mesh);
      remote.paint.dispose();
      remoteCars.delete(id);
      renderDirty = true;
    }

    function clearRoom() {
      clearInterval(snapshotTimer);
      room = null;
      racing = starting = false;
      players.clear();
      finishers.clear();
      for (const id of remoteCars.keys()) removeCar(id);
    }

    function status(message) { $('online-status').textContent = message; }

    function send(type, fields = {}) {
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({type, ...fields}));
      return true;
    }

    function leave(message = '') {
      if (!room && !entry && !socket && !retryTimer) return;
      clearTimeout(retryTimer);
      clearTimeout(replyTimer);
      retryTimer = entry = null;
      retryDelay = 500;
      creating = false;
      if (socket) send('leave_room');
      const closing = socket;
      socket = null;
      closing?.close();
      clearRoom();
      renderRoom();
      status(message);
    }

    function retry(message) {
      status(`${message} Reconnecting automatically.`);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 8000);
    }

    function sendEntry() {
      if (!entry || !send(entry.type, entry.fields)) return;
      creating = entry.type === 'create_room';
      status(creating ? 'Creating room…' : 'Joining room…');
      replyTimer = setTimeout(() => socket?.close(), 5000);
    }

    function connect() {
      let connection;
      try { connection = new WebSocket(url); }
      catch { leave('Online connection is unavailable. You can still start a solo race.'); return; }
      socket = connection;
      const connectTimeout = setTimeout(() => connection.close(), 5000);
      connection.addEventListener('open', () => {
        if (socket !== connection) return;
        clearTimeout(connectTimeout);
        if (entry) sendEntry();
        else {
          retryDelay = 500;
          status('Online connection restored. Create or join a room.');
        }
      });
      connection.addEventListener('message', event => {
        if (socket !== connection || typeof event.data !== 'string') return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message && typeof message.type === 'string') handle(message);
      });
      connection.addEventListener('close', () => {
        clearTimeout(connectTimeout);
        if (socket !== connection) return;
        socket = null;
        clearTimeout(replyTimer);
        const wasRacing = racing;
        if (room && !racing && !starting) {
          entry = {type:'join_room', fields:{roomCode:room.roomCode, ...room.driver}};
        } else if (room || creating) {
          // A lost reply can leave a create or start with an unknown outcome.
          entry = null;
        }
        creating = false;
        clearRoom();
        renderRoom();
        if (wasRacing && !state.finished) notify('CONNECTION LOST / CONTINUING OFFLINE');
        retry('Online connection lost. Solo racing is available.');
      });
    }

    function setPlayers(roster) {
      if (!Array.isArray(roster)) return;
      players.clear();
      for (const player of roster) if (player?.id != null) players.set(player.id, player);
      if (!players.has(room.hostId) && players.size) room.hostId = players.keys().next().value;
      for (const id of remoteCars.keys()) if (!players.has(id)) removeCar(id);
    }

    function snapshot(message) {
      const {playerId, x, y, yaw} = message;
      if (playerId === room.playerId || !players.has(playerId) || ![x,y,yaw].every(Number.isFinite)) return;
      let remote = remoteCars.get(playerId);
      if (!remote) {
        const mesh = car.clone();
        const paint = bodyMaterial.clone();
        const carType = players.get(playerId).carType;
        paint.color.setRGB(...palette[['Paint','Red','White'][carType] || 'Paint'][0]);
        mesh.traverse(part => { if (part.material === bodyMaterial) part.material = paint; });
        mesh.name = `remote-car-${playerId}`;
        scene.add(mesh);
        remote = {mesh, paint, x, y, received:0};
        remoteCars.set(playerId, remote);
      }
      const now = performance.now();
      const {mesh} = remote;
      if (!remote.received || Math.hypot(x - remote.x, y - remote.y) > 2400) {
        mesh.position.set(x / 100, .57, y / 100);
        mesh.rotation.y = -yaw;
      }
      const angle = -yaw - mesh.rotation.y;
      Object.assign(remote, {
        x, y, moving:true, received:now, duration:clamp(now - remote.received, 40, 150),
        fromX:mesh.position.x, fromZ:mesh.position.z, fromYaw:mesh.rotation.y,
        turn:Math.atan2(Math.sin(angle), Math.cos(angle))
      });
      renderDirty = true;
    }

    function handle(message) {
      if (message.type === 'room_error' && (entry || room)) {
        const wasRacing = racing;
        leave(`${message.message || 'Room unavailable.'} Solo racing is available.`);
        if (wasRacing && !state.finished) notify('ONLINE ROOM CLOSED / CONTINUING OFFLINE');
        return;
      }
      if (message.type === 'room_joined' && entry) {
        const {roomCode, playerId, hostId} = message;
        if (!/^[A-Z0-9]{5}$/.test(roomCode) || playerId == null || !Array.isArray(message.players)) return;
        clearTimeout(replyTimer);
        retryDelay = 500;
        const {playerName, carType} = entry.fields;
        room = {roomCode, playerId, hostId, driver:{playerName, carType}};
        entry = null;
        creating = false;
        setPlayers(message.players);
        renderRoom();
        status(playerId === hostId ? 'Share the room code with your drivers.' : 'Waiting for the host to start.');
        $('online-room').scrollIntoView({block:'nearest'});
        return;
      }
      if (!room) return;
      switch (message.type) {
        case 'room_state':
          setPlayers(message.players);
          if (!racing && message.countdown > 0) status('Race starting…');
          break;
        case 'player_joined':
          if (message.player?.id == null) return;
          players.set(message.player.id, message.player);
          break;
        case 'player_left':
          players.delete(message.playerId);
          removeCar(message.playerId);
          break;
        case 'game_start':
          if (racing || message.countdown !== 3 || !ready || panel !== 'main-menu') return;
          clearTimeout(replyTimer);
          starting = false;
          racing = true;
          lastFrame = performance.now();
          status('Race in progress.');
          startRace();
          snapshotTimer = setInterval(publish, snapshotsEvery);
          break;
        case 'player_update':
          if (racing) snapshot(message);
          return;
        case 'race_finished': {
          const player = players.get(message.playerId);
          if (!racing || !player || !Number.isFinite(message.raceTime)) return;
          finishers.set(player.id, {...player, raceTime:message.raceTime});
          break;
        }
        default: return;
      }
      renderRoom();
    }

    function bind() {
      const form = $('online-form'), code = $('join-code'), name = $('player-name');
      code.addEventListener('input', () => { code.value = code.value.toUpperCase(); });
      form.addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.target.matches('input') && code.value) {
          event.preventDefault();
          form.requestSubmit($('join-room'));
        }
      });
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (!ready || room || entry) return;
        name.value = name.value.trim();
        if (!name.reportValidity()) return;
        const fields = {playerName:name.value, carType:state.carType};
        const join = event.submitter === $('join-room');
        if (join) fields.roomCode = code.value.toUpperCase();
        entry = {type:join ? 'join_room' : 'create_room', fields};
        startAudio('menu');
        renderRoom();
        if (socket?.readyState === WebSocket.OPEN) sendEntry();
        else if (!socket && !retryTimer) {
          status('Connecting…');
          connect();
        }
      });
      $('start-room').addEventListener('click', () => {
        if (!room || room.playerId !== room.hostId || racing || starting) return;
        // v1 leaves the host request unnamed. The relay answers start_game with game_start.
        if (!send('start_game')) return;
        starting = true;
        renderRoom();
        status('Starting race…');
        replyTimer = setTimeout(() => {
          starting = false;
          renderRoom();
          status('No start confirmation. Try starting again.');
        }, 5000);
      });
      $('leave-room').addEventListener('click', () => { leave(); name.focus({preventScroll:true}); });
      window.addEventListener('pagehide', () => leave());
      renderRoom();
    }

    function frame(now) {
      let moved = false;
      for (const remote of remoteCars.values()) {
        if (!remote.moving) continue;
        const t = clamp((now - remote.received) / remote.duration, 0, 1);
        remote.mesh.position.x = THREE.MathUtils.lerp(remote.fromX, remote.x / 100, t);
        remote.mesh.position.z = THREE.MathUtils.lerp(remote.fromZ, remote.y / 100, t);
        remote.mesh.rotation.y = remote.fromYaw + remote.turn * t;
        remote.moving = t < 1;
        moved = true;
      }
      return moved;
    }

    function publish() {
      if (!racing || !ready || socket?.bufferedAmount > 16384) return;
      const {x, y, yaw, speed, steering, boosting, lap, nextGate, finished, raceTime, countdown} = readState();
      if (countdown > 0) return;
      const sent = send('update_player', {x, y, yaw, speed, steering, boosting, lap, nextGate, finished, raceTime});
      if (sent && finished) clearInterval(snapshotTimer);
    }

    return {bind, frame, leave, get racing() { return racing; }, get carLocked() { return !!(room || entry); }};
  })();
  function material(name) {
    if (!materials[name]) {
      const [rgb,roughness,metalness,glow=0] = palette[name];
      const color = new THREE.Color(...rgb);
      materials[name] = new THREE.MeshStandardMaterial({color,roughness,metalness,
        emissive: glow ? color : 0, emissiveIntensity:glow});
    }
    return materials[name];
  }
  function textureCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext('2d');
  }
  function grain(x, y) {
    let hash = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
    return ((hash ^ (hash >>> 16)) >>> 0) / 4294967295;
  }
  function tileNoise(u, v, cells) {
    const x = u * cells, y = v * cells, ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy, mask = cells - 1;
    const a = fx * fx * (3 - 2 * fx), b = fy * fy * (3 - 2 * fy);
    const top = THREE.MathUtils.lerp(grain(ix & mask, iy & mask), grain((ix + 1) & mask, iy & mask), a);
    const bottom = THREE.MathUtils.lerp(grain(ix & mask, (iy + 1) & mask), grain((ix + 1) & mask, (iy + 1) & mask), a);
    return THREE.MathUtils.lerp(top, bottom, b);
  }
  function proceduralTexture(width, height, pixel, color = true) {
    const context = textureCanvas(width, height);
    const image = context.createImageData(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [r,g,b] = pixel(x / width, y / height, grain(x, y));
        const i = (y * width + x) * 4;
        image.data[i] = r; image.data[i + 1] = g; image.data[i + 2] = b; image.data[i + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    const texture = new THREE.CanvasTexture(context.canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.encoding = color ? THREE.sRGBEncoding : THREE.LinearEncoding;
    texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    return texture;
  }
  function buildSurfaceMaterials() {
    const sand = proceduralTexture(256, 256, (u,v,grit) => {
      const dunes = tileNoise(u,v,4), gravel = tileNoise(u,v,32);
      const ripple = Math.sin(2 * Math.PI * (3*u + 9*v + dunes));
      const shade = 139 + 38*dunes + 25*gravel + 5*ripple + 25*grit;
      return [shade,shade*.89,shade*.73];
    });
    sand.repeat.set(58,58);
    const tracks = [.23,.31,.46,.54,.69,.77];
    function tireRubber(u,v) {
      const drift = .014 * Math.sin(v * 2 * Math.PI);
      let rubber = 0;
      for (const track of tracks) {
        const offset = (u - track - drift) / .018;
        rubber += Math.exp(-offset * offset);
      }
      return rubber;
    }
    const asphalt = proceduralTexture(512, 256, (u,v,grit) => {
      const patches = tileNoise(u,v,16), aggregate = tileNoise(u,v,64);
      const edgeDust = Math.pow(Math.abs(u*2-1), 12);
      const shade = 58 + 10*patches + 11*aggregate + 25*grit + 15*edgeDust - tireRubber(u,v)*(6 + 16*patches);
      return [shade,shade*.99,shade*.96];
    });
    const asphaltRoughness = proceduralTexture(256, 128, (u,v,grit) => {
      const shade = 222 + 18*grit + 15*tileNoise(u,v,16) - 59*tireRubber(u,v);
      return [shade,shade,shade];
    }, false);
    material('Sand').map = sand;
    material('Asphalt').map = asphalt;
    const wornPaint = proceduralTexture(64, 64, (u,v,grit) => {
      const chips = THREE.MathUtils.smoothstep(tileNoise(u,v,32),.55,.93);
      const shade = 224 + 31*grit - 61*chips;
      return [shade,shade,shade];
    });
    material('CheckerLight').map = wornPaint;
    material('CheckerDark').map = wornPaint;

    const bark = proceduralTexture(128, 128, (u,v,grit) => {
      const ridges = tileNoise(u, v/8, 32);
      const shade = 84 + 105*ridges + 27*grit;
      return [shade,shade,shade];
    });
    const needles = proceduralTexture(128, 128, (u,v,grit) => {
      const shade = 92 + 100*tileNoise(u,v,16) + 56*grit;
      return [shade,shade,shade*.9];
    });
    material('Trunk').map = bark;
    material('Leaves').map = needles;
    for (const [name, map, scale] of [['Sand',sand,.09],['Asphalt',asphalt,.035],['Trunk',bark,.13],['Leaves',needles,.15]]) {
      const surface = material(name);
      surface.bumpScale = scale;
      surface.bumpMap = map;
    }
    material('Asphalt').roughnessMap = asphaltRoughness;
  }
  function addWorldMesh(mesh) {
    const standard = mesh.material;
    if (!performanceMaterials.has(standard)) {
      performanceMaterials.set(standard,new THREE.MeshLambertMaterial({
        color:standard.color.clone().multiplyScalar(1 - .65*standard.metalness),
        map:standard.map, vertexColors:standard.vertexColors,
        emissive:standard.emissive, emissiveIntensity:standard.emissiveIntensity
      }));
    }
    worldMeshes.push({mesh,standard});
    scene.add(mesh);
  }
  function applyRenderQuality() {
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, [1,1.5,2][quality]));
    renderer.shadowMap.enabled = quality > 0;
    const resolution = quality === 2 ? 2048 : 1024;
    if (sun.shadow.mapSize.x !== resolution) {
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
      sun.shadow.mapSize.set(resolution,resolution);
    }
    for (const {mesh,standard} of worldMeshes) {
      mesh.material = quality === 0 ? performanceMaterials.get(standard) : standard;
    }
    carContact.material.opacity = quality === 0 ? .72 : .44;
  }
  function buildSky() {
    const horizon = new THREE.Color(.68,.53,.37);
    scene.fog = new THREE.FogExp2(horizon,.00285);
    const cloudField = proceduralTexture(256, 256, (u,v) => {
      const shade = 255 * (.66*tileNoise(u,v,4) + .24*tileNoise(u,v,16) + .1*tileNoise(u,v,64));
      return [shade,shade,shade];
    }, false);
    sky = new THREE.Mesh(new THREE.SphereGeometry(1100,32,16),new THREE.ShaderMaterial({
      side:THREE.BackSide, depthWrite:false,
      uniforms:{
        horizon:{value:horizon},
        clouds:{value:cloudField},
        sunDirection:{value:new THREE.Vector3(...sunDirection).normalize()}
      },
      vertexShader:`
        varying vec3 direction;
        void main() {
          direction = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader:`
        uniform vec3 horizon;
        uniform vec3 sunDirection;
        uniform sampler2D clouds;
        varying vec3 direction;
        void main() {
          vec3 ray = normalize(direction);
          float altitude = max(ray.y, 0.0);
          float sunAngle = max(dot(ray, sunDirection), 0.0);
          vec3 color = mix(horizon, vec3(0.10, 0.29, 0.58), smoothstep(0.0, 0.72, pow(altitude, 0.66)));
          color = mix(color, vec3(0.30, 0.22, 0.16), smoothstep(0.01, 0.32, -ray.y));
          vec2 cloudUV = ray.xz / (0.38 + altitude) * 0.40;
          float vapor = texture2D(clouds, cloudUV).r;
          float wisps = smoothstep(0.53, 0.72, vapor) * smoothstep(0.015, 0.20, altitude);
          color = mix(color, vec3(0.84, 0.74, 0.61), wisps * 0.48);
          color += vec3(1.0, 0.58, 0.28) * (0.17 * pow(sunAngle, 14.0) + 0.48 * pow(sunAngle, 160.0));
          color += vec3(5.0, 3.1, 1.6) * smoothstep(0.99965, 0.99986, sunAngle);
          gl_FragColor = vec4(color, 1.0);
          #include <tonemapping_fragment>
          #include <encodings_fragment>
        }`
    }));
    sky.frustumCulled = false;
    sky.renderOrder = 20;
    const environment = new THREE.Scene();
    environment.add(sky);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const reflections = pmrem.fromScene(environment, .045, .1, 1400).texture;
    pmrem.dispose();
    scene.add(sky);
    return reflections;
  }
  function geometry(data) {
    const mesh = new THREE.BufferGeometry();
    mesh.setAttribute('position',new THREE.Float32BufferAttribute(data.positions,3));
    mesh.setAttribute('normal',new THREE.Float32BufferAttribute(data.normals,3));
    mesh.computeBoundingSphere();return mesh;
  }
  function terrainRidge(data) {
    const mesh = geometry(data);
    const positions = mesh.attributes.position, normals = mesh.attributes.normal;
    const colors = new Float32Array(positions.count * 3);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const face = new THREE.Vector3(), normal = new THREE.Vector3();
    for (let i = 0; i < positions.count; i += 3) {
      a.fromBufferAttribute(positions,i);
      b.fromBufferAttribute(positions,i + 1).sub(a);
      c.fromBufferAttribute(positions,i + 2).sub(a);
      face.crossVectors(b,c).normalize();
      for (let j = i; j < i + 3; j++) {
        normal.fromBufferAttribute(normals,j).lerp(face,.23).normalize();
        normals.setXYZ(j,normal.x,normal.y,normal.z);
        const height = positions.getY(j) + .5;
        const stratum = Math.sin(51*height + 7*positions.getX(j) + 4*positions.getZ(j));
        const shade = .54 + .27*height + .16*Math.max(normal.y,0) + .11*stratum;
        colors.set([shade,shade*.93,shade*.85], j * 3);
      }
    }
    mesh.setAttribute('color',new THREE.BufferAttribute(colors,3));
    material('Rock').vertexColors = true;
    return mesh;
  }
  // FRandomStream's LCG and mantissa conversion preserve the authored scene layout.
  function randomStream(seed) {
    const bits = new ArrayBuffer(4), integers = new Uint32Array(bits), floats = new Float32Array(bits);
    return (lo,hi) => {seed = (Math.imul(seed,196314165)+907633515)|0;integers[0] = 0x3f800000 | (seed & 0x7fffff);return lo+(hi-lo)*(floats[0]-1);};
  }
  function buildWorld(ridgeGeometry) {
    const box = new THREE.BoxGeometry(1,1,1);
    const trunk = new THREE.CylinderGeometry(.27,.58,1,7);
    const foliage = new THREE.LatheGeometry([[.32,-.5],[.5,-.36],[.25,.08],[0,.5]]
      .map(([radius,y]) => new THREE.Vector2(radius,y)),7);
    const checkpointCone = new THREE.CylinderGeometry(.05,.45,1.15,8);
    const checkpointCollar = new THREE.CylinderGeometry(.24,.32,.24,8);
    const batches = new Map(), transform = new THREE.Object3D();
    function place(name, pos, scale, yaw=0, shape=box, tint=1) {
      const key = name + ':' + shape.uuid;
      if (!batches.has(key)) batches.set(key,{ name, shape, instances:[] });
      batches.get(key).instances.push({pos,scale,yaw,tint});
    }
    const sand = new THREE.Mesh(new THREE.PlaneGeometry(1500,1500),material('Sand'));
    sand.rotation.x = -Math.PI/2;
    sand.position.y = -.4;
    sand.receiveShadow = true;
    addWorldMesh(sand);
    // A continuous ribbon avoids coplanar seams between the native road boxes.
    const roadPositions=[],roadNormals=[],roadIndices=[],roadUVs=[];
    let previous = point(0), distance = 0;
    for(let i=0;i<=320;i++) {
      const a=i*2*Math.PI/320,p=point(a),t=tangent(a),n=new THREE.Vector3(-t.z,0,t.x);
      distance += p.distanceTo(previous);
      previous = p;
      for(const side of [-1,1]) {
        roadPositions.push(p.x+n.x*side*12,0,p.z+n.z*side*12);
        roadNormals.push(0,1,0);
        roadUVs.push((side + 1) / 2,distance);
      }
      if(i<320) {const k=i*2;roadIndices.push(k,k+1,k+2,k+1,k+3,k+2);}
    }
    for (let i = 1; i < roadUVs.length; i += 2) roadUVs[i] *= 64 / distance;
    const roadGeometry=new THREE.BufferGeometry();
    roadGeometry.setAttribute('position',new THREE.Float32BufferAttribute(roadPositions,3));
    roadGeometry.setAttribute('uv',new THREE.Float32BufferAttribute(roadUVs,2));
    roadGeometry.setAttribute('normal',new THREE.Float32BufferAttribute(roadNormals,3));roadGeometry.setIndex(roadIndices);
    const roadMesh=new THREE.Mesh(roadGeometry,material('Asphalt'));roadMesh.receiveShadow=true;addWorldMesh(roadMesh);
    for (let i=0;i<320;i++) {
      const a=i*2*Math.PI/320,b=(i+1)*2*Math.PI/320,p=point(a),q=point(b);
      const middle=p.clone().add(q).multiplyScalar(.5), t=q.clone().sub(p).normalize(), n=new THREE.Vector3(-t.z,0,t.x);
      const len=p.distanceTo(q), yaw=-Math.atan2(t.z,t.x);
      for (const side of [-1,1]) {
        for (const [name,offset,height,width,thickness] of [[i%2?'White':'Red',12.4,.02,1.2,.08],['White',11.4,.01,.12,.025],['Concrete',14.5,.6,.65,1.2]]) {
          place(name,[middle.x+n.x*side*offset,height,middle.z+n.z*side*offset],[len+.05,thickness,width],yaw);
        }
        if (i%4===0) place('Cyan',[middle.x+n.x*side*14.15,1.12,middle.z+n.z*side*14.15],[len,.12,.08],yaw);
      }
      if (i%3===0) place('White',[middle.x,.01,middle.z],[2.5,.025,.13],yaw);
    }
    for(let i=0;i<12;i++)for(let j=0;j<2;j++)place((i+j)%2?'CheckerLight':'CheckerDark',[400-11+i*2,.02,j*2],[2,.04,2]);
    for(const side of [-1,1]) {
      const x = 400 + side * 13.9;
      place('Dark',[x,5,0],[1,10,1]);
      place('Concrete',[x,.42,0],[1.45,.84,1.45]);
      place('Roof',[x,5,-.52],[.22,8.7,.08]);
    }
    place('Dark',[400,9.9,0],[29,2,1.8]);
    place('Roof',[400,10.95,0],[29.4,.16,2.06]);
    place('Metal',[400,8.9,0],[28.5,.12,1.85]);
    for (let i = -2; i <= 2; i++) {
      place('Dark',[400+i*.43,8.69,0],[.39,.35,.54]);
      place('RedGlow',[400+i*.43,8.68,-.28],[.22,.17,.025]);
    }
    const random=randomStream(427);
    for(let i=0;i<150;i++) {
      const a=random(0,2*Math.PI),p=point(a),n=new THREE.Vector3(p.x/400,0,p.z/240).normalize();
      p.addScaledVector(n,random(65,220));const h=random(1800,7500);
      place('Rock',[p.x,h*.0035,p.z],[h*.026,h*.014,h*.022],-random(0,2*Math.PI),ridgeGeometry,.79 + .33*grain(i,12));
    }
    for(let i=0;i<350;i++) {
      const a=random(0,2*Math.PI),p=point(a),n=new THREE.Vector3(p.x/400,0,p.z/240).normalize();
      p.addScaledVector(n,i%3===0?-random(24,90):random(21,65));const s=random(.8,1.8);
      const yaw = 2*Math.PI*grain(i,19), crown = .88 + .24*grain(i,20);
      place('Trunk',[p.x,1.64*s,p.z],[.47*s,4*s,.45*s],yaw,trunk,.75 + .28*grain(i,21));
      place('Leaves',[p.x,3.95*s,p.z],[3.3*s,4.7*s,3.05*s],yaw,foliage,crown*.77);
      place('Leaves',[p.x+.1*s,5.38*s,p.z],[2.46*s,4.28*s,2.38*s],yaw+1.2,foliage,crown);
      place('Leaves',[p.x+.15*s,6.65*s,p.z],[1.62*s,3.06*s,1.66*s],yaw+2.4,foliage,crown*1.16);
    }
    for(let i=0;i<10;i++) {
      const p=point(.12+i*.018);p.x-=35;
      place('PitWall',[p.x,3.3,p.z],[8,6.6,7]);
      place('Roof',[p.x,6.9,p.z],[9,.3,8]);
      place('Concrete',[p.x,7.1,p.z],[8.75,.12,7.75]);
      place('Roof',[p.x-1.55,7.36,p.z],[2.2,.48,2.8]);
      place('Dark',[p.x+4.035,1.9,p.z],[.1,3.8,4.6]);
      place('Roof',[p.x+4.3,4.05,p.z],[1.05,.22,5.4]);
      place('Dark',[p.x+4.03,5.35,p.z],[.08,1.45,6.5]);
      for (let bay = -1; bay <= 1; bay++) {
        place((i+bay)%3 === 0 ? 'WarmWindow' : 'PitWindow',[p.x+4.09,5.35,p.z+bay*2.08],[.08,1.15,1.94]);
      }
    }
    for (let i = 0; i < 16; i++) {
      const a = i*2*Math.PI/16, p = point(a), t = tangent(a);
      const x = p.x + t.z*13.2, z = p.z - t.x*13.2;
      place('Dark',[x,-.3,z],[.94,.2,.94]);
      place('Beacon',[x,.24,z],[1,1,1],0,checkpointCone);
      place('White',[x,.32,z],[1,1,1],0,checkpointCollar);
    }
    const tint = new THREE.Color();
    const shadowShapes = new Set(['Rock','Trunk','Leaves','Concrete','Dark','PitWall','Roof']);
    const sceneryShapes = new Set(['Rock','Trunk','Leaves']);
    for(const {name,shape,instances} of batches.values()) {
      const mesh=new THREE.InstancedMesh(shape,material(name),instances.length);
      const varied = instances.some(instance => instance.tint !== 1);
      const scenery = sceneryShapes.has(name) ? [] : null;
      if (scenery) shape.computeBoundingSphere();
      instances.forEach(({pos,scale,yaw,tint:shade},i) => {
        transform.position.set(...pos);transform.scale.set(...scale);transform.rotation.set(0,yaw,0);transform.updateMatrix();mesh.setMatrixAt(i,transform.matrix);
        if (varied) mesh.setColorAt(i,tint.setRGB(shade,shade,shade));
        if (scenery) {
          const matrix = transform.matrix.clone();
          scenery.push({matrix, bounds:shape.boundingSphere.clone().applyMatrix4(matrix), color:tint.clone()});
        }
      });
      if (scenery) {
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        sceneryBatches.push({mesh, scenery, slots:scenery.slice()});
      }
      mesh.castShadow=shadowShapes.has(name);mesh.receiveShadow=true;
      mesh.instanceMatrix.needsUpdate=true;mesh.frustumCulled=false;addWorldMesh(mesh);
    }
    const context = textureCanvas(1024,128);
    context.fillStyle='#243032';context.fillRect(0,0,1024,128);
    context.fillStyle='#c28249';context.fillRect(0,107,1024,9);
    context.fillStyle='#efe3ca';context.font='bold 56px Arial';context.textAlign='center';
    context.fillText('V E L O C I T Y   /   X',512,79);
    for (const x of [40,912]) {
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 4; col++) {
          if ((row+col)%2===0) context.fillRect(x+18*col,44+18*row,18,18);
        }
      }
    }
    const signTexture = new THREE.CanvasTexture(context.canvas);
    signTexture.encoding = THREE.sRGBEncoding;
    const signShape = new THREE.PlaneGeometry(27.8,1.63);
    const signMaterial = new THREE.MeshStandardMaterial({map:signTexture,roughness:.87});
    for (const side of [-1,1]) {
      const sign = new THREE.Mesh(signShape,signMaterial);
      sign.position.set(400,9.89,side*.91);
      sign.rotation.y = side === -1 ? Math.PI : 0;
      addWorldMesh(sign);
    }
    checkpointMarker=new THREE.Group();
    const marker = new THREE.Mesh(new THREE.ConeGeometry(.65,1.5,6),material('Cyan'));
    marker.rotation.z = Math.PI;
    checkpointMarker.add(marker);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(.61,.036,5,16),
      new THREE.MeshBasicMaterial({color:0x6bd6ba}));
    halo.rotation.x = Math.PI/2;
    halo.position.y = .81;
    checkpointMarker.add(halo);
    scene.add(checkpointMarker);
  }
  const frustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4();
  function updateSceneryVisibility() {
    if (quality === 0) {
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
    }
    // Compact each batch when shadows are disabled, preserving offscreen shadow casters on higher tiers.
    for (const {mesh,scenery,slots} of sceneryBatches) {
      if (quality > 0 && mesh.count === scenery.length) continue;
      let count = 0, changed = false;
      for (const instance of scenery) {
        if (quality === 0 && !frustum.intersectsSphere(instance.bounds)) continue;
        if (slots[count] !== instance) {
          mesh.setMatrixAt(count,instance.matrix);
          mesh.setColorAt(count,instance.color);
          slots[count] = instance;
          changed = true;
        }
        count++;
      }
      mesh.count = count;
      if (changed) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }
  function buildCar(bodyGeometry,glassGeometry,reflections) {
    car=new THREE.Group();scene.add(car);
    const [paint,roughness,metalness] = palette.Paint;
    bodyMaterial = new THREE.MeshPhysicalMaterial({
      color:new THREE.Color(...paint), roughness, metalness,
      clearcoat:.92, clearcoatRoughness:.17, envMap:reflections, envMapIntensity:.95
    });
    const body=new THREE.Mesh(bodyGeometry,bodyMaterial);body.castShadow=true;body.receiveShadow=true;car.add(body);
    const glass = material('Glass');
    glass.envMap = reflections;
    glass.envMapIntensity = .84;
    const cabin=new THREE.Mesh(glassGeometry,glass);cabin.castShadow=true;car.add(cabin);
    function part(name,position,scale,pitch=0) {
      const mesh=new THREE.Mesh(new THREE.BoxGeometry(...scale),material(name));
      mesh.position.set(...position);mesh.rotation.z=pitch;mesh.castShadow=true;car.add(mesh);return mesh;
    }
    part('Paint',[-.28,.87,0],[.8,.04,1.14]).material=bodyMaterial;
    part('Dark',[2.12,-.23,0],[.4,.09,2.03]);part('Dark',[-2.12,-.23,0],[.45,.15,1.95]);part('Dark',[-1.96,.8,0],[.55,.09,2.18],.087);
    for(const side of [-1,1]) {
      part('Dark',[-1.96,.5,side*.62],[.12,.6,.08]);part('Dark',[0,-.22,side*.95],[3.5,.12,.1]);
      part('Dark',[2.318,.12,side*.62],[.06,.145,.54],-.09);
      part('WhiteGlow',[2.348,.137,side*.62],[.025,.047,.49],-.09).castShadow = false;
      part('WhiteGlow',[2.347,.091,side*.69],[.025,.032,.28],-.09).castShadow = false;
      part('Dark',[-2.247,.13,side*.57],[.066,.13,.63]);
      part('RedGlow',[-2.284,.135,side*.57],[.026,.045,.58]).castShadow = false;
      part('RedGlow',[-2.282,.088,side*.71],[.026,.03,.23]).castShadow = false;
      part('Dark',[1.51,.39,side*.24],[1.23,.025,.15],-.14);
    }
    const tire=new THREE.CylinderGeometry(.35,.35,.28,20);tire.rotateX(Math.PI/2);
    const rim=new THREE.CylinderGeometry(.235,.235,.295,12);rim.rotateX(Math.PI/2);
    for(let i=0;i<4;i++) {
      const pivot=new THREE.Group();pivot.position.set(i<2?1.37:-1.41,-.2,i%2?.96:-.96);car.add(pivot);
      const wheel=new THREE.Group();pivot.add(wheel);wheel.add(new THREE.Mesh(tire,material('Rubber')));wheel.add(new THREE.Mesh(rim,material('Metal')));
      wheels.push({pivot,wheel});
    }
    const context = textureCanvas(128,128);
    const fade = context.createRadialGradient(64,64,8,64,64,63);
    fade.addColorStop(0,'rgba(0,0,0,.9)');
    fade.addColorStop(.56,'rgba(0,0,0,.68)');
    fade.addColorStop(1,'rgba(0,0,0,0)');
    context.fillStyle = fade;
    context.fillRect(0,0,128,128);
    carContact = new THREE.Mesh(new THREE.PlaneGeometry(6.2,3.25),new THREE.MeshBasicMaterial({
      map:new THREE.CanvasTexture(context.canvas), transparent:true, depthWrite:false,
      polygonOffset:true, polygonOffsetFactor:-1
    }));
    scene.add(carContact);
  }
  function buildScene(assets) {
    scene=new THREE.Scene();
    renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
    const debug=renderer.getContext().getExtension('WEBGL_debug_renderer_info');
    const software=debug && /swiftshader|llvmpipe|software/i.test(renderer.getContext().getParameter(debug.UNMASKED_RENDERER_WEBGL));
    quality=software || matchMedia('(pointer:coarse)').matches ? 0 : 1;
    renderer.domElement.className='scene';renderer.domElement.setAttribute('aria-label','3D view of Sunridge circuit');
    renderer.setSize(innerWidth,innerHeight);
    renderer.outputEncoding=THREE.sRGBEncoding;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.02;
    renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    $('game').appendChild(renderer.domElement);
    renderer.domElement.addEventListener('webglcontextlost',event=>{event.preventDefault();fail(new Error('Graphics context lost. Reload the page to reconnect to your GPU.'));});
    camera=new THREE.PerspectiveCamera(70,innerWidth/innerHeight,.1,1800);
    scene.add(new THREE.HemisphereLight(0xb8d5f7,0xa07552,.85));
    scene.add(new THREE.AmbientLight(0xe0e3ea,.18));
    sun=new THREE.DirectionalLight(0xffd3a0,2.25);sun.castShadow=true;
    Object.assign(sun.shadow.camera,{left:-74,right:74,top:74,bottom:-74,near:28,far:330});
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias=-.00014;sun.shadow.normalBias=.09;
    scene.add(sun);scene.add(sun.target);
    const reflections = buildSky();
    buildSurfaceMaterials();
    buildWorld(terrainRidge(assets[2]));
    buildCar(geometry(assets[0]),geometry(assets[1]),reflections);
    applyRenderQuality();
    window.addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);renderDirty=true;});
  }
  const targetCamera = { position:null, look:null };
  function updateScene(delta) {
    car.position.set(state.x/100,.57,state.y/100);car.rotation.y=-state.yaw;
    carContact.position.set(car.position.x,.004,car.position.z);
    carContact.rotation.set(-Math.PI/2,0,car.rotation.y);
    const speed=Math.abs(state.speed);
    wheelSpin+=state.speed*delta/35;
    wheels.forEach(({pivot,wheel},index)=>{pivot.rotation.y=index<2?-state.steering*.42:0;wheel.rotation.z=-wheelSpin;});
    const forward=new THREE.Vector3(Math.cos(state.yaw),0,Math.sin(state.yaw));
    if(!targetCamera.position) {targetCamera.position=new THREE.Vector3();targetCamera.look=new THREE.Vector3();}
    const distance=cameraMode===0?7.2:cameraMode===1?10.5:-1.95;
    const height=cameraMode===0?3.05:cameraMode===1?6.05:.95;
    targetCamera.position.copy(car.position).addScaledVector(forward,-distance);targetCamera.position.y+=height;
    targetCamera.look.copy(car.position).addScaledVector(forward,cameraMode===2?40:7);targetCamera.look.y+=.6;
    camera.position.lerp(targetCamera.position,snapCamera?1:1-Math.exp(-9*delta));camera.lookAt(targetCamera.look);
    sky.position.copy(camera.position);
    const fov=70+speed/1500+(state.boosting?6:0);camera.fov+=(fov-camera.fov)*(1-Math.exp(-4*delta));camera.updateProjectionMatrix();
    updateSceneryVisibility();
    sun.position.set(car.position.x+sunDirection[0],sunDirection[1],car.position.z+sunDirection[2]);sun.target.position.copy(car.position);
    const gate=point((state.nextGate%16)*2*Math.PI/16);checkpointMarker.position.copy(gate);checkpointMarker.visible=state.started&&!state.finished;
    checkpointMarker.position.y=5+Math.sin(performance.now()*.002)*.4;
    snapCamera=false;
  }
  function updateHud() {
    const speed=Math.round(Math.abs(state.speed)*.036);
    $('speed').textContent=String(speed).padStart(3,'0');$('gear').textContent=state.speed<-10?'R':speed<1?'N':Math.min(6,Math.floor(Math.abs(state.speed)/1800)+1);
    $('car-name').textContent=names[state.carType];$('lap').innerHTML=`${state.lap} <em>/ 3</em>`;
    $('current-time').textContent=formatTime(state.lapTime);$('best-time').textContent=formatTime(state.bestLap);
    $('boost-fill').style.width=`${state.boost*100}%`;$('rpm-fill').style.width=`${Math.abs(state.speed)%1800/18}%`;
    $('checkpoint').textContent=`CHECKPOINT ${String(state.nextGate).padStart(2,'0')} / 16`;
    $('offroad').style.display=state.offroad&&state.started&&!state.finished&&!paused?'block':'none';
    const counting=state.started&&!state.finished&&!paused&&state.countdown>0;
    $('countdown').style.display=counting?'block':'none';$('countdown').textContent=Math.ceil(state.countdown);
    const message=performance.now()<transientUntil?transient:state.noticeTime>0?['','NEW PERSONAL BEST','LAP COMPLETE','RECOVERED AT LAST CHECKPOINT'][state.notice]:'';
    $('notice').textContent=message;$('notice').style.display=message?'block':'none';
    if(state.bestLap>0 && state.bestLap!==persistedBest) {
      persistedBest=state.bestLap;try{localStorage.setItem(bestKey,String(persistedBest));}catch{ /* Storage may be disabled. */ }
    }
    if(state.finished&&panel!=='results') {
      $('result-time').textContent=formatTime(state.raceTime);$('result-best').textContent=formatTime(state.bestLap);showPanel('results');clearInput();
    }
    const canvas=$('minimap'),ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
    ctx.clearRect(0,0,w,h);ctx.lineWidth=7;ctx.strokeStyle='#586d73';ctx.beginPath();ctx.ellipse(w/2,h/2,175,90,0,0,Math.PI*2);ctx.stroke();
    for(let i=0;i<16;i++) {const a=i*Math.PI*2/16;ctx.fillStyle='#9eb3b7';ctx.fillRect(w/2+175*Math.cos(a)-2,h/2+90*Math.sin(a)-2,4,4);}
    const a=(state.nextGate%16)*Math.PI*2/16;ctx.fillStyle='#ffc17e';ctx.fillRect(w/2+175*Math.cos(a)-5,h/2+90*Math.sin(a)-5,10,10);
    ctx.fillStyle='#83f4d9';ctx.beginPath();ctx.arc(w/2+state.x/40000*175,h/2+state.y/24000*90,6,0,Math.PI*2);ctx.fill();
  }
  function animate(now) {
    if(!ready)return;
    const elapsed=Math.max(0,(now-lastFrame)/1000), delta=Math.min(elapsed,1);lastFrame=now;
    const input=readInput();
    const previous=state;
    if (Net.racing && state.countdown > 0) {
      // A background tab can miss frames. Catch up the countdown without advancing driving physics.
      for (let remaining=Math.min(elapsed,state.countdown);remaining>0;remaining-=1) {
        api.vx_update(Math.min(remaining,1),0,0,0,0,0);
      }
    } else if (Net.racing && (paused || document.hidden)) api.vx_update(delta,0,0,0,0,0);
    else if (!paused) api.vx_update(delta,...input);
    const wasFinished=state.finished;state=readState();
    const remoteCarsMoved=Net.frame(now);
    if(state.started&&(!paused||Net.racing)&&!state.finished || renderDirty || snapCamera || wasFinished!==state.finished || remoteCarsMoved) {
      updateScene(delta);renderer.render(scene,camera);renderDirty=false;
    }
    updateHud();updateAudio(delta,input,previous);
    requestAnimationFrame(animate);
  }
  function fail(error) {
    ready=false;clearInput();
    Net.leave();
    try { audio?.dispose?.(); } catch { /* Audio is optional. */ }
    console.error('Velocity X startup failed:',error);showPanel('main-menu');
    $('drive-button').disabled=true;$('drive-button').textContent='UNABLE TO START';
    $('load-status').textContent=`${error.message} Reload to try again. Use a browser with WebAssembly and WebGL enabled.`;
  }
  async function fetchAsset(url,kind='json') {
    const response=await fetch(url,{signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error(`Could not load ${url} (${response.status}).`);
    return kind==='json'?response.json():response.arrayBuffer();
  }
  async function boot() {
    try {
      if(!window.THREE)throw new Error('The bundled 3D renderer could not load.');
      if(!window.WebAssembly)throw new Error('WebAssembly is unavailable.');
      const bytes=await fetchAsset('./wasm/velocityx.wasm','bytes');
      const result=await WebAssembly.instantiate(bytes,{wasi_snapshot_preview1:{proc_exit:code=>{throw new Error(`Racing engine exited (${code}).`);}}});
      api=result.instance.exports;memory=api.memory;api._initialize?.();
      if(api.vx_verify()!==0)throw new Error('The driving engine failed its integrity check.');
      $('load-status').textContent='Loading original coupe and Sunridge scenery…';
      const assets=await Promise.all(['SM_CoupeBody','SM_CoupeGlass','SM_Ridge'].map(name=>fetchAsset(`./assets/${name}.json`)));
      let best=0;try{best=Number(localStorage.getItem(bestKey))||0;}catch{ /* Private browsing can disable storage. */ }
      api.vx_reset(0,best);state=readState();persistedBest=state.bestLap;
      buildScene(assets);ready=true;bindInput();selectCar(0);updateScene(0);updateHud();renderer.render(scene,camera);
      $('drive-button').disabled=false;$('drive-button').textContent='ENTER / START YOUR ENGINE';
      $('load-status').textContent='Ready. Choose a car, then start your three-lap race.';
      // Read-only diagnostics for regression tests and browser troubleshooting.
      window.VelocityX=Object.freeze({engine:'WebAssembly',get ready(){return ready;},getState:()=>({...readState(),paused,cameraMode,quality}),getRenderInfo:()=>({calls:renderer.info.render.calls,triangles:renderer.info.render.triangles})});
      lastFrame=performance.now();requestAnimationFrame(animate);
    } catch(error) {fail(error);}
  }
  boot();
})();
