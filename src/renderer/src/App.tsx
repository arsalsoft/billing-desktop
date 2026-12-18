import { useEffect, useState } from 'react';
import type { AppInfo } from '../../shared/ipc';

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    window.shop.appInfo().then((i) => {
      setInfo(i);
      document.title = i.productName;
    });
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1>{info?.productName ?? ''}</h1>
      <p>Version {info?.version}</p>
    </main>
  );
}
