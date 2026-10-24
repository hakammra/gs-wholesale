import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';

const PageActiveContext = createContext(true);
export const useWorkspacePageActive = () => useContext(PageActiveContext);

// Mount only visited pages, then retain their component/DOM state while hidden.
// Keeping them in a stable keyed position preserves open dialogs and controls.
export default function WorkspacePages({ currentPage, renderPage }) {
  const [visited, setVisited] = useState([currentPage]);
  const rootRef = useRef(null);
  const scrollPositions = useRef(new Map());
  const pages = visited.includes(currentPage) ? visited : [...visited, currentPage];
  useLayoutEffect(() => {
    setVisited(previous => previous.includes(currentPage) ? previous : [...previous, currentPage]);
    const scrollElements = [document.scrollingElement, rootRef.current?.closest('main'), rootRef.current?.closest('.main-panel')].filter(Boolean);
    const saved = scrollPositions.current.get(currentPage) || [];
    scrollElements.forEach((element, index) => { element.scrollTop = saved[index] || 0; });
    const rememberScroll = () => scrollPositions.current.set(currentPage, scrollElements.map(element => element.scrollTop));
    scrollElements.forEach(element => element.addEventListener('scroll', rememberScroll));
    return () => { scrollElements.forEach(element => element.removeEventListener('scroll', rememberScroll)); };
  }, [currentPage]);

  return <div ref={rootRef} className="workspace-pages">
    {pages.map(page => <div key={page} hidden={page !== currentPage} className="workspace-page" aria-hidden={page !== currentPage}>
      <PageActiveContext.Provider value={page === currentPage}>
        {renderPage(page)}
      </PageActiveContext.Provider>
    </div>)}
  </div>;
}
