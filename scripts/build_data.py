#!/usr/bin/env python3
"""
서울 25개 구 · 2005~2025 연도별 인구 + 아파트 평당가 데이터 생성

입력 (폴더 하나에 모아두기):
  서울시_등록인구_통계.csv           서울 열린데이터광장, 연도별·구별 등록인구 (2005~2025). 기본은 한국인(내국인)만 집계
  주택매매가격지수.csv               서울 열린데이터광장, 구별 주택매매가격지수 (2005~2024, 종합/아파트)
  아파트_매매__실거래가_YYYY년.csv   국토교통부 실거래가 (있는 연도만; 없으면 data/anchors.json 사용)

평당가 만드는 법
  1) 실거래가가 충분한 연도(2010·2015·2020·2025)는 실거래 ㎡당 가격 중앙값 × 3.3058 = 평당가 (앵커, 실측)
  2) 앵커 사이 연도는 '아파트 매매가격지수'의 움직임 모양을 따라가되, 양 끝이 앵커와 정확히 맞도록 보정 (추정)
  3) 2005~2009는 2010 앵커에서 지수 비율로 거슬러 계산 (2005년 실거래는 104건뿐이라 앵커로 쓰지 않음)
  4) 지수가 2021년부터 기준 개편(2021.6=100)되어 2020→2021, 2024→2025 구간은 지수로 이을 수 없음
     → 2021~2024는 새 기준 안의 변동만 쓰고, 나머지 상승분은 2020~2025 사이에 균등 배분

사용법: python scripts/build_data.py <입력 폴더>
"""
import sys, json, math
from pathlib import Path
import pandas as pd

PYEONG = 3.3058
MIN_N = 10            # 구별 거래 10건 미만 = 표본 부족
MIN_SEOUL_N = 1000    # 서울 전체 거래가 이보다 적은 해는 앵커로 쓰지 않음
YEARS = list(range(2005, 2026))
RAW_YEARS = [2005, 2010, 2015, 2020, 2025]
INDEX_BREAK = 2021    # 가격지수 기준 개편 연도
GU_ORDER = ["종로구","중구","용산구","성동구","광진구","동대문구","중랑구","성북구","강북구","도봉구",
            "노원구","은평구","서대문구","마포구","양천구","강서구","구로구","금천구","영등포구","동작구",
            "관악구","서초구","강남구","송파구","강동구"]
ROOT = Path(__file__).resolve().parent.parent


def read_raw(path):
    d = pd.read_csv(path, encoding="cp949", skiprows=15, low_memory=False)
    d["구"] = d["시군구"].str.split().str[1]
    d["가격"] = pd.to_numeric(d["거래금액(만원)"].astype(str).str.replace(",", ""), errors="coerce")
    d["면적"] = pd.to_numeric(d["전용면적(㎡)"], errors="coerce")
    n_raw = len(d)
    d = d[d["해제사유발생일"].astype(str).str.strip() == "-"]          # 계약 해제 건 제외
    d = d.dropna(subset=["가격", "면적"]); d = d[d["면적"] > 0]
    d["sqm_price"] = d["가격"] / d["면적"]
    g = d.groupby("구").agg(n=("가격", "size"), avg=("가격", "mean"), sqm=("sqm_price", "median"))
    months = sorted(d["계약년월"].astype(str).str[4:].unique())
    seoul = {"n": int(len(d)), "sqm": int(round(d["sqm_price"].median())),
             "pyeong": int(round(d["sqm_price"].median() * PYEONG)), "avg": int(round(d["가격"].mean())),
             "months": f"{months[0]}~{months[-1]}"}
    gu = {k: {"n": int(r.n), "avg": int(round(r.avg)), "sqm": int(round(r.sqm)), "py": int(round(r.sqm * PYEONG))}
          for k, r in g.iterrows()}
    print(f"  원자료 {n_raw:,}건 -> 사용 {len(d):,}건 (해제 {n_raw-len(d):,}건 제외)")
    return {"seoul": seoul, "gu": gu}


