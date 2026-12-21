#!/usr/bin/env python3
"""Batch fetch annual OHLC summary prices for TWSE stocks via yfinance.

Usage:
  python3 scripts/yfinance_annual_prices.py --symbols 2330,2514 --years 8
Output:
  JSON object mapping stock_id -> list of { stock_id, year, year_tw, price_high, price_low, avg_close, trade_volume }
"""
import argparse
import json
import sys
from datetime import datetime, timedelta


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--symbols", required=True, help="Comma-separated TWSE stock IDs")
    parser.add_argument("--years", type=int, default=8)
    args = parser.parse_args()

    try:
        import yfinance as yf  # type: ignore
    except Exception as exc:
        print(json.dumps({"error": f"yfinance_unavailable: {exc}"}))
        return 2

    raw_ids = [s.strip() for s in args.symbols.split(",") if s.strip()]
    if not raw_ids:
        print(json.dumps({"data": {}}))
        return 0

    tickers = [f"{sid}.TW" if not sid.endswith(".TW") else sid for sid in raw_ids]
    start_dt = datetime.utcnow() - timedelta(days=max(365, args.years * 370))
    start_str = start_dt.strftime("%Y-%m-%d")

    try:
        df = yf.download(
            tickers=tickers,
            start=start_str,
            interval="1d",
            auto_adjust=False,
            group_by="ticker",
            threads=True,
            progress=False,
        )
    except Exception as exc:
        print(json.dumps({"error": f"download_failed: {exc}"}))
        return 1

    out = {}
    multi = len(tickers) > 1
    for sid, ticker in zip(raw_ids, tickers):
        try:
            sub = df[ticker] if multi else df
            if sub is None or sub.empty:
                continue
            sub = sub.dropna(subset=["High", "Low", "Close"], how="any")
            if sub.empty:
                continue
            rows = []
            for yr, grp in sub.groupby(sub.index.year):
                hi = float(grp["High"].max())
                lo = float(grp["Low"].min())
                avg = float(grp["Close"].mean())
                vol = int(grp["Volume"].fillna(0).sum()) if "Volume" in grp else 0
                if hi <= 0 or lo <= 0:
                    continue
                yr_int = int(yr)
                rows.append(
                    {
                        "stock_id": sid,
                        "year": yr_int,
                        "year_tw": str(yr_int - 1911),
                        "price_high": round(hi, 2),
                        "price_low": round(lo, 2),
                        "avg_close": round(avg, 2),
                        "trade_volume": max(0, vol),
                    }
                )
            rows.sort(key=lambda r: r["year"], reverse=True)
            if rows:
                out[sid] = rows[:12]
        except Exception:
            continue

    print(json.dumps({"data": out}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
