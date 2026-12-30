# LibreCorsa 日本語ローカライズ用語集 (`ja`)

## スタイルガイド

- **文体・トーン**: 説明文・案内文・確認ダイアログには丁寧で簡潔な**です・ます調**を使用します（例: `保存しました。`、`もう一度お試しください。`）。開発者の一人称メッセージは自然な丁寧体（`引き続き対応していきます` など）で表現します。
- **ボタン・ラベル・HUD**: 簡潔な体言止め（名詞形）や短い動詞で表記します（例: `保存`、`続ける`、`キャンセル`、`適用`、`リセット`）。特に `hud.` と `hudStyles.` 領域は表示領域が狭いため、可能な限り短く記述します。
- **英語のまま維持する項目**: 車名、サーキット名、ドライバー名、`LibreCorsa`、略語（`DRS`、`ERS`、`ABS`、`TC`、`MFD`、`HUD`、`FFB`）、単位（`km/h`、`mph`、`rpm`）、セクター・順位コード（`S1`/`S2`/`S3`、`P1`/`P2`）、HUD 短縮コード（`FL`、`PB`、`ELEC`、`TYRE`、`L{lap}`、`T{turn}` など）、キーボードのキー名（`Esc`、`Shift`、`Enter`、`Space`、`F8`、`WASD`、`Ctrl+V` など）、コントローラーのボタン名（`Cross`、`Circle`、`A`、`B`、`L3`、`R2`、`LB` など）は原文のまま維持します。
- **句読点・引用符**: 日本語標準の句読点（`、` `。`）と全角記号（必要に応じて `「」`）を使用します。ICU MessageFormat の規則に従い、リテラルの ASCII シングルクォート `'` は使用しないでください（必要な場合は `’` を使うか自然に言い換えます）。
- **複数形（ICU Plural）**: 日本語の CLDR 規則に従い `other` のみを使用します。ただし英語原文に `=0` または `=1` の分岐がある場合はそのまま維持します。
- **大文字・小文字**: 英語 UI で大文字表示されるラベルも、日本語では通常の表記規則に従います。

## 用語集

