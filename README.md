# 台股本益比估值與企業財務診斷系統

> **TWSE PE/PB Valuation, Financial Diagnosis, Shareholding & Watchlist System (Node.js + TypeScript + Python yfinance)**

一套針對台灣上市股票（TWSE）打造的量化估值與財務診斷儀表板，整合證交所（TWSE）、公開資訊觀測站（MOPS iXBRL）、Yahoo Finance（`yfinance` 多執行緒批量抓價）與集保中心（TDCC）資料，並以本地 SQLite 持久化儲存與排程同步。

---

## 核心功能

- **雙軌估值（PE / PB）與 Tier 0–4 分級**：一般產業採用 8 步驟本益比倍數法，金融保險與建材營造業自動切換為股價淨值比（P/B）法；結合盈虧比（門檻 ≥ 1.5x）與財報檢核產出 Tier 0–4 分級。
- **未還原／還原權息雙軌河流圖**：估值區間與買賣價位嚴格使用未還原股價，同時保存還原權息參考價，河流圖可一鍵切換檢視長期含息趨勢。
- **情境敏感度試算**：即時調整成長率、淨利率、ROE、股利與倍數情境，呈現 3×3 矩陣並可送回後端複驗。
- **9 大財務診斷與規範分析**：涵蓋規模、成長性、現金流品質、杜邦 ROE、現金轉換循環（CCC）、審計意見與投資規範五節檢核，搭配同業中位數與 PR 分佈。
- **集保股權分散追蹤**：整合 TDCC 與歷史週報，檢視大戶／散戶單期變動、持股結構占比、千張大戶趨勢與同業對照。
- **純本地市場掃描與自選清單**：只讀本地資料庫進行全市場掃描，內建快速策略預設、欄位切換、CSV 匯出（含 UTF-8 BOM）與目標買價追蹤。
- **資料健檢與自動發布**：提供多維度缺漏健檢燈號、台北時間盤後排程，以及 GitHub Pages 嚴格品質門檻自動發布流程。

---

## 本機快速啟動

### 環境需求
- **Node.js 22.5+**（使用內建 `node:sqlite` 與 `node:test`）
- **Python 3.10+**（建議 3.11+，供 `yfinance` 批量抓價）

### 安裝與啟動
```bash
# 1. 安裝 Node.js 與 Python 依賴
npm install
pip install -r requirements.txt

# 2. 啟動開發伺服器（預設 http://127.0.0.1:3000）
npm run dev
```

### 常用指令

| 指令 | 說明 |
| :--- | :--- |
| `npm run dev` | 啟動開發伺服器（監聽 `0.0.0.0:3000`） |
| `npm test` | 執行全部自動化測試（12 支測試檔） |
| `npm run lint` | 執行 TypeScript 型別檢查 |
| `npm run build && npm start` | 編譯至 `dist/` 並啟動正式伺服器 |
| `npm run db:checkpoint` | 將 SQLite WAL 收斂回單一 `data/twstock.sqlite` 並匯出分片備份 |
| `npm run pages:publish -- --sync-mode=light --out=dist-pages/public/published` | 執行嚴格驗證並輸出靜態發布包（可加 `--skip-sync` 略過即時抓價） |

---

## 介面操作速查

本機連線後端時可使用全部功能；GitHub Pages 靜態站點偵測到發布資料包後會自動切換為**唯讀發布瀏覽模式**（停用同步與修改操作）。

- **個股估值**：輸入代號／名稱或透過產業下拉切換標的；可於河流圖右上角切換 **「未還原 / 還原權息」**、點擊 **「四大報表」** 查看 MOPS 季報、或按 **「追蹤」** 加入自選。
- **股權籌碼**：檢視當前標的之大股東、千張大戶、散戶比例與歷期變化，本機模式可按 **「更新籌碼」** 重新抓取。
- **市場掃描**：點擊 **「開始市場掃描」** 進行純本地評估；支援一鍵快速策略（**全部達標、滿分 Tier 4、Tier 3+、高盈虧比 ≥2x、高殖利率 ≥5%、高成長 ≥15%、只看自選股**）、**「精簡欄位 / 完整欄位」** 切換、**「重設篩選」** 與 **「匯出 CSV」**。
- **自選清單**：新增追蹤代號、目標買價與備註，現價低於目標買價時自動提示達標。
- **資料同步（右上角按鈕）**：開啟 **「市場資料同步與排程」** 彈窗，可檢視 **資料健檢燈號與缺漏明細（重新檢驗）**、切換盤後自動排程（本機預設台北時間 **15:15**），以及執行 **「立即同步今日行情」** 或 **「完整同步＋補齊財報」**。

---

## GitHub Pages 自動發布與部署教學

專案內建 `.github/workflows/daily-publish.yml`，會自動同步盤後資料、驗證覆蓋率並發布至 GitHub Pages：

