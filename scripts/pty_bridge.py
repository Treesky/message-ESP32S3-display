#!/usr/bin/python3

import errno
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios


def write_all(file_descriptor, data):
    while data:
        written = os.write(file_descriptor, data)
        data = data[written:]


def fallback_window_size():
    rows = int(os.environ.get("CODEX_HW_ROWS", "24"))
    columns = int(os.environ.get("CODEX_HW_COLUMNS", "80"))
    return struct.pack("HHHH", rows, columns, 0, 0)


def main():
    if len(sys.argv) < 2:
        print("usage: pty_bridge.py command [arguments...]", file=sys.stderr)
        return 2

    child_pid, master_descriptor = pty.fork()
    if child_pid == 0:
        os.execvpe(sys.argv[1], sys.argv[1:], os.environ)

    outer_tty_descriptor = None
    try:
        outer_tty_descriptor = os.open("/dev/tty", os.O_RDONLY)
    except OSError:
        pass

    def update_window_size(*_):
        window_size = fallback_window_size()
        if outer_tty_descriptor is not None:
            try:
                window_size = fcntl.ioctl(
                    outer_tty_descriptor,
                    termios.TIOCGWINSZ,
                    b"\0" * 8,
                )
            except OSError:
                pass
        try:
            fcntl.ioctl(master_descriptor, termios.TIOCSWINSZ, window_size)
            os.kill(child_pid, signal.SIGWINCH)
        except ProcessLookupError:
            pass

    def forward_signal(signal_number, _):
        try:
            os.killpg(child_pid, signal_number)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGWINCH, update_window_size)
    signal.signal(signal.SIGHUP, forward_signal)
    signal.signal(signal.SIGTERM, forward_signal)
    update_window_size()

    readers = [master_descriptor, sys.stdin.fileno()]
    while master_descriptor in readers:
        try:
            ready, _, _ = select.select(readers, [], [])
        except InterruptedError:
            continue

        if master_descriptor in ready:
            try:
                output = os.read(master_descriptor, 8192)
            except OSError as error:
                if error.errno == errno.EIO:
                    readers.remove(master_descriptor)
                    continue
                raise
            if not output:
                readers.remove(master_descriptor)
                continue
            try:
                write_all(sys.stdout.fileno(), output)
            except BrokenPipeError:
                forward_signal(signal.SIGHUP, None)
                readers.remove(master_descriptor)
                continue

        if sys.stdin.fileno() in ready:
            input_data = os.read(sys.stdin.fileno(), 8192)
            if not input_data:
                readers.remove(sys.stdin.fileno())
                continue
            write_all(master_descriptor, input_data)

    if outer_tty_descriptor is not None:
        os.close(outer_tty_descriptor)
    os.close(master_descriptor)

    _, status = os.waitpid(child_pid, 0)
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status)
    return 1


if __name__ == "__main__":
    sys.exit(main())
