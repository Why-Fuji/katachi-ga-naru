# かたちが鳴る：描いた輪郭の固有振動を聴く打楽器

キャンバスに指かマウスで閉じた輪郭を描くと、その形を「縁を固定した膜（太鼓）」か「縁を単純支持した板（金属板）」として解析し、低い方から16個の固有振動モードと周波数を求める。形の内側をクリックすると、そこを叩いた音をモード合成で鳴らし、各モードがどれだけ鳴っているかをバーで示す。モード一覧で1つ選ぶと、変位の正負を青と赤で塗り分けた図に、振動しない節線（Chladni 図形）を重ねて描く。選んだモードの節線上を叩くとそのバーは0になり、その成分だけが音から消えるのを耳で確かめられる。プリセット（正方形・長方形・円・L字・星）に「歪み」スライダーを掛けて輪郭を少しずつ変えると、周波数も少しずつずれる。整数比に近い和音のような響きが、鈍い金属音へ移っていく過程を聴き比べられる。素材（drum/wood/metal）とハンマーの硬さで減衰と明るさが変わる。形やモデルを変えるたびに Worker で解き直すので、操作は止まらない。

## 企画

- 概要: 自由に描いた閉曲線を膜や板として離散化し、固有振動モードを計算してモード合成で音を鳴らします。叩く位置によって音色が変わり、各モードの節線パターンも可視化します。形を少し変えると音程と響きが連続的に変化します。
- 難所: 任意形状の格子でラプラシアン（板なら重調和演算子）の疎行列を組み、低次の固有値と固有ベクトルをLanczos法などで高速に求める必要があります。境界条件の誤差を抑えつつ、減衰を含むモード合成をWebAudioで遅延なく鳴らすのが難所です。
- 驚き: 正方形を少しずつ歪めると、和音のような響きが鈍い金属音に変わっていきます。叩いた点がちょうど節線上だとその音だけが消えるのを、耳で確かめられます。
- 中核技術: 形状の格子離散化、Lanczos固有値解法、モード合成とWebAudio、節線（Chladni図形）描画

## 作品タイプと制約

