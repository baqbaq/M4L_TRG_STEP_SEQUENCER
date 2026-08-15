# STEP_SEQUENCER_16 — Max for Live MIDI Effect

16ステップのランダム候補付きノートシーケンサー。

## 仕様

- 同じMIDIノートが来るたびにステップが1つ進む(nstepで折り返し、既定16・最大64)
- 違うMIDIノートが来るとステップ1に戻る(ただし下記の「開始ステップ制御鍵盤」の対象ノートの場合は
  ステップ1ではなく、そのノートに対応する開始ステップに飛ぶ)
- 各ステップは最大3候補(ノート番号 0-127)を持ち、トリガーごとにその中からランダムに1つ選ばれる
- 候補が1つも無いステップは発音しない

### 開始ステップ制御鍵盤(低音域)

低いオクターブのノートを「どのステップから始めるか」の指定に使える:

| 入力ノート | 動作 |
|---|---|
| C0 (MIDI 24) | ステップをリセット(ステップ1に戻す)。**発音はしない** |
| C1 (MIDI 36) | ステップ1から開始 |
| C#1 (MIDI 37) | ステップ4から開始 |
| D1 (MIDI 38) | ステップ8から開始 |
| D#1 (MIDI 39) | ステップ12から開始 |
| (以降1半音ごとに+4ステップ) | ステップ60まで対応(MIDI 51 = C1から15半音上) |

計算式: `開始ステップ = max(1, 4 × (ノート番号 − 36))`。この範囲の同じノートを連打した場合は
通常のノートと同様に、そこから1ステップずつ進む(飛び先固定ではない)。この範囲外の低音(C0を除く)
は特別扱いされず、通常の「違うノート→ステップ1」の挙動になる。

## 実装上の前提(要確認・後で変更可)

- **モノフォニック前提**: 入力ノートごとに直前の出力ノートを覚えておき、次のトリガー時に
  前の出力ノートのnote-offを送ってから新しい出力ノートを鳴らす(音の鳴りっぱなし防止)
- 入力のnote-off(velocity=0含む)は、対応する出力ノートのnote-offをそのまま送る
- velocityは入力の値をそのまま出力に使う
- 候補の「空き」は`live.step`のvelocity=0(=そのステップにノートが描かれていない状態)を
  空きスロットの目印として使っている

## ファイル構成

```
STEP_SEQUENCER_16/
  STEP_SEQUENCER_16.amxd   Max for Liveデバイス本体(生成済み)
  STEP_SEQUENCER_16.amxd.bak  Live作成直後の空テンプレートのバックアップ
  build-amxd.js             .amxdのpatcher内容を生成するスクリプト(再実行可能)
  sequencer-core.js         純粋ロジック(Maxに依存しない、テスト済み)
  sequencer-core.test.js    ユニットテスト(node --test で実行可)
  sequencer-node.js         node.script用グルーコード(Max/Live⇔ロジックの橋渡し)
```

## UI: live.step(ピアノロール)

音域の入力には`live.step`というMax純正のピアノロール型UIオブジェクトを使っている。
`live.grid`と違い、実際の鍵盤画像・マウスでの上下スクロール/ズームを最初から内蔵しているので、
C1〜C6のような広い音域でも(見えている1オクターブ分だけでなく)自由に描き込める。

- `nseq 3`(3シーケンス = 3候補レイヤー)、`nstep 16`
- 候補として使わないレイヤー(velocity, duration, extra1, extra2)は表示OFFにしてあり、
  ピアノロールのバー(pitch)だけが見える状態にしている
- 1つのステップに複数シーケンスでノートを描けば、それが「そのステップの複数候補」になる

## 内部構成(.amxd) — データ取得の仕組み

`live.step`はデータ量が多く、選択状態を丸ごと監視し続けるのは大掛かりになるため、
**トリガーされた瞬間にその場で問い合わせる**方式にした:

