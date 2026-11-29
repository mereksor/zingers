# Zingers - Game Plan

An original phone-controlled party game: everyone answers silly prompts, two answers go
head-to-head, and the room votes on the funnier one. It runs two ways: on your own laptop over
local Wi-Fi, or on a public host (see "Hosting it online").

## How it runs (on a laptop)

- Laptop runs `npm start` -> one Node server on port 3005.
- Laptop (or TV via HDMI) opens `http://localhost:3005/host` -> the shared "big screen".
- Phones open the LAN URL shown on the big screen (e.g. `http://192.168.1.20:3005`),
  enter the 4-letter room code and a name.
- On a laptop, everyone must be on the same Wi-Fi network.

## Game rules (v1)

- 3 to 10 players. First player to join is the VIP and starts the game from their phone.
- Answers and names accept any text. The only limits are length (80 and 12 characters).
- **Rounds 1 and 2:** each player gets 2 prompts. Every prompt goes to exactly 2 players
  (ring pairing, so nobody faces the same opponent twice in a round). 90s to answer.
- **Head-to-head voting:** for each prompt, everyone who did not write an answer votes.
  The two answers split `1000 x round` points by vote share. Winning every vote
  (with at least 2 voters) adds a clean-sweep bonus of `250 x round`.
  If one player left it blank, the other wins by forfeit (`500 x round`).
- **Final round:** one prompt, everyone answers, with a rule that changes from game to game
  (`shared/twist.ts`). Same Word: everyone must include one shared word. The Curveball: each
  player gets a different secret word. Three Words: exactly three words. Letter Ban: one
  letter is off limits. Rules are never enforced on input; an answer that breaks the rule
  earns 150 per vote instead of 300. The VIP picks the final round in the lobby, or leaves
  it on Surprise (random, never the same twice in a row).
- **Prompt packs:** one JSON file per pack in `prompts/packs/` (`name`, `description`,
  `mature`, `prompts`). General is the default; School, Food, Work and After Dark (18+) are
  themed. The VIP picks the pack in the lobby. Drop in a new file to add a pack, no restart.
- Highest score wins. VIP can play again (back to lobby, new players can join).
- **Restart:** the big screen and the VIP's phone each have a two-step Restart button that
  returns everyone to the lobby from any point. Players can change their name in the lobby
  and after a game.
- **Narrator:** the big screen reads prompts, answers and results aloud. The voice is Kokoro,
  an open-source model the server runs locally (`server/tts.ts`, British `bf_emma` by
  default; `ZINGERS_VOICE=bm_george npm start` picks another, `ZINGERS_NO_VOICE=1` turns it
  off). The model downloads once (about 90 MB). If it is not ready, the browser's built-in
  voice takes over.
- **Music:** original loops generated in code (`client/src/music.ts`) play in the lobby and
  during answer timers, and quieten while the narrator speaks.
- **Host controls:** the big screen has Skip (ends the current step early; the VIP has Skip
  and Restart on their phone too) and, in the lobby, a remove button on each name.
- **Keeping people out:** the big screen can lock the room (nobody new joins; players already
  in can come back) and remove a player at any time. A removed player's phone cannot rejoin
  with its old seat. Going back to the lobby unlocks the room.
- **Phones show results too** (each matchup, the scores, the final round), so someone playing
  from another room can follow. The join page has a short "How to play".
- **Late joiners** can join a game in progress: they vote at once and get prompts from the
  next round. In the final round they get a ballot but no answer.
- **A/B labels** mark the two answers on the big screen and the phone. Final-round votes can
  be undone one at a time until the last player finishes voting.
- **Dropped phones:** a player who disconnects is waited for 12 seconds before the game moves
  on without them, so a locked screen or Wi-Fi blip does not end a vote early.

## Architecture

```
server/index.ts    Express + Socket.IO, room registry, broadcasts state per socket
server/game.ts     Game state machine (phases, timers, answers, votes)
server/scoring.ts  Pure scoring + pairing functions (unit tested)
server/prompts.ts  Loads the packs in prompts/packs/ (list remembered for 3 seconds)
shared/types.ts    Types shared by server and client (socket events, state views)
client/src/        React app: /host = big screen, / = phone controller
prompts/packs/*.json  Prompt packs; {name} is replaced with a random player
prompts/words.json    Secret words for the Curveball round
client/src/sound.ts   Synthesized sound effects (Web Audio, no audio files)
scripts/bots.ts       Fake players: npm run bots -- CODE 10 start
```

The server is authoritative. It sends every socket a `PublicState` (what the big screen
shows) and each phone a `PrivateState` (its own prompts, whether it can vote). Authors stay
hidden until results. Players reconnect with a private token stored in the phone's localStorage.

Phases: `lobby -> answering -> (voting -> matchupResult) x N -> roundScores -> round 2 ...
-> finalAnswering -> finalVoting -> finalResult -> gameOver`.

## Hosting it online

The same code runs on a laptop or on the public internet. It switches to hosted mode when
`PUBLIC_URL` is set (Render and Fly.io set their own equivalent automatically):

- The QR code and join address use the public URL instead of the laptop's network address.
- The neural narrator is not loaded; the big screen uses the browser's voice.
- Limits apply: 200 rooms, 8 new rooms per address per 10 minutes, 40 messages per
  connection per 5 seconds. The room list used by the bot script is switched off.
- Host powers need a private key issued when the room is opened, so knowing a room code is
  not enough to control someone else's game. Players rejoin with a private token; the ids
  everyone can see are not accepted as proof of identity.
- An address that tries 40 wrong room codes in 5 minutes cannot join any room, right code or
  wrong, until the window passes. Players already in a game can still reconnect.
- Host keys are signed with `HOST_SECRET` (Render generates one), so after a restart a room
  code can only be reopened by the big screen that owned it.
- A dropped player's seat cannot be taken by typing their name (it still can at home).
- Visitor addresses for these limits come only from headers the hosting provider writes
  (Cloudflare on Render, Fly's own proxy). On another host, set `CLIENT_IP_HEADER`.
- Many games can run at once, each in its own room. Rooms live in memory, so a restart or
  an idle sleep ends games in progress, and the service must stay at one instance.

`render.yaml` deploys it to Render's free tier. Free instances sleep when idle; the big
screen pings `/api/health` every few minutes so a game in progress keeps it awake.

## Testing

- `npm run e2e` starts a throwaway server and plays whole games against it over real
  connections, checking about 70 behaviours. `npm run e2e -- hosted` does the same in
  hosted mode; `npm run e2e -- https://your.site` tests a live deployment.
- `npm test` runs the game-logic tests (scoring, pairing, a full 10-player game, content files).
- `ZINGERS_FAST=1 npm start` shortens the pauses between screens; with
  `npm run bots -- CODE 10 start` a whole game plays itself in about two minutes.
- `BOTS_LONG=1` makes every bot answer long, the worst case for the big-screen layout.

## Roadmap (ideas to build together)

1. Audience mode (players beyond 10 vote but don't answer)
2. A prompt-writing screen
3. Settings in the lobby: timers, rounds, family-friendly filter
4. Pause
