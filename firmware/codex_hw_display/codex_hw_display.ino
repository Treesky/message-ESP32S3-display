#include <Arduino.h>
#include <ArduinoJson.h>
#include <U8g2lib.h>
#include <esp_system.h>

#include "ST7305_U8g2.h"

constexpr uint8_t PROTOCOL_VERSION = 1;
constexpr char DEVICE_ID[] = "waveshare-esp32-s3-rlcd-4.2";
constexpr char FIRMWARE_VERSION[] = "0.1.1";

constexpr int DISPLAY_WIDTH = 400;
constexpr int DISPLAY_HEIGHT = 300;
constexpr int KEY_PIN = 18;
constexpr int RLCD_SCK_PIN = 11;
constexpr int RLCD_MOSI_PIN = 12;
constexpr int RLCD_DC_PIN = 5;
constexpr int RLCD_CS_PIN = 40;
constexpr int RLCD_RST_PIN = 41;

constexpr uint32_t SERIAL_BAUD_RATE = 115200;
constexpr uint32_t HELLO_INTERVAL_MS = 5000;
constexpr uint32_t KEY_DEBOUNCE_MS = 30;
constexpr uint32_t MINIMUM_SHORT_PRESS_MS = 50;
constexpr uint32_t LONG_PRESS_MS = 2000;
constexpr uint32_t FEEDBACK_DURATION_MS = 2500;
constexpr uint32_t RENDER_COALESCE_MS = 25;
constexpr size_t SERIAL_LINE_CAPACITY = 8192;

struct ApprovalState {
  bool hubConnected = false;
  bool hasApproval = false;
  bool approveOnce = false;
  bool approveForSession = false;
  bool capabilitiesKnown = false;
  bool actionPending = false;
  int pendingCount = 0;
  String generationId;
  String approvalId;
  String sourceKind;
  String toolName;
  String command;
  String description;
  String status;
  String lastActionError;
  String activeRequestId;
};

static ST7305_U8g2 lcd(
  RLCD_SCK_PIN,
  RLCD_MOSI_PIN,
  RLCD_DC_PIN,
  RLCD_CS_PIN,
  RLCD_RST_PIN
);
static U8G2 *u8g2 = nullptr;
static ApprovalState approval;

static char serialLine[SERIAL_LINE_CAPACITY];
static size_t serialLineLength = 0;
static uint32_t lastHelloAt = 0;
static bool rawKeyPressed = false;
static bool stableKeyPressed = false;
static bool longThresholdReached = false;
static uint32_t rawKeyChangedAt = 0;
static uint32_t keyPressedAt = 0;
static String feedback;
static uint32_t feedbackUntil = 0;
static bool renderPending = false;
static uint32_t renderRequestedAt = 0;

static void render();
static void requestRender();
static void sendDeviceHello();
static void sendMessageAck(const char *messageType, const char *line);
static void sendAction(const char *action);
static void processSerial();
static void processMessage(const char *line);
static void processKey();

void setup()
{
  pinMode(KEY_PIN, INPUT_PULLUP);
  Serial.setRxBufferSize(SERIAL_LINE_CAPACITY);
  Serial.begin(SERIAL_BAUD_RATE);
  delay(300);

  lcd.begin(0, U8G2_R1);
  u8g2 = lcd.getU8g2();
  u8g2->setFontMode(1);

  rawKeyPressed = digitalRead(KEY_PIN) == LOW;
  stableKeyPressed = rawKeyPressed;
  rawKeyChangedAt = millis();

  render();
  sendDeviceHello();
}

void loop()
{
  processSerial();
  processKey();

  uint32_t now = millis();
  if (now - lastHelloAt >= HELLO_INTERVAL_MS) {
    sendDeviceHello();
  }
  if (feedbackUntil != 0 && (int32_t)(now - feedbackUntil) >= 0) {
    feedback = "";
    feedbackUntil = 0;
    requestRender();
  }
  if (
    renderPending
    && Serial.available() == 0
    && now - renderRequestedAt >= RENDER_COALESCE_MS
  ) {
    renderPending = false;
    render();
  }
  delay(2);
}

