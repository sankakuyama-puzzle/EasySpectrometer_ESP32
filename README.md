# EasySpectrometer_ESP32

ESP32と高精度ADC、ILX511リニアイメージセンサを組み合わせた自作分光器のための、高機能Web解析ツールです。
<img width="1282" height="909" alt="EasySpectrometer_ESP32" src="https://github.com/user-attachments/assets/a0c9d13a-91c3-4045-9388-fa3e259d2484" />

## 🚀 オンラインで今すぐ使う
以下のURLにアクセスするだけで、ブラウザから直接分光器を制御・計測できます。
(※Google Chrome または Microsoft Edge 推奨)

**[https://sankakuyama-puzzle.github.io/EasySpectrometer_ESP32/](https://sankakuyama-puzzle.github.io/EasySpectrometer_ESP32/)**

---

## 🛠 本プロジェクトの構成
- **Web App**: `p5.js` と `Web Serial API` を用いた解析インターフェース。
- **Firmware**: `ILX511-ESP32_02.ino` (Arduino環境用ソースコード)。
- **Document**: 開発の軌跡と詳細な仕様をまとめた完了報告書。

## 💡 主な機能
- **リアルタイム3モード計測**: 
  - **Emission**: 放射強度のダイレクト表示。
  - **Transmission**: 透過率(%)表示。
  - **Absorbance**: 吸光度演算表示。
- **キャリブレーション**: DARK / REF(White) 校正機能を搭載。
- **データ保存**: 
  - 単発計測のCSV保存（SPDファイル形式）。
  - インターバル自動計測と、全データを1枚にまとめた統合CSV出力（SUMMARYファイル形式）。
- **分析サポート**: 
  - 基準光(REF)が弱い波長域での「信頼性低下エリア」の自動視覚化。
  - キリの良い50nm刻みの波長グリッド表示。
- **永続性**: 波長校正値（Intercept/Slope）をブラウザのLocalStorageに保存。次回起動時も設定が維持されます。

## 📖 使い方
1. 分光器（ESP32）をPCのUSBポートに接続します。
2. 上記のオンライン版URLを開きます。
3. 右上の **CONNECT PORT** を押し、該当するシリアルポートを選択します。
4. 波形が表示されたら、測定モードを選んで計測を開始してください。

## 開発・提供
- **MaDa Lab. & AI Assistant**
- リポジトリ名: EasySpectrometer_ESP32
