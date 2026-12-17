// Builds dist/preview.html: the whole site in one file, running on sample data
// in the browser (no server, nothing saved). Run: npm run preview
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const mod = (name, file) =>
  `__mods.${name} = (() => { const module = { exports: {} }; const require = () => ({}); ${read(file)}\n return module.exports; })();`;

const banner = '<div style="background:#fdf1eb;color:#7a3412;padding:6px 18px;font-size:13px">Preview with sample data. Changes you make here are not saved, and real insurer connections work only once the site runs on your server.</div>';

let html = read('public/index.html')
  .replace('<link rel="stylesheet" href="styles.css" />', () => `<meta name="claude:search" content="A construction insurance tracker for a general contractor. Track subcontractor certificates of insurance, project insurance requirements and compliance, and your own policies pulled from your insurer by API key. Looks like a construction project management tool with a dark top bar, side navigation and status badges.">\n<style>${read('public/styles.css')}</style>`)
  .replace('<div class="layout">', () => banner + '<div class="layout">')
  .replace(
    '<script src="app.js"></script>',
    () => `<script>const __mods = {};\n${mod('providers', 'lib/providers/index.js')}\n${mod('compliance', 'lib/compliance.js')}\n${read('preview/mock-api.js')}</script>\n<script>${read('public/app.js')}</script>`
  );

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/preview.html'), html);
console.log('Wrote dist/preview.html');
