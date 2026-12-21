#!/usr/bin/env python3
"""Unified multithreaded bulk price fetcher for TWSE listed stocks (.TW) via yfinance.

Uses a single Python process with yf.download(..., threads=True) across large ticker chunks
and supports NDJSON line-by-line streaming (--stream) so Node.js can commit each chunk to
SQLite immediately without waiting for the entire market or hitting short timeouts.

Modes:
  - annual (default): multi-year unadjusted OHLC + adjusted close annual summary per stock
      row: {stock_id, year, year_tw, price_high, price_low, avg_close, adj_avg_close, adj_close_end, trade_volume}
  - latest: latest daily close price & trade date (YYYYMMDD) per stock
      row: {stock_id, date, close_price, adj_close, trade_volume}
  - both: unified multi-year download returning both latest + annual per stock in one pass
      row: {latest: {...}, annual: [...]}
"""
import argparse
import contextlib
import io
import json
import sys
import time
from datetime import datetime, timedelta, timezone


def normalize_tw_symbol(raw_sid: str) -> str:
    sid = raw_sid.strip().upper()
    if sid.endswith(".TW") or sid.endswith(".TWO"):
        return sid
    return f"{sid}.TW"


def extract_symbol_df(df, ticker: str, multi: bool):
    """Extract single-ticker OHLCV DataFrame regardless of yfinance MultiIndex orientation."""
    if df is None or getattr(df, "empty", True):
        return None
    cols = getattr(df, "columns", None)
    if cols is None:
        return None

    nlevels = getattr(cols, "nlevels", 1)
    if nlevels > 1:
        try:
            lvl0 = cols.get_level_values(0)
            if ticker in lvl0:
                sub = df[ticker]
                if not getattr(sub, "empty", True):
                    return sub
        except Exception:
            pass
        try:
            lvl1 = cols.get_level_values(1)
            if ticker in lvl1:
                sub = df.xs(ticker, axis=1, level=1)
                if not getattr(sub, "empty", True):
                    return sub
        except Exception:
            pass
        return None

    if not multi:
        return df
    return None


def is_rate_limit_message(text: str) -> bool:
    low = text.lower()
    return (
        "429" in low
        or "too many requests" in low
        or "rate limit" in low
        or "yfratelimiterror" in low
    )


def download_with_retry(yf_mod, tickers, kwargs, retries: int, chunk_timeout: float):
    last_err = ""
    rate_limited = False
    deadline = time.monotonic() + max(10.0, chunk_timeout)

    for attempt in range(retries + 1):
        remaining = deadline - time.monotonic()
        if remaining <= 1.0:
            return None, "chunk_timeout_exceeded", rate_limited
        buf_err = io.StringIO()
        buf_out = io.StringIO()
        try:
            with contextlib.redirect_stderr(buf_err), contextlib.redirect_stdout(buf_out):
                df = yf_mod.download(tickers=tickers, **kwargs)
            captured = f"{buf_err.getvalue()}\n{buf_out.getvalue()}"
            if is_rate_limit_message(captured):
                rate_limited = True
            if df is not None and not getattr(df, "empty", True):
                return df, "", rate_limited
            if rate_limited and attempt < retries:
                delay = min(max(0.5, remaining - 1.0), 2.0 * (2 ** attempt))
                if delay > 0.2:
                    time.sleep(delay)
                continue
            return df, ("rate_limited" if rate_limited else ""), rate_limited
        except Exception as exc:
            last_err = f"{exc} {buf_err.getvalue()}".strip()
            if is_rate_limit_message(last_err):
                rate_limited = True
            if attempt < retries:
                remaining = deadline - time.monotonic()
                delay = min(max(0.0, remaining - 1.0), 2.0 * (2 ** attempt))
                if delay > 0.2:
                    time.sleep(delay)
                    continue
            return None, last_err[:300], rate_limited
    return None, last_err[:300], rate_limited


