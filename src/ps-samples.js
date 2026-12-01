/**
 * Curated procedural PostScript (.ps) showcase programs for P2PS's
 * live PostScript-to-Preview mode. Every sample uses authentic Red Book
 * operators (def, repeat, for, ifelse, rotate, gsave/grestore, curveto,
 * arc, setdash, stringwidth, UTF-16BE Japanese CID fonts).
 */

export const PS_CODE_SAMPLES = [
  {
    id: 'rosette',
    name: '幾何学ロゼット（rotate / repeat）',
    code: `%!PS-Adobe-3.0
%%Title: Copperplate Geometric Rosette
%%BoundingBox: 0 0 640 480
<< /PageSize [640 480] >> setpagedevice

% --- パラメータ（数値を変えると即座にプレビュー更新） ---
/petals 24 def
/radius 150 def

1 setlinecap 1 setlinejoin

% 外枠のダブル罫線
0.106 0.165 0.239 setrgbcolor
1.2 setlinewidth
24 24 592 432 rectstroke
[4 4] 0 setdash
0.200 0.361 0.506 setrgbcolor
0.8 setlinewidth
32 32 576 416 rectstroke
[] 0 setdash

% 中心へ移動してロゼットを描画
gsave
  320 245 translate

  % 補助同心円
  0.200 0.361 0.506 setrgbcolor
  0.75 setlinewidth
  [3 4] 0 setdash
  newpath 0 0 radius 0 360 arc stroke
  newpath 0 0 radius 0.62 mul 0 360 arc stroke
  [] 0 setdash

  % 回転しながら花弁ベジェ曲線を描く
  1.35 setlinewidth
  0 1 petals 1 sub {
    /i exch def
    gsave
      i 360 petals div mul rotate
      i 2 mod 0 eq {
        0.106 0.165 0.239 setrgbcolor
      } {
        0.639 0.302 0.125 setrgbcolor
      } ifelse
      newpath
      0 0 moveto
      radius 0.45 mul radius 0.38 mul
      radius 0.85 mul radius 0.25 mul
      radius 0 curveto
      radius 0.85 mul radius -0.25 mul
      radius 0.45 mul radius -0.38 mul
      0 0 curveto
      stroke
    grestore
  } for

  % 中心の真鍮メダリオン
  0.639 0.302 0.125 setrgbcolor
  newpath 0 0 18 0 360 arc fill
  1 1 1 setrgbcolor
  newpath 0 0 8 0 360 arc fill
grestore

% キャプション
/Helvetica-Bold findfont 14 scalefont setfont
0.106 0.165 0.239 setrgbcolor
320 46 moveto
(GUILLOCHE ROSETTE — 24 PETALS) dup stringwidth pop 2 div neg 0 rmoveto show

showpage
%%EOF
`,
  },
  {
    id: 'fractal-tree',
    name: '再帰フラクタル樹木（def / ifelse）',
    code: `%!PS-Adobe-3.0
%%Title: Recursive Fractal Tree
%%BoundingBox: 0 0 640 480
<< /PageSize [640 480] >> setpagedevice

% --- パラメータ（角度や深さを変えてみてください） ---
/angleLeft  26 def
/angleRight 22 def
/shrink     0.72 def
/maxDepth   8 def

1 setlinecap

% 再帰手続き（ローカル辞書で変数をスコープ分離）: len depth branch
/branch {
  4 dict begin
  /depth exch def
  /len exch def
  depth 0 gt {
    % 深さに応じて幹から新緑へ色を変化
    depth 2 le {
      0.149 0.361 0.259 setrgbcolor
    } {
      depth 4 le {
        0.639 0.302 0.125 setrgbcolor
      } {
        0.106 0.165 0.239 setrgbcolor
      } ifelse
    } ifelse

    depth 0.85 mul setlinewidth
    newpath
    0 0 moveto
    0 len lineto
    stroke

    0 len translate

    gsave
      angleLeft rotate
      len shrink mul depth 1 sub branch
    grestore
    gsave
      angleRight neg rotate
      len shrink mul depth 1 sub branch
    grestore
  } {
    % 枝先に小さな実を描く
    0.710 0.200 0.165 setrgbcolor
    newpath 0 0 2.6 0 360 arc fill
  } ifelse
  end
} def

% 地面のライン
0.200 0.361 0.506 setrgbcolor
1.2 setlinewidth
newpath 80 62 moveto 560 62 lineto stroke

% 樹木のルートから再帰開始
gsave
  320 62 translate
  102 maxDepth branch
grestore

/Times-Italic findfont 15 scalefont setfont
0.106 0.165 0.239 setrgbcolor
320 30 moveto
(Recursive PostScript Tree — depth 8) dup stringwidth pop 2 div neg 0 rmoveto show

showpage
%%EOF
`,
  },
  {
    id: 'clock',
    name: '精密アナログ時計（for / sin / cos）',
    code: `%!PS-Adobe-3.0
%%Title: Precision PostScript Clock
%%BoundingBox: 0 0 500 500
<< /PageSize [500 500] >> setpagedevice

% 時刻設定（10時10分）
/hour 10 def
/minute 10 def

1 setlinecap 1 setlinejoin

gsave
  250 250 translate

  % 文字盤ベゼル
  0.106 0.165 0.239 setrgbcolor
  4 setlinewidth
  newpath 0 0 192 0 360 arc stroke
  1.2 setlinewidth
  newpath 0 0 182 0 360 arc stroke

  % 60分の目盛り
  0 1 59 {
    /m exch def
    gsave
      m 6 mul neg rotate
      m 5 mod 0 eq {
        0.106 0.165 0.239 setrgbcolor
        2.6 setlinewidth
        newpath 0 162 moveto 0 178 lineto stroke
      } {
        0.200 0.361 0.506 setrgbcolor
        0.9 setlinewidth
        newpath 0 170 moveto 0 178 lineto stroke
      } ifelse
    grestore
  } for

  % 1〜12の数字を極座標で配置
  /Helvetica-Bold findfont 20 scalefont setfont
  0.106 0.165 0.239 setrgbcolor
  1 1 12 {
    /h exch def
    /ang 90 h 30 mul sub def
    /rx ang cos 138 mul def
    /ry ang sin 138 mul 7 sub def
    /label h 4 string cvs def
    rx ry moveto
    label dup stringwidth pop 2 div neg 0 rmoveto show
  } for

  % 時針
  gsave
    hour 30 mul minute 0.5 mul add neg rotate
    0.106 0.165 0.239 setrgbcolor
    6 setlinewidth
    newpath 0 -16 moveto 0 98 lineto stroke
  grestore

  % 分針
  gsave
    minute 6 mul neg rotate
    0.200 0.361 0.506 setrgbcolor
    3.6 setlinewidth
    newpath 0 -20 moveto 0 146 lineto stroke
  grestore

  % 秒針（銅版アクセント）
  gsave
    -150 rotate
    0.639 0.302 0.125 setrgbcolor
    1.6 setlinewidth
    newpath 0 -28 moveto 0 156 lineto stroke
  grestore

  % 中心ピン
  0.639 0.302 0.125 setrgbcolor
  newpath 0 0 7 0 360 arc fill
  1 1 1 setrgbcolor
  newpath 0 0 2.5 0 360 arc fill
grestore

showpage
%%EOF
`,
  },
  {
    id: 'postcard-nenga',
    name: 'ポストカード年賀状（縦 283×420 pt）',
    code: `%!PS-Adobe-3.0
%%Title: PostScript Postcard
%%BoundingBox: 0 0 283 420
<< /PageSize [283 420] >> setpagedevice

1 setlinecap 1 setlinejoin

% 外枠の飾り罫
0.106 0.165 0.239 setrgbcolor
1.2 setlinewidth
18 18 247 384 rectstroke
[3 3] 0 setdash
0.639 0.302 0.125 setrgbcolor
0.8 setlinewidth
24 24 235 372 rectstroke
[] 0 setdash

% 初日の出（朱赤の円）
0.710 0.200 0.165 setrgbcolor
newpath 141.5 230 56 0 360 arc fill

% 遠景の山なみ（ベジェ曲線）
0.200 0.361 0.506 setrgbcolor
newpath
24 140 moveto
80 205 155 195 259 155 curveto
259 112 lineto
24 112 lineto
closepath
fill

% 手前の富士山シルエット（なだらかな山頂台形＋裾野）
0.106 0.165 0.239 setrgbcolor
newpath
24 112 moveto
88 134 115 175 129 205 curveto
154 205 lineto
168 175 195 134 259 112 curveto
closepath
fill

% 冠雪（山頂に沿ってギザギザの雪化粧）
1 1 1 setrgbcolor
newpath
129 205 moveto
154 205 lineto
165 182 lineto
154 188 lineto
141.5 178 lineto
129 188 lineto
118 182 lineto
closepath
fill

% 日本語タイトル（UTF-16BE: 謹賀新年）
/Ryumin-Light-UniJIS-UTF16-H findfont 34 scalefont setfont
0.106 0.165 0.239 setrgbcolor
141.5 330 moveto
<8B398CC065B05E74> dup stringwidth pop 2 div neg 0 rmoveto show

/Times-Italic findfont 14 scalefont setfont
0.639 0.302 0.125 setrgbcolor
141.5 72 moveto
(Happy New Year — PostScript Edition) dup stringwidth pop 2 div neg 0 rmoveto show

showpage
%%EOF
`,
  },
];
