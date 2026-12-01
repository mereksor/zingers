# Zingers: product requirements

Status: built, live, and finished for now. Section 13 lists what is left. This document describes what Zingers is, who it is for, and how it
behaves. The README covers how to run it.

## 1. Problem

A group of friends wants a quick, funny game for a night in. The good ones cost money, need
an install on a console or laptop, and ship with fixed content. Zingers is a free, open-source
alternative that needs nothing but a web browser: one shared screen and everyone's own phone.

## 2. Goals and non-goals

Goals:

- A stranger can go from a link to playing in under a minute, with no account and no install.
- 3 to 10 players, one game in about 15 minutes.
- Works two ways from the same code: on your own computer for friends in the room, and on a
  public address for friends anywhere.
- Survives real phones: locked screens, dropped Wi-Fi, mistaken taps.
- Players can write anything. Only length is limited.

Non-goals:

- Accounts, profiles, saved history or leaderboards across games.
- Moderation or filtering of what players type. The room polices itself.
- Photo or custom avatar uploads.
- Games that survive a server restart.
- More than one server instance. Rooms live in memory.

## 3. Terms

These words mean one thing each throughout the project.

| Term | Meaning |
|---|---|
| Big screen | The shared view at `/host`, shown on a TV or laptop. It opens the room. |
| Phone | A player's own device at `/`. It is the controller. |
| Player | Someone who joined a room with a name and an avatar. |
| VIP | The first player in the room. Starts the game and picks its settings. |
| Room | One game session, found by a 4-letter room code. |
| Local mode | The server runs on your own computer (`npm start`). Phones join over the same Wi-Fi. |
| Hosted mode | The server runs on a public address. Extra limits and protections switch on. |
| Matchup | One prompt and the two answers competing on it. |
| Final round | The last round: one prompt, everyone answers, with a rule. |
| Rule | The final round's twist, such as "exactly three words". |
| Prompt pack | A themed set of prompts the VIP picks in the lobby. |

"Host" is avoided on purpose, because it could mean the big screen, the computer or the
hosting company.

## 4. Who it is for

- **The organiser** opens the big screen, shares the code, and wants it to just work.
- **Players** join from a phone and want to be funny, not to learn an interface.
- **Remote players** join from another place and follow along on their phone alone.
- **Tinkerers** fork the project to add their own prompt packs or run their own copy.

## 5. How a game goes

1. The organiser opens the big screen. It shows a room code, a join address and a QR code.
2. Players join on their phones with the code, a name and an avatar.
3. The VIP picks a prompt pack and a final round, then starts the game.
4. **Rounds 1 and 2.** Each player answers 2 prompts in 90 seconds. Every prompt goes to
   exactly 2 players.
5. **Voting.** Each matchup is shown in turn. Everyone except the two authors votes. Authors
   are revealed with the result.
6. **Final round.** One prompt for everyone, with a rule. Each player has 3 votes to spread
   across the answers.
7. The winner is shown. The VIP can play again with the same room.

Steps in order: lobby, answering, voting and result for each matchup, round scores, the same
again for round 2, final answering, final voting, final result, game over.

## 6. Requirements

### 6.1 Joining

- A room code is 4 letters. A name is up to 12 characters of any text.
- Each player has one of 12 doodle avatars, unique within the room. A player may pick a free
  one when joining; otherwise one is given at random. There are no uploads.
- Names and avatars can be changed in the lobby and after a game, not during one.
- The avatar appears next to the player's name everywhere: lobby, answer cards, the list of
  who voted for what, scoreboards and the phone.
- Someone who joins mid-game votes straight away and gets prompts from the next round.

### 6.2 Answering and voting

- An answer is up to 80 characters of any text. Whatever is typed when the timer ends is sent.
- Nobody votes on their own matchup, and nobody votes twice.
- The two answers are labelled A and B on the big screen and the phone.
- Final-round votes can be undone one at a time until voting closes.

