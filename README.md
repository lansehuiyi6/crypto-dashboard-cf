# Crypto Dashboard (Cloudflare + GitHub Actions)

原仓库 `../crypto-dashboard` 的云端版。本地 Node 项目保持不变。

**方案 2：** Cloudflare Cron 每小时叫醒一次 GitHub Actions 去扫描，Cloudflare Worker 只存结果、出页面。打开就能看，不必等 Worker 自己扫，也少挨 CoinGecko 对机房 IP 的 429。

线上地址：https://crypto-dashboard.lansehuiyi6.workers.dev

## 怎么跑起来

### 1. 部署 Worker（已做过可跳过）

```bash
cd crypto-dashboard-cf
npm install
npx wrangler login
npx wrangler secret put CRON_SECRET
# 粘贴一段随机密钥，例如: openssl rand -hex 32
npm run deploy
```

### 2. 推到 GitHub 并打开 Actions

本目录需要是一个 GitHub 仓库（可私有）。

```bash
cd crypto-dashboard-cf
git init
git add .
git commit -m "Cloudflare dashboard with GitHub Actions scan"
# 在 GitHub 网页新建空仓库后：
git remote add origin https://github.com/<你的用户名>/crypto-dashboard-cf.git
git branch -M main
git push -u origin main
```

在仓库 **Settings → Secrets and variables → Actions** 添加：

| Name | Value |
|------|--------|
| `WORKER_URL` | `https://crypto-dashboard.lansehuiyi6.workers.dev` |
| `CRON_SECRET` | 与 `wrangler secret put CRON_SECRET` 相同的那串密钥 |

打开 **Actions** 页，选 **Scan and push** → **Run workflow**。第一次建议手动跑一次，之后由 Cloudflare Cron 每小时触发（见下一节）。

#### 准时触发扫描

GitHub 自带的定时不保证准点，实测会隔 3～20 小时，所以改由 Worker 的 Cron 每小时调用 GitHub 接口启动扫描。扫描本身仍在 GitHub 上跑，不需要服务器。

1. GitHub → Settings → Developer settings → Fine-grained tokens，新建一个只选本仓库、权限只给 **Actions: Read and write** 的 token。
2. 存进 Worker，然后部署：

```bash
npx wrangler secret put GITHUB_DISPATCH_TOKEN
npm run deploy
```

到期前 14 天，页面顶部会提醒换新的，到期日由 GitHub 的响应自动带回，不用手填。到期后扫描会退回每 6 小时一次的备用定时，换新 token 即可。

一次扫描约 6 分钟，每小时一次每月约 4400 分钟：公开仓库的标准 Runner 免费，私有仓库会超过免费分钟数。不要调到 30 分钟以内，Cloudflare 免费档每天只能写 10 万行，一次扫描约写 2050 行。

### 3. 本机立刻推一版（可选）

不用等 Actions，也可以在自己电脑上扫一次：

```bash
export WORKER_URL=https://crypto-dashboard.lansehuiyi6.workers.dev
export CRON_SECRET='你的密钥'
npm run scan
```

## 数据流

```
Cloudflare Cron (每小时) → 触发 GitHub Actions
  → 拉 CoinGecko / ValueScan / 黄金
  → 算信号、写生命周期
  → POST /api/ingest  (Bearer CRON_SECRET)
Cloudflare Worker
  → Durable Object 存历史和快照
  → 页面只读缓存（价格、策略、信号）
```

打开页面 **不会** 再触发 Cloudflare 自己去扫。没跑过 Actions 时，信号区会显示「等待定时扫描」。

## 本地预览

```bash
npm run dev
# 另开终端
WORKER_URL=http://127.0.0.1:8787 CRON_SECRET=dev npm run scan
```

本地 `wrangler dev` 要把同一个 `CRON_SECRET` 写进 `.dev.vars`：

```
CRON_SECRET=dev
```

## 短线策略说明

EMA7/21/56、AlphaTrend（ATR）、布林带宽/%B、BOLL 中轴开仓，见 [docs/STRATEGIES.md](docs/STRATEGIES.md)。

## API

| 路径 | 说明 |
|------|------|
| `POST /api/ingest` | Actions 推送（需密钥） |
| `/api/coingecko/prices` | 优先读 Actions 快照 |
| `/api/gold/spot` | 优先读快照 |
| `/api/valuescan/*` | 优先读快照 |
| `/api/signals` | 读已发布信号 |
| `/api/market-signals` | 短线操作面板（支撑/阻力随现价生成） |
| `/api/ema-strategy` | 15m/1h EMA+AT+布林，4h/1d/1w 背景（页面优先浏览器直连；1m/5m 只在浏览器算） |
| `/api/trade-advice` | 输入 `btcusdt`，按开仓资格给超短线 做多/做空/等待 + 止盈止损。看字段 `advice` / `actionLabel`。`GET ?symbol=` / `GET /api/trade-advice/BTCUSDT` / `POST {symbol}`。K 线：Bybit → Bitget → Gate → OKX → 币安（合约优先，覆盖 IDOL 这类只有永续的新币） |
| `/api/hl-smart-money` | Hyperliquid 聪明钱快照：30 天利润榜前 300 的天平 + 每小时最多 3 条重磅异动。由定时扫描写入，不进共振 / 开仓资格 / 通知 |
| `/api/overview` | 总市值、BTC.D / ETH.D / USDT.D |

## 注意事项

- `CRON_SECRET` 不要提交进 Git。
- CoinGecko 免费接口仍可能 429；脚本会重试。失败时页面继续显示上一份快照。
- 改完 Worker 代码后：`npm run deploy`。只改扫描脚本：push 到 GitHub 即可。
