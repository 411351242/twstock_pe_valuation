# 台股本益比估值與企業財務診斷系統

> **TWSE PE/PB Valuation, Financial Diagnosis, Shareholding & Watchlist System (Node.js + TypeScript)**

本專案是一套針對台灣證券市場（TWSE）打造的基本面量化估值與財務診斷系統，串接台灣證券交易所（TWSE OpenAPI）、公開資訊觀測站（MOPS iXBRL）與集保中心（TDCC OpenData / 歷史週報）資料，並以本地 SQLite（`node:sqlite` WAL 模式）持久化快取與排程同步。

---

## 核心功能與架構

- **雙軌估值引擎（PE / PB）**：
  - 一般產業採用 **8 步驟本益比價格倍數法**（季節性營收年化、近 4 季 / 近 2 季平均淨利率、盈虧比計算與 Tier 0–3 分級）。
  - 金融保險業（17）與建材營造業（14）自動切換為 **股價淨值比（P/B）倍數法**，依據每股淨值（BVPS）、永續 ROE 與盈餘留存率推估合理價格區間。
- **情境敏感度試算（Scenario Simulator）**：
  - 支援前端即時調整成長率、淨利率、ROE、股利與倍數情境，呈現 3×3 敏感度矩陣，並可透過 `POST /api/valuation` 送回後端複驗。
- **9 大財務診斷指標與動態產業基準**：
  - 涵蓋公司規模門檻、獲利成長爆發力、CFO/FCF 正向安全、現金流含金量比率、現金流公司類型矩陣、盈餘品質 GAP、現金轉換循環（CCC）、會計師審計意見與盈虧比安全邊際；產業基準動態計算全市場同業中位數。
- **集保股權分散與籌碼追蹤**：
  - 整合 TDCC OpenData（6 小時記憶體快取）與 `twsthr.info` 歷史週報備援抓取，提供四大族群單期變動、大股東增減、最新持股結構占比、千張大戶趨勢、多期異動對比、集保分級明細與同產業個股切換對照。
- **全市場掃描、篩選與 CSV 匯出**：
  - 結合版次化 SQLite `scan_cache` 與非阻塞 Chunking 掃描 1,000+ 檔標的，支援最低盈虧比、產業別、Tier 0–3 評級、PE/PB 模式、成長率與關鍵字篩選，並支援防公式注入的 UTF-8 BOM CSV 匯出。
- **自選觀察清單與分層盤後排程**：
  - 提供 `watchlist` SQLite 持久化 CRUD 與目標買價追蹤，並內建台北時間每日盤後（預設 15:15）分層自動同步排程。
  - **盤後即時行情鏈**：優先抓取證交所 RWD 即時盤後端點（`www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d`），自動於異常或延遲時備援切換至 OpenAPI 與 `STOCK_DAY_ALL`，日常輕量同步可在數秒內完成。

---

## 專案目錄結構

```text
├── server.ts                  # Express 伺服器、輸入驗證與 REST API 端點
├── index.html                 # 單頁式儀表板入口（黑橘視覺介面與 4 大功能分頁）
├── public/
│   ├── styles.css             # 儀表板樣式表（黑橘主題配色與 RWD 響應式版面）
│   └── js/
│       ├── core.js            # 分頁切換、搜尋自動補全、產業下拉聯動與共用工具
│       ├── valuation.js       # PE/PB 估值主圖表（Chart.js + Canvas 備援）與情境試算器
│       ├── financials.js      # 9 大財務診斷卡片圖表與 MOPS 四大報表彈窗
│       ├── shareholding.js    # 集保四大族群籌碼圖表、明細表與同產業個股切換對照
│       ├── scanner.js         # 全市場掃描輪詢、篩選排序、資料庫狀態與自動排程控制
│       └── watchlist.js       # 自選觀察清單 CRUD、目標買價警示與即時估值對照
├── src/
│   ├── db.ts                  # node:sqlite WAL 資料庫管理、行情/財報快取與觀察清單
│   ├── store.ts               # 記憶體資料集、MOPS YTD 還原、動態同業基準與 TWSE 同步
│   ├── httpClient.ts          # Host 併發限流器、429 Cooldown 與指數退避重試工具
│   ├── valuationEngine.ts     # PE（8 步驟）/ PB 雙軌估值與情境覆寫引擎
│   ├── financialEvaluator.ts  # 9 大財務指標診斷、現金流矩陣與杜邦 ROE 拆解
│   ├── scanner.ts             # 全市場合作式多工掃描器、快取分桶與 CSV 匯出格式化
│   ├── mopsFetcher.ts         # MOPS t164sb01 iXBRL 損益/資負/現金流量表與審計意見解析
│   ├── mopsSync.ts            # 個股即時同步（含單檔併發去重）與全市場背景批次同步
│   ├── shareholding.ts        # TDCC OpenData（6h 快取）與 twsthr.info 週報整合
│   └── scheduler.ts           # 台北時間盤後自動排程器與過期資料自動補抓
├── tests/                     # 自動化單元與 API 整合測試 (node:test)
└── data/
    └── market_cache.sqlite    # SQLite WAL 持久化資料庫
```

---

## 開發、測試與建置指令

需要 **Node.js 22.5+**（內建 `node:sqlite` 與 `node:test`，目前於 Node.js `v22.24.0` 驗證）：

