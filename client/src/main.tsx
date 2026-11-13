import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Host } from './Host';
import { Player } from './Player';
// Bundled so the rounded typeface works offline and in every browser.
import '@fontsource-variable/nunito';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

// Two screens share one bundle: /host is the big screen, everything else is a phone.
const isHost = window.location.pathname.startsWith('/host');

createRoot(root).render(<StrictMode>{isHost ? <Host /> : <Player />}</StrictMode>);
