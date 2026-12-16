// The GitHub README shows animated SVG figures, which the Marketplace and vsce
// refuse. This writes out/README.md without them for `npm run package`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

let md = readFileSync('README.md', 'utf8');
// the hero block becomes a plain title
md = md.replace(/^<div align="center">[\s\S]*?<\/div>\s*---\s*/, '# Dilemma\n\n');
// figures
md = md.replace(/<p align="center">\s*<img [^>]*\.svg"[^>]*\/>\s*<\/p>\s*/g, '');
// heading icons: keep the anchor, drop the image
md = md.replace(/<a name="([^"]+)" href="#[^"]+"><img [^>]*\/><\/a> /g, '<a name="$1"></a>');
if (/\.svg/.test(md)) throw new Error('README still links an SVG');
mkdirSync('out', { recursive: true });
writeFileSync('out/README.md', md);
console.log('out/README.md');