def load_anchors(src):
    cache = ROOT / "data" / "anchors.json"
    anchors = {int(k): v for k, v in json.loads(cache.read_text(encoding="utf-8")).items()} if cache.exists() else {}
    for y in RAW_YEARS:
        f = src / f"아파트_매매__실거래가_{y}년.csv"
        if f.exists():
            print(f"{y}: 실거래 원자료에서 계산")
            anchors[y] = read_raw(f)
    cache.write_text(json.dumps({str(k): v for k, v in sorted(anchors.items())}, ensure_ascii=False, indent=1), encoding="utf-8")
    return anchors


POP_BASIS = "한국인"   # "한국인": 내국인만 / "계": 등록외국인 포함 (외국인은 2005년 13만 → 2025년 28만 명으로 늘어 총계를 가린다)


def read_population(path, basis=POP_BASIS):
    p = pd.read_csv(path, encoding="utf-8-sig", header=None)
    groups, subs, years = p.iloc[1, 2:].tolist(), p.iloc[2, 2:].tolist(), p.iloc[0, 2:].astype(int).tolist()
    data = {}
    for y in YEARS:
        if basis == "계":
            cols = [i + 2 for i, (g, s, yr) in enumerate(zip(groups, subs, years)) if g.startswith("계") and s == "소계" and yr == y]
        else:  # 해당 집단의 남자 + 여자
            cols = [i + 2 for i, (g, s, yr) in enumerate(zip(groups, subs, years)) if g.startswith(basis) and s in ("남자", "여자") and yr == y]
        data[y] = sum(pd.to_numeric(p.iloc[3:, c]) for c in cols)
    df = pd.DataFrame(data)
    df.index = p.iloc[3:, 1].values
    return df.loc[GU_ORDER + ["소계"], YEARS]


def read_index(path):
    ix = pd.read_csv(path, encoding="utf-8-sig", header=None)
    yrs, kind = ix.iloc[0, 2:].astype(int).tolist(), ix.iloc[1, 2:].tolist()
    cols = [i for i, k in enumerate(kind) if k == "아파트"]
    df = pd.DataFrame({yrs[i]: pd.to_numeric(ix.iloc[2:, i + 2]) for i in cols})
    df.index = ix.iloc[2:, 1].values
    return df


def estimate(anchor, idx):
    """anchor: {연도: 평당가(실거래)}, idx: {연도: 지수}. 2005~2025 연도별 평당가 반환."""
    ay = sorted(anchor)
    out = {}
    first = ay[0]
    for y in YEARS:
        if y in anchor:
            out[y] = float(anchor[y])
        elif y < first:                                  # 첫 앵커 이전: 지수 비율로 거슬러 올라감
            out[y] = anchor[first] * idx[y] / idx[first]
    for a, b in zip(ay[:-1], ay[1:]):
        def S(y):                                        # 지수가 말해주는 로그 변동 (a 기준)
            if a < INDEX_BREAK <= b:                     # 기준 개편이 낀 구간: 개편 전후 연결 불가
                y2 = min(y, 2024)
                return 0.0 if y2 <= INDEX_BREAK else math.log(idx[y2] / idx[INDEX_BREAK])
            return math.log(idx[y] / idx[a])
        drift = math.log(anchor[b] / anchor[a]) - S(b)   # 지수로 설명 안 되는 나머지(선형 배분)
        for y in range(a + 1, b):
            t = (y - a) / (b - a)
            out[y] = anchor[a] * math.exp(S(y) + drift * t)
    return out


