// Dá ao "PED Grana.exe" (o electron.exe renomeado) o nome, a descrição e o ícone do app. Sem isso o
// Windows mostra "Electron" e o ícone do Electron no Menu Iniciar, na barra de tarefas e em
// "Adicionados recentemente". Roda no build (Linux), sem wine: resedit edita os recursos do executável.
// Uso: node desktop-exe-meta.mjs <exe> <versão> <logo.svg> <saída.ico> <pasta com resedit>
import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [exePath, version, svgPath, icoPath, toolsDir] = process.argv.slice(2);
const require = createRequire(join(toolsDir, 'node_modules', 'x.js'));
const ResEdit = require('resedit');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { Resvg } = createRequire(join(root, 'apps', 'web', 'package.json'))('@resvg/resvg-js');

// Ícone: o logo em vários tamanhos, cada um como PNG dentro do .ico (aceito desde o Windows Vista).
const svg = readFileSync(svgPath);
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map((s) => new Resvg(svg, { fitTo: { mode: 'width', value: s } }).render().asPng());
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  header.writeUInt8(s >= 256 ? 0 : s, e);
  header.writeUInt8(s >= 256 ? 0 : s, e + 1);
  header.writeUInt16LE(1, e + 4); // planos
  header.writeUInt16LE(32, e + 6); // bits
  header.writeUInt32LE(pngs[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
const ico = Buffer.concat([header, ...pngs]);
writeFileSync(icoPath, ico);

const exe = ResEdit.NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);
const iconFile = ResEdit.Data.IconFile.from(ico);
for (const group of ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)) {
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    group.id,
    group.lang,
    iconFile.icons.map((i) => i.data),
  );
}
const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const [major, minor, patch] = version.split('.').map(Number);
for (const lang of vi.getAllLanguagesForStringValues()) {
  vi.setStringValues(lang, {
    FileDescription: 'PED Grana',
    ProductName: 'PED Grana',
    CompanyName: 'PED Grana',
    OriginalFilename: 'PED Grana.exe',
    InternalName: 'PED Grana',
    LegalCopyright: 'PED Grana',
    FileVersion: version,
    ProductVersion: version,
  });
}
vi.setFileVersion(major, minor, patch, 0);
vi.setProductVersion(major, minor, patch, 0);
vi.outputToResourceEntries(res.entries);
res.outputResource(exe);
writeFileSync(exePath, Buffer.from(exe.generate()));
