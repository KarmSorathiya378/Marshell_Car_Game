import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { WebSocket } from 'ws';
import { startServer } from './server.mjs';

const server = startServer(0);
await once(server, 'listening');
const url = `ws://127.0.0.1:${server.address().port}`;
const sockets = [];
const timeout = AbortSignal.timeout(10_000);

async function connect() {
  const socket = new WebSocket(url);
  sockets.push(socket);
  const inbox = on(socket, 'message', { signal: timeout, close: ['close'] });
  await once(socket, 'open', { signal: timeout });
  return {
    socket,
    send: (type, fields = {}) => socket.send(JSON.stringify({ type, ...fields })),
    async waitFor(type, matches = () => true) {
      while (true) {
        const { done, value } = await inbox.next();
        assert.ok(!done, `Socket closed while waiting for ${type}`);
        const frame = JSON.parse(value[0].toString());
        if (frame.type === type && matches(frame)) return frame;
      }
    },
  };
}

try {
  const host = await connect();
  host.send('create_room', { playerName: 'Host', carType: 0 });
  const created = await host.waitFor('room_joined');
  const { roomCode, playerId: hostId } = created;
  assert.match(roomCode, /^[A-Z0-9]{5}$/);
  assert.equal(created.hostId, hostId);
  assert.deepEqual(created.players, [{ id: hostId, name: 'Host', carType: 0, ready: true }]);
  console.log('PASS create_room returns room_joined with the host and player list');

  const guest = await connect();
  guest.send('join_room', { roomCode, playerName: 'Guest', carType: 1 });
  const joined = await guest.waitFor('room_joined');
  assert.equal(joined.roomCode, roomCode);
  assert.equal(joined.hostId, hostId);
  const guestProfile = { id: joined.playerId, name: 'Guest', carType: 1, ready: true };
  assert.deepEqual(joined.players, [...created.players, guestProfile]);
  assert.deepEqual(await host.waitFor('player_joined'), { type: 'player_joined', player: guestProfile });
  console.log('PASS second client joins the same room and the host receives player_joined');

  const start = { type: 'game_start', countdown: 3 };
  assert.deepEqual(await host.waitFor('game_start'), start);
  assert.deepEqual(await guest.waitFor('game_start'), start);

  for (let number = 3; number <= 5; number++) {
    const racer = await connect();
    racer.send('join_room', { roomCode, playerName: `Racer ${number}`, carType: 2 });
    assert.equal((await racer.waitFor('room_joined')).players.length, number);
  }
  const sixth = await connect();
  sixth.send('join_room', { roomCode, playerName: 'Sixth', carType: 0 });
  assert.equal((await sixth.waitFor('room_error')).code, 'ROOM_FULL');
  console.log('PASS sixth client receives ROOM_FULL');

  const racing = await guest.waitFor('room_state', ({ countdown }) => countdown === 0);
  assert.equal(racing.players.length, 5);
  console.log('PASS room countdown starts at three and ends at zero');

  const hostUpdates = [];
  host.socket.on('message', (data) => {
    const frame = JSON.parse(data.toString());
    if (frame.type === 'player_update') hostUpdates.push(frame);
  });
  const snapshot = {
    x: 1, y: 2, yaw: 0.5, speed: 120, steering: -0.2, boosting: true,
    lap: 1, nextGate: 2, finished: false, raceTime: 1,
  };
  host.send('update_player', snapshot);
  assert.deepEqual(await guest.waitFor('player_update'), { type: 'player_update', playerId: hostId, ...snapshot });

  host.send('update_player', { ...snapshot, lap: 2, raceTime: 21 });
  host.send('update_player', { ...snapshot, lap: 3, raceTime: 41.5 });
  const finalSnapshot = { ...snapshot, lap: 3, nextGate: 1, finished: true, raceTime: 63 };
  host.send('update_player', finalSnapshot);
  const finish = {
    type: 'race_finished', playerId: hostId, raceTime: 63, bestLap: 20.5, lap: 3,
  };
  assert.deepEqual(await host.waitFor('race_finished'), finish);
  assert.deepEqual(hostUpdates, []);
  console.log('PASS player_update relays the snapshot to the guest without echoing it to the sender');

  assert.deepEqual(await guest.waitFor('race_finished'), finish);
  host.send('update_player', finalSnapshot);
  host.send('join_room', { roomCode, playerName: 'Host', carType: 0 });
  await host.waitFor('room_joined');
  guest.send('update_player', { ...snapshot, finished: true, raceTime: 65 });
  assert.equal((await guest.waitFor('race_finished')).playerId, guestProfile.id);
  console.log('PASS race_finished broadcasts to both clients once per racer in finish order');

  host.send('leave_room');
  assert.equal((await guest.waitFor('player_left')).playerId, hostId);
  guest.send('join_room', { roomCode, playerName: 'Guest', carType: 1 });
  assert.equal((await guest.waitFor('room_joined')).hostId, guestProfile.id);
  console.log('PASS the oldest remaining player becomes host');
} finally {
  for (const socket of sockets) socket.terminate();
  const closed = once(server, 'close');
  server.close();
  await closed;
}