def parse_latest_from_sub(sid: str, sub):
    if sub is None or getattr(sub, "empty", True) or "Close" not in sub:
        return None
    sub_clean = sub.dropna(subset=["Close"])
    if sub_clean.empty:
        return None
    sub_pos = sub_clean[sub_clean["Close"] > 0]
    if sub_pos.empty:
        return None
    last_idx = sub_pos.index[-1]
    last_row = sub_pos.iloc[-1]
    close_val = round(float(last_row["Close"]), 4)
    adj_close_val = close_val
    if "Adj Close" in sub_pos:
        try:
            ac = float(last_row["Adj Close"])
            if ac == ac and ac > 0:
                adj_close_val = round(ac, 4)
        except Exception:
            adj_close_val = close_val
    vol_val = 0
    if "Volume" in sub_pos:
        try:
            v = float(last_row["Volume"])
            if v == v and v > 0:
                vol_val = int(v)
        except Exception:
            vol_val = 0
    date_str = last_idx.strftime("%Y%m%d")
    return {
        "stock_id": sid,
        "date": date_str,
        "close_price": close_val,
        "adj_close": adj_close_val,
        "trade_volume": vol_val,
    }


def parse_annual_from_sub(sid: str, sub):
    if sub is None or getattr(sub, "empty", True):
        return None
    for req_col in ("High", "Low", "Close"):
        if req_col not in sub:
            return None
    sub_clean = sub.dropna(subset=["High", "Low", "Close"], how="any")
    if sub_clean.empty:
        return None
    rows = []
    has_adj = "Adj Close" in sub_clean
    for yr, grp in sub_clean.groupby(sub_clean.index.year):
        hi = float(grp["High"].max())
        lo = float(grp["Low"].min())
        avg = float(grp["Close"].mean())
        vol = int(grp["Volume"].fillna(0).sum()) if "Volume" in grp else 0
        if hi <= 0 or lo <= 0:
            continue
        adj_avg = round(avg, 2)
        adj_end = round(float(grp["Close"].iloc[-1]), 2)
        if has_adj:
            try:
                adj_series = grp["Adj Close"].dropna()
                adj_pos = adj_series[adj_series > 0]
                if not adj_pos.empty:
                    adj_avg = round(float(adj_pos.mean()), 2)
                    adj_end = round(float(adj_pos.iloc[-1]), 2)
            except Exception:
                pass
        yr_int = int(yr)
        rows.append(
            {
                "stock_id": sid,
                "year": yr_int,
                "year_tw": str(yr_int - 1911),
                "price_high": round(hi, 2),
                "price_low": round(lo, 2),
                "avg_close": round(avg, 2),
                "adj_avg_close": adj_avg,
                "adj_close_end": adj_end,
                "trade_volume": max(0, vol),
            }
        )
    rows.sort(key=lambda r: r["year"], reverse=True)
    return rows[:12] if rows else None


def read_stock_ids(args) -> list[str]:
    tokens = []
    if args.symbols:
        tokens.extend(args.symbols.replace("\n", ",").split(","))
    if args.symbols_stdin:
        stdin_raw = sys.stdin.read()
        tokens.extend(stdin_raw.replace("\n", ",").split(","))

    raw_ids = []
    seen = set()
    for token in tokens:
        sid = token.strip()
        if sid and sid not in seen:
            seen.add(sid)
            raw_ids.append(sid)
    return raw_ids