### 6.3 Scoring

| Case | Points |
|---|---|
| Matchup | 1,000 x round number, split by share of the votes |
| Clean sweep (every vote, at least 2 voters) | plus 250 x round number |
| Opponent left it blank | 500 x round number |
| Final round, rule followed | 300 per vote |
| Final round, rule broken | 150 per vote |

### 6.4 Final round rules

The rule is never enforced while typing. Breaking it only halves the points.

| Rule | What it asks |
|---|---|
| Same Word | Everyone must include one shared word. |
| The Curveball | Each player must include their own secret word. |
| Three Words | The answer is exactly three words. |
| Letter Ban | One letter is off limits. |

The VIP picks one or leaves it on Surprise, which never repeats the previous game's rule.

### 6.5 Prompt packs

General (the default, 200 prompts), School, Food, Work, and Adult (marked 18+). Each pack is
one JSON file in `prompts/packs/` with `name`, `description`, `mature` and `prompts`. Adding
a file adds a pack. All prompts are original.

### 6.6 Running the room

- **Skip** ends the current step early. On the big screen and the VIP's phone.
- **Restart** returns everyone to the lobby after a second tap to confirm. Same two places.
- **Lock** stops new players joining. Players already in can still come back.
- **Remove** takes a player out at any time. Their phone cannot reclaim the seat.
- Returning to the lobby unlocks the room.

### 6.7 Staying connected

- A player who drops is waited for 12 seconds before the game moves on without them.
- A phone that reopens the page is put back in its seat automatically.
- A tap that does not reach the server says so and repairs the connection.
- The big screen and phones ask the device not to sleep during a game.
- Phones show every result and scoreboard, so a remote player never needs the big screen.

### 6.8 Sound

- **Narrator.** The big screen reads prompts, answers and results aloud. In local mode it uses
  Kokoro, an open-source voice model run on your computer (British voice `bf_emma` by default,
  about 90 MB, downloaded once). In hosted mode, or if the model is not ready, it uses the
  browser's built-in voice.
- **Music and effects.** Original, generated in code. No audio files. Music quietens while
  the narrator speaks. Voice, music and effects each have their own switch.

## 7. Local mode and hosted mode

| | Local mode | Hosted mode |
|---|---|---|
| Starts with | `npm start` | `PUBLIC_URL` set, or deployed to Render |
| Join address | The computer's Wi-Fi address | The public address |
| Narrator | Neural voice | Browser voice |
| Rooms at once | Many | Many, up to 200 |
| Limits below | Off | On |
| Reclaim a dropped seat by typing the same name | Yes | No |

Limits in hosted mode:

| Limit | Value |
|---|---|
| Rooms open | 200 |
| New rooms | 8 per address per 10 minutes, 40 per minute overall |
| Wrong room codes | 40 per address per 5 minutes, then no new joins until it passes |
| Messages | 40 per connection per 5 seconds, 2,000 per address per 5 seconds |
| Connections | 300 per address |

Rooms live in memory. A restart, a redeploy or the free tier going to sleep ends every game
in progress. The big screen pings the server during a game to keep it awake.

## 8. Security and privacy

- **No accounts and no stored data.** Names, answers and scores exist in memory for the life
  of the room and are never written to disk or sent to anyone else.
- **Controlling a room** needs a private key given to the big screen that opened it. In
  hosted mode the key is signed with `HOST_SECRET`, so a room code alone is not enough.
- **Being a player** needs a private token kept on that phone. The player ids everyone can
  see are not accepted as proof.
- **Authors are hidden** from every device until the result is shown.
- **Browser protections:** a content security policy, no framing by other sites, and HTTPS
  enforced in hosted mode.
- **No secrets in the repository.** The only secret, `HOST_SECRET`, is generated by Render.
- **Not provided:** content moderation or an age check. The Adult pack is labelled 18+ and
  must be chosen by the VIP. A removed player can join again as a new player unless the room
  is locked.

