#include "ST7305_U8g2.h"

#define SPI_CLK 1000000
#define ST7305_TILE_WIDTH 38
#define ST7305_TILE_HEIGHT 50
#define ST7305_BUFFER_ROW_BYTES (ST7305_TILE_WIDTH * 8)

static ST7305_U8g2 *g_lcd_instance = nullptr;

static u8x8_display_info_t st7305_display_info = {
  0,
  1,
  0,
  0,
  20,
  50,
  0,
  0,
  SPI_CLK,
  0,
  4,
  0,
  0,
  ST7305_TILE_WIDTH,
  ST7305_TILE_HEIGHT,
  0,
  0,
  300,
  400
};

ST7305_U8g2::ST7305_U8g2(
  int sck,
  int mosi,
  int dc,
  int cs,
  int rst
)
  : _sck(sck), _mosi(mosi), _dc(dc), _cs(cs), _rst(rst)
{
  _spi = new SPIClass(HSPI);
  g_lcd_instance = this;
}

ST7305_U8g2::~ST7305_U8g2()
{
  if (_spi) {
    _spi->end();
    delete _spi;
  }
  if (_my_buf) {
    free(_my_buf);
  }
  if (g_lcd_instance == this) {
    g_lcd_instance = nullptr;
  }
}

void ST7305_U8g2::_cmd(uint8_t cmd)
{
  digitalWrite(_dc, LOW);
  digitalWrite(_cs, LOW);
  _spi->transfer(cmd);
  digitalWrite(_cs, HIGH);
}

void ST7305_U8g2::_data(const uint8_t *data, size_t len)
{
  digitalWrite(_dc, HIGH);
  digitalWrite(_cs, LOW);
  _spi->transferBytes((uint8_t *)data, nullptr, len);
  digitalWrite(_cs, HIGH);
}

void ST7305_U8g2::_cmd_data(
  uint8_t cmd,
  const uint8_t *data,
  size_t len
)
{
  digitalWrite(_dc, LOW);
  digitalWrite(_cs, LOW);
  _spi->transfer(cmd);
  if (len > 0) {
    digitalWrite(_dc, HIGH);
    _spi->transferBytes((uint8_t *)data, nullptr, len);
  }
  digitalWrite(_cs, HIGH);
}

void ST7305_U8g2::reset()
{
  digitalWrite(_rst, HIGH);
  delay(50);
  digitalWrite(_rst, LOW);
  delay(20);
  digitalWrite(_rst, HIGH);
  delay(50);
}

uint8_t ST7305_U8g2::u8x8_byte_custom(
  u8x8_t *u8x8,
  uint8_t msg,
  uint8_t arg_int,
  void *arg_ptr
)
{
  (void)u8x8;
  (void)arg_int;
  (void)arg_ptr;
  (void)msg;
  return 1;
}

uint8_t ST7305_U8g2::u8x8_d_st7305_custom(
  u8x8_t *u8x8,
  uint8_t msg,
  uint8_t arg_int,
  void *arg_ptr
)
{
  (void)arg_int;

  if (!g_lcd_instance) {
    return 0;
  }

  switch (msg) {
    case U8X8_MSG_DISPLAY_SETUP_MEMORY:
      u8x8_d_helper_display_setup_memory(
        u8x8,
        &st7305_display_info
      );
      break;

    case U8X8_MSG_DISPLAY_INIT:
      g_lcd_instance->fullInit();
      break;

    case U8X8_MSG_DISPLAY_DRAW_TILE: {
      u8x8_tile_t *tile = (u8x8_tile_t *)arg_ptr;
      uint8_t count = tile->cnt;
      uint8_t yPosition = tile->y_pos;
      uint8_t xPosition = tile->x_pos;

      int firstColumn = xPosition * 8;
      int lastColumn = (xPosition + count) * 8 - 1;
      if (lastColumn >= 300) {
        lastColumn = 299;
      }

      int addressStart = 0x12 + firstColumn / 12;
      int addressEnd = 0x12 + lastColumn / 12;
      int sendStart = (addressStart - 0x12) * 3;
      int sendCount = (addressEnd - addressStart + 1) * 3;

      int addressFirstColumn = (addressStart - 0x12) * 12;
      int addressLastColumn = (addressEnd - 0x12) * 12 + 11;
      if (addressLastColumn >= 300) {
        addressLastColumn = 299;
      }

      uint8_t *rowBase =
        tile->tile_ptr - ((uint16_t)xPosition * 8U);

      uint8_t columnBounds[] = {
        (uint8_t)(0x3C - addressEnd),
        (uint8_t)(0x3C - addressStart)
      };
      g_lcd_instance->_cmd_data(
        0x2A,
        columnBounds,
        sizeof(columnBounds)
      );

      uint8_t rowBounds[] = {
        (uint8_t)(yPosition * 4),
        (uint8_t)(yPosition * 4 + 3)
      };
      g_lcd_instance->_cmd_data(
        0x2B,
        rowBounds,
        sizeof(rowBounds)
      );

      static const uint8_t stLut[4][4] = {
        {0x00, 0x80, 0x40, 0xC0},
        {0x00, 0x20, 0x10, 0x30},
        {0x00, 0x08, 0x04, 0x0C},
        {0x00, 0x02, 0x01, 0x03},
      };

      uint8_t allRows[300] = {0};
      for (int sourceRow = 0; sourceRow < 4; sourceRow++) {
        int shift = sourceRow * 2;
        int baseOffset = sourceRow * sendCount;
        int index =
          baseOffset + (addressFirstColumn >> 2) - sendStart;

        for (
          int column = addressFirstColumn;
          column <= addressLastColumn;
          column += 4, index++
        ) {
          allRows[index] =
            stLut[0][(rowBase[column] >> shift) & 3]
            | stLut[1][(rowBase[column + 1] >> shift) & 3]
            | stLut[2][(rowBase[column + 2] >> shift) & 3]
            | stLut[3][(rowBase[column + 3] >> shift) & 3];
        }
      }

      g_lcd_instance->_cmd_data(
        0x2C,
        allRows,
        (size_t)sendCount * 4U
      );
      break;
    }

    default:
      return 0;
  }

  return 1;
}

