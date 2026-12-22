# 台股本益比估值與企業財務診斷系統

> **TWSE PE/PB Valuation, Financial Diagnosis, Shareholding & Watchlist System (Node.js + TypeScript + Python yfinance)**

本專案是一套針對台灣證券市場（TWSE）打造的基本面量化估值與財務診斷系統，整合台灣證券交易所（TWSE OpenAPI / RWD）、公開資訊觀測站（MOPS iXBRL）、Yahoo Finance（`yfinance` 多執行緒批量抓價）與集保中心（TDCC OpenData / 歷史週報）資料，並以本地 SQLite（`node:sqlite` WAL 模式）持久化儲存、檢驗與排程同步。

---

## 核心功能與架構

- **雙軌估值引擎（PE / PB）與規範檢核**：
  - 一般產業採用 **8 步驟本益比價格倍數法**（季節性營收年化、近 4 季 / 近 2 季平均淨利率、盈虧比計算與 Tier 0–3 分級）。
  - 金融保險業（17）與建材營造業（14）自動切換為 **股價淨值比（P/B）倍數法**，依據每股淨值（BVPS）、永續 ROE 與盈餘留存率推估合理價格區間。
  - 同步提供 **投資規範分析（Sections I–V）**，檢驗成長爆發力、B2B/B2C 現金流結構、營業槓桿與停損/停利觸發條件。
  - **估值與檢視價格雙軌保存**：PE/PB 估值通道與買賣價位嚴格使用**未還原股價**（`price_high`、`price_low`、`avg_close`），同時於資料庫保存**還原權息價格**（`adj_avg_close`、`adj_close_end`），供本益比／淨值比河流圖一鍵切換「未還原 / 還原權息」檢視長期含息趨勢。
- **情境敏感度試算（Scenario Simulator）**：
  - 支援前端即時調整成長率、淨利率、ROE、股利與倍數情境，呈現 3×3 敏感度矩陣，並可透過 `POST /api/valuation` 送回後端複驗。
- **9 大財務診斷指標與同業分佈基準**：
  - 涵蓋公司規模門檻、獲利成長爆發力、CFO/FCF 正向安全、現金流含金量比率、現金流公司類型矩陣、盈餘品質 GAP、現金轉換循環（CCC）、會計師審計意見與盈虧比安全邊際；動態計算全市場同業中位數、PR 排名與分佈圖表。
- **集保股權分散與籌碼追蹤**：
  - 整合 TDCC OpenData 與 `twsthr.info` 歷史週報（即時持久化於 `twstock.sqlite`），提供四大族群單期變動、大股東增減、最新持股結構占比、千張大戶趨勢、多期異動對比、集保分級明細與同產業個股切換對照。
- **單一進程多執行緒 `yfinance` 批量抓價**：
  - 透過單一 Python 子進程呼叫 `yf.download(..., threads=True)` 分大塊串流抓取（最新收盤 250 檔/批、8 年歷史年度價量 150 檔/批），移除 45 秒強制截斷，並透過 NDJSON 即時將每批結果寫入 `twstock.sqlite`，支援即時進度回報與安全中止保留已完成區塊。
- **純本地 DB 全市場掃描、策略快捷篩選與 CSV 匯出**：
  - 嚴格只讀本地 `twstock.sqlite`（Zero External Fetch / Zero Cache）進行 1,000+ 檔標的估值計算，清楚彙整完整覆蓋率與缺漏清單。
  - 前端提供**一鍵策略快捷預設**（全部通過、極佳財報 Tier 3、高盈虧比 ≥ 2.5、高殖利率 ≥ 4%、高成長 ≥ 15%、僅看自選股）、**最低殖利率（%）篩選**、精簡/完整欄位切換與重設篩選，並支援防公式注入的 UTF-8 BOM CSV 匯出。
- **資料健檢、統一工作流進度與自選觀察清單**：
  - 內建多維度資料健檢（紅黃綠燈號、年度股價／季報／月營收／日行情缺漏明細與單檔補齊）、台北時間盤後自動排程（預設 15:15）、`watchlist` 目標買價追蹤，以及 GitHub Pages 嚴格靜態快照發布流程。

---

## 專案目錄結構

