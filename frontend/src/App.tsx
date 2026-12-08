import { useEffect, useState } from 'react';
import { CompetitorList } from './components/CompetitorList';
import { CompetitorTimeline } from './components/CompetitorTimeline';

function readCompetitorFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/competitors\/([^/]+)$/);
  if (!match?.[1]) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function App() {
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    readCompetitorFromPath(window.location.pathname),
  );

  useEffect(() => {
    const handlePopState = () => {
      setSelectedId(readCompetitorFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  function navigateToCompetitor(id: string): void {
    window.history.pushState(null, '', `/competitors/${encodeURIComponent(id)}`);
    setSelectedId(id);
  }

  function navigateToList(): void {
    window.history.pushState(null, '', '/');
    setSelectedId(null);
  }

  return (
    <main className="container">
      <h1 className="app-title">CompetitorPulse</h1>
      {selectedId ? (
        <CompetitorTimeline competitorId={selectedId} onBack={navigateToList} />
      ) : (
        <CompetitorList onSelectCompetitor={navigateToCompetitor} />
      )}
    </main>
  );
}
