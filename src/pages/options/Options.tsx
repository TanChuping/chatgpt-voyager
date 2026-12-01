import React, { Suspense, lazy, useEffect, useState } from 'react';

import '@pages/options/Options.css';

import { LanguageProvider } from '../../contexts/LanguageContext';
import { LocalTransfer } from './LocalTransfer';

const LazyCloudSyncWorkbench = lazy(() => import('./CloudSyncWorkbench'));

function isCloudSyncHash(hash: string): boolean {
  return hash.trim().toLowerCase() === '#cloud-sync';
}

export default function Options() {
  const [cloudRoute, setCloudRoute] = useState(() => isCloudSyncHash(window.location.hash));
  const isReviewMode = new URLSearchParams(window.location.search).has('review');

  useEffect(() => {
    const syncHash = () => setCloudRoute(isCloudSyncHash(window.location.hash));
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  return (
    <LanguageProvider>
      {!isReviewMode && cloudRoute ? (
        <Suspense fallback={<main className="gv-transfer" />}>
          <LazyCloudSyncWorkbench />
        </Suspense>
      ) : (
        <LocalTransfer />
      )}
    </LanguageProvider>
  );
}