| English | 日本語 | 備考 |
|---|---|---|
| Drive | 走行 | メインメニューの開始ボタン（文脈により `走行開始`） |
| lap | ラップ | |
| lap time | ラップタイム | |
| best lap | ベストラップ | |
| fastest lap | ファステストラップ | レース全体の最速ラップ |
| personal best | 自己ベスト | HUD 略語は `PB` を維持 |
| last lap | 前ラップ | 直前の完了ラップ（最終周の文脈では `ファイナルラップ`） |
| final lap | ファイナルラップ | 最終周通知・タワー・HUD |
| out lap | アウトラップ | ピットアウト直後のラップ |
| optimal lap | 理論値 | HUD 短いラベル（理論最速ラップ） |
| predicted lap | 予測 | HUD 短いラベルも `予測` |
| on a PB | PBペース | HUD 短いタグ |
| reference lap | 基準ラップ | |
| compared lap | 比較ラップ | |
| lap comparison | ラップ比較 | |
| sector | セクター | `S1`/`S2`/`S3` コード維持 |
| lap board | リーダーボード | サーキット・車種別のオンラインタイム表（短い文脈で `ラップボード` 可） |
| Hall of Fame | 殿堂 | 歴代最速ラップ記録 |
| GOAT (badge) | GOAT | 英語のまま（バッジ名・短いタグ） |
| weekly challenge | ウィークリーチャレンジ | |
| time trial | タイムトライアル | |
| practice | プラクティス | 必要に応じて `フリー走行` |
| race | レース | |
| AI race | AIレース | |
| grid | グリッド | スターティンググリッド |
| pole position | ポールポジション | |
| pit lane | ピットレーン | |
| pit limiter | ピットリミッター | |
| limiter | リミッター | 速度制限装置（`リミッター ON`） |
| track limits | トラックリミット | コース逸脱によるラップ無効規定 |
| lap deleted | ラップ無効 | トラックリミット違反等で無効化されたラップ |
| racing line | レーシングライン | 画面に表示される理想走行ライン |
| driving line | 走行ライン | 実際に走った軌跡（`レーシングライン` と区別） |
| braking point | ブレーキングポイント | 制動開始地点 |
| apex | エイペックス | コーナー頂点 |
| kerb | 縁石 | |
| run-off | ランオフ | コース外側の退避エリア |
| circuit | サーキット | |
| layout | レイアウト | サーキット構成・コースバリエーション |
| hill climb | ヒルクライム | |
| point-to-point | 区間コース | スタートとゴールが異なるコース |
| car | マシン | UI全般で `マシン` または文脈により `車両` |
| class | クラス | 車両カテゴリー |
| livery | リバリー | カラーリング・車体デザイン |
| ghost | ゴースト | 半透明で走行する記録車両 |
| ghost mode | ゴーストモード | マルチプレイ非接触モード |
| share code | 共有コード | ラップ・セッティング共有コード |
| room / room code / host / join | ルーム / ルームコード / ホスト / 参加 | オンラインマルチプレイ |
| lobby | ロビー | |
| driver | ドライバー | |
| force feedback | フォースフィードバック | 略語 `FFB` を維持 |
| steering wheel / wheel | ステアリング / ハンドル | 設定・機器名は `ステアリング`（文脈により `ハンコン` ではなく `ステアリング`） |
| pedals | ペダル | |
| throttle | スロットル | |
| brake | ブレーキ | |
| clutch | クラッチ | |
| handbrake | ハンドブレーキ | |
| gear up / gear down | シフトアップ / シフトダウン | |
| paddle shifters | パドルシフト | |
| manual gearbox / automatic gearbox | マニュアル / オートマチック | 短いラベル: `MT` / `AT`（必要に応じて `手動` / `自動`） |
| dead zone | デッドゾーン | |
| steering lock / full lock | ステアリングロック / フルロック | 最大舵角 |
| steering rotation | 回転角度 | ステアリングの最大回転角（度） |
| sensitivity | 感度 | |
| linearity | リニアリティ | |
| gyro steering | ジャイロステアリング | |
| controller | コントローラー | ゲームパッド |
| keyboard | キーボード | |
| touch controls | タッチ操作 | |
| bind | 割り当て | キー・ボタン・軸の設定 |
| unbind | 割り当て解除 | |
| axis | 軸 | |
| calibrate | キャリブレーション | 短い動詞は `調整` 可 |
| driving assists | 走行アシスト | |
| traction control | トラクションコントロール | 略語 `TC` を維持 |
| TC slip angle | TCスリップ角 | |
| ABS | ABS | 英語維持 |
| stability control | スタビリティコントロール | |
| brake bias | ブレーキバイアス | 前後制動力配分 |
| brake migration | ブレーキマイグレーション | HUD 短いラベル: `マイグレーション` |
| tyre wear | タイヤ摩耗 | |
| tread | トレッド | 残溝: `トレッド残量` |
| flat / puncture | パンク | フラットスポットと区別 |
| tyre temperatures | タイヤ温度 | |
| tyre pressure | タイヤ空気圧 | |
| tyre compound | タイヤコンパウンド | ソフト、ミディアム、ハード、インターミディエイト、ウェット |
| super soft | スーパーソフト | ソフトより柔らかいドライタイヤ |
| tyre blankets | タイヤウォーマー | |
| setup | セッティング | 車両セットアップ |
| apply setup | セッティング適用 | |
| suspension | サスペンション | |
| ride height | 車高 | |
| springs | スプリング | |
| dampers | ダンパー | |
| bump / rebound | バンプ / リバウンド | 高速バンプ、低速リバウンド |
| bumpstop | バンプストップ | |
| bumpstop travel | バンプストップトラベル | |
| anti-roll bar | アンチロールバー | |
| camber | キャンバー | |
| toe | トー | |
| downforce | ダウンフォース | |
| rear wing / front wing | リアウイング / フロントウイング | |
| active aero | アクティブエアロ | |
| drag | ドラッグ | 空気抵抗 |
| aero balance | エアロバランス | |
| grip / front grip / rear grip | グリップ / フロントグリップ / リアグリップ | |
| slip | スリップ | |
| understeer / oversteer | アンダーステア / オーバーステア | |
| differential | デファレンシャル | 略称 `デフ` 可 |
| diff lock | デフロック | |
| gear ratios | ギア比 | |
| fuel | 燃料 | |
| fuel margin: spare / short | 余裕 / 不足 | |
| yellow flag / double yellow / blue flag / black flag / chequered flag / green flag | イエローフラッグ / ダブルイエロー / ブルーフラッグ / ブラックフラッグ / チェッカーフラッグ / グリーンフラッグ | 短い HUD 表示は `黄旗` / `青旗` / `黒旗` / `緑旗` 可 |
| safety car | セーフティカー | |
| VSC ending | VSC終了 | 長い通知は `VSCまもなく終了` |
| penalty / time penalty / drive-through | ペナルティ / タイムペナルティ / ドライブスルー | |
| retired | リタイア | `DNF` は英語維持 |
| disqualified | 失格 | `DSQ` は英語維持 |
| damage: minor / heavy | 軽微 / 重大 | |
| lights out | スタート | レース開始シグナル（文脈により `ライトアウト`） |
| jump start | フライングスタート | |
| formation | フォーメーション | ローリングスタート |
| overtake / overtake mode | オーバーテイク / オーバーテイクモード | |
| ERS / DRS / deploy / harvest | ERS / DRS / デプロイ / 回生 | `ERS`・`DRS` 維持 |
| MGU-K | MGU-K | 英語維持 |
| regeneration / regen | 回生ブレーキ / 回生 | |
| battery | バッテリー | |
| HUD | HUD | 英語維持 |
| Blade | ブレード | HUD レイアウト名 |
| Trackside | トラックサイド | HUD レイアウト名 |
| Pit wall | ピットウォール | HUD レイアウト名 |
| Endurance | エンデュランス | HUD レイアウト名 |
| Racing line | レーシングライン | HUD レイアウト名 |
| proximity radar | 近接レーダー | |
| spotter | スポッター | |
| team radio / radio sound | チーム無線 / 無線音 | |
| shift lights / rev lights | シフトライト / RPMライト | |
| delta | デルタ | 基準ラップとの時間差 |
| gap | ギャップ | 前後車両との時間差 |
| interval | 間隔 | 前車との間隔 |
| gap to leader | トップ差 | |
| relative | 相対位置 | |
| position | 順位 | |
| mirror | ミラー | |
| camera (chase / cockpit / bonnet / Trackside TV / free) | カメラ（チェイス / コクピット / ボンネット / トラックサイドTV / フリー） | |
| replay | リプレイ | |
| pause menu / main menu | ポーズメニュー / メインメニュー | |
| restart / retry / quit / continue | リスタート / リトライ / 終了 / 続ける | |
| Settings / Display / Audio / Controls / Graphics / Gameplay | 設定 / 表示 / オーディオ / 操作 / グラフィック / ゲームプレイ | |
| quality (Low / Medium / High / Ultra) | 品質（低 / 中 / 高 / ウルトラ） | |
| frame rate | フレームレート | |
| resolution | 解像度 | |
| Reset / Restore default | リセット / 初期値に戻す | |
| weather (clear / cloudy / overcast / rain / wet track / dry track) | 天候（晴れ / 曇り / 本曇り / 雨 / ウェット路面 / ドライ路面） | |
| time of day / night | 時間帯 / 夜間 | |
| realism | リアリズム | |
| physics / physics version | 物理 / 物理バージョン | |
| post / upload | 投稿 / アップロード | |
| Lap times | ラップタイム | |
| mod | MOD | バッジ: `MOD` |
| mod package | MODパッケージ | |
| mods folder | MODフォルダ | |
| import folder | インポートフォルダ | |
| converter | コンバーター | |
| converter log | コンバーターログ | |
| fingerprint | フィンガープリント | SHA-256 チェックサム |
| launcher | ランチャー | |
| offline launcher | オフラインランチャー | |
| desktop app | デスクトップアプリ | |
| licence | ライセンス | |
| "More info" (Windows SmartScreen) | 詳細情報 | Windows 日本語版の公式表記 |
| "Run anyway" (Windows SmartScreen) | 実行 | Windows 日本語版の公式表記 |
| "Applications" (macOS) | アプリケーション | macOS 日本語版の公式表記 |
| "System Settings > Privacy & Security" (macOS) | システム設定 > プライバシーとセキュリティ | macOS 日本語版の公式表記 |
| "Open Anyway" (macOS) | このまま開く | macOS 日本語版の公式表記 |

