# 산포도 군집 외곽선 (볼록 껍질 · 95% 타원) — 기획 (2026-12-10)

상태: 사용자 승인(2026-12-10, 「전부다합시다」) — 1~3단계와 이 문서. 기본값 「없음」.
배포(GitHub push, asg-saas-v2 고정 커밋 갱신, 컨테이너 재빌드)는 별도 승인 대상.

## 1. 요청

> "Convex Hull이 꽤 좋은 툴인거 같아요. 신뢰타원도 마찬가지죠. snp-analyze 에 넣을 수 있도록 조사기획하세요"

소나무 78 SNP 최종보고서(asg-saas-v2 연구 게시판 #36)에서 판정 군집을 볼록 껍질로 묶은 그림을 쓴 뒤의 요청.

## 2. 현황 조사

| 항목 | 현재 | 근거 |
|---|---|---|
| 판정 방식 | 1차원 혼합분포(arcsine-sqrt FAM 비율, tied 공분산) + 원점에서 뻗는 경계선 | `app/processing/clustering.py` |
| 화면 산포도 | 플레이트 전체 `ScatterPlot.tsx`, 마커별 `MarkerScatterPlot.tsx` (Plotly `scattergl`) | |
| NTC 모서리 끌기 | **마지막 trace**를 인덱스로 restyle | `ScatterPlot.tsx` `gd.data.length - 1`, `MarkerScatterPlot.tsx` 동일 |
| 경계선·NTC 사분면 | layout `shapes`, 끌기 갱신이 shape 인덱스에 의존 (`ntcDragRelayout`) | `lib/scatter-axes.ts` |
| 출력 그림 | matplotlib 한 함수(`build_scatter_figure`)가 PDF·XLSX·PPTX·PNG ZIP 전부 그림 | `app/reporting/charts.py`, `snapshot_presentation.figure_options` |
| 출력 옵션 전달 | `orientation` 쿼리 → `ExportOptions` → `ResultSnapshot` → `figure_options` | `routers/export*.py`, `data.py` |

## 3. 설계

### 3.1 두 도구의 역할

| | 볼록 껍질 (hull) | 95% 예측 타원 (ellipse) |
|---|---|---|
| 의미 | 그 판정의 웰이 실제로 차지한 영역 | 같은 분포에서 새 웰이 95% 확률로 들어올 영역 |
| 최소 웰 수 | 1 (점 하나 = 작은 원) | 5 (n−2 < 3이면 F 분위수가 폭주) |
| NTC | 점선 껍질 | 그리지 않음 |
| 쓰임 | 군집 간 간격·겹침을 한눈에 | 판정과 어긋나 보이는 웰 찾기 (3단계 QC) |

둘 다 **설명용**이다. 판정은 1차원 비율과 경계선으로 정해지고 외곽선은 아무 판정도 바꾸지 않는다.
선택 상자 title에 그 문구를 둔다.

### 3.2 수식

- 볼록 껍질: Andrew monotone chain. 각 점을 축 범위의 3.5% 반지름 원(24각형)으로 부풀린 뒤 껍질을 구한다.
  축마다 RFU 범위가 달라도 원으로 보이도록 축 범위로 정규화한 좌표에서 계산하고, 「비율 고정」이 켜져 있으면 두 축에 같은 범위를 쓴다.
- 95% 예측 타원(Hotelling): 표본 평균·공분산(n−1), 반지름 배수
  `k² = 2(n−1)(n+1) / (n(n−2)) · F₀.₉₅(2, n−2)`,
  `F_p(2, m) = (m/2)·((1−p)^(−2/m) − 1)` (닫힌 형태라 통계 라이브러리 불필요).
  n → ∞에서 χ²(2) 반지름 √(−2 ln 0.05) ≈ 2.448로 수렴. 신뢰타원(평균의 신뢰영역)이 아니라 **예측** 타원이다 — 웰 하나가 밖에 있는지 판단하려면 이쪽이 맞다.
- 공선 군집: 작은 고유값을 큰 값의 1e-6 배로 하한을 두어 NaN 대신 가는 타원으로 그린다.
- 바깥 판정: 마할라노비스 거리² > k².

### 3.3 화면 (1단계)

- 설정 `clusterOutline: 'off' | 'hull' | 'ellipse'`, 기본 `'off'` (기존 사용자의 그림은 바뀌지 않음). 저장소 버전 변경 불필요.
- `ScatterViewControls`에 선택 상자(`data-testid="cluster-outline-select"`), 두 산포도가 공유.
- 외곽선 trace는 **배열 맨 앞에** 넣는다 — NTC 모서리 끌기가 마지막 trace를 인덱스로 고치기 때문. layout shape는 쓰지 않는다(경계선 shape 인덱스 보존).
- `type: scatter`, `fill: toself`(투명도 0.08), `hoverinfo: skip`, `showlegend: false`, customdata 없음 → 클릭·선택 처리에 걸리지 않음.
- 외곽선이 켜져 있을 때만 판정 trace에 `legendgroup` = 판정 키를 붙여, 범례에서 판정을 끄면 외곽선도 같이 꺼진다.
- 대상: 유전형 판정(`dosageOfLabel` ≠ null)과 NTC. Unassigned·Undetermined·No amplification은 제외.

### 3.4 출력 (2단계)

- `app/reporting/cluster_outline.py`: 같은 상수·같은 수식의 numpy 구현(scipy 의존성 추가 없음).
- `build_scatter_figure(..., cluster_outline=)`: 점 아래(zorder 1.5/1.6)에 채움·선, NTC 점선.
- 쿼리 `cluster_outline=off|hull|ellipse` (생략 = off, 그 밖의 값 400)를 PDF·XLSX·PPTX·PNG ZIP 네 경로에 추가.
  `ExportOptions`/`ResultSnapshot` 끝에 기본값 있는 필드로 추가(위치 인자 호환 — `test_contract_stepone` 규칙).
- 프런트 `exportQuery`는 `off`일 때 쿼리를 보내지 않아 기본 요청 URL이 그대로다.
- 공통 기대값 `tests/fixtures/cluster_outline/cases.json`: 두 구현과 독립적으로 numpy로 계산(`make_cases.py`), TS·Python 테스트가 같이 읽는다. 한쪽만 바꾸면 다른 쪽 테스트가 깨진다.

### 3.5 QC 경고 (3단계)

- 타원 모드에서 자기 판정의 95% 타원 밖 웰을 주황 빈 원으로 표시하고, 산포도 아래에 웰 목록을 적는다
  (「판정은 바뀌지 않았습니다」). 웰 5개 미만이라 타원을 못 그린 판정도 같은 줄에 알린다.
- 출력 그림에는 같은 빈 원과 범례 항목 `Outside 95% ellipse (n=…)`.
- 경고일 뿐 판정·QC 상태·내보내기 표에는 손대지 않는다.
- 해석 주의: 정상 분포라도 웰의 약 5%는 밖에 나온다. 웰 40개 군집이면 2개 안팎은 정상이다.

## 4. 검증

| 범위 | 명령 | 결과 |
|---|---|---|
| 기하 (TS) | `npx vitest run src/lib/cluster-outline.test.ts` | 공통 fixture 대조 |
| 화면 컴포넌트 | `ScatterPlot.outline.test.tsx`, `MarkerScatterPlot.outline.test.tsx` | 앞 배치·마지막 trace 보존·바깥 웰 표시 |
| 출력 쿼리 | `lib/orientation-contract.test.ts` | off일 때 미전송 |
| 기하·그림·경로 (Py) | `venv/bin/pytest tests/test_cluster_outline.py` | fixture 대조, 4경로 전달·실제 생성 |
| 전체 | `npx tsc -b`, `npm run lint`, `npm test`, `npm run build`, `venv/bin/pytest` | |
| e2e | `tests/36-cluster-outline.spec.ts` (포트 8002) | 선택 → trace 생성 → 끄기 |

## 5. 배포 (별도 승인)

1. 브랜치 `feat/cluster-outline` push → main 병합.
2. asg-saas-v2 `docker-compose.yml`의 snp-analyzer 고정 커밋 갱신.
3. `docker compose -f docker-compose.yml -f docker-compose.dbdrive.yml up -d --build snp-analyzer`.
4. 공개 URL로 확인: `https://asgdesigner2.ivttools.com/snp-analyze/api/version`, 화면에서 외곽선 선택·PDF 출력.
