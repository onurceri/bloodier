# Shows Blood `str` values in LLDB. The debug info gives them a size and no members, so this reads the 24 bytes:
# up to 23 bytes of text and then 0x80 + length, or else pointer, length and capacity (0 for a literal),
# where a last byte of 0xb0 marks a slice.
# Blood frees a string after its last use. Freed memory starts with a link and a small count, hence the check for zeros.
import codecs
import json
import struct

import lldb

LIMIT = 1024
UNKNOWN = "<not available>"


def summary(value, internal_dict):
    error = lldb.SBError()
    raw = value.GetData().ReadRawData(error, 0, 24)
    if error.Fail() or not raw or len(raw) != 24:
        return UNKNOWN
    tag = raw[23]
    if 0x80 <= tag <= 0x97:
        data = raw[: tag - 0x80]
        length = len(data)
    else:
        pointer, length, capacity = struct.unpack("<QQQ", raw)
        if not pointer or not (capacity == 0xB0 << 56 or tag < 0x80 and (capacity == 0 or length <= capacity)):
            return UNKNOWN
        data = value.GetProcess().ReadMemory(pointer, min(length, LIMIT), error) if length else b""
        if error.Fail() or capacity and capacity >> 56 != 0xB0 and data[12:16] == bytes(4):
            return UNKNOWN
    try:
        # A long string is cut, maybe inside a character.
        text = codecs.getincrementaldecoder("utf-8")().decode(data, length <= LIMIT)
    except UnicodeDecodeError:
        return UNKNOWN
    return json.dumps(text, ensure_ascii=False) + ("…" if length > LIMIT else "")


def __lldb_init_module(debugger, internal_dict):
    debugger.HandleCommand("type summary add -F " + __name__ + ".summary str")
