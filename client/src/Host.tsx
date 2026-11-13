import QRCode from 'qrcode';
import { useEffect, useState, type ReactElement } from 'react';
import type { PlayerView, PublicState } from '../../shared/types';
import { socket, useGameConnection, useSecondsLeft } from './socket';

const HOST_CODE_KEY = 'zingers-host-code';
const NO_ANSWER = '(no answer)';

function nameOf(players: PlayerView[], id: string | null): string {
  return players.find((p) => p.id === id)?.name ?? '???';
}

function Timer({ seconds }: { seconds: number | null }): ReactElement | null {
  if (seconds === null) return null;
  return <div className={`timer ${seconds <= 10 ? 'timer-low' : ''}`}>{seconds}</div>;
}

function PlayerChips({ players, showDone }: { players: PlayerView[]; showDone: boolean }): ReactElement {
  return (
    <ul className="chips">
      {players.map((p) => (
        <li key={p.id} className={`chip ${showDone && p.done ? 'chip-done' : ''} ${p.connected ? '' : 'chip-away'}`}>
          {p.name}
          {p.isVip && !showDone ? <span className="chip-tag">VIP</span> : null}
        </li>
      ))}
    </ul>
  );
}

function Scoreboard({ players }: { players: PlayerView[] }): ReactElement {
  const ranked = [...players].sort((a, b) => b.score - a.score);
  return (
    <ol className="scoreboard">
      {ranked.map((p, i) => (
        <li key={p.id}>
          <span className="rank">{i + 1}</span>
          <span className="score-name">{p.name}</span>
          <span className="score-points">{p.score.toLocaleString()}</span>
        </li>
      ))}
    </ol>
  );
}

function JoinQr({ url }: { url: string }): ReactElement | null {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { margin: 1, width: 480, color: { dark: '#1b1440', light: '#fff8e7' } })
      .then((dataUrl) => {
        if (!cancelled) setSrc(dataUrl);
      })
      // The typed address and code are still on screen, so a failed QR is not fatal.
      .catch(() => setSrc(null));
    return () => {
      cancelled = true;
    };
  }, [url]);

  return src ? <img className="qr" src={src} alt="QR code to join this room" /> : null;
}

function Lobby({ state }: { state: PublicState }): ReactElement {
  const missing = state.minPlayers - state.players.length;
  const vip = state.players.find((p) => p.isVip);
  return (
    <div className="stage">
      <h1 className="logo">Zingers</h1>
      <p className="lead">
        Scan to join, or go to <strong>{state.joinUrl.replace('http://', '')}</strong>
      </p>
      <div className="join-row">
        <JoinQr url={`${state.joinUrl}/?code=${state.code}`} />
        <div className="room-code" aria-label="Room code">
          {state.code}
        </div>
      </div>
      <PlayerChips players={state.players} showDone={false} />
      <p className="hint">
        {missing > 0
          ? `Waiting for ${missing} more player${missing === 1 ? '' : 's'} (${state.minPlayers} to ${state.maxPlayers})`
          : `${vip?.name ?? 'The VIP'} can start the game from their phone`}
      </p>
    </div>
  );
}

