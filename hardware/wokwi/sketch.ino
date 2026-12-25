#include <WiFi.h>
#include <PubSubClient.h>

// ===================================
// EDUVISION - CONFIGURATION
// ===================================
// The ESP32 and the EduVision application talk through an MQTT broker, in both directions.
// MQTT_TOPIC must be the same as in EduVision (Settings, IoT and Wokwi).
//   <topic>/cmd    application -> device : {"id","action":"start|stop|ping","session"}
//   <topic>/state  device -> application : {"state":"idle|recording|offline","session","ack","uptime"}
//   <topic>/event  device -> application : {"type":"photo|record_toggle","session"}
#define MQTT_BROKER "broker.hivemq.com"
#define MQTT_PORT   1883
#define MQTT_TOPIC  "eduvision/707340430af52f6d"

#define RECORD_BUTTON 4     // green button: start or stop the recording
#define RECORD_LED    2     // on while recording
#define PHOTO_BUTTON  16    // red button: whiteboard picture
#define PHOTO_LED     17
#define HEARTBEAT_MS  15000
#define ANSWER_MS     1500   // without an answer of the application, the board simulates the recording alone

WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);
char deviceId[32];
char session[48] = "";      // recording in progress, given by the application
char lastAck[16] = "";
bool recording = false;
uint32_t lastBeat = 0, photoLedUntil = 0;
uint32_t answerUntil = 0;   // the application may answer the button until then
bool simulated = false;     // no application: the recording is simulated on the board alone

// Interrupts: a very short click is never missed. Bounces (< 200 ms) are ignored.
struct Button { uint8_t pin; volatile uint32_t lastEdge; volatile bool pressed, down; };
Button recordButton = {RECORD_BUTTON, 0, false, false};
Button photoButton = {PHOTO_BUTTON, 0, false, false};

void IRAM_ATTR onButtonEdge(void* arg) {
  Button* b = (Button*)arg;
  uint32_t now = millis();
  bool low = digitalRead(b->pin) == LOW;      // already released on a very short click: "down" was never seen
  if ((low || !b->down) && now - b->lastEdge > 200) b->pressed = true;
  b->down = low;
  b->lastEdge = now;
}

// ===================================
// MESSAGES
// ===================================
// Reads "key":"value" from a small flat JSON message; no library needed.
bool jsonText(const char* json, const char* key, char* out, size_t size) {
  char pattern[24];
  snprintf(pattern, sizeof(pattern), "\"%s\"", key);
  const char* p = strstr(json, pattern);
  if (!p) return false;
  p = strchr(p + strlen(pattern), ':');
  if (!p) return false;
  p = strchr(p, '"');
  if (!p) return false;
  size_t i = 0;
  for (p++; *p && *p != '"' && i < size - 1; p++) out[i++] = *p;
  out[i] = 0;
  return *p == '"';
}

void publishState() {
  char message[160];
  snprintf(message, sizeof(message), "{\"state\":\"%s\",\"session\":\"%s\",\"ack\":\"%s\",\"uptime\":%lu}",
           recording ? "recording" : "idle", recording ? session : "", lastAck, (unsigned long)(millis() / 1000));
  mqtt.publish(MQTT_TOPIC "/state", message, true);
  lastBeat = millis();
}

void publishEvent(const char* type) {
  char message[96];
  snprintf(message, sizeof(message), "{\"type\":\"%s\",\"session\":\"%s\"}", type, deviceId);
  bool ok = mqtt.publish(MQTT_TOPIC "/event", message);
  Serial.printf("%s: %s\n", type, ok ? "sent to EduVision" : "NOT SENT");
}

