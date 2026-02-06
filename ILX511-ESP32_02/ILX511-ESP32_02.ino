//ILX511-ESP32_02 2026.01.30
// ILX511_ADS8688_Esp32_Stable_v1
#include <SPI.h>

// ADS8688 定数
#define NO_OP 0x00
#define AUTO_RST 0xA0
#define AUTO_SEQ_EN 0x01
#define CH_PWR_DN 0x02
#define RG_Ch_0 0x05
#define R6 0x06
#define CS 5

// ピン配置
#define ROG_PIN 17
#define CLK_PIN 16
#define GPIO_PIN_TrigRO 21

// 設定
#define PIXELS 2086
#define MIN_ROG_INTERVAL 500 // 最小露光時間を500msに制限
volatile uint16_t pixelArray[PIXELS];
volatile int read_count = 0;
volatile boolean risingEdge = false;

int ROG_IntervalMs = 500;
byte FOOTER[] = {0x0F, 0x0F, 0x0F, 0x0F};
boolean SendFlag = false;

// --- 割り込み関数 ---
void ARDUINO_ISR_ATTR readRO() {
  // ADS8688からデータを読み出す (SPI)
  SPI.beginTransaction(SPISettings(17000000, MSBFIRST, SPI_MODE1));
  digitalWrite(CS, LOW);
  SPI.transfer(NO_OP);
  SPI.transfer(0x00);
  byte MSB = SPI.transfer(0x00);
  byte LSB = SPI.transfer(0x00);
  digitalWrite(CS, HIGH);
  SPI.endTransaction();

  if (read_count < PIXELS) {
    pixelArray[read_count] = (uint16_t)((MSB << 8) | LSB);
    read_count++;
  }
}

void ARDUINO_ISR_ATTR risingCLK() {
  risingEdge = true;
}

// --- 補助関数 ---
void writeRegister(uint8_t reg, uint8_t val) {
  SPI.beginTransaction(SPISettings(17000000, MSBFIRST, SPI_MODE1));
  digitalWrite(CS, LOW);
  SPI.transfer((reg << 1) | 0x01);
  SPI.transfer(val);
  SPI.transfer(0x00);
  digitalWrite(CS, HIGH);
  SPI.endTransaction();
}

void writeArrayData() {
  byte header[] = {0x00, 0x00, 0xFF, 0xFF};
  Serial.write(header, 4);
  for (int i = 0; i < PIXELS; i++) {
    uint16_t v = pixelArray[i];
    Serial.write(v & 0xFF);         // LSB
    Serial.write((v >> 8) & 0xFF);  // MSB
  }
  Serial.write(FOOTER, 4);
}

void setup() {
  Serial.begin(230400);
  delay(500);
  
  pinMode(CS, OUTPUT);
  digitalWrite(CS, HIGH);
  SPI.begin();
  
  // ADS8688 初期化
  writeRegister(AUTO_SEQ_EN, 0x01);
  writeRegister(CH_PWR_DN, 0xFE); 
  writeRegister(RG_Ch_0, R6);
  
  SPI.beginTransaction(SPISettings(17000000, MSBFIRST, SPI_MODE1));
  digitalWrite(CS, LOW);
  SPI.transfer(AUTO_RST);
  SPI.transfer(0x00);
  SPI.transfer(0x00);
  SPI.transfer(0x00);
  digitalWrite(CS, HIGH);
  SPI.endTransaction();
  
  pinMode(ROG_PIN, OUTPUT);
  pinMode(CLK_PIN, OUTPUT);

  // クロック生成用 PWM (10kHz)
  ledcSetup(0, 10000.0, 6); // CH 0: CLK
  ledcSetup(1, 10000.0, 6); // CH 1: TrigRO (同期用)
  ledcAttachPin(GPIO_PIN_TrigRO, 1);
  ledcWrite(1, 32);

  Serial.println("System Ready. Min Exposure: 500ms");
}

void loop() {
  unsigned long startLoop = millis();
  
  // 1. ROGパルス生成
  digitalWrite(CLK_PIN, LOW);
  delayMicroseconds(50);
  digitalWrite(CLK_PIN, HIGH);
  delayMicroseconds(50);
  
  digitalWrite(ROG_PIN, HIGH);
  digitalWrite(CLK_PIN, LOW);
  delayMicroseconds(100);
  digitalWrite(ROG_PIN, LOW);

  // 2. クロック同期待ち
  risingEdge = false;
  attachInterrupt(GPIO_PIN_TrigRO, risingCLK, RISING);
  unsigned long t_wait = millis();
  while (!risingEdge && (millis() - t_wait < 500));
  detachInterrupt(GPIO_PIN_TrigRO);
  
  // 3. クロックパルス開始
  digitalWrite(CLK_PIN, HIGH);
  ledcAttachPin(CLK_PIN, 0);
  ledcWrite(0, 32);
  
  // 4. データ読み取り
  read_count = 0;
  attachInterrupt(GPIO_PIN_TrigRO, readRO, FALLING);
  t_wait = millis();
  while (read_count < PIXELS && (millis() - t_wait < 1000));
  detachInterrupt(GPIO_PIN_TrigRO);
  
  // 5. クロック停止
  ledcDetachPin(CLK_PIN);
  digitalWrite(CLK_PIN, HIGH);

  // 6. データ送信
  if (SendFlag) {
    writeArrayData();
    SendFlag = false;
  }

  // 7. コマンド受付とインターバル待機
  while ((millis() - startLoop) < (unsigned long)ROG_IntervalMs) {
    if (Serial.available()) {
      String command = Serial.readStringUntil('\n');
      command.trim();
      
      if (command.indexOf("send") >= 0) {
        SendFlag = true;
      } 
      else if (command.indexOf("exp:") >= 0) {
        int val = command.substring(command.indexOf(":") + 1).toInt();
        // --- 最小値のガード ---
        if (val < MIN_ROG_INTERVAL) {
          val = MIN_ROG_INTERVAL;
          Serial.print("Warning: Exposure clamped to "); Serial.println(MIN_ROG_INTERVAL);
        }
        ROG_IntervalMs = val;
        Serial.print("Exposure set to: "); Serial.println(ROG_IntervalMs);
      }
    }
    delay(1); // Watchdogリセット防止
  }
}
