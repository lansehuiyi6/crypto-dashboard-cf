/**
 * 发布前打包：public/ 是源码，dist/ 是真正上线的文件（不进 git）。
 * 28 个小文件合成一个，名字带内容指纹，浏览器可以一直缓存；内容变了名字就变，不会用到旧的。
 * wrangler dev / deploy 会自动先跑这一步，见 wrangler.toml 的 [build]。
 */
import { build } from 'esbuild';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'public');
const out = path.join(root, 'dist');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const common = { bundle: true, minify: true, outdir: path.join(out, 'assets'), entryNames: '[name]-[hash]', metafile: true, logLevel: 'warning', target: ['es2022', 'safari16.4'] };
const js = await build({
  ...common, entryNames: 'app-[hash]', format: 'esm', charset: 'utf8',
  stdin: { contents: "import './app.js';\nimport './creator-live.js';", resolveDir: src, sourcefile: 'main.js' },
});
const css = await build({ ...common, charset: 'utf8', entryPoints: [path.join(src, 'style.css')] });
const nameOf = (r, ext) => `/assets/${path.basename(Object.keys(r.metafile.outputs).find((f) => f.endsWith(ext)))}`;

let html = await readFile(path.join(src, 'index.html'), 'utf8');
const swap = (from, to) => {
  if (html.split(from).length !== 2) throw new Error(`index.html 里应该正好有一处：${from}`);
  html = html.replace(from, () => to);
};
const jsName = nameOf(js, '.js');
swap('<link rel="stylesheet" href="style.css">', `<link rel="stylesheet" href="${nameOf(css, '.css')}">\n  <link rel="modulepreload" href="${jsName}">`);
swap('<script type="module" src="app.js"></script>', `<script type="module" src="${jsName}"></script>`);
swap('  <script type="module" src="creator-live.js"></script>\n', '');
await writeFile(path.join(out, 'index.html'), html);
await writeFile(path.join(out, '_headers'), '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n');
console.log(`打包完成 ${jsName}`);
