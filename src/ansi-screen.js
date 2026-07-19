export class AnsiScreen {
  constructor({ rows = 100, columns = 240 } = {}) {
    this.rows = rows;
    this.columns = columns;
    this.lines = Array.from({ length: rows }, () => []);
    this.row = 0;
    this.column = 0;
    this.scrollTop = 0;
    this.scrollBottom = rows - 1;
    this.pending = "";
  }

  ingest(chunk) {
    const input = `${this.pending}${chunk}`;
    this.pending = "";

    for (let index = 0; index < input.length; index++) {
      const character = input[index];
      if (character === "\u001b") {
        const consumed = this.consumeEscape(input, index);
        if (consumed === null) {
          this.pending = input.slice(index);
          break;
        }
        index = consumed;
        continue;
      }
      if (character === "\r") {
        this.column = 0;
        continue;
      }
      if (character === "\n") {
        this.lineFeed();
        continue;
      }
      if (character === "\b") {
        this.column = Math.max(0, this.column - 1);
        continue;
      }
      if (character === "\t") {
        this.column = Math.min(
          this.columns - 1,
          Math.ceil((this.column + 1) / 8) * 8,
        );
        continue;
      }
      if (character >= " ") {
        this.writeCharacter(character);
      }
    }
  }

  toString() {
    return this.lines
      .map((line) => line.join("").trimEnd())
      .join("\n")
      .trimEnd();
  }

  consumeEscape(input, startIndex) {
    if (startIndex + 1 >= input.length) {
      return null;
    }

    const kind = input[startIndex + 1];
    if (kind === "[") {
      for (let index = startIndex + 2; index < input.length; index++) {
        const code = input.charCodeAt(index);
        if (code >= 0x40 && code <= 0x7e) {
          this.applyCsi(
            input.slice(startIndex + 2, index),
            input[index],
          );
          return index;
        }
      }
      return null;
    }

    if (kind === "]") {
      for (let index = startIndex + 2; index < input.length; index++) {
        if (input[index] === "\u0007") {
          return index;
        }
        if (
          input[index] === "\u001b" &&
          input[index + 1] === "\\"
        ) {
          return index + 1;
        }
      }
      return null;
    }

    if (kind === "M") {
      this.reverseIndex();
      return startIndex + 1;
    }
    if (kind === "D") {
      this.lineFeed();
      return startIndex + 1;
    }
    if (kind === "E") {
      this.column = 0;
      this.lineFeed();
      return startIndex + 1;
    }
    if (kind === "c") {
      this.reset();
      return startIndex + 1;
    }
    if ("()#".includes(kind)) {
      return startIndex + 2 < input.length ? startIndex + 2 : null;
    }
    return startIndex + 1;
  }

  applyCsi(parameterText, command) {
    const cleaned = parameterText.replace(/^[?<>=!]+/, "");
    const parameters = cleaned
      .split(";")
      .map((value) => (value === "" ? 0 : Number.parseInt(value, 10)));
    const first = Number.isFinite(parameters[0]) ? parameters[0] : 0;

    switch (command) {
      case "H":
      case "f":
        this.row = clamp((parameters[0] || 1) - 1, 0, this.rows - 1);
        this.column = clamp(
          (parameters[1] || 1) - 1,
          0,
          this.columns - 1,
        );
        break;
      case "A":
        this.row = clamp(this.row - (first || 1), 0, this.rows - 1);
        break;
      case "B":
        this.row = clamp(this.row + (first || 1), 0, this.rows - 1);
        break;
      case "C":
        this.column = clamp(
          this.column + (first || 1),
          0,
          this.columns - 1,
        );
        break;
      case "D":
        this.column = clamp(this.column - (first || 1), 0, this.columns - 1);
        break;
      case "G":
        this.column = clamp((first || 1) - 1, 0, this.columns - 1);
        break;
      case "d":
        this.row = clamp((first || 1) - 1, 0, this.rows - 1);
        break;
      case "J":
        this.eraseDisplay(first);
        break;
      case "K":
        this.eraseLine(first);
        break;
      case "S":
        this.scrollUp(first || 1);
        break;
      case "T":
        this.scrollDown(first || 1);
        break;
      case "X":
        this.eraseCharacters(first || 1);
        break;
      case "P":
        this.deleteCharacters(first || 1);
        break;
      case "@":
        this.insertCharacters(first || 1);
        break;
      case "r":
        this.scrollTop = clamp(
          (parameters[0] || 1) - 1,
          0,
          this.rows - 1,
        );
        this.scrollBottom = clamp(
          (parameters[1] || this.rows) - 1,
          this.scrollTop,
          this.rows - 1,
        );
        this.row = 0;
        this.column = 0;
        break;
      default:
        break;
    }
  }

  writeCharacter(character) {
    if (this.column >= this.columns) {
      this.column = 0;
      this.lineFeed();
    }
    this.lines[this.row][this.column] = character;
    this.column += 1;
  }

  lineFeed() {
    if (this.row === this.scrollBottom) {
      this.scrollUp(1);
      return;
    }
    this.row = clamp(this.row + 1, 0, this.rows - 1);
  }

  reverseIndex() {
    if (this.row === this.scrollTop) {
      this.scrollDown(1);
      return;
    }
    this.row = clamp(this.row - 1, 0, this.rows - 1);
  }

  eraseDisplay(mode) {
    if (mode === 2 || mode === 3) {
      this.lines = Array.from({ length: this.rows }, () => []);
      return;
    }
    if (mode === 1) {
      for (let row = 0; row < this.row; row++) {
        this.lines[row] = [];
      }
      this.lines[this.row].splice(0, this.column + 1);
      return;
    }
    this.lines[this.row].length = this.column;
    for (let row = this.row + 1; row < this.rows; row++) {
      this.lines[row] = [];
    }
  }

  eraseLine(mode) {
    if (mode === 2) {
      this.lines[this.row] = [];
      return;
    }
    if (mode === 1) {
      this.lines[this.row].splice(0, this.column + 1);
      return;
    }
    this.lines[this.row].length = this.column;
  }

  eraseCharacters(count) {
    const line = this.lines[this.row];
    for (
      let index = this.column;
      index < Math.min(this.columns, this.column + count);
      index++
    ) {
      line[index] = " ";
    }
  }

  deleteCharacters(count) {
    this.lines[this.row].splice(this.column, count);
  }

  insertCharacters(count) {
    this.lines[this.row].splice(
      this.column,
      0,
      ...Array.from({ length: count }, () => " "),
    );
    this.lines[this.row].length = Math.min(
      this.lines[this.row].length,
      this.columns,
    );
  }

  scrollUp(count) {
    for (let index = 0; index < count; index++) {
      this.lines.splice(this.scrollTop, 1);
      this.lines.splice(this.scrollBottom, 0, []);
    }
  }

  scrollDown(count) {
    for (let index = 0; index < count; index++) {
      this.lines.splice(this.scrollBottom, 1);
      this.lines.splice(this.scrollTop, 0, []);
    }
  }

  reset() {
    this.lines = Array.from({ length: this.rows }, () => []);
    this.row = 0;
    this.column = 0;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
  }
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}