static void sendDeviceHello()
{
  JsonDocument message;
  message["version"] = PROTOCOL_VERSION;
  message["type"] = "device_hello";
  message["device_id"] = DEVICE_ID;
  message["firmware_version"] = FIRMWARE_VERSION;
  serializeJson(message, Serial);
  Serial.write('\n');
  lastHelloAt = millis();
}

static void sendMessageAck(const char *messageType, const char *line)
{
  JsonDocument message;
  message["version"] = PROTOCOL_VERSION;
  message["type"] = "device_message_ack";
  message["message_type"] = messageType;
  message["message_bytes"] = strlen(line);
  serializeJson(message, Serial);
  Serial.write('\n');
}

static void sendAction(const char *action)
{
  if (
    !approval.hubConnected
    || !approval.hasApproval
    || approval.actionPending
    || approval.status != "pending"
  ) {
    return;
  }

  char requestId[48];
  snprintf(
    requestId,
    sizeof(requestId),
    "%08lx-%08lx-%08lx",
    (unsigned long)esp_random(),
    (unsigned long)millis(),
    (unsigned long)esp_random()
  );

  JsonDocument message;
  message["version"] = PROTOCOL_VERSION;
  message["type"] = "device_action";
  message["request_id"] = requestId;
  message["generation_id"] = approval.generationId;
  message["approval_id"] = approval.approvalId;
  message["action"] = action;
  serializeJson(message, Serial);
  Serial.write('\n');

  approval.actionPending = true;
  approval.activeRequestId = requestId;
  feedback =
    strcmp(action, "approve_once") == 0
      ? "Sending approval..."
      : "Sending session approval...";
  feedbackUntil = millis() + FEEDBACK_DURATION_MS;
  requestRender();
}

static void processSerial()
{
  while (Serial.available() > 0) {
    int value = Serial.read();
    if (value < 0) {
      return;
    }

    char character = (char)value;
    if (character == '\r') {
      continue;
    }
    if (character == '\n') {
      if (serialLineLength > 0) {
        serialLine[serialLineLength] = '\0';
        processMessage(serialLine);
        serialLineLength = 0;
      }
      continue;
    }

    if (serialLineLength + 1 >= SERIAL_LINE_CAPACITY) {
      serialLineLength = 0;
      feedback = "Message from Hub was too large";
      feedbackUntil = millis() + FEEDBACK_DURATION_MS;
      requestRender();
      continue;
    }
    serialLine[serialLineLength++] = character;
  }
}

static void processMessage(const char *line)
{
  JsonDocument message;
  DeserializationError error = deserializeJson(message, line);
  if (error) {
    return;
  }

  const char *type = message["type"] | "";
  sendMessageAck(type, line);
  if (strcmp(type, "hub_hello") == 0) {
    approval.hubConnected = true;
    approval.generationId =
      String((const char *)(message["generation_id"] | ""));
    requestRender();
    return;
  }

  if (strcmp(type, "hub_state") == 0) {
    approval.hubConnected = true;
    approval.generationId =
      String((const char *)(message["generationId"] | ""));
    approval.pendingCount = message["pendingCount"] | 0;

    JsonVariantConst current = message["current"];
    if (current.isNull()) {
      approval.hasApproval = false;
      approval.approvalId = "";
      approval.sourceKind = "";
      approval.toolName = "";
      approval.command = "";
      approval.description = "";
      approval.status = "";
      approval.lastActionError = "";
      approval.approveOnce = false;
      approval.approveForSession = false;
      approval.capabilitiesKnown = false;
      approval.actionPending = false;
      approval.activeRequestId = "";
      requestRender();
      return;
    }

    approval.hasApproval = true;
    approval.approvalId =
      String((const char *)(current["id"] | ""));
    approval.sourceKind =
      String((const char *)(current["source"]["kind"] | ""));
    approval.toolName =
      String((const char *)(current["tool"]["name"] | ""));
    approval.command =
      String((const char *)(current["tool"]["command"] | ""));
    approval.description =
      String((const char *)(current["tool"]["description"] | ""));
    approval.status =
      String((const char *)(current["status"] | "pending"));
    approval.lastActionError =
      String((const char *)(current["lastActionError"] | ""));
    approval.approveOnce =
      current["capabilities"]["approveOnce"] | false;
    approval.approveForSession =
      current["capabilities"]["approveForSession"] | false;
    approval.capabilitiesKnown =
      current["capabilities"]["known"] | false;
    if (approval.status == "pending") {
      approval.actionPending = false;
    }
    requestRender();
    return;
  }

  if (strcmp(type, "action_result") == 0) {
    const char *requestId = message["request_id"] | "";
    if (approval.activeRequestId != requestId) {
      return;
    }

    bool accepted = message["accepted"] | false;
    const char *reason = message["reason"] | "";
    approval.actionPending = false;
    approval.activeRequestId = "";
    feedback = accepted ? "Approved. Waiting for Codex..." : String(reason);
    feedbackUntil = millis() + FEEDBACK_DURATION_MS;
    requestRender();
  }
}

