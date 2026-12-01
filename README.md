# Zingers

A party game for 3 to 10 people. Everyone answers silly prompts on their phone, two answers
go head to head on a shared screen, and the room votes for the funnier one.

**Play now:** open [zingers.onrender.com/host](https://zingers.onrender.com/host) on a TV or
laptop, then have everyone join at [zingers.onrender.com](https://zingers.onrender.com) with the
code on the screen. No app and no account. The free server sleeps when idle, so the first load
can take up to a minute.

## How to play

1. One person opens the big screen. Everyone else joins on their phone with the 4-letter code,
   a name and one of twelve doodle avatars.
2. The first player in picks a prompt pack and starts the game.
3. Rounds 1 and 2: your phone gives you two prompts. Type the funniest answer you can.
4. Each prompt shows two answers. Everyone who did not write one votes, and the two answers
   split the points by vote share. Round 2 is worth double.
5. The final round has a twist that changes each game: everyone must use the same word, or a
   secret word each, or exactly three words, or avoid one letter. Most points wins.

Prompt packs: General, School, Food, Work, and Adult (18+).

## Run it on your own laptop

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
git clone https://github.com/mereksor/zingers.git
cd zingers
npm install
npm start
```

Open `http://localhost:3005/host` on the laptop. Phones on the same Wi-Fi scan the QR code it
shows. The laptop version also has a neural narrator voice, which downloads a model of about
90 MB the first time.

To try it alone, open the big screen and add bots:

```bash
npm run bots -- 5 start
```

## Make it yours

- **Prompts:** each pack is a JSON file in `prompts/packs/`. Edit one or copy it to add a pack.
  Write `{name}` in a prompt to drop in a random player's name.
- **Final-round words:** `prompts/words.json`.
- **Scoring and timers:** `server/scoring.ts` and the top of `server/game.ts`.

## Host your own copy

`render.yaml` deploys it to [Render](https://render.com) on the free tier: New, Blueprint, pick
your fork. Rooms live in memory on one instance, so a restart ends games in progress.
`docs/PRD.md` has the details.

## Privacy and safety

- No accounts, ads, analytics or cookies. Nothing a player types is saved: names and answers
  live in server memory for the length of the game.
- A phone stores a random code in its browser so it can rejoin. The server uses network
  addresses only for rate limits, in memory.
- Names and answers are written by players and are **not moderated**. They are shown to the
  room and read aloud. The big screen can lock the room and remove a player.
- The Adult pack contains adult humour and is marked 18+.
- Room codes are short on purpose. Lock the room if you do not want others joining.

Found a security problem? Please report it privately from the repository's Security tab
("Report a vulnerability") rather than in a public issue.

## Tests

```bash
npm test                 # game rules and content
npm run e2e              # plays whole games against a throwaway server
npm run e2e -- hosted    # the same, in public-hosting mode
```

## Status

Finished for now and working. Ideas that are not built (audience mode, writing your own
prompts in the game, timer settings, pause) are listed at the end of `docs/PRD.md`. Issues and
forks are welcome.

## Credits and license

Code, prompts and music are original and released under the [MIT License](LICENSE). The
optional narrator voice is [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0) and
the typeface is [Nunito](https://fonts.google.com/specimen/Nunito) (SIL Open Font License).
Zingers is an independent hobby project and is not affiliated with any other party game.