void ST7305_U8g2::begin(
  uint8_t tile_buf_height,
  const u8g2_cb_t *rotation
)
{
  pinMode(_dc, OUTPUT);
  pinMode(_cs, OUTPUT);
  pinMode(_rst, OUTPUT);
  digitalWrite(_cs, HIGH);
  digitalWrite(_dc, HIGH);
  digitalWrite(_rst, HIGH);

  _spi->begin(_sck, -1, _mosi, -1);
  _spi->beginTransaction(
    SPISettings(SPI_CLK, MSBFIRST, SPI_MODE0)
  );

  u8g2_t *u8g2 = u8g2_wrapper.getU8g2();
  u8x8_Setup(
    u8g2_GetU8x8(u8g2),
    u8x8_d_st7305_custom,
    u8x8_dummy_cb,
    u8x8_byte_custom,
    u8x8_dummy_cb
  );

  uint8_t bufferHeight =
    tile_buf_height == 0 ? ST7305_TILE_HEIGHT : tile_buf_height;
  if (bufferHeight > ST7305_TILE_HEIGHT) {
    bufferHeight = ST7305_TILE_HEIGHT;
  }

  size_t bufferSize = ST7305_BUFFER_ROW_BYTES * bufferHeight;
  _my_buf = (uint8_t *)malloc(bufferSize);
  if (!_my_buf) {
    return;
  }
  memset(_my_buf, 0, bufferSize);

  u8g2_SetupBuffer(
    u8g2,
    _my_buf,
    bufferHeight,
    u8g2_ll_hvline_vertical_top_lsb,
    rotation
  );
  u8g2_InitDisplay(u8g2);
  u8g2_SetPowerSave(u8g2, 0);
}

void ST7305_U8g2::fullInit()
{
  reset();

  const uint8_t d6[] = {0x17, 0x02};
  const uint8_t d1[] = {0x01};
  const uint8_t c0[] = {0x11, 0x04};
  const uint8_t c1[] = {0x69, 0x69, 0x69, 0x69};
  const uint8_t c2[] = {0x19, 0x19, 0x19, 0x19};
  const uint8_t c4[] = {0x4B, 0x4B, 0x4B, 0x4B};
  const uint8_t d8[] = {0x80, 0xE9};
  const uint8_t b2[] = {0x02};
  const uint8_t b3[] = {
    0xE5,
    0xF6,
    0x05,
    0x46,
    0x77,
    0x77,
    0x77,
    0x77,
    0x76,
    0x45
  };
  const uint8_t b4[] = {
    0x05,
    0x46,
    0x77,
    0x77,
    0x77,
    0x77,
    0x76,
    0x45
  };
  const uint8_t gateTiming[] = {0x32, 0x03, 0x1F};
  const uint8_t b7[] = {0x13};
  const uint8_t b0[] = {0x64};
  const uint8_t c9[] = {0x00};
  const uint8_t memoryAccess[] = {0x48};
  const uint8_t pixelFormat[] = {0x11};
  const uint8_t b9[] = {0x20};
  const uint8_t b8[] = {0x29};
  const uint8_t windowA[] = {0x12, 0x2A};
  const uint8_t windowB[] = {0x00, 0xC7};
  const uint8_t tearEffect[] = {0x00};
  const uint8_t autoPowerDown[] = {0xFF};

  _cmd_data(0xD6, d6, sizeof(d6));
  _cmd_data(0xD1, d1, sizeof(d1));
  _cmd_data(0xC0, c0, sizeof(c0));
  _cmd_data(0xC1, c1, sizeof(c1));
  _cmd_data(0xC2, c2, sizeof(c2));
  _cmd_data(0xC4, c4, sizeof(c4));
  _cmd_data(0xC5, c2, sizeof(c2));
  _cmd_data(0xD8, d8, sizeof(d8));
  _cmd_data(0xB2, b2, sizeof(b2));
  _cmd_data(0xB3, b3, sizeof(b3));
  _cmd_data(0xB4, b4, sizeof(b4));
  _cmd_data(0x62, gateTiming, sizeof(gateTiming));
  _cmd_data(0xB7, b7, sizeof(b7));
  _cmd_data(0xB0, b0, sizeof(b0));
  _cmd(0x11);
  delay(120);
  _cmd_data(0xC9, c9, sizeof(c9));
  _cmd_data(0x36, memoryAccess, sizeof(memoryAccess));
  _cmd_data(0x3A, pixelFormat, sizeof(pixelFormat));
  _cmd_data(0xB9, b9, sizeof(b9));
  _cmd_data(0xB8, b8, sizeof(b8));
  _cmd(0x21);
  _cmd_data(0x2A, windowA, sizeof(windowA));
  _cmd_data(0x2B, windowB, sizeof(windowB));
  _cmd_data(0x35, tearEffect, sizeof(tearEffect));
  _cmd_data(0xD0, autoPowerDown, sizeof(autoPowerDown));
  _cmd(0x38);
  _cmd(0x29);
}