```
notein -> pack 0 0 0 -> prepend note -> node.script(sequencer-node.js)
  node.script: 同じノート/違うノートからステップ番号(0-15)を決定(テスト済みロジック)
  -> outlet0: "stepquery <step+1> <velocity> <channel>"

route stepquery (node.scriptの出力を振り分け)
  -> unpack 0 0 0 -> t i i i (右から順に3回、ステップ番号を運ぶ)
     -> message "target_seq 1, getstep $1" -> live.step
     -> message "target_seq 2, getstep $1" -> live.step
     -> message "target_seq 3, getstep $1" -> live.step
  (unmatched側 = 素のノートリストはそのまま unpack -> noteout へ)

live.step outlet3(dumpout): 各getstepへの返信 "step <idx> <pitch> <vel> <dur> <extra1> <extra2>"
  -> route step (先頭の"step"を除去) -> zl group 3(3件たまったら1つの18個の数値リストにまとめて出力)
  -> prepend stepresult -> node.script

node.script: "stepresult <18個の数値>" を受け取り、3候補(各6個ずつ)のうちvelocity>0のものだけを
  対象にランダムに1つ選び、保留していた元のnote/velocity/channelで実際のnote-onを送る
  (さらに直前の出力ノートのnote-offも、鳴りっぱなし防止のため送る)
```

デバッグ用に`live.step`のdumpout生データをそのまま見られる`print live.step-raw`も繋いである。

## ⚠️ この設計はまだ未検証です

`getstep`の返信フォーマット・実行順序はMaxの公式リファレンスの記述に基づいて実装したが、
実際にMax上で動かして確認できていない。動作確認をお願いしたい:

1. 同じ場所に上書きしてLiveでデバイスを開き直す
2. `live.step`のピアノロールに、いくつかのステップへ音を描き込む(複数シーケンスに同じステップで
   描けば、それが複数候補になる)
3. MIDIキーボードでノートを送り、正しくstep1→2→3…と進むか、別ノートでstep1に戻るか、
   複数候補のステップでランダムに変わるかを確認
4. **もし音が出ない/おかしい場合**は、Max Console(Window > Max Console)を開いた状態で
   もう一度試し、`live.step-raw`や`sequencer-node`関連の出力をコピーして教えてほしい。
   そこから`getstep`の実際の返信フォーマットに合わせて`sequencer-node.js`側を調整する

### 生成スクリプトの再実行

配線を作り直すなど、`.amxd`を作り直したい場合:

```bash
"/Applications/Ableton Live 12 Suite.app/Contents/App-Resources/Max/Max.app/Contents/Resources/C74/packages/Node for Max/source/bin/osx/node/node" build-amxd.js
```

既存の`obj-3`,`obj-4`,`obj-5`,`obj-9`(元のコメント類)以外は配線ロジックごと毎回作り直すが、
**すでにあるオブジェクトの位置(パッチング位置・プレゼンテーション位置・プレゼンテーションON/OFF)は
再生成前の状態を読み取って保持する**ので、Max上でPresentation Modeを使って手で並べ替えた見た目は
消えない。位置が保持されるのは既存オブジェクト(同じidを持つもの)だけで、スクリプトが新しく追加した
オブジェクトはデフォルト位置で出てくる。

手でパッチに直接オブジェクトを足した場合(このスクリプトが管理していないid)は、次回の再生成で
消えるので注意。

## テスト方法(手動セットアップ不要)

Node/npmが未インストールでも、Ableton Live 12に同梱のNode for Max用ランタイムで実行できる:

```bash
"/Applications/Ableton Live 12 Suite.app/Contents/App-Resources/Max/Max.app/Contents/Resources/C74/packages/Node for Max/source/bin/osx/node/node" --test sequencer-core.test.js
```

ここでテストできるのはステップ進行・ランダム選択などの純粋ロジックのみ。`live.step`との
実データのやり取りはMax上での実動作確認が必要。
