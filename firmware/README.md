# ESP32-S3 RLCD 固件

一期固件目标板为 Waveshare ESP32-S3-RLCD-4.2：

- 屏幕：ST7305，300 × 400，固件按 400 × 300 横屏显示。
- 板载 KEY：GPIO18，低电平按下。
- 短按 KEY：批准当前审批一次。
- 持续按住 2 秒：仅在当前审批支持时，批准当前会话内的同类操作。
- 通信：USB CDC 串口，115200 baud，JSON Lines 协议。

## Arduino 依赖

- Arduino-ESP32 3.3.0 或更高版本
- U8g2
- ArduinoJson 7

Arduino 开发板选项按厂商资料设置：

- Board: `ESP32S3 Dev Module`
- USB CDC On Boot: `Enabled`
- Flash Mode: `QIO 80MHz`
- Flash Size: `16MB (128Mb)`
- Partition Scheme: `16M Flash (3MB APP/9.9MB FATFS)`
- PSRAM: `OPI PSRAM`
- Upload Mode: `UART0 / Hardware CDC`
- USB Mode: `Hardware CDC and JTAG`

显示驱动文件基于 Waveshare 官方仓库的
[`10_U8G2_Test`](https://github.com/waveshareteam/ESP32-S3-RLCD-4.2/tree/main/02_Example/Arduino/10_U8G2_Test)
示例并做了修改。原始示例采用 Apache License 2.0，详见仓库根目录的
`THIRD_PARTY_NOTICES.md` 和 `LICENSES/Apache-2.0.txt`。