web 作品: index.html を入口とする複数ファイル（ES module の JS・CSS。データは JS モジュールとして同梱）。外部 CDN・Web フォント・API・ネットワーク通信は一切なし（CSP の connect-src 'none' で fetch・XHR・WebSocket は失敗する）。作品は CSP「sandbox allow-scripts allow-pointer-lock」の不透明オリジンで配信されるため、localStorage・sessionStorage・IndexedDB・Cookie は例外になる（使う場合は try/catch で無効でも動くこと）。Canvas 2D・WebGL・WebAudio・Pointer Lock を使ってよい。Web Worker は Blob URL から生成する（new Worker(URL.createObjectURL(new Blob([...]))）。import・<script src>・<link href>・画像などの URL はすべて相対パス（先頭に / を付けない。作品は /forge-app/<id>/ 配下で表示される）。画像・音は手続き生成か自作の SVG/PNG。sandbox のため次は動かない: フォームの送信（submit イベント・Enter による暗黙送信・requestSubmit は発生しない。入力は keydown・click で処理する）、a[download] などのファイルのダウンロード、window.open・ポップアップ・新しいウィンドウ、alert・confirm・prompt（無視され undefined・false・null を返す。確認や入力は DOM で作る）。受入条件とテストにダウンロード・ネイティブダイアログ・新しいウィンドウを含めない（書き出し機能は testHooks で生成データを返して検証する）。

## アーキテクチャ

【ファイル】index.html／style.css／src/main.js（起動・store・UI 結線・__app 公開）／rng.js（mulberry32）／shape.js（プリセット、描いた経路を閉じて弧長が等しい128点に再標本化し平滑化、歪み、面積、点内判定）／grid.js（ラスタ化・行列組立）／solver.js（帯 Cholesky・ブロック Lanczos・Jacobi 法）／worker.js（solver の関数群を toString で連結し Blob URL から Worker を生成。失敗時は同期実行）／synth.js（モード合成）／audio.js（WebAudio）／view.js（Canvas 描画・節線）／input.js（ポインタ・キー）。
【格子】領域は[0,1]²、節点は x_i=i/N（N=32〜80、既定50）。多角形の内部にある節点（辺から1e-9h以内は外部扱い）を未知数とし、4連結で最大の成分だけを残す。5点ラプラシアンを CSR（Float64Array）で組む。対角成分は4方向の和 Σ(近傍が未知数なら1、そうでなければ1/θ)/h²。θ は格子辺と輪郭の交点までの距離比で、[0.05,1]に制限し、1−1e-9を超えたら1に丸める。これで行列は対称のまま、形に対して連続に変わる。膜は A=L、板（単純支持）は A=L²（行列は作らず L を2回適用）。プリセットは square[0.1,0.9]²、rect[0.1,0.9]×[0.2,0.8]、circle（中心(0.5,0.5)、半径0.4、128頂点）、L字、5芒星。歪み d∈[0,1] では重心からの半径を(1+0.25d·sin(3φ+0.7))倍する。
【固有値】L を行優先の番号のまま帯 Cholesky 分解し、A⁻¹v を前進・後退代入で求める（板は2回）。A⁻¹ にブロック幅4のブロック Lanczos 法を適用する（完全再直交化、開始ブロックはシード付き乱数）。2ステップごとに投影行列を巡回 Jacobi 法で対角化し、上位 k 個の残差推定が1e-10未満になるか240次元に達したら止める。Ritz 値の逆数を昇順に k 個（既定16）採用する。ベクトルは L2 正規化し、絶対値最大の成分が正になるよう符号をそろえる。縮退した対もブロック単位で捉える。
【周波数】膜は f=c√λ、板は f=c'√λ。c と c' は、連続体の正方形プリセットの基本音が220Hz になる定数にピッチ倍率を掛けたもの。
【合成】打点で固有ベクトルを双線形補間して φ_k(p) を得て、a_k=φ_k(p)·exp(−(f_k/f_h)²) とする（f_h はハンマー soft/hard で決まる）。減衰は τ_k=τ0/(1+β·f_k/f_1)（drum は τ0=0.25s、metal は2.0s）。複素回転の漸化式で Float32Array を生成し、5ms のアタック窓を掛けてピークを0.9に正規化する。AudioBufferSourceNode で再生し、AudioContext は最初の操作で resume する。AudioContext が無ければ無音のまま続ける。
【状態】main.js が単一の store を持ち、dispatch で更新する。描画は rAF で、変更があったときだけ行う。波紋は固定 dt=1/60 で進める。
【描画】輪郭、内部セル、モードの符号付きカラーマップ、マーチングスクエアで求めた零等値線（節線）、打点と波紋。

## テスト用フック（testHooks）

window.__app（値は JSON 互換、配列は number[]）:
ready: boolean／whenReady(): Promise<void>
seed(n): void（Lanczos 開始ブロックなどの乱数を初期化し直す）
setPreset(name,d=0)・setPolygon(pts:[x,y][])・simulateDraw(pts): {ok,interior,vertexCount,area,error?}（error は 'degenerate'|'too_small'|'open'。成功したら同期で解き直す。simulateDraw はポインタ経路として input.js に通す）
setModel('membrane'|'plate')・setResolution(N)・setModeCount(k)・setMaterial('drum'|'wood'|'metal')・setHammer('soft'|'hard')・setPitch(r)・selectMode(k): void
solve(): {eigenvalues,frequencies,residuals,steps,ms}（同期）
requestSolve(): Promise<同じ形>（Worker 経由）
getState(): {status:'idle'|'solving'|'ready'|'error',error,model,N,h,interior,area,modeCount,eigenvalues,frequencies,residualMax,selectedMode,lastStrike:{x,y,modeAmps}|null,animTime,rippleAlpha,audioState:'running'|'suspended'|'unavailable'}
getMatrixInfo(): {n,nnz,bandwidth,symError,diagMin,diagMax}
getMode(k): {values:(number|null)[]（(N+1)²、行優先、外部は null）,min,max}
getOrthoError(): number（max|VᵀV−I|）
getNodalSegments(k): [x1,y1,x2,y2][]
renderStrike(x,y,{velocity=1,duration=1.5}): {sampleRate,length,peak,rms,modeAmps,envelope（10ms ごとの RMS）,centroid（Σf·a²/Σa²）}|null（形の外は null。再生しない）
strike(x,y): 同じ形（再生し、lastStrike を更新する）
step(n): void（1/60秒×n）
exportShape(): string（JSON {version:1,polygon,model,N,material}）／importShape(s): {ok,error?}

## マイルストーン

### M1 骨格：正方形が鳴る

目標: index.html から ES module で起動する。プリセットをラスタ化して行列を組み、最小の固有値を数個求め、クリックで減衰する正弦の和を鳴らすまでの一連の流れを作る。

受入条件:
- 読み込みから5秒以内に __app.ready===true かつ getState().status==='ready'。コンソールエラーは0件
- setResolution(50); setPreset('square') の後、getState().interior===1521、getMatrixInfo() が n===1521・nnz===7449・symError===0 を返す
- square（N=50）で diagMin と diagMax がどちらも10000に相対誤差1e-9以内で一致する
- setPreset('rect')（N=50）の後、interior===1131
- square・k=4 の solve() の eigenvalues が昇順で、λ1 が離散解 (4/h²)·2sin²(π·0.02/1.6) に相対誤差1e-6以内で一致する
- renderStrike(0.3,0.4) が null でなく、length===round(1.5·sampleRate)、0<peak≤0.9+1e-6
- seed(7) の後に2回 solve() すると eigenvalues が完全に一致（===）。seed(8) では全固有値が seed(7) の結果と相対誤差1e-9以内で一致する

### M2 帯 Cholesky と ブロック Lanczos による高精度固有解析

目標: A⁻¹ に対するブロック Lanczos 法で、縮退を含む低次16〜24モードを高速・高精度に求め、Worker でも同じ結果を得る。

受入条件:
- square・N=50・k=16 の16個の固有値が、離散解析解 (4/h²)(sin²(mπh/1.6)+sin²(nπh/1.6)) を小さい順に並べた16個とそれぞれ相対誤差1e-8以内で一致する
- square で (1,2)/(2,1) の縮退対について、λ2 と λ3 の相対差が1e-9未満で、そこに当てはまる固有値がちょうど2個ある
- solve() 後の residualMax<1e-8 かつ getOrthoError()<1e-10
- circle・N=64 で λ1 が (2.40483/0.4)²=36.144 に1.5%以内、λ2/λ1 が 2.5387 に1.5%以内、λ2 と λ3 の相対差が1%以内
- 性能：square・N=50・k=16 の solve().ms<400、circle・N=80・k=24 の solve().ms<1500
- requestSolve() の eigenvalues が、同じシードの solve() と相対誤差1e-12以内で一致する。待っている間に setTimeout(0) のコールバックが解決より先に実行される

### M3 モード合成と叩く位置

目標: 打点・ハンマー・素材に応じた振幅と減衰でモード合成を行い、節線上の打撃でそのモードが消えることを確かめられるようにする。

受入条件:
- square・pitch 1 で frequencies[0] が220±0.5Hz。全 k で frequencies[k]/frequencies[0] と √(λk/λ1) の差が1e-9以内
- rect（N=50）で renderStrike(0.5,0.37) を行うと、x 反対称なモード（getMode で max|φ(x,y)+φ(1−x,y)|<1e-6·max|φ|）すべてで |modeAmps[k]|<1e-6·max|modeAmps|。そのようなモードは先頭16個に1つ以上ある
- rect の中心 (0.5,0.5) を叩くと、x 反対称または y 反対称なモードの振幅がすべて1e-6·max 未満、少なくとも1つのモードの振幅が0でない
- 同じ引数で renderStrike を2回呼ぶと length・peak・rms が完全に一致（===）。peak は[0.5,0.9+1e-6]
- setMaterial('drum') では envelope[100]<0.1·max(envelope)。setMaterial('metal') では envelope[100]>0.2·max(envelope)
- 同じ打点で setHammer('hard') の centroid が setHammer('soft') より20%以上大きい
- renderStrike（1.5秒・16モード）の実行時間が25ms未満
- 形の外 (0.02,0.02) を叩くと renderStrike は null を返し、strike の後も getState().lastStrike は変わらない

### M4 自由描画・板モデル・節線・連続変形

目標: 描いた輪郭の取り込み、単純支持の板、節線の抽出、θ による補正で形の変化に連続に追従する解析を実装する。

受入条件:
- 半径0.35の円を200点で simulateDraw すると ok===true、vertexCount===128、area が π·0.35² に2%以内
- 始点と終点が0.3離れた経路を simulateDraw すると error==='open' を返し、直前の eigenvalues は変わらない
- square・plate の固有値が、同じ N の membrane の固有値の2乗と相対誤差1e-7以内で一致する。plate の frequencies[0] は220±0.5Hz
- circle で歪み d を0から1まで0.01刻みで変えたとき、隣り合う d の間の frequencies[0] の相対変化がすべて1%未満。d=0 と d=1 では2%以上違う
- rect で最も低い x 反対称モードの getNodalSegments が1本以上あり、すべての端点で |x−0.5|≤h
- exportShape→importShape で同じ形を読み直すと、eigenvalues が相対誤差1e-12以内で一致する
- star と L の各プリセットで residualMax<1e-8、全固有値が正で昇順

### M5 仕上げ：操作感・見た目・堅牢性・性能

目標: 異常な入力への対処、キー操作、オーディオやストレージが使えない環境での動作、メインスレッドを止めない応答性、高 DPI での描画を仕上げる。

受入条件:
- 2点だけの setPolygon は error==='degenerate'、面積1e-4の三角形は error==='too_small'。どちらも status は 'ready' のままで、直前のモードが残る
- シード付き乱数で作った多角形（3〜40頂点、自己交差あり）100個を setPolygon→solve しても例外は0件。ok の結果はすべて residualMax<1e-7、固有値が正で昇順
- keydown 'ArrowRight' で selectedMode が1増え、modeCount−1 で止まる。'p' で model が membrane と plate の間で切り替わる
- strike の後に step(60) を呼ぶと animTime がちょうど1.0±1e-9増える。step(120) 以降は rippleAlpha===0
- window.AudioContext を undefined にして起動しても ready===true。strike は数値データを返し、audioState==='unavailable'、例外は0件
- localStorage へのアクセスが例外を投げる sandbox 環境でも ready===true、コンソールエラーは0件
- N=80 の circle で requestSolve を実行している間、PerformanceObserver(longtask) が50msを超えるタスクを記録しない
- canvas.width が clientWidth×devicePixelRatio と±1px以内で一致する

## 品質基準

- 性能：既定の N=50・16モードの再解析が Worker で400ms以内に終わり、解析中もポインタ操作と描画が60fpsを保つ
- 発音遅延：クリックから音のバッファ生成まで25ms未満。ピークは0.9以下でクリップしない。5msのアタック窓でクリックノイズが出ない
- 精度：正方形・長方形で離散解析解と相対1e-8以内、円で連続解と1.5%以内。すべてのモードで残差1e-8未満、直交誤差1e-10未満
- 連続性：形の小さな変化に対して周波数が連続に変わる（d を0.01動かしても f1 の相対変化は1%未満）
- 決定性：同じシード・同じ入力なら固有値・合成波形・アニメーション状態が完全に一致する
- 堅牢性：開いた経路、自己交差、極小の形、AudioContext やストレージが無い環境でも例外を出さず、状態を保ってエラーを DOM に表示する
- 視覚品質：符号付きカラーマップ・節線・輪郭・打点の波紋が高 DPI で滲まず、選択中のモードと周波数が常に読める
- 操作性：マウス・タッチ・キーボードだけで描画、モード選択、モデル切替、打撃のすべてができる
