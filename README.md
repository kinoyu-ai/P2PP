# P2PS — Paint to PostScript

ブラウザ上で絵（線・図形）を描くと、リアルタイムで有効な **PostScript (`.ps` / `.eps`)** プログラムへ変換される静的ペイントスタジオです。ビルド不要の HTML / CSS / Vanilla JS（ES Modules）で構成されており、GitHub Pages でそのまま動作します。

## 主な機能

- **ペイント基本ツール**:
  - ペン（フリーハンド）、直線（`Shift` で 45° 固定）、連続線・多角形（クリックで頂点を繋ぎ、始点クリックで `closepath` 閉図形化）、**円弧 (`A`: 始点・終点・膨らみの 3 点で PostScript `arc` / `arcn` を出力)**、矩形（`Shift` で正方形）、楕円／円（`Shift` で正円）、**テキスト（複数フォント・サイズ・左/中央/右揃え・日本語CID対応・ドラッグで位置変更・ダブルクリックで再編集・矢印キー微調整）**
  - **点スナップ (`S`)**: 既存の端点・頂点・角・四分点・円弧端点へ自動吸着し、複数ストロークを誤差ゼロの同一座標で接続（`Alt` キー押下で一時解除）
  - ベクター消しゴム（フリーハンド線の部分的な切り欠き分割・図形の直接削除）
  - 8 色のアーカイブインク＋自由色ピッカー（線・塗り共通）、矩形・楕円・円弧・閉じた多角形の塗りつぶしトグル
  - 線幅調整（`0.5`〜`24 pt`）、線端スタイル（`setlinecap`: 丸・平・角）
  - Undo / Redo（最大 100 ステップ、`Ctrl+Z` / `Ctrl+Y`）、2 段階確認付き全消去（Undo 復元対応）、用紙サイズプリセット（4:3・ポストカード縦/横 `100×148mm`・A4 縦/横・正方形）
- **リアルタイム PostScript 変換（描画 → PS）**:
  - PostScript 標準座標系（左下原点 `(0, 0)`・ポイント単位 `pt`）と目盛定規・グリッド・`%%BoundingBox` 枠表示
  - **ベジェ曲線 (`curveto`)** と **折れ線 (`lineto`)** の即時切替、フリーハンドの **サンプリング間引きスライダー (`0`〜`40 pt` + リアルタイム点数表示)**、および座標・線幅の **整数出力オプション** による非破壊リアルタイム再計算
  - 標準 PostScript (`.ps` / `PS-Adobe-3.0`) と Encapsulated PostScript (`.eps` / `EPSF-3.0` + `%%HiResBoundingBox`) の切替・ダウンロード・ワンクリックコピー
  - **プレート台帳 (`#01`, `#02`, …)**: 描いたストローク（点数付き）と PostScript ブロックの 1 対 1 ホバー／クリック連動ハイライト・個別削除
- **PostScript → 動的プレビュー（コード実行・逆変換）**:
  - 右パネルの **`PS → プレビュー`** 切替から、PostScript コードを入力・編集・貼付・`.ps/.eps` ファイル読込（ドロップ対応）すると、ゼロ依存の組み込み PostScript Level 2 インタプリタがリアルタイムにプレビュー描画
  - パス描画 (`moveto`, `lineto`, `curveto`, `arc`, `arcn`, `arct`, `closepath`, `rectfill`, `rectstroke`, `clip`, `eoclip`, `setdash`)、色空間 (`setgray`, `setrgbcolor`, `sethsbcolor`, `setcmykcolor`)、座標変換 (`translate`, `rotate`, `scale`, `concat`, `matrix currentmatrix ... setmatrix`, `gsave`/`grestore`)、制御構文 (`def`, `{ ... }`, `dict`/`begin`/`end`, `if`/`ifelse`, `repeat`, `for`, `loop`/`exit`, 数学・三角関数)、テキスト (`findfont`, `scalefont`, `makefont`, `selectfont`, `show`, `stringwidth`, UTF-16BE 日本語 CID) に対応
  - `setpagedevice` の `/PageSize` および `%%BoundingBox`（負座標含む）に自動連動し、行番号付きエラー診断・無限ループ保護・4種類のプロシージャルサンプル（幾何学ロゼット／再帰フラクタル樹木／アナログ時計／ポストカード年賀状）・現在の描画コード取込を搭載

## ショートカットキー

| キー | 操作 |
| --- | --- |
| `P` / `L` / `K` / `A` / `R` / `O` / `T` / `E` | ペン / 直線 / 連続線 / 円弧 / 矩形 / 楕円 / 文字 / 消しゴム |
| `S` / `Alt` (長押し) | 点スナップ切替 / スナップ一時解除 |
| `Enter` / `Backspace` / `Esc` | 連続線の確定 / 直前頂点を戻す / 連続線・円弧をキャンセル |
| `↑` `↓` `←` `→` (`Shift` 併用) | 選択中テキストの位置を 1 pt（`Shift` で 10 pt）微調整 |
| `Shift` + ドラッグ | 45° 直線・正方形・正円に固定 |
| `[` / `]` | 線幅を細く / 太く |
| `G` | ポイントグリッド表示切替 |
| `Ctrl+Z` / `Ctrl+Y` (`Cmd+Shift+Z`) | 元に戻す / やり直し |
| `Delete` / `Backspace` | 選択中のパスを削除 |

## ローカル実行

ES Modules を使用しているため、任意の静的サーバーから `index.html` を開いてください。

```bash
npx serve .
```