```text
├── server.ts                         # Express 伺服器、輸入驗證與 REST API 端點
├── index.html                        # 單頁式儀表板入口（黑橘視覺介面與 4 大功能分頁）
├── requirements.txt                  # Python 套件依賴（yfinance>=0.2.54）
├── .github/workflows/
│   └── daily-publish.yml             # GitHub Actions 平日盤後自動同步與嚴格 Pages 發布
├── public/
│   ├── styles.css                    # 儀表板樣式表（黑橘主題配色與 RWD 響應式版面）
│   └── js/
│       ├── core.js                   # 分頁切換、搜尋補全、發布模式偵測與共用工具
│       ├── valuation.js              # PE/PB 河流圖（支援未還原/還原權息切換）與情境試算器
│       ├── financials.js             # 9 大財務診斷卡片圖表與 MOPS 四大報表彈窗
│       ├── shareholding.js           # 集保四大族群籌碼圖表、明細表與同產業個股切換對照
│       ├── scanner.js                # 全市場掃描、快捷策略篩選、資料健檢、同步工作流與排程控制
│       └── watchlist.js              # 自選觀察清單 CRUD、目標買價警示與即時估值對照
├── scripts/
│   ├── yfinance_annual_prices.py     # 多執行緒 yf.download 批量串流抓價腳本（NDJSON stdout）
│   ├── publish-strict-pages-data.ts  # 嚴格全市場靜態快照輸出工具（缺漏超標自動中止）
│   └── checkpoint-db.ts              # SQLite WAL Checkpointing（TRUNCATE）維護腳本
├── src/
│   ├── db.ts                         # node:sqlite 資料庫管理（twstock.sqlite）、觀察清單與快照調度
│   ├── dbSnapshot.ts                 # 純文字 JSON 分片快照匯出／自動還原（每片 <= 450 KB，防重啟重置）
│   ├── store.ts                      # 記憶體資料集、MOPS YTD 還原、動態同業基準與 TWSE 同步
│   ├── completeness.ts               # 資料同步與市場掃描共用之單一真實完整性判斷標準
│   ├── dataHealth.ts                 # 多維度資料健檢報告、紅黃綠燈號與缺漏原因分類
│   ├── syncCoordinator.ts            # 統一同步工作流狀態管理與雙軌階段進度回報
│   ├── httpClient.ts                 # Host 併發限流器、429 Cooldown 與指數退避重試工具
│   ├── yfinanceFallback.ts           # Python 子進程串流接收、逐批寫庫回呼、熔斷與 AbortSignal 中止
│   ├── financialHistoryFetcher.ts    # 年度股價（TWSE FMNPTK + yfinance）與歷史財報抓取
│   ├── backgroundPriceFiller.ts      # 優先佇列背景補齊缺漏年度股價（自選股/高市值優先）
│   ├── revenueFetcher.ts             # 月營收趨勢補值與連續性檢查
│   ├── mopsCalendar.ts               # 台灣各類公司財報法定期限日曆（含 KY/金控/閏年規則）
│   ├── mopsFetcher.ts                # MOPS t164sb01 iXBRL 損益/資負/現金流量表與審計意見解析
│   ├── mopsBatchFetcher.ts           # MOPS 摘要報表批次抓取與併發處理
│   ├── mopsSync.ts                   # 個股即時同步（含去重）、全市場背景批次同步與 Abort 中止
│   ├── valuationEngine.ts            # PE（8 步驟）/ PB 雙軌估值與情境覆寫引擎
│   ├── financialEvaluator.ts         # 9 大財務指標診斷、現金流矩陣與杜邦 ROE 拆解
│   ├── industryDistribution.ts       # 同產業財務指標統計分佈與 PR 排名運算
│   ├── specAnalyzer.ts               # 投資規範五節檢核引擎（Sections I–V）
│   ├── scanner.ts                    # 純本地 DB 全市場掃描器、篩選排序與 CSV 匯出格式化
│   ├── shareholding.ts               # TDCC OpenData 與 twsthr.info 週報持久化整合
│   └── scheduler.ts                  # 台北時間盤後自動排程器（依財報季動態切換 light/full）
├── tests/                            # 自動化單元與 API 整合測試（node:test，共 12 檔測試）
└── data/
    ├── twstock.sqlite                # SQLite 持久化資料庫
    └── snapshot/                     # 自動同步之純文字 JSON 分片備份（manifest.json + shard_*.json）
```

---

## 開發、測試與建置指令

需要 **Node.js 22.5+**（內建 `node:sqlite` 與 `node:test`）與 **Python 3.10+**（建議 3.11+）：