1. **開啟儲存庫權限**（首次設定一次）：
   - 前往 `Settings > Actions > General > Workflow permissions`，勾選 **Read and write permissions**。
   - 前往 `Settings > Pages`，將 **Source** 設為 **GitHub Actions**。
2. **自動排程**：每個平日台北時間 **15:30**（`07:30 UTC`）自動執行，並依財報季動態調整同步策略；完成後會將最新 `data/twstock.sqlite` 寫回主分支。
3. **手動觸發**：進入儲存庫 **Actions** 分頁 → 選擇 **Daily Strict Market Publish (GitHub Pages)** → 點擊 **Run workflow**，可選擇：
   - `light`：日常更新當日行情與月營收（速度較快）。
   - `full`：完整同步公司資料、財報、股利與年度價量。
4. **嚴格品質保護機制**：若掃描後**缺漏超過 50 檔或比例超過 5%**，工作流程會自動中止本次 Pages 部署（保留既有站點內容），但仍會保存已補齊的 SQLite 進度供下次續跑。

---

## 資料保存與環境設定

- **免金鑰與免 `.env`**：本專案**不需要任何外部 API Key 或 `.env` 檔案**，所有資料來源皆透過公開端點取得。
- **可選環境變數**：僅需在自訂環境時指定：
  - `PORT`：HTTP 伺服器連接埠（預設 `3000`）。
  - `PYTHON_BIN`：指定執行 `yfinance` 的 Python 執行檔路徑。
- **資料庫與分片備份**：
  - `data/twstock.sqlite`：SQLite 主資料庫（由 `.gitignore` 保留追蹤，作為冷啟動與排程基準）。
  - `data/snapshot/`：自動同步的純文字 JSON 分片備份（`manifest.json` 與 `shard_*.json`）。
  - 若執行過 `npm run db:checkpoint`，WAL 變更會完整收斂回單一主資料庫檔。

---

## 專案目錄結構

```text
├── server.ts                         # Express 伺服器與 REST API
├── index.html                        # 單頁儀表板（4 大功能分頁與同步彈窗）
├── requirements.txt                  # Python 依賴（yfinance）
├── .github/workflows/
│   └── daily-publish.yml             # GitHub Actions 平日 15:30 自動發布排程
├── public/
│   ├── styles.css                    # 介面樣式表（黑橘主題與 RWD）
│   └── js/                           # 前端模組（核心、估值、財報、籌碼、掃描、自選）
├── scripts/                          # yfinance 批量抓價、嚴格 Pages 發布與 DB 維護腳本
├── src/                              # 資料庫、同步協調、估值／診斷／規範引擎、掃描與排程
├── tests/                            # 自動化測試套件（12 支 node:test）
└── data/                             # SQLite 主資料庫與純文字分片備份
```

---

## REST API 速查表

| 路徑 | 方法 | 說明 |
| :--- | :---: | :--- |
| `/api/health` | GET | 健康檢查、版本與同步狀態 |
| `/api/companies` / `/api/company/:stock_id` | GET | 上市公司清單／單一公司基本資料 |
| `/api/revenue/:stock_id` / `/api/eps/:stock_id` | GET | 月營收趨勢／季度 EPS |
| `/api/price/current/:stock_id` / `/api/price/annual/:stock_id` | GET | 最新股價／歷年未還原與還原權息均價 |
| `/api/pe_ratio/:stock_id` / `/api/dividend/:stock_id` | GET | 本益比殖利率／近 10 筆股利紀錄 |
| `/api/income/:stock_id` / `/api/balance/:stock_id` | GET | 損益表／資產負債表 |
| `/api/valuation/:stock_id` / `/api/valuation` | GET / POST | 個股估值與診斷／情境覆寫複驗 |
| `/api/mops/report/:stock_id` | GET | MOPS iXBRL 四大報表與審計意見 |
| `/api/shareholding/:stock_id` | GET | 集保股權分散與籌碼變動 |
| `/api/stock/sync/:stock_id` | ALL | 同步單一標的財報、股價與營收 |
| `/api/market/sync/start` / `status` / `stop` | POST / GET | 啟動、查詢、中止全市場批次同步 |
| `/api/workflow/status` | GET | 查詢統一工作流與批量抓價進度 |
| `/api/scan/start` / `status` / `full` / `export` | ALL / GET | 啟動掃描、篩選查詢、完整結果與 CSV 匯出 |
| `/api/watchlist` / `/api/watchlist/:stock_id` | GET / POST / DELETE | 自選清單查詢、新增／更新、移除 |
| `/api/data/health` | GET | 多維度資料健檢燈號與缺漏明細 |
| `/api/scheduler/status` / `/api/scheduler/config` | GET / POST | 查詢與調整盤後自動排程／手動觸發 |
| `/api/db/status` / `/api/db/sync` / `/api/db/snapshot` | GET / POST | 查詢資料庫狀態、觸發同步與立即匯出分片快照 |

---

## 授權條款

本專案採用 [MIT License](./LICENSE) 釋出。