```bash
# 安裝依賴
npm install

# 啟動開發伺服器（監聽 0.0.0.0:3000，本機可開啟 http://127.0.0.1:3000）
npm run dev

# 執行自動化測試套件
npm test

# TypeScript 型別檢查
npm run lint

# 編譯建置至 dist/ 並啟動生產伺服器
npm run build
npm start
```

---

## REST API 端點總覽

| 路徑 | 方法 | 說明 |
| :--- | :---: | :--- |
| `/api/health` | GET | 系統健康檢查、版本與同步狀態 |
| `/api/companies` | GET | 全市場上市公司清單（含 PE / PB 模式標記） |
| `/api/company/:stock_id` | GET | 單一公司基本資料、股本與簽證會計師資訊 |
| `/api/revenue/:stock_id` | GET | 個股近 36 個月月營收與 YoY / MoM 趨勢 |
| `/api/eps/:stock_id` | GET | 個股季度 EPS 紀錄（無財報時以 BWIBBU 本益比反推補值） |
| `/api/price/current/:stock_id` | GET | 個股最新收盤價、PE 與 PB |
| `/api/price/annual/:stock_id` | GET | 個股近 10 年年度最高 / 最低 / 平均收盤價 |
| `/api/pe_ratio/:stock_id` | GET | 個股最新本益比、殖利率、股價淨值比與財報季別 |
| `/api/dividend/:stock_id` | GET | 個股近 10 筆股利分派政策紀錄 |
| `/api/income/:stock_id` | GET | 個股近 8 季損益表（無季報時提供反推補值） |
| `/api/balance/:stock_id` | GET | 個股資產負債表（優先回傳 MOPS 季報，否則回傳 TWSE 資負表） |
| `/api/valuation/:stock_id` | GET | 指定標的 PE/PB 估值與 9 大財務診斷 |
| `/api/valuation` | POST | 自訂或情境覆寫參數估值計算與後端複驗 |
| `/api/mops/report/:stock_id` | GET | 歷史季度 MOPS iXBRL 四大報表與審計意見 |
| `/api/stock/sync/:stock_id` | ALL | 即時同步單一標的 MOPS 季報與行情（相容別名：`/api/mops/sync/:stock_id`） |
| `/api/market/sync/start` | POST | 背景啟動全市場行情與季報更新（相容別名：`/api/mops/batch/start`） |
| `/api/market/sync/status` | GET | 查詢全市場背景批次同步進度與紀錄（相容別名：`/api/mops/batch/status`） |
| `/api/market/sync/stop` | POST | 安全中斷進行中的全市場背景同步（相容別名：`/api/mops/batch/stop`） |
| `/api/scan/start` | ALL | 啟動全市場掃描背景任務（或直接回傳命中的快取分桶） |
| `/api/scan/status` | GET | 查詢全市場掃描進度與多維篩選 / 排序結果 |
| `/api/scan/full` | GET | 同步等待並回傳完整全市場掃描結果 |
| `/api/scan/export` | GET | 匯出目前篩選結果為 CSV（含 UTF-8 BOM 與公式注入防護） |
| `/api/shareholding/:stock_id` | GET | 集保股權分散、15 級距明細與四大族群籌碼變動分析 |
| `/api/watchlist` | GET / POST | 取得清單（含即時估值）與新增 / 更新觀察標的與目標買價 |
| `/api/watchlist/:stock_id` | DELETE | 從觀察清單移除標的 |
| `/api/scheduler/status` / `/api/scheduler/config` | GET / POST | 查詢與設定盤後自動同步排程與手動立即觸發（支援 `sync_mode: 'light' \| 'full'`） |
| `/api/db/status` / `/api/db/sync` | GET / POST | 查詢本地 SQLite 狀態、Host 請求統計與觸發市場資料同步（支援 `mode: 'light' \| 'full'`） |

---

## 環境設定與資料初始化

- **環境變數**：可參考 `.env.example` 設定執行期參數（無需任何外部 API Key）：
  - `PORT`：HTTP 伺服器連接埠（預設 `3000`）
  - `NODE_ENV`：`development` 或 `production`
  - `DB_FILENAME`：置於 `data/` 目錄下的 SQLite 檔名（預設 `market_cache.sqlite`）
- **冷啟動初始化**：首次啟動若 `data/market_cache.sqlite` 不存在或為空，系統會優先由 `data/twse_data.json` 匯入種子資料，否則自動透過背景排程從 TWSE 即時補齊全市場資料集。
- **自動化與效能設計**：
  1. **盤後即時收盤價優先鏈**：`fetchLatestDailyBwibbu` 優先採用 `www.twse.com.tw` RWD 盤後端點取得當日最新收盤價與 PE/PB，並具備日期防倒退保護及 OpenAPI / `STOCK_DAY_ALL` 備援。
  2. **分層同步（`light` / `full`）**：日常盤後排程與「同步行情」採用 `light` 模式（僅抓日行情與月營收，約 1～2 秒完成），每 7 天或冷啟動自動執行 `full` 模式（並行抓取公司基本資料、全產業季財報、股利政策與年度價格）。
  3. **失敗防護時間戳**：排程僅於關鍵日行情成功取得時才更新完成狀態，避免端點部分失敗導致當日跳過補抓。
  4. **MOPS 優先佇列與 Worker Pool**：批次同步優先處理自選清單與高市值權值股，依台灣財報法定期限（5/15、8/14、11/14、3/31）檢查是否具備最新應公告季度，並以受 `HostRateLimiter` 保護的 3-Worker Pool 加速補齊缺漏季報。

---

## 授權條款 (License)

本專案採用 [MIT License](./LICENSE) 釋出。