static void processKey()
{
  uint32_t now = millis();
  bool currentRawPressed = digitalRead(KEY_PIN) == LOW;

  if (currentRawPressed != rawKeyPressed) {
    rawKeyPressed = currentRawPressed;
    rawKeyChangedAt = now;
  }

  if (
    rawKeyPressed != stableKeyPressed
    && now - rawKeyChangedAt >= KEY_DEBOUNCE_MS
  ) {
    stableKeyPressed = rawKeyPressed;
    if (stableKeyPressed) {
      keyPressedAt = now;
      longThresholdReached = false;
    } else {
      uint32_t heldFor = now - keyPressedAt;
      if (
        !longThresholdReached
        && heldFor >= MINIMUM_SHORT_PRESS_MS
      ) {
        sendAction("approve_once");
      }
    }
  }

  if (
    stableKeyPressed
    && !longThresholdReached
    && now - keyPressedAt >= LONG_PRESS_MS
  ) {
    longThresholdReached = true;
    if (approval.approveForSession) {
      sendAction("approve_for_session");
    } else {
      feedback = "Session approval unavailable";
      feedbackUntil = now + FEEDBACK_DURATION_MS;
      requestRender();
    }
  }
}

static size_t utf8CharacterLength(uint8_t firstByte)
{
  if ((firstByte & 0x80) == 0) {
    return 1;
  }
  if ((firstByte & 0xE0) == 0xC0) {
    return 2;
  }
  if ((firstByte & 0xF0) == 0xE0) {
    return 3;
  }
  if ((firstByte & 0xF8) == 0xF0) {
    return 4;
  }
  return 1;
}

static int drawWrappedUtf8(
  int x,
  int baselineY,
  int maxWidth,
  int lineHeight,
  int maxLines,
  const String &text
)
{
  const char *cursor = text.c_str();
  String line;
  int linesDrawn = 0;

  while (*cursor != '\0' && linesDrawn < maxLines) {
    size_t characterLength =
      utf8CharacterLength((uint8_t)*cursor);
    String character;
    for (
      size_t index = 0;
      index < characterLength && cursor[index] != '\0';
      index++
    ) {
      character += cursor[index];
    }
    cursor += characterLength;

    if (character == "\n") {
      u8g2->drawUTF8(x, baselineY, line.c_str());
      line = "";
      baselineY += lineHeight;
      linesDrawn++;
      continue;
    }

    String candidate = line + character;
    if (
      line.length() > 0
      && u8g2->getUTF8Width(candidate.c_str()) > maxWidth
    ) {
      u8g2->drawUTF8(x, baselineY, line.c_str());
      baselineY += lineHeight;
      linesDrawn++;
      if (linesDrawn >= maxLines) {
        break;
      }
      line = character == " " || character == "\t" ? "" : character;
    } else {
      line = candidate;
    }
  }

  if (line.length() > 0 && linesDrawn < maxLines) {
    u8g2->drawUTF8(x, baselineY, line.c_str());
    baselineY += lineHeight;
  }
  return baselineY;
}

static void drawCentered(int baselineY, const char *text)
{
  int width = u8g2->getStrWidth(text);
  int x = (DISPLAY_WIDTH - width) / 2;
  u8g2->drawStr(x < 0 ? 0 : x, baselineY, text);
}

