import React, { useState } from 'react';
import type { AppInstance, AppSettings, Page } from '../App.js';
import { aiProblem, removeRun, startRun, stopRun, useRuns } from '../capability-runs.js';
import Markdown from '../components/Markdown.js';
import ServerOffline from '../components/ServerOffline.js';
import { CAPABILITIES, type Capability } from '../tools-data';
import { ExportToolbar } from './Chat.js';

const GROUPS: { id: Capability['category'] | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'scan', label: 'Scan' },
  { id: 'review', label: 'Review' },
  { id: 'ops', label: 'Operations' },
  { id: 'docs', label: 'Document' },
  { id: 'build', label: 'Build' },
];

const words = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, ' ');

interface Props { settings: AppSettings; active?: AppInstance; serverOnline: boolean; onServerStarted: () => void; onNavigate: (page: Page) => void }

export default function Capabilities({ settings, active, serverOnline, onServerStarted, onNavigate }: Props): React.ReactElement {
  const runs = useRuns();
  const [group, setGroup] = useState<Capability['category'] | 'all'>('all');
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Capability | null>(null);
  const [args, setArgs] = useState<Record<string, string>>({});
  const [openRun, setOpenRun] = useState('');

  const problem = aiProblem(settings);
  const busy = runs.find(r => r.status === 'running');
  const shown = runs.find(r => r.id === openRun);
  const q = search.trim().toLowerCase();
  const list = CAPABILITIES.filter(c => (group === 'all' || c.category === group) && (!q || `${c.title} ${c.description}`.toLowerCase().includes(q)));
  const missing = chosen?.inputs.some(i => i.required && !args[i.name]?.trim()) ?? false;
  const readOnlyBuild = chosen?.category === 'build' && !active?.scriptingEnabled;

  function choose(cap: Capability) { setChosen(cap); setArgs({}); setOpenRun(''); }
  function run() {
    if (!chosen || !active) return;
    const given = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    void startRun(chosen, given, settings, active);
    setChosen(null);
  }

  return (
    <div style={{ maxWidth:1080 }}>
      <div className="page-header" style={{ marginBottom:16 }}>
        <div>
          <h2 className="page-title">AI Capabilities</h2>
          <div style={{ fontSize:'0.78rem', color:'var(--dim)', marginTop:2 }}>Ready-made scans, reviews and builds for {active?.name ?? 'your instance'}. What they read is sent to the AI you chose.</div>
        </div>
        <input className="input" aria-label="Search capabilities" placeholder="Search capabilities" value={search} onChange={e => setSearch(e.target.value)} style={{ width:220 }} />
      </div>

      {!serverOnline && <ServerOffline onStarted={onServerStarted} />}
      {problem && (
        <div className="card" style={{ padding:'14px 18px', marginBottom:20, display:'flex', alignItems:'center', gap:14 }}>
          <span style={{ flex:1, fontSize:'0.85rem', color:'var(--text2)' }}>{problem}</span>
          <button className="btn-primary" onClick={() => onNavigate('settings')}>Open Settings</button>
        </div>
      )}

      {busy && (
        <div className="card" style={{ padding:'14px 18px', marginBottom:20, display:'flex', alignItems:'center', gap:14 }}>
          <span className="spinner" style={{ width:16, height:16, borderWidth:2 }} />
          <div style={{ flex:1, minWidth:0, fontSize:'0.85rem' }}>
            <strong>{busy.title}</strong> is running. You can use other screens meanwhile.
            {busy.steps.length > 0 && <div style={{ color:'var(--dim)', fontSize:'0.76rem', marginTop:2 }}>{busy.steps.length} {busy.steps.length === 1 ? 'step' : 'steps'}, now {busy.steps.at(-1)}</div>}
          </div>
          <button className="btn-ghost" onClick={() => stopRun(busy.id)}>Stop</button>
        </div>
      )}

      {shown ? (
        <div className="card" style={{ padding:'18px 22px', marginBottom:24 }}>
          <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:12 }}>
            <div style={{ flex:1 }}>
              <strong>{shown.title}</strong>
              <div style={{ fontSize:'0.76rem', color:'var(--dim)' }}>{shown.instance}, {new Date(shown.startedAt).toLocaleString()}</div>
            </div>
            <button className="btn-ghost" onClick={() => setOpenRun('')}>Close</button>
          </div>
          {shown.report
            ? <><Markdown text={shown.report} /><div style={{ marginTop:16 }}><ExportToolbar text={shown.report} title={shown.title} /></div></>
            : <div style={{ color:'var(--red)', fontSize:'0.85rem' }}>{shown.error ?? 'Still running'}</div>}
        </div>
      ) : chosen ? (
        <form className="card" style={{ padding:'18px 22px', marginBottom:24 }} onSubmit={e => { e.preventDefault(); run(); }}>
          <strong>{chosen.title}</strong>
          <p style={{ fontSize:'0.85rem', color:'var(--text2)', margin:'4px 0 14px' }}>{chosen.description}</p>
          {chosen.inputs.map(i => (
            <label key={i.name} style={{ display:'block', marginBottom:12, fontSize:'0.82rem' }}>
              {words(i.name)}{!i.required && <span style={{ color:'var(--dim)' }}> (optional)</span>}
              <input className="input" value={args[i.name] ?? ''} onChange={e => setArgs(a => ({ ...a, [i.name]: e.target.value }))} style={{ marginTop:4 }} />
              <span style={{ color:'var(--dim)', fontSize:'0.75rem' }}>{i.description}</span>
            </label>
          ))}
          {readOnlyBuild && <p style={{ fontSize:'0.8rem', color:'var(--text2)', marginBottom:12 }}>This connection can't change scripts, so you'll get the design and the code to review. To let it build on the instance, allow script changes in Instances.</p>}
          <div style={{ display:'flex', gap:8 }}>
            <button type="submit" className="btn-primary" disabled={!serverOnline || !active || Boolean(problem) || Boolean(busy) || missing}>Run</button>
            <button type="button" className="btn-ghost" onClick={() => setChosen(null)}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginBottom:16 }}>
            {GROUPS.map(g => (
              <button key={g.id} aria-pressed={group === g.id} onClick={() => setGroup(g.id)} style={{
                padding:'5px 12px', borderRadius:20, fontSize:'0.8rem', border:'1px solid',
                borderColor: group === g.id ? 'var(--accent)' : 'var(--border2)',
                background: group === g.id ? 'var(--accent-bg)' : 'transparent',
                color: group === g.id ? 'var(--accent)' : 'var(--text2)', fontWeight: group === g.id ? 600 : 400,
              }}>
                {g.label} <span style={{ opacity:.7, marginLeft:2 }}>{g.id === 'all' ? CAPABILITIES.length : CAPABILITIES.filter(c => c.category === g.id).length}</span>
              </button>
            ))}
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(250px, 1fr))', gap:12, marginBottom:28 }}>
            {list.map(c => (
              <button key={c.name} className="card" onClick={() => choose(c)} style={{ padding:'14px 16px', textAlign:'left', color:'var(--text)', cursor:'pointer', display:'flex', flexDirection:'column', gap:6 }}>
                <strong style={{ fontSize:'0.9rem' }}>{c.title}</strong>
                <span style={{ fontSize:'0.79rem', color:'var(--text2)', lineHeight:1.45 }}>{c.description}</span>
              </button>
            ))}
            {list.length === 0 && <p style={{ color:'var(--dim)', fontSize:'0.85rem' }}>Nothing matches "{search}".</p>}
          </div>
        </>
      )}

      {runs.some(r => r.status !== 'running') && (
        <section>
          <h3 style={{ fontSize:'0.9rem', marginBottom:8 }}>Recent reports</h3>
          <div className="card" style={{ overflow:'hidden' }}>
            {runs.filter(r => r.status !== 'running').map((r, n) => (
              <div key={r.id} style={{ display:'flex', alignItems:'center', gap:10, padding:'0 12px 0 0', borderTop: n ? '1px solid var(--border)' : 'none' }}>
                <button onClick={() => { setChosen(null); setOpenRun(r.id); }} style={{ flex:1, display:'flex', alignItems:'center', gap:12, padding:'11px 16px', background:'none', border:'none', color:'var(--text)', textAlign:'left', cursor:'pointer', fontSize:'0.85rem' }}>
                  <span style={{ flex:1 }}>{r.title}</span>
                  {r.status === 'error' && <span className="badge-red">not finished</span>}
                  <span style={{ color:'var(--dim)', fontSize:'0.76rem' }}>{r.instance}, {new Date(r.startedAt).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'short' })}</span>
                </button>
                <button className="btn-ghost" aria-label={`Delete ${r.title}`} onClick={() => { removeRun(r.id); if (openRun === r.id) setOpenRun(''); }} style={{ fontSize:'0.75rem', padding:'4px 10px' }}>Delete</button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
