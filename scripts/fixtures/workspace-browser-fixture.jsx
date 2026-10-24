import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '../../src/context/AuthContext.jsx';
import { useWorkspaceState } from '../../src/hooks/useWorkspaceState.js';
import WorkspacePages, { useWorkspacePageActive } from '../../src/components/layout/WorkspacePages.jsx';

window.pageMounts = {};
window.postCount = 0;
function Form({ name }) {
  const [search, setSearch] = useWorkspaceState(name + ':search', '');
  const [cost, setCost] = useWorkspaceState(name + ':cost', '');
  const active = useWorkspacePageActive();
  useEffect(() => { window.pageMounts[name] = (window.pageMounts[name] || 0) + 1; }, []);
  useEffect(() => {
    if (!active || name !== 'pos') return;
    const handler = event => { if (event.key === 'F12') window.postCount++; };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [active, name]);
  return <section data-form={name}><label>Search<input data-testid={name + '-search'} value={search} onChange={e => setSearch(e.target.value)} /></label>
    <label>Cost<input data-testid={name + '-cost'} value={cost} onChange={e => setCost(e.target.value)} /></label></section>;
}
function App() {
  const auth = useAuth();
  const [page, setPage] = useState('transit');
  if (auth.loading || auth.staffLoading) return <div>Loading</div>;
  if (!auth.user) return <div>Signed out</div>;
  if (!auth.activeStaff) return <div>PIN required</div>;
  return <main><nav>{['transit', 'sales', 'pos'].map(name => <button key={name} onClick={() => setPage(name)}>{name}</button>)}</nav>
    <button onClick={auth.logout}>Sign out</button>
    <WorkspacePages key={auth.user.id + ':' + auth.activeStaff.id} currentPage={page} renderPage={name => <Form name={name} />} /></main>;
}
createRoot(document.getElementById('root')).render(<AuthProvider><App /></AuthProvider>);
