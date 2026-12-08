import { useEffect, useState } from 'react';
import { ImportSheet } from '@/screens/ImportSheet';

/** Arquivo que o app Android recebeu pelo "Compartilhar" (2.5): JSON com nome e conteúdo em base64. */
type Shared = { name: string; data: string };

function takeShared(): File | null {
  const bridge = (window as unknown as { PedAndroid?: { takeSharedFile?(): string } }).PedAndroid;
  const raw = bridge?.takeSharedFile?.();
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Shared;
    const bin = atob(s.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], s.name);
  } catch {
    return null;
  }
}

/** Abre a importação com a fatura ou o extrato compartilhado de outro app, já na pré-visualização. */
export function SharedFileImport() {
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    const check = () => {
      const f = takeShared();
      if (f) setFile(f);
    };
    check();
    window.addEventListener('ped-share', check);
    return () => window.removeEventListener('ped-share', check);
  }, []);
  if (!file) return null;
  return <ImportSheet key={file.name + file.size} initialFile={file} onClose={() => setFile(null)} />;
}
