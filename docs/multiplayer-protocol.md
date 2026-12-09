PROTOCOL (v1) — implement exactly:
Transport: WebSocket, JSON text frames. Local dev URL `ws://127.0.0.1:3000`, overridable via `window.VX_WS_URL`.
ClientServer frames: `create_room {playerName, carType}`; `join_room {roomCode, playerName, carType}` (room codes are 5 uppercase alphanumeric); `update_player {x, y, yaw, speed, steering, boosting, lap, nextGate, finished, raceTime}` sent at ~12–15 Hz while racing; `leave_room {}`.
ServerClient frames: `room_joined {roomCode, playerId, hostId, players:[{id,name,carType,ready}]}`; `room_state {players, countdown?}`; `player_joined {player}`; `player_left {playerId}`; `game_start {countdown:3}`; `player_update {playerId, ...snapshot}`; `race_finished {playerId, raceTime, bestLap, lap}`; `room_error {code, message}` (codes: ROOM_NOT_FOUND / ROOM_FULL / BAD_NAME).

SERVER RULES:
- Capacity: max 5 players per room. A 6th join  `ROOM_FULL`.
- Server is authoritative for membership, countdown, and finish order. Physics stays client-side.
- Host leave promotes the oldest remaining player to host.
- Destroy the room when it becomes empty.
- Relay `player_update` snapshots to the other members of the room only (not back to the sender).
- Drop malformed frames silently.
