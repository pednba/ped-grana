import { useEffect, useState } from 'react';
import { ImportSheet } from '@/screens/ImportSheet';

/** Arquivo que o app Android recebeu pelo "Compartilhar" (2.5): nome e conteúdo em base64. */
type Shared = { name: string; data: string };
type Bridge = { takeSharedFile?(): string; takeSharedFiles?(): string };

const toFile = (s: Shared) => {
  const bin = atob(s.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], s.name);
};

/** Todos os arquivos que esperam a página (app novo: o lote; app antigo: um por vez). */
function takeShared(): File[] {
  const bridge = (window as unknown as { PedAndroid?: Bridge }).PedAndroid;
  try {
    if (bridge?.takeSharedFiles) {
      const raw = bridge.takeSharedFiles();
      return raw ? (JSON.parse(raw) as Shared[]).map(toFile) : [];
    }
    const raw = bridge?.takeSharedFile?.();
    return raw ? [toFile(JSON.parse(raw) as Shared)] : [];
  } catch {
    return [];
  }
}

/** Abre a importação com as faturas ou extratos compartilhados de outro app, já na pré-visualização. */
export function SharedFileImport() {
  const [files, setFiles] = useState<File[] | null>(null);
  useEffect(() => {
    const check = () => {
      const f = takeShared();
      if (f.length) setFiles(f);
    };
    check();
    window.addEventListener('ped-share', check);
    return () => window.removeEventListener('ped-share', check);
  }, []);
  if (!files) return null;
  return (
    <ImportSheet
      key={files.map((f) => f.name + f.size).join('|')}
      initialFiles={files}
      onClose={() => setFiles(null)}
    />
  );
}
