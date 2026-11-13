# Zingers - Game Plan

An original phone-controlled party game: everyone answers silly prompts, two answers go
head-to-head, and the room votes on the funnier one. Hosted on your own laptop over local Wi-Fi.

## How it runs

- Laptop runs `npm start` -> one Node server on port 3005.
- Laptop (or TV via HDMI) opens `http://localhost:3005/host` -> the shared "big screen".
- Phones open the LAN URL shown on the big screen (e.g. `http://192.168.1.20:3005`),
  enter the 4-letter room code and a name.
- Everyone must be on the same Wi-Fi network.

## Game rules (v1)

- 3 to 8 players. First player to join is the VIP and starts the game from their phone.
- **Rounds 1 and 2:** each player gets 2 prompts. Every prompt goes to exactly 2 players
  (ring pairing, so nobody faces the same opponent twice in a round). 90s to answer.
- **Head-to-head voting:** for each prompt, everyone who did not write an answer votes.
  The two answers split `1000 x round` points by vote share. Winning every vote
  (with at least 2 voters) adds a clean-sweep bonus of `250 x round`.
  If one player left it blank, the other wins by forfeit (`500 x round`).
- **Final round:** one prompt, everyone answers. Each player gets 3 votes to spread
  across other players' answers (stacking allowed). Each vote received = 300 points.
- Highest score wins. VIP can play again (back to lobby, new players can join).

## Architecture

```
server/index.ts    Express + Socket.IO, room registry, broadcasts state per socket
server/game.ts     Game state machine (phases, timers, answers, votes)
server/scoring.ts  Pure scoring + pairing functions (unit tested)
server/prompts.ts  Loads prompts/prompts.json fresh each game
shared/types.ts    Types shared by server and client (socket events, state views)
client/src/        React app: /host = big screen, / = phone controller
prompts/prompts.json  Original prompt pack; {name} is replaced with a random player
```

The server is authoritative. It sends every socket a `PublicState` (what the big screen
shows) and each phone a `PrivateState` (its own prompts, whether it can vote). Authors stay
hidden until results. Players reconnect by an id stored in the phone's localStorage.

Phases: `lobby -> answering -> (voting -> matchupResult) x N -> roundScores -> round 2 ...
-> finalAnswering -> finalVoting -> finalResult -> gameOver`.

## Roadmap (ideas to build together)

1. Audience mode (players beyond 8 vote but don't answer)
2. Sound effects and a host "announcer" with text-to-speech
3. Custom prompt packs picked in the lobby, and a prompt-writing screen
4. Settings in the lobby: timers, rounds, family-friendly filter
5. Animations on the big screen (vote bars filling, sweep celebration)
6. QR code on the lobby screen for joining