void onCommand(char*, byte* payload, unsigned int length) {
  char json[200], action[12] = "", wanted[48] = "";
  if (length >= sizeof(json)) return;
  memcpy(json, payload, length);
  json[length] = 0;
  if (!jsonText(json, "action", action, sizeof(action))) return;
  jsonText(json, "id", lastAck, sizeof(lastAck));
  jsonText(json, "session", wanted, sizeof(wanted));

  if (!strcmp(action, "start") || !strcmp(action, "stop")) { answerUntil = 0; simulated = false; }
  if (!strcmp(action, "start") && wanted[0]) {
    strlcpy(session, wanted, sizeof(session));
    recording = true;
    Serial.printf("RECORDING  %s\n", session);
  } else if (!strcmp(action, "stop")) {
    if (recording) Serial.println("STOPPED");
    recording = false;
    session[0] = 0;
  }
  digitalWrite(RECORD_LED, recording || simulated);
  publishState();              // every order is answered, "ping" included
}

// ===================================
// WIFI + MQTT
// ===================================
void connectWiFi() {
  Serial.print("WiFi");
  WiFi.mode(WIFI_STA);
  WiFi.begin("Wokwi-GUEST", "", 6);
  uint32_t started = millis();
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
    if (millis() - started > 10000) {   // lost attempt (slow simulation): start again
      WiFi.disconnect();
      delay(200);
      WiFi.begin("Wokwi-GUEST", "", 6);
      started = millis();
    }
  }
  Serial.println(" connected");
}

void connectMqtt() {
  while (!mqtt.connected()) {
    if (WiFi.status() != WL_CONNECTED) connectWiFi();
    Serial.print("MQTT... ");
    // Last will: the broker itself tells the application when the simulation stops.
    if (mqtt.connect(deviceId, MQTT_TOPIC "/state", 1, true, "{\"state\":\"offline\"}")) {
      Serial.println("connected, ready");
      mqtt.subscribe(MQTT_TOPIC "/cmd", 1);
      publishState();
    } else {
      Serial.printf("failed (%d), new attempt in 2 s\n", mqtt.state());
      delay(2000);
    }
  }
}

// ===================================
// SETUP / LOOP
// ===================================
void setup() {
  Serial.begin(115200);
  pinMode(RECORD_BUTTON, INPUT_PULLUP);
  pinMode(PHOTO_BUTTON, INPUT_PULLUP);
  pinMode(RECORD_LED, OUTPUT);
  pinMode(PHOTO_LED, OUTPUT);
  attachInterruptArg(RECORD_BUTTON, onButtonEdge, &recordButton, CHANGE);
  attachInterruptArg(PHOTO_BUTTON, onButtonEdge, &photoButton, CHANGE);
  snprintf(deviceId, sizeof(deviceId), "wokwi_%08lx", (unsigned long)esp_random());

  Serial.println("\nEDUVISION - IoT camera");
  Serial.println("Green button (GPIO 4) : start or stop the recording");
  Serial.println("Red button (GPIO 16)  : picture of the whiteboard");
  connectWiFi();
  mqtt.setServer(MQTT_BROKER, MQTT_PORT);
  mqtt.setCallback(onCommand);
  mqtt.setKeepAlive(60);
  connectMqtt();
}

void loop() {
  if (!mqtt.connected()) connectMqtt();
  mqtt.loop();
  if (recordButton.pressed) { recordButton.pressed = false; publishEvent("record_toggle"); answerUntil = millis() + ANSWER_MS; }
  if (answerUntil && millis() > answerUntil) {
    answerUntil = 0;
    if (recording) {          // left on by an application that was closed
      recording = simulated = false;
      session[0] = 0;
      publishState();
    } else {
      simulated = !simulated;
    }
    digitalWrite(RECORD_LED, simulated);
    Serial.println(simulated ? "RECORDING (simulated in Wokwi)" : "STOPPED (simulated in Wokwi)");
  }
  if (photoButton.pressed) {
    photoButton.pressed = false;
    digitalWrite(PHOTO_LED, HIGH);
    photoLedUntil = millis() + 400;
    publishEvent("photo");
  }
  if (photoLedUntil && millis() > photoLedUntil) { digitalWrite(PHOTO_LED, LOW); photoLedUntil = 0; }
  if (millis() - lastBeat > HEARTBEAT_MS) publishState();
  delay(10);
}
