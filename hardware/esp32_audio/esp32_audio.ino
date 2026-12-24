// EduVision AI — ESP32 + INMP441
// Records 5 seconds of 16 kHz mono PCM, wraps it as WAV and uploads it.
// Check pin mapping and microphone channel selection for your exact board.
#include <WiFi.h>
#include <HTTPClient.h>
#include "driver/i2s.h"
#include "config.h"

#define I2S_PORT I2S_NUM_0
#define I2S_BCLK 14
#define I2S_WS 15
#define I2S_SD 32
#define BUTTON_PIN 27
#define SAMPLE_RATE 16000
#define RECORD_SECONDS 5
#define SAMPLE_COUNT (SAMPLE_RATE * RECORD_SECONDS)
#define WAV_HEADER_SIZE 44

void write16(uint8_t *p, uint16_t v) { p[0] = v & 0xff; p[1] = (v >> 8) & 0xff; }
void write32(uint8_t *p, uint32_t v) {
  p[0] = v & 0xff; p[1] = (v >> 8) & 0xff;
  p[2] = (v >> 16) & 0xff; p[3] = (v >> 24) & 0xff;
}
void makeWavHeader(uint8_t *h, uint32_t dataBytes) {
  memcpy(h, "RIFF", 4); write32(h + 4, 36 + dataBytes); memcpy(h + 8, "WAVE", 4);
  memcpy(h + 12, "fmt ", 4); write32(h + 16, 16); write16(h + 20, 1);
  write16(h + 22, 1); write32(h + 24, SAMPLE_RATE); write32(h + 28, SAMPLE_RATE * 2);
  write16(h + 32, 2); write16(h + 34, 16); memcpy(h + 36, "data", 4);
  write32(h + 40, dataBytes);
}

bool recordAndUpload() {
  const size_t dataBytes = SAMPLE_COUNT * sizeof(int16_t);
  uint8_t *wav = (uint8_t *)malloc(WAV_HEADER_SIZE + dataBytes);
  int32_t *raw = (int32_t *)malloc(512 * sizeof(int32_t));
  if (!wav || !raw) {
    Serial.println("Not enough memory for recording buffer");
    free(wav); free(raw); return false;
  }
  makeWavHeader(wav, dataBytes);
  int16_t *pcm = (int16_t *)(wav + WAV_HEADER_SIZE);
  size_t writtenSamples = 0;

  Serial.println("Recording 5 seconds...");
  while (writtenSamples < SAMPLE_COUNT) {
    size_t bytesRead = 0;
    size_t requestSamples = min((size_t)512, (size_t)(SAMPLE_COUNT - writtenSamples));
    esp_err_t result = i2s_read(I2S_PORT, raw, requestSamples * sizeof(int32_t),
                                &bytesRead, portMAX_DELAY);
    if (result != ESP_OK || bytesRead == 0) continue;
    size_t count = bytesRead / sizeof(int32_t);
    for (size_t i = 0; i < count && writtenSamples < SAMPLE_COUNT; i++) {
      // INMP441 delivers 24-bit data in a 32-bit I2S word.
      pcm[writtenSamples++] = (int16_t)(raw[i] >> 14);
    }
  }
  free(raw);

  HTTPClient http;
  String url = String(SERVER_URL) + "/api/capture/audio?session_id=" + SESSION_ID;
  http.begin(url);
  http.addHeader("Content-Type", "audio/wav");
  if (strlen(API_TOKEN) > 0) http.addHeader("X-API-Token", API_TOKEN);
  int code = http.POST(wav, WAV_HEADER_SIZE + dataBytes);
  Serial.printf("Audio upload HTTP %d (%u bytes)\n", code, (unsigned)(WAV_HEADER_SIZE + dataBytes));
  http.end();
  free(wav);
  return code >= 200 && code < 300;
}

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  i2s_config_t cfg = {};
  cfg.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX);
  cfg.sample_rate = SAMPLE_RATE;
  cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_32BIT;
  cfg.channel_format = I2S_CHANNEL_FMT_ONLY_LEFT;
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
  cfg.intr_alloc_flags = ESP_INTR_FLAG_LEVEL1;
  cfg.dma_buf_count = 8;
  cfg.dma_buf_len = 256;
  cfg.use_apll = false;
  i2s_pin_config_t pins = {};
  pins.bck_io_num = I2S_BCLK; pins.ws_io_num = I2S_WS;
  pins.data_out_num = I2S_PIN_NO_CHANGE; pins.data_in_num = I2S_SD;
  if (i2s_driver_install(I2S_PORT, &cfg, 0, NULL) != ESP_OK ||
      i2s_set_pin(I2S_PORT, &pins) != ESP_OK) {
    Serial.println("I2S initialization failed"); while (true) delay(1000);
  }
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting Wi-Fi");
  while (WiFi.status() != WL_CONNECTED) { delay(500); Serial.print("."); }
  Serial.println("\nReady: press button to record and upload.");
}

void loop() {
  if (digitalRead(BUTTON_PIN) == LOW) {
    delay(40);
    if (digitalRead(BUTTON_PIN) == LOW) {
      bool ok = recordAndUpload();
      Serial.println(ok ? "Audio sent successfully." : "Audio upload failed.");
      while (digitalRead(BUTTON_PIN) == LOW) delay(20);
    }
  }
}