static void renderWaitingScreen()
{
  u8g2->setFont(u8g2_font_7x14B_tf);
  drawCentered(42, "CODEX MESSAGE DISPLAY");
  u8g2->drawHLine(20, 55, 360);

  u8g2->setFont(u8g2_font_helvB18_tf);
  drawCentered(
    138,
    approval.hubConnected
      ? "NO APPROVAL PENDING"
      : "WAITING FOR MESSAGE HUB"
  );

  u8g2->setFont(u8g2_font_6x13_tf);
  drawCentered(
    175,
    approval.hubConnected
      ? "The next request will appear here."
      : "Start the Hub and serial bridge on your Mac."
  );
  drawCentered(278, "KEY: short approve | hold 2s approve similar");
}

static void renderApprovalScreen()
{
  char summary[96];
  snprintf(
    summary,
    sizeof(summary),
    "%s  |  QUEUE 1/%d",
    approval.sourceKind == "cli" ? "CODEX CLI" : "CODEX APP",
    approval.pendingCount
  );

  u8g2->setFont(u8g2_font_7x14B_tf);
  u8g2->drawStr(14, 19, "APPROVAL REQUIRED");
  int summaryWidth = u8g2->getStrWidth(summary);
  u8g2->drawStr(
    DISPLAY_WIDTH - 14 - summaryWidth,
    19,
    summary
  );
  u8g2->drawHLine(12, 28, 376);

  u8g2->setFont(u8g2_font_6x13B_tf);
  u8g2->drawStr(16, 47, "TOOL");
  u8g2->setFont(u8g2_font_6x13_tf);
  u8g2->drawUTF8(70, 47, approval.toolName.c_str());

  u8g2->setFont(u8g2_font_6x13B_tf);
  u8g2->drawStr(16, 68, "COMMAND");
  u8g2->setFont(u8g2_font_wqy12_t_gb2312a);
  int nextY = drawWrappedUtf8(
    16,
    85,
    368,
    16,
    5,
    approval.command.length() > 0
      ? approval.command
      : String("(not provided)")
  );

  int reasonLabelY = min(nextY + 4, 174);
  u8g2->setFont(u8g2_font_6x13B_tf);
  u8g2->drawStr(16, reasonLabelY, "REASON");
  u8g2->setFont(u8g2_font_wqy12_t_gb2312a);
  drawWrappedUtf8(
    16,
    reasonLabelY + 17,
    368,
    16,
    3,
    approval.description.length() > 0
      ? approval.description
      : String("(not provided)")
  );

  u8g2->drawHLine(12, 250, 376);
  u8g2->setFont(u8g2_font_6x13B_tf);
  u8g2->drawStr(16, 269, "SHORT:");
  u8g2->setFont(u8g2_font_6x13_tf);
  u8g2->drawStr(74, 269, "approve once");
  u8g2->setFont(u8g2_font_6x13B_tf);
  u8g2->drawStr(202, 269, "HOLD 2s:");
  u8g2->setFont(u8g2_font_6x13_tf);
  u8g2->drawStr(
    278,
    269,
    approval.approveForSession ? "session" : "unavailable"
  );

  u8g2->setFont(u8g2_font_5x8_tf);
  const char *statusText = approval.status.c_str();
  if (approval.status == "action_in_progress") {
    statusText = "sending action";
  } else if (approval.status == "awaiting_completion") {
    statusText = "approved - waiting for Codex";
  }
  u8g2->drawStr(16, 289, statusText);
}

static void render()
{
  if (!u8g2) {
    return;
  }

  u8g2->clearBuffer();
  u8g2->setDrawColor(1);
  u8g2->drawFrame(3, 3, DISPLAY_WIDTH - 6, DISPLAY_HEIGHT - 6);

  if (approval.hasApproval) {
    renderApprovalScreen();
  } else {
    renderWaitingScreen();
  }

  if (feedback.length() > 0) {
    int width = u8g2->getUTF8Width(feedback.c_str()) + 20;
    if (width > DISPLAY_WIDTH - 20) {
      width = DISPLAY_WIDTH - 20;
    }
    int x = (DISPLAY_WIDTH - width) / 2;
    u8g2->setDrawColor(1);
    u8g2->drawBox(x, 214, width, 25);
    u8g2->setDrawColor(0);
    u8g2->setFont(u8g2_font_6x13B_tf);
    u8g2->drawUTF8(x + 10, 231, feedback.c_str());
    u8g2->setDrawColor(1);
  }

  u8g2->sendBuffer();
}

static void requestRender()
{
  renderPending = true;
  renderRequestedAt = millis();
}