Security problems should be reported privately through the repository's Security tab.

## 9. How it is built

The server owns the game. It sends every device the public state of the room, and sends each
phone a private state with its own prompts and votes. Clients only display state and send
actions.

```
server/index.ts       Web server, rooms, limits, hosted mode
server/game.ts        The game: steps, timers, answers, votes
server/scoring.ts     Scoring and pairing
server/prompts.ts     Loads prompt packs and secret words
server/tts.ts         The neural narrator voice
server/game.test.ts   Unit tests
shared/types.ts       Messages and state shared by server and client
shared/twist.ts       Final round rules
shared/avatars.ts     The list of avatars
client/src/Host.tsx   Big screen
client/src/Player.tsx Phone
client/src/avatars.tsx  The doodles and the picker
client/src/narrator.ts, music.ts, sound.ts  Voice, music, effects
client/src/socket.ts, wake.ts, mood.ts      Connection, screen wake, background colours
prompts/packs/*.json  Prompt packs
prompts/words.json    Words for the final round
scripts/e2e.ts        End-to-end test
scripts/bots.ts       Fake players for trying it alone
render.yaml           Render deployment
```

Stack: Node, Express, Socket.IO, React, Vite, TypeScript.

## 10. Decisions and alternatives

| Decision | Alternative considered | Why |
|---|---|---|
| Rooms in memory | A database | No data to protect, nothing to run or pay for. Cost: a restart ends games. |
| No accounts | Sign-in | Joining must take seconds. A private token on the phone is enough for one game. |
| No input filter | A word filter | Friends set their own tone, and filters fail in both directions. |
| Rules not enforced | Reject answers that break the rule | Breaking the rule on purpose is part of the joke. Half points is the cost. |
| Fixed set of doodles | Photo or custom avatars | No uploads means nothing to store, moderate or leak. |
| Neural voice in local mode only | Run it on the hosted server | The free hosting tier has too little memory. |
| Sound generated in code | Audio files | Nothing to license or download. |

## 11. Risks and known limits

| Risk | Effect | Handling |
|---|---|---|
| Server restarts or sleeps | Games in progress end | Stated on the join page. The big screen keeps the server awake during a game. |
| Free tier wakes slowly | First visit can wait up to a minute | Accepted for a free service. |
| Unwanted player joins by guessing a code | Disruption | Lock, Remove, and the wrong-code limit. |
| Offensive content | Players see it | No moderation by design. Stated in the README. |
| Three players | One voter per matchup, so results are all or nothing | Works, but 4 or more is better. |
| Big-screen tab is closed | Nobody can use its controls | Reopening the page on the same device reclaims the room. The VIP can still skip and restart. |
| One open advisory in a library used by the neural voice | Local mode only | Tracked. Not loaded in hosted mode. |

## 12. Testing

- `npm test`: unit tests for scoring, pairing, full games, avatars and every prompt pack.
- `npm run e2e`: starts a throwaway server and plays whole games over real connections.
  `npm run e2e -- hosted` does the same in hosted mode. `npm run e2e -- https://your.site`
  tests a live copy.
- `ZINGERS_FAST=1 npm start` with `npm run bots -- CODE 10 start` plays a full game alone in
  about two minutes. `BOTS_LONG=1` makes every bot answer long, the hardest case for layout.

Not covered by automated tests: how screens look, how audio sounds, and real phones.

## 13. To do

Not built:

1. Audience mode: people beyond 10 who vote but do not answer.
2. A screen for writing your own prompts.
3. Lobby settings for timers and number of rounds.
4. Pause.

Not yet checked:

1. A full game on real phones and a real TV, including how the avatars read from a distance.
2. How the narrator, music and effects sound in a room.
3. That Render passes each visitor's address (the server log line "Visitor addresses are read
   from" says which header it uses).
4. Avatars in the final round stay small because the cards are tight. Revisit if they are
   hard to read.
