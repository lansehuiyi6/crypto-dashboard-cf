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
const common = { bundle: true, minify: true, outdir: path.join(out, 'static'), entryNames: '[name]-[hash]', metafile: true, logLevel: 'warning', target: ['es2022', 'safari16.4'] };
const js = await build({
  ...common, entryNames: 'app-[hash]', format: 'esm', charset: 'utf8',
  // 图表库（chart-lib.js）按需加载，单独一个文件；其余仍合成一个
  splitting: true, chunkNames: '[name]-[hash]',
  stdin: { contents: "import './app.js';\nimport './creator-live.js';", resolveDir: src, sourcefile: 'main.js' },
});
const css = await build({ ...common, charset: 'utf8', entryPoints: [path.join(src, 'style.css')] });
const nameOf = (r, ext) => `/static/${path.basename(Object.keys(r.metafile.outputs).find((f) => f.endsWith(ext) && !path.basename(f).startsWith('chart-lib')))}`;
const files = Object.keys(js.metafile.outputs).map((f) => path.basename(f)).sort();
if (files.length !== 2 || !files[0].startsWith('app-') || !files[1].startsWith('chart-lib-')) throw new Error(`打包结果和预期不同：${files}`);

let html = await readFile(path.join(src, 'index.html'), 'utf8');
const swap = (from, to) => {
  if (html.split(from).length !== 2) throw new Error(`index.html 里应该正好有一处：${from}`);
  html = html.replace(from, () => to);
};
// 刚发布的半分钟里，有的节点还没有新文件：隔 3 秒自动重开，最多 10 次
const retry = "var n=+sessionStorage.getItem('cd:retry')||0;if(n<10){sessionStorage.setItem('cd:retry',n+1);setTimeout(function(){location.reload()},3000)}";
const jsName = nameOf(js, '.js');
swap('<link rel="stylesheet" href="style.css">', `<link rel="stylesheet" href="${nameOf(css, '.css')}" onerror="${retry}">\n  <link rel="modulepreload" href="${jsName}">`);
swap('<script type="module" src="app.js"></script>', `<script type="module" src="${jsName}" onerror="${retry}" onload="sessionStorage.removeItem('cd:retry')"></script>`);
swap('  <script type="module" src="creator-live.js"></script>\n', '');
await writeFile(path.join(out, 'index.html'), html);
console.log(`打包完成 ${jsName}`);