def main(src: Path):
    anchors = load_anchors(src)
    ay = [y for y in sorted(anchors) if anchors[y]["seoul"]["n"] >= MIN_SEOUL_N]
    print("앵커 연도:", ay)
    pop = read_population(src / "서울시_등록인구_통계.csv")
    idx = read_index(src / "주택매매가격지수.csv")

    price = {y: {} for y in YEARS}
    for gu in GU_ORDER + ["소계"]:
        if gu == "소계":
            anc = {y: anchors[y]["seoul"]["pyeong"] for y in ay}
        else:
            anc = {y: anchors[y]["gu"][gu]["py"] for y in ay}
        est = estimate(anc, idx.loc[gu].to_dict())
        for y in YEARS:
            price[y][gu] = int(round(est[y]))

    detail = {y: {gu: {"n": anchors[y]["gu"].get(gu, {}).get("n", 0),
                       "avg": anchors[y]["gu"].get(gu, {}).get("avg"),
                       "sqm": anchors[y]["gu"].get(gu, {}).get("sqm"),
                       "low": anchors[y]["gu"].get(gu, {}).get("n", 0) < MIN_N}
                   for gu in GU_ORDER} for y in sorted(anchors)}
    seoul_stats = {y: anchors[y]["seoul"] for y in sorted(anchors)}
    pop_data = {y: {gu: int(pop.loc[gu, y]) for gu in GU_ORDER} for y in YEARS}
    pop_total = {y: int(pop.loc["소계", y]) for y in YEARS}
    idx_data = {y: {gu: (None if pd.isna(idx.loc[gu, y]) else float(idx.loc[gu, y])) for gu in GU_ORDER + ["소계"]}
                for y in YEARS if y in idx.columns}
    seoul_price = {y: price[y]["소계"] for y in YEARS}
    price_data = {y: {gu: price[y][gu] for gu in GU_ORDER} for y in YEARS}

    out = ROOT / "data"; out.mkdir(exist_ok=True)
    dump = lambda o: json.dumps(o, ensure_ascii=False, separators=(",", ":"))
    (out / "population.js").write_text(
        "// 서울 25개 구 주민등록인구 2005~2025 (매년)\n// 출처: 서울 열린데이터광장 주민등록인구\n"
        f"const POPULATION_DATA = {dump(pop_data)};\nconst POPULATION_TOTAL = {dump(pop_total)};\n", encoding="utf-8")
    (out / "price.js").write_text(
        "// 서울 25개 구 아파트 평당가(만원/평) 2005~2025\n"
        "// 실측 연도(ANCHOR_YEARS): 국토교통부 실거래 ㎡당 중앙값 × 3.3058\n"
        "// 그 외 연도: 한국부동산원 아파트 매매가격지수(서울 열린데이터광장)의 움직임으로 보간한 추정치\n"
        f"const ANCHOR_YEARS = {dump(ay)};\n"
        f"const PRICE_DATA = {dump(price_data)};\n"
        f"const SEOUL_PRICE = {dump(seoul_price)};\n"
        "// 실측 연도의 구별 상세: n=거래건수, avg=평균 거래가(만원), sqm=㎡당 중앙값(만원), low=10건 미만\n"
        f"const PRICE_DETAIL = {dump(detail)};\n"
        "// 실측 연도의 서울 전체 거래 통계 (2005년은 7~12월 104건뿐이라 앵커로 쓰지 않음)\n"
        f"const SEOUL_STATS = {dump(seoul_stats)};\n"
        f"// 아파트 매매가격지수 원자료 (2005~2024, 2021년부터 기준 개편)\nconst PRICE_INDEX = {dump(idx_data)};\n"
        f"const INDEX_BREAK_YEAR = {INDEX_BREAK};\n", encoding="utf-8")
    pd.DataFrame(pop_data).T.rename_axis("year").to_csv(out / "population.csv", encoding="utf-8-sig")
    pd.DataFrame(price_data).T.rename_axis("year").assign(서울=pd.Series(seoul_price)).to_csv(out / "price.csv", encoding="utf-8-sig")
    pd.DataFrame(idx_data).T.rename_axis("year").to_csv(out / "price_index.csv", encoding="utf-8-sig")
    rows = [{"연도": y, "구": gu, **detail[y][gu]} for y in detail for gu in GU_ORDER]
    pd.DataFrame(rows).to_csv(out / "price_detail.csv", index=False, encoding="utf-8-sig")
    print("완료:", out)


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("."))
