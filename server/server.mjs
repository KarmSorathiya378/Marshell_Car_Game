import { randomInt, randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';

const HOST = '127.0.0.1';
const CAPACITY = 5;
const COUNTDOWN = 3;
const CODE_CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function send(socket, frame) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
}

function broadcast(room, frame, except) {
  for (const socket of room.members.keys()) {
    if (socket !== except) send(socket, frame);
  }
}

function roster(room) {
  return Array.from(room.members.values(), ({ profile }) => profile);
}

function sendRoomState(room) {
  const frame = { type: 'room_state', players: roster(room) };
  if (room.countdownEndsAt !== undefined) {
    frame.countdown = Math.max(0, Math.ceil((room.countdownEndsAt - performance.now()) / 1000));
  }
  broadcast(room, frame);
}

function startCountdown(room) {
  room.countdownEndsAt = performance.now() + COUNTDOWN * 1000;
  broadcast(room, { type: 'game_start', countdown: COUNTDOWN });
  room.countdownTimer = setTimeout(() => {
    room.countdownEndsAt = 0;
    sendRoomState(room);
  }, COUNTDOWN * 1000);
}

function readSnapshot(frame) {
  const { x, y, yaw, speed, steering, boosting, lap, nextGate, finished, raceTime } = frame;
  if (![x, y, yaw, speed, steering, raceTime].every(Number.isFinite) ||
      raceTime < 0 || !Number.isSafeInteger(lap) || lap < 0 ||
      !Number.isSafeInteger(nextGate) || nextGate < 0 ||
      typeof boosting !== 'boolean' || typeof finished !== 'boolean') return;
  return { x, y, yaw, speed, steering, boosting, lap, nextGate, finished, raceTime };
}

function recordLapTime(player, raceTime) {
  if (player.lapStartedAt === undefined) return;
  const duration = raceTime - player.lapStartedAt;
  if (duration > 0) player.bestLap = Math.min(player.bestLap, duration);
}

function updateRace(room, player, snapshot) {
  if (room.countdownEndsAt !== 0 || player.finished) return;
  const { lap, raceTime, finished } = snapshot;
  if (raceTime < player.raceTime || lap < player.lap) return;

  // The v1 snapshot carries total time. Use observed lap changes as split times.
  if (lap > player.lap) {
    if (lap === player.lap + 1) recordLapTime(player, raceTime);
    player.lap = lap;
    player.lapStartedAt = raceTime;
  }
  player.raceTime = raceTime;
  if (!finished) return;

  recordLapTime(player, raceTime);
  player.finished = true;
  // Broadcast each finish once, in the order the server receives it.
  broadcast(room, {
    type: 'race_finished', playerId: player.profile.id, raceTime,
    bestLap: Number.isFinite(player.bestLap) ? player.bestLap : 0, lap,
  });
}

export function startServer(port = Number(process.env.PORT || 3000)) {
  const rooms = new Map();
  const server = new WebSocketServer({ host: HOST, port });

  server.on('connection', (socket) => {
    let room;

    function leave() {
      if (!room) return;
      const { profile } = room.members.get(socket);
      room.members.delete(socket);
      if (room.members.size === 0) {
        clearTimeout(room.countdownTimer);
        rooms.delete(room.code);
      } else {
        broadcast(room, { type: 'player_left', playerId: profile.id });
        // The first remaining member becomes host, and the roster preserves that order.
        sendRoomState(room);
      }
      room = undefined;
    }

    function join(frame) {
      const creating = frame.type === 'create_room';
      if (!creating && (typeof frame.roomCode !== 'string' || !/^[A-Z0-9]{5}$/.test(frame.roomCode))) return;
      if (!Number.isSafeInteger(frame.carType) || frame.carType < 0) return;
      const name = typeof frame.playerName === 'string' ? frame.playerName.trim() : '';
      if (!name) {
        send(socket, { type: 'room_error', code: 'BAD_NAME', message: 'Enter a player name.' });
        return;
      }

      let target;
      if (creating) {
        let code;
        do {
          code = Array.from({ length: 5 }, () => CODE_CHARACTERS[randomInt(CODE_CHARACTERS.length)]).join('');
        } while (rooms.has(code));
        target = { code, members: new Map() };
        rooms.set(code, target);
      } else {
        target = rooms.get(frame.roomCode);
        if (!target) {
          send(socket, { type: 'room_error', code: 'ROOM_NOT_FOUND', message: 'Room not found.' });
          return;
        }
        if (target !== room && target.members.size >= CAPACITY) {
          send(socket, { type: 'room_error', code: 'ROOM_FULL', message: 'Room is full.' });
          return;
        }
      }

      if (target !== room) {
        leave();
        room = target;
        const profile = { id: randomUUID(), name, carType: frame.carType, ready: true };
        room.members.set(socket, { profile, lap: 1, lapStartedAt: 0, raceTime: 0, bestLap: Infinity });
        sendJoined();
        broadcast(room, { type: 'player_joined', player: profile }, socket);
        if (room.members.size === 2 && room.countdownEndsAt === undefined) startCountdown(room);
        sendRoomState(room);
      } else {
        sendJoined();
        sendRoomState(room);
      }
    }

    function sendJoined() {
      const players = roster(room);
      send(socket, {
        type: 'room_joined', roomCode: room.code, playerId: room.members.get(socket).profile.id,
        hostId: players[0].id, players,
      });
    }

    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      let frame;
      try {
        frame = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return;

      switch (frame.type) {
        case 'create_room':
        case 'join_room':
          join(frame);
          break;
        case 'leave_room':
          leave();
          break;
        case 'update_player': {
          if (!room) return;
          const snapshot = readSnapshot(frame);
          if (!snapshot) return;
          const player = room.members.get(socket);
          broadcast(room, { type: 'player_update', playerId: player.profile.id, ...snapshot }, socket);
          updateRace(room, player, snapshot);
          break;
        }
      }
    });
    socket.on('error', () => socket.terminate());
    socket.on('close', leave);
  });

  return server;
}

if (import.meta.main) {
  const server = startServer();
  server.on('listening', () => console.log(`Velocity X: ws://${HOST}:${server.address().port}`));
}