def chunk_list(items: list[str], size: int) -> list[list[str]]:
    safe_size = max(1, int(size))
    return [items[i : i + safe_size] for i in range(0, len(items), safe_size)]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["annual", "latest", "both"], default="annual")
    parser.add_argument("--symbols", default="", help="Comma-separated TWSE listed stock IDs")
    parser.add_argument("--symbols-stdin", action="store_true", help="Read stock IDs from stdin")
    parser.add_argument("--years", type=int, default=8)
    parser.add_argument("--period", default="10d")
    parser.add_argument("--chunk-size", type=int, default=0)
    parser.add_argument("--retries", type=int, default=2)
    parser.add_argument("--max-seconds", type=float, default=120.0, help="Per-chunk timeout seconds")
    parser.add_argument("--auto-adjust", action="store_true", help="Use auto_adjust=True instead of False")
    parser.add_argument("--stream", action="store_true", help="Emit NDJSON lines per chunk")
    args = parser.parse_args()

    try:
        import pandas as pd  # type: ignore
        import yfinance as yf  # type: ignore
    except Exception as exc:
        err_payload = {
            "mode": args.mode,
            "data": {},
            "missing": [],
            "error": f"yfinance_unavailable: {exc}",
        }
        print(json.dumps(err_payload, ensure_ascii=False), flush=True)
        return 2

    raw_ids = read_stock_ids(args)
    if not raw_ids:
        if args.stream:
            print(json.dumps({"type": "done", "mode": args.mode, "completed_count": 0, "missing_count": 0, "rate_limited": False}), flush=True)
        else:
            print(json.dumps({"mode": args.mode, "data": {}, "missing": [], "rate_limited": False}), flush=True)
        return 0

    default_chunk = 250 if args.mode == "latest" else 150
    chunk_size = args.chunk_size if args.chunk_size > 0 else default_chunk
    chunks = chunk_list(raw_ids, chunk_size)

    end_ts = pd.Timestamp.today().normalize() + pd.Timedelta(days=1)
    if args.mode == "latest":
        days_back = 12
        if args.period and args.period.endswith("d") and args.period[:-1].isdigit():
            days_back = max(5, int(args.period[:-1]))
        start_ts = end_ts - pd.Timedelta(days=days_back)
    else:
        years = max(1, min(15, int(args.years)))
        start_ts = end_ts - pd.DateOffset(years=years)

    start_str = start_ts.strftime("%Y-%m-%d")
    end_str = end_ts.strftime("%Y-%m-%d")
    auto_adjust = bool(args.auto_adjust)
    retries = max(0, min(3, int(args.retries)))
    chunk_timeout = max(15.0, float(args.max_seconds))

    all_out = {}
    all_missing = []
    any_rate_limited = False
    last_error = None
    total_completed = 0

    for idx, chunk_ids in enumerate(chunks):
        tickers = [normalize_tw_symbol(sid) for sid in chunk_ids]
        multi = len(tickers) > 1
        dl_kwargs = {
            "start": start_str,
            "end": end_str,
            "interval": "1d",
            "auto_adjust": auto_adjust,
            "threads": True,
            "progress": False,
        }

        df, err_msg, rate_limited = download_with_retry(
            yf,
            tickers if multi else tickers[0],
            dl_kwargs,
            retries,
            chunk_timeout,
        )
        if rate_limited:
            any_rate_limited = True
        if err_msg:
            last_error = err_msg

        chunk_out = {}
        chunk_missing = []

        if df is None or getattr(df, "empty", True):
            chunk_missing.extend(chunk_ids)
        else:
            for sid, ticker in zip(chunk_ids, tickers):
                try:
                    sub = extract_symbol_df(df, ticker, multi)
                    if args.mode == "latest":
                        parsed = parse_latest_from_sub(sid, sub)
                        if parsed is not None:
                            chunk_out[sid] = parsed
                        else:
                            chunk_missing.append(sid)
                    elif args.mode == "annual":
                        parsed = parse_annual_from_sub(sid, sub)
                        if parsed is not None:
                            chunk_out[sid] = parsed
                        else:
                            chunk_missing.append(sid)
                    else:
                        latest_obj = parse_latest_from_sub(sid, sub)
                        annual_list = parse_annual_from_sub(sid, sub)
                        if latest_obj is not None or annual_list is not None:
                            chunk_out[sid] = {
                                "latest": latest_obj,
                                "annual": annual_list or [],
                            }
                        else:
                            chunk_missing.append(sid)
                except Exception:
                    chunk_missing.append(sid)

        total_completed += len(chunk_out)
        all_missing.extend(chunk_missing)

        if args.stream:
            print(
                json.dumps(
                    {
                        "type": "chunk",
                        "mode": args.mode,
                        "chunk_index": idx + 1,
                        "total_chunks": len(chunks),
                        "chunk_ids": chunk_ids,
                        "data": chunk_out,
                        "missing": chunk_missing,
                        "rate_limited": rate_limited,
                        "error": err_msg or None,
                    },
                    ensure_ascii=False,
                ),
                flush=True,
            )
        else:
            all_out.update(chunk_out)

        if idx < len(chunks) - 1:
            time.sleep(0.2)

    if args.stream:
        print(
            json.dumps(
                {
                    "type": "done",
                    "mode": args.mode,
                    "completed_count": total_completed,
                    "missing_count": len(all_missing),
                    "rate_limited": any_rate_limited,
                    "error": last_error,
                },
                ensure_ascii=False,
            ),
            flush=True,
        )
    else:
        print(
            json.dumps(
                {
                    "mode": args.mode,
                    "data": all_out,
                    "missing": all_missing,
                    "rate_limited": any_rate_limited,
                    "error": last_error,
                },
                ensure_ascii=False,
            ),
            flush=True,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
