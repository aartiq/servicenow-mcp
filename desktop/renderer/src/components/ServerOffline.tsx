import React, { useState } from 'react';
import { api } from '../api.js';

/** Shown on screens that need the server, with the button that starts it. */
export default function ServerOffline({ onStarted }: { onStarted: () => void }): React.ReactElement {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  async function start() {
    setStarting(true);
    setError('');
    try {
      const r = await api.startServer();
      if (r.success) onStarted(); else setError(r.error ?? 'The server did not start');
    } finally { setStarting(false); }
  }

  return (
    <div className="card" style={{ padding:'14px 18px', marginBottom:20, display:'flex', alignItems:'center', gap:14 }}>
      <span style={{ flex:1, fontSize:'0.85rem', color: error ? 'var(--red)' : 'var(--text2)' }}>{error || 'Start the NowAIKit server to use this screen.'}</span>
      <button className="btn-primary" disabled={starting} onClick={start}>{starting ? 'Starting' : 'Start server'}</button>
    </div>
  );
}