## アカウント

| English | 日本語 | 備考 |
|---|---|---|
| account | アカウント | |
| sign in / sign out | サインイン / サインアウト | |
| passkey | パスキー | |
| code / one-time code | コード | 一度限りのコードは文脈で説明 |
| cloud save | クラウドセーブ | |
| save | セーブデータ | 短いラベルは `セーブ` |
| sync | 同期 | |
| device | デバイス | |
| join an account | アカウントに連携 / 連携 | |
| combine saves / accounts | 統合 | |
| ways to sign in | サインイン方法 | |
| driver key | ドライバーキー | |

## キャリア

| English | 日本語 | 備考 |
|---|---|---|
| career | キャリア | |
| career mode | キャリアモード | |
| ladder | ラダー | |
| tier | ティア | `ティア {tier}` |
| series | シリーズ | |
| discipline | カテゴリー | ロードレース / ヒストリックレース |
| promotion / promoted | 昇格 | |
| attempt | 挑戦 | `挑戦 {attempt}/{max}` |
| mulligan | マリガン | |
| bonus objective | ボーナス目標 | |
| test day | テストデー | |
| pre-season | プレシーズン | |
| season | シーズン | `シーズン {season}` |
| round | ラウンド | `ラウンド {round}/{total}` |
| standings | 順位表 | チャンピオンシップ順位 |
| calendar | カレンダー | |
| career score / multiplier | キャリアスコア / 倍率 | |
| pit stop(s) | ピットストップ / 義務ピットストップ | |
| clean race | クリーンレース | |

## ヒルクライムウィークエンド

| English | 日本語 | 備考 |
|---|---|---|
| Festival Weekend | フェスティバルウィークエンド | 自作のイベント名。Goodwood の公式イベント名は使わない。他のコースは `ヒルクライムウィークエンド` |
| weekend | ウィークエンド | イベントとしての週末。`週末` とは書かない |
| full festival | フルフェスティバル | 4台で参加 |
| shootout | シュートアウト | 日曜日の決勝ラン |
| run | ラン | 本数は `本`（`予選 1本目`） |
| batch / class | クラス | ロードカー、クラシック、ツーリングカー、GT、プロトタイプ、フォーミュラ |
| gate | 中間計測 | `中間計測{n}` |
| provisional | 暫定 | `暫定 P{place}`。`so far` は `現在 P{place}` |
| go through | 進出 | `上位{count}名が進出` |
| take back a run | ランを取り消す | マリガンを消費 |
| your best / your record | 今回の自己ベスト / 自己ベスト | 前者はウィークエンド中、後者は歴代 |
| paddock | パドック | |
| rivals | ライバル | |
| Driver of the Festival | 最優秀ドライバー | |
| trophy / trophy cabinet | トロフィー / トロフィーケース | |