```bash
# 安裝 Node.js 與 Python 依賴
npm install
pip install -r requirements.txt

# 啟動開發伺服器（監聽 0.0.0.0:3000，本機可開啟 http://127.0.0.1:3000）
npm run dev

# 執行自動化測試套件（全部 12 支測試檔）
npm test

# TypeScript 型別檢查
npm run lint

# 編譯建置至 dist/ 並啟動生產伺服器
npm run build
npm start

# 將 WAL 寫入收斂回單一 data/twstock.sqlite 檔案
npm run db:checkpoint

# 輸出嚴格驗證後的靜態發布快照至指定目錄
npm run pages:publish -- --sync-mode=light --out=dist-pages/public/published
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
| `/api/price/annual/:stock_id` | GET | 個股歷年年度最高／最低／未還原均價，以及 `adj_avg_close`、`adj_close_end` 還原權息參考價 |
| `/api/pe_ratio/:stock_id` | GET | 個股最新本益比、殖利率、股價淨值比與財報季別 |
| `/api/dividend/:stock_id` | GET | 個股近 10 筆股利分派政策紀錄 |
| `/api/income/:stock_id` | GET | 個股近 8 季損益表（無季報時提供反推補值） |
| `/api/balance/:stock_id` | GET | 個股資產負債表（優先回傳 MOPS 季報，否則回傳 TWSE 資負表） |
| `/api/valuation/:stock_id` | GET | 指定標的 PE/PB 估值、投資規範分析與 9 大財務診斷 |
| `/api/valuation` | POST | 自訂或情境覆寫參數估值計算與後端複驗 |
| `/api/mops/report/:stock_id` | GET | 歷史季度 MOPS iXBRL 四大報表與審計意見 |
| `/api/stock/sync/:stock_id` | ALL | 即時同步單一標的 MOPS 季報、股價與營收 |
| `/api/market/sync/start` | POST | 背景啟動全市場行情與季報更新（支援指定 `stock_ids` 或 `mode`） |
| `/api/market/sync/status` | GET | 查詢全市場背景批次同步進度與紀錄 |
| `/api/market/sync/stop` | POST | 安全中止進行中的全市場背景同步與 `yfinance` 子進程並保留已寫入進度 |
| `/api/workflow/status` | GET | 查詢統一工作流進度（包含批量價格階段分批計數與掃描狀態） |
| `/api/scan/start` | ALL | 啟動純本地 DB 全市場掃描背景任務 |
| `/api/scan/status` | GET | 查詢全市場掃描進度、覆蓋率、缺漏清單與篩選排序結果（支援 `min_yield`、`stock_ids` 等參數） |
| `/api/scan/full` | GET | 同步等待並回傳完整全市場掃描結果 |
| `/api/scan/export` | GET | 匯出目前篩選結果為 CSV（含 `殖利率(%)`、UTF-8 BOM 與公式注入防護） |
| `/api/shareholding/:stock_id` | GET | 集保股權分散、15 級距明細與四大族群籌碼變動分析 |
| `/api/watchlist` | GET / POST | 取得清單（含即時估值）與新增／更新觀察標的與目標買價 |
| `/api/watchlist/:stock_id` | DELETE | 從觀察清單移除標的 |
| `/api/data/health` | GET | 取得多維度資料健檢燈號、季節狀態與缺漏明細清單 |
| `/api/scheduler/status` / `/api/scheduler/config` | GET / POST | 查詢與設定盤後自動同步排程與手動立即觸發（支援 `sync_mode: 'light' \| 'full'`） |
| `/api/db/status` / `/api/db/sync` | GET / POST | 查詢本地 SQLite 狀態（含純文字快照資訊）、Host 請求統計與觸發市場資料同步 |
| `/api/db/snapshot` | POST | 手動立即將目前 SQLite 完整寫出至 `data/snapshot/` 純文字分片 |

---

## 環境設定與資料初始化

- **環境設定**：本專案無需任何外部 API Key 或 `.env` 檔，啟動時預設監聽 `PORT=3000`（可依需求於執行環境指定 `PORT` 或 `PYTHON_BIN`）。
- **冷啟動初始化**：首次啟動若 `data/twstock.sqlite` 不存在或為空，系統會自動透過背景排程從 TWSE / MOPS / yfinance 即時補齊全市場資料並即時寫入持久化資料庫。
- **自動化與效能設計**：
  1. **盤後即時收盤價優先鏈**：`fetchLatestDailyBwibbu` 優先採用 `www.twse.com.tw` RWD 盤後端點取得當日最新收盤價與 PE/PB，並具備日期防倒退保護及 OpenAPI / `STOCK_DAY_ALL` / `yfinance` 備援。
  2. **單一進程批量抓價與逐批寫庫**：`yfinanceFallback.ts` 啟動單一 Python 進程執行 `yf.download(..., threads=True)` 分大塊串流回傳每批 NDJSON 結果，每完成一大塊立即寫入 SQLite，免除舊版 45 秒強制截斷問題。
  3. **分層季節排程（`light` / `full`）**：日常盤後排程採用 `light` 模式（僅抓日行情與月營收），於財報申報季期間依規則自動加密 `full` 全市場檢查頻率；並僅於關鍵日行情成功取得時才更新完成時間戳。
  4. **MOPS 優先佇列與 Worker Pool**：批次同步優先處理自選清單與高市值權值股，依台灣各類公司財報法定期限日曆檢查是否具備最新應公告季度，並以受 `HostRateLimiter` 保護的併發架構加速補齊缺漏季報。

---

## 授權條款 (License)

本專案採用 [MIT License](./LICENSE) 釋出。
