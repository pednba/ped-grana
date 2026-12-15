// Gera os ícones PNG do PWA a partir de docs/brand/logo.svg. Rodar com `pnpm --filter @ped/web icons`.
import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync } from 'node:fs';

const logo = readFileSync(new URL('../../../docs/brand/logo.svg', import.meta.url), 'utf8');
const out = (name) => new URL(`../public/${name}`, import.meta.url);
const render = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();

writeFileSync(out('icon-192.png'), render(logo, 192));
writeFileSync(out('icon-512.png'), render(logo, 512));
writeFileSync(out('apple-touch-icon.png'), render(logo, 180));
// Maskable: fundo cheio e a moeda dentro da zona segura (80%).
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#0F5D4B"/><g transform="translate(4 4)">${logo
  .replace(/^<svg[^>]*>/, '')
  .replace('</svg>', '')}</g></svg>`;
writeFileSync(out('icon-maskable-512.png'), render(maskable, 512));
