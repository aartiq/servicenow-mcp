import React, { useCallback, useEffect, useState } from 'react';
import type { AppInstance, Page } from '../App.js';
import { api } from '../api.js';
import ServerOffline from '../components/ServerOffline.js';
import { toolResultText } from './Chat.js';

interface UpdateSet { sys_id: string; name: string; state: string; description?: string; 'application.name'?: string; sys_updated_on: string; sys_updated_by: string }
interface Contents { change_count: number; changes: Array<{ sys_id: string; name: string; type: string; action: string; updated: string }> }

const STATES = [{ id: '', label: 'All' }, { id: 'in progress', label: 'In progress' }, { id: 'complete', label: 'Complete' }, { id: 'ignore', label: 'Ignored' }];
const PAGE = 50;

/** Run a tool and read the JSON it answers with. */
async function callJson<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const r = await api.executeTool(name, args);
  if (!r.success) throw new Error(r.error ?? 'The request failed');
  return JSON.parse(toolResultText(r.result)) as T;
}

interface Props { active?: AppInstance; serverOnline: boolean; onServerStarted: () => void; onNavigate: (page: Page) => void }

export default function UpdateSets({ active, serverOnline, onServerStarted, onNavigate }: Props): React.ReactElement {
  const [sets, setSets] = useState<UpdateSet[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [current, setCurrent] = useState('');
  const [state, setState] = useState('in progress');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState('');
  const [contents, setContents] = useState<Contents | null>(null);

  const canChange = Boolean(active?.scriptingEnabled);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const find = search.trim().replace(/\^/g, '');
      const [list, cur] = await Promise.all([
        callJson<{ update_sets: UpdateSet[]; has_more?: boolean }>('list_update_sets', { ...(state ? { state } : {}), query: `${find ? `nameLIKE${find}^` : ''}ORDERBYDESCsys_updated_on`, limit: PAGE }),
        callJson<{ current_update_set?: { sys_id?: string } | null }>('get_current_update_set', {}),
      ]);
      setSets(list.update_sets);
      setHasMore(Boolean(list.has_more));
      setCurrent(cur.current_update_set?.sys_id ?? '');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, [state, search]);

  useEffect(() => {
    if (!serverOnline) return;
    const t = setTimeout(() => { void load(); }, 300);
    return () => clearTimeout(t);
  }, [serverOnline, load]);

  async function change(tool: string, args: Record<string, unknown>, done: string) {
    setWorking(true);
    setError('');
    setNotice('');
    try { await callJson(tool, args); setNotice(done); await load(); return true; }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
    finally { setWorking(false); }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const ok = await change('create_update_set', { name: name.trim(), description: description.trim() || undefined }, `${name.trim()} is ready, and your changes now go into it.`);
    if (ok) { setName(''); setDescription(''); setCreating(false); }
  }

  async function show(id: string) {
    if (open === id) { setOpen(''); return; }
    setOpen(id);
    setContents(null);
    try { setContents(await callJson<Contents>('preview_update_set', { sys_id: id, limit: 100 })); }
    catch (e) { setOpen(''); setError(e instanceof Error ? e.message : String(e)); }
  }

  const th: React.CSSProperties = { padding:'8px 12px', fontSize:'0.75rem', color:'var(--dim)', textAlign:'left', borderBottom:'1px solid var(--border)', fontWeight:600 };
  const td: React.CSSProperties = { padding:'10px 12px', fontSize:'0.82rem', borderBottom:'1px solid var(--border)', verticalAlign:'top' };

  return (
    <div style={{ maxWidth:1080 }}>
      <div className="page-header" style={{ marginBottom:16 }}>
        <div>
          <h2 className="page-title">Update Sets</h2>
          <div style={{ fontSize:'0.78rem', color:'var(--dim)', marginTop:2 }}>The configuration changes captured on {active?.name ?? 'your instance'}</div>
        </div>
        <div style={{ display:'flex', gap:8 }}>
          <input className="input" aria-label="Search update sets" placeholder="Search by name" value={search} onChange={e => setSearch(e.target.value)} style={{ width:200 }} />
          <button className="btn-ghost" disabled={!serverOnline || loading} onClick={() => void load()}>Refresh</button>
          <button className="btn-primary" disabled={!serverOnline} onClick={() => setCreating(c => !c)}>New update set</button>
        </div>
      </div>

      {!serverOnline && <ServerOffline onStarted={onServerStarted} />}
      {error && <div className="card" role="alert" style={{ padding:'12px 16px', marginBottom:16, color:'var(--red)', fontSize:'0.85rem' }}>{error}</div>}
      {notice && <div className="card" role="status" style={{ padding:'12px 16px', marginBottom:16, color:'var(--green)', fontSize:'0.85rem' }}>{notice}</div>}

      {creating && (canChange ? (
        <form className="card" onSubmit={create} style={{ padding:'16px 18px', marginBottom:20 }}>
          <label style={{ display:'block', fontSize:'0.82rem', marginBottom:12 }}>Name
            <input className="input" value={name} maxLength={80} autoFocus onChange={e => setName(e.target.value)} style={{ marginTop:4 }} />
          </label>
          <label style={{ display:'block', fontSize:'0.82rem', marginBottom:14 }}>Description <span style={{ color:'var(--dim)' }}>(optional)</span>
            <input className="input" value={description} maxLength={400} onChange={e => setDescription(e.target.value)} style={{ marginTop:4 }} />
          </label>
          <button type="submit" className="btn-primary" disabled={!name.trim() || working}>{working ? 'Creating' : 'Create and use it'}</button>
        </form>
      ) : (
        <div className="card" style={{ padding:'14px 18px', marginBottom:20, display:'flex', alignItems:'center', gap:14 }}>
          <span style={{ flex:1, fontSize:'0.85rem', color:'var(--text2)' }}>This connection can't change update sets. Allow "Change scripts and update sets" for it in Instances.</span>
          <button className="btn-primary" onClick={() => onNavigate('instances')}>Open Instances</button>
        </div>
      ))}

      <div style={{ display:'flex', gap:6, marginBottom:14 }}>
        {STATES.map(s => (
          <button key={s.id} aria-pressed={state === s.id} onClick={() => setState(s.id)} style={{
            padding:'5px 12px', borderRadius:20, fontSize:'0.8rem', border:'1px solid',
            borderColor: state === s.id ? 'var(--accent)' : 'var(--border2)', background: state === s.id ? 'var(--accent-bg)' : 'transparent',
            color: state === s.id ? 'var(--accent)' : 'var(--text2)', fontWeight: state === s.id ? 600 : 400,
          }}>{s.label}</button>
        ))}
      </div>

      <div className="card" style={{ overflowX:'auto' }}>
        <table style={{ width:'100%', borderCollapse:'collapse' }}>
          <thead><tr><th style={th}>Name</th><th style={th}>State</th><th style={th}>Application</th><th style={th}>Updated</th><th style={th} aria-label="Actions" /></tr></thead>
          <tbody>
            {sets.map(s => (
              <React.Fragment key={s.sys_id}>
                <tr>
                  <td style={td}><strong>{s.name}</strong>{s.sys_id === current && <span className="badge-green" style={{ marginLeft:8 }}>in use</span>}
                    {s.description && <div style={{ color:'var(--dim)', fontSize:'0.76rem', marginTop:2 }}>{s.description.slice(0, 160)}</div>}</td>
                  <td style={{ ...td, whiteSpace:'nowrap' }}>{s.state}</td>
                  <td style={td}>{s['application.name'] || '-'}</td>
                  <td style={{ ...td, whiteSpace:'nowrap' }}>{s.sys_updated_on}<div style={{ color:'var(--dim)', fontSize:'0.76rem' }}>{s.sys_updated_by}</div></td>
                  <td style={{ ...td, whiteSpace:'nowrap', textAlign:'right' }}>
                    {canChange && s.state === 'in progress' && s.sys_id !== current && (
                      <button className="btn-ghost" disabled={working} style={{ fontSize:'0.76rem', padding:'4px 10px', marginRight:6 }} onClick={() => void change('switch_update_set', { sys_id: s.sys_id }, `Your changes now go into ${s.name}.`)}>Use this one</button>
                    )}
                    <button className="btn-ghost" aria-expanded={open === s.sys_id} style={{ fontSize:'0.76rem', padding:'4px 10px' }} onClick={() => void show(s.sys_id)}>{open === s.sys_id ? 'Hide changes' : 'View changes'}</button>
                  </td>
                </tr>
                {open === s.sys_id && (
                  <tr><td colSpan={5} style={{ ...td, background:'var(--surface2)' }}>
                    {!contents ? 'Loading' : contents.change_count === 0 ? 'Nothing captured yet.' : (
                      <>
                        <div style={{ marginBottom:6 }}>{contents.change_count} {contents.change_count === 1 ? 'change' : 'changes'}{contents.change_count > contents.changes.length && `, showing ${contents.changes.length}`}</div>
                        {contents.changes.map(c => (
                          <div key={c.sys_id} style={{ display:'flex', gap:12, padding:'3px 0', fontSize:'0.78rem' }}>
                            <span style={{ width:200, flexShrink:0 }}>{c.type}</span>
                            <span style={{ flex:1, color:'var(--text2)', overflowWrap:'anywhere' }}>{c.name}</span>
                            <span style={{ color:'var(--dim)' }}>{c.action === 'DELETE' ? 'deleted' : 'added or changed'}</span>
                          </div>
                        ))}
                      </>
                    )}
                  </td></tr>
                )}
              </React.Fragment>
            ))}
            {sets.length === 0 && <tr><td colSpan={5} style={{ ...td, color:'var(--dim)' }}>{loading ? 'Loading' : serverOnline ? 'No update sets here.' : 'Not connected.'}</td></tr>}
          </tbody>
        </table>
      </div>
      {hasMore && <p style={{ fontSize:'0.78rem', color:'var(--dim)', marginTop:8 }}>Showing the {PAGE} most recent. Search by name to find older ones.</p>}
    </div>
  );
}