function Matchup({ state }: { state: PublicState }): ReactElement | null {
  const matchup = state.matchup;
  if (!matchup) return null;
  const revealed = state.phase === 'matchupResult';
  return (
    <div className="stage">
      <p className="eyebrow">
        Round {state.round} - Matchup {matchup.index + 1} of {matchup.total}
      </p>
      <h2 className="prompt">{matchup.prompt}</h2>
      <div className="versus">
        {matchup.answers.map((answer, i) => (
          <div
            key={i}
            className={`answer-card answer-${i} ${revealed && (answer.points ?? 0) > (matchup.answers[1 - i]?.points ?? 0) ? 'answer-win' : ''}`}
          >
            <p className="answer-text">{answer.text || NO_ANSWER}</p>
            {revealed ? (
              <div className="answer-meta">
                <span className="answer-author">{nameOf(state.players, answer.authorId)}</span>
                <span className="answer-points">+{(answer.points ?? 0).toLocaleString()}</span>
                {matchup.forfeit ? null : (
                  <span className="answer-votes">
                    {answer.votes} vote{answer.votes === 1 ? '' : 's'}
                    {answer.voterIds?.length ? `: ${answer.voterIds.map((id) => nameOf(state.players, id)).join(', ')}` : ''}
                  </span>
                )}
                {matchup.sweepIndex === i ? <span className="badge">Clean sweep!</span> : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <p className="hint">
        {revealed ? (matchup.forfeit ? 'Win by forfeit' : '') : 'Vote for your favorite on your phone'}
      </p>
    </div>
  );
}

function FinalRound({ state }: { state: PublicState }): ReactElement | null {
  const final = state.final;
  if (!final) return null;
  const revealed = state.phase === 'finalResult';
  const answers = revealed ? [...final.answers].sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0)) : final.answers;
  return (
    <div className="stage">
      <p className="eyebrow">Final round - everyone answers</p>
      <h2 className="prompt">{final.prompt}</h2>
      {state.phase === 'finalAnswering' ? (
        <>
          <p className="hint">Answer on your phone</p>
          <PlayerChips players={state.players} showDone />
        </>
      ) : (
        <>
          <div className="final-grid">
            {answers.map((answer) => (
              <div key={answer.key} className="answer-card final-card">
                <p className="answer-text">{answer.text || NO_ANSWER}</p>
                {revealed ? (
                  <div className="answer-meta">
                    <span className="answer-author">{nameOf(state.players, answer.authorId)}</span>
                    <span className="answer-points">+{(answer.points ?? 0).toLocaleString()}</span>
                    <span className="answer-votes">
                      {answer.votes} vote{answer.votes === 1 ? '' : 's'}
                    </span>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          {revealed ? null : <p className="hint">You have 3 votes. Spread them or stack them.</p>}
        </>
      )}
    </div>
  );
}

function Screen({ state }: { state: PublicState }): ReactElement | null {
  switch (state.phase) {
    case 'lobby':
      return <Lobby state={state} />;
    case 'answering':
      return (
        <div className="stage">
          <p className="eyebrow">Round {state.round}</p>
          <h2 className="prompt">Answer the prompts on your phone</h2>
          <p className="hint">Names light up as answers come in</p>
          <PlayerChips players={state.players} showDone />
        </div>
      );
    case 'voting':
    case 'matchupResult':
      return <Matchup state={state} />;
    case 'roundScores':
      return (
        <div className="stage">
          <p className="eyebrow">After round {state.round}</p>
          <h2 className="prompt">Scores</h2>
          <Scoreboard players={state.players} />
        </div>
      );
    case 'finalAnswering':
    case 'finalVoting':
    case 'finalResult':
      return <FinalRound state={state} />;
    case 'gameOver': {
      const winner = [...state.players].sort((a, b) => b.score - a.score)[0];
      return (
        <div className="stage">
          <p className="eyebrow">Game over</p>
          <h2 className="prompt">{winner ? `${winner.name} wins!` : 'Nobody wins'}</h2>
          <Scoreboard players={state.players} />
          <p className="hint">The VIP can start a new game from their phone</p>
        </div>
      );
    }
  }
}

export function Host(): ReactElement {
  const { state, connected } = useGameConnection();
  const seconds = useSecondsLeft(state);

  useEffect(() => {
    // Runs on every (re)connect so a server restart or wifi blip re-attaches the screen.
    const claimRoom = (): void => {
      socket.emit('host:create', sessionStorage.getItem(HOST_CODE_KEY), (code) => {
        sessionStorage.setItem(HOST_CODE_KEY, code);
      });
    };
    socket.on('connect', claimRoom);
    if (socket.connected) claimRoom();
    return () => {
      socket.off('connect', claimRoom);
    };
  }, []);

  return (
    <main className="host">
      {state && state.phase !== 'lobby' ? (
        <header className="host-bar">
          <span className="host-brand">Zingers</span>
          <span className="host-code">Room {state.code}</span>
        </header>
      ) : null}
      {state && state.phase !== 'lobby' && state.phase !== 'gameOver' ? <Timer seconds={seconds} /> : null}
      {state ? <Screen state={state} /> : <p className="hint">Setting up the room...</p>}
      {connected ? null : <div className="offline">Reconnecting...</div>}
    </main>
  );
}
