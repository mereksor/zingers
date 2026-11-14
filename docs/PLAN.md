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

- 3 to 10 players. First player to join is the VIP and starts the game from their phone.
- Answers and names accept any text. The only limits are length (80 and 12 characters).
- **Rounds 1 and 2:** each player gets 2 prompts. Every prompt goes to exactly 2 players
  (ring pairing, so nobody faces the same opponent twice in a round). 90s to answer.
- **Head-to-head voting:** for each prompt, everyone who did not write an answer votes.
  The two answers split `1000 x round` points by vote share. Winning every vote
  (with at least 2 voters) adds a clean-sweep bonus of `250 x round`.
  If one player left it blank, the other wins by forfeit (`500 x round`).
- **Final round, the Curveball:** one prompt, everyone answers, and each player gets a
  different secret word to sneak into their answer. Each player gets 3 votes to spread
  across other players' answers (stacking allowed). Each vote received = 300 points,
  or 150 if the answer dodged its secret word. Words are revealed with the results.
- Highest score wins. VIP can play again (back to lobby, new players can join).
- **Restart:** the big screen and the VIP's phone each have a two-step Restart button that
  returns everyone to the lobby from any point. Players can change their name in the lobby
  and after a game.
- **Narrator:** the big screen reads prompts, answers and results aloud using the browser's
  built-in voices (`client/src/narrator.ts`; the `VoiceEngine` interface is the place to plug
  in a neural voice model later).
- **Host controls:** the big screen has Skip (ends the current step early; the VIP can not
  skip from their phone yet, only restart) and, in the lobby, a remove button on each name.
- **Late joiners** can join a game in progress: they vote at once and get prompts from the
  next round. In the final round they get a ballot but no answer.
- **A/B labels** mark the two answers on the big screen and the phone. Final-round votes can
  be undone one at a time until the last player finishes.
- **Dropped phones:** a player who disconnects is waited for 12 seconds before the game moves
  on without them, so a locked screen or Wi-Fi blip does not end a vote early.

## Architecture

```
server/index.ts    Express + Socket.IO, room registry, broadcasts state per socket
server/game.ts     Game state machine (phases, timers, answers, votes)
server/scoring.ts  Pure scoring + pairing functions (unit tested)
server/prompts.ts  Loads prompts/prompts.json fresh each game
shared/types.ts    Types shared by server and client (socket events, state views)
client/src/        React app: /host = big screen, / = phone controller
prompts/prompts.json  Original prompt pack; {name} is replaced with a random player
prompts/words.json    Secret words for the Curveball round
client/src/sound.ts   Synthesized sound effects (Web Audio, no audio files)
scripts/bots.ts       Fake players: npm run bots -- CODE 10 start
```

The server is authoritative. It sends every socket a `PublicState` (what the big screen
shows) and each phone a `PrivateState` (its own prompts, whether it can vote). Authors stay
hidden until results. Players reconnect by an id stored in the phone's localStorage.

Phases: `lobby -> answering -> (voting -> matchupResult) x N -> roundScores -> round 2 ...
-> finalAnswering -> finalVoting -> finalResult -> gameOver`.

## Testing

- `npm test` runs the game-logic tests (scoring, pairing, a full 10-player game, content files).
- `ZINGERS_FAST=1 npm start` shortens the pauses between screens; with
  `npm run bots -- CODE 10 start` a whole game plays itself in about two minutes.
- `BOTS_LONG=1` makes every bot answer long, the worst case for the big-screen layout.

## Roadmap (ideas to build together)

1. A neural narrator voice (for example Kokoro running in the browser) behind `VoiceEngine`
2. Audience mode (players beyond 10 vote but don't answer)
3. Custom prompt packs picked in the lobby, and a prompt-writing screen
4. Settings in the lobby: timers, rounds, family-friendly filter
5. Pause, and removing a player mid-game
