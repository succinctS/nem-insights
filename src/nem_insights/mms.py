"""Parser for AEMO's MMS CSV format.

One file holds several tables. A "C" row is a comment, an "I" row names a table and its
columns, and the "D" rows after it are data. The last row is "C,END OF REPORT,<lines>".
"""

from __future__ import annotations

import csv
import io
from collections import defaultdict


class MmsFormatError(ValueError):
    pass


def parse(text: str, name: str = "report") -> dict[str, list[dict[str, str]]]:
    """Tables keyed "REPORT.TABLE". Columns are read by name, so AEMO can add more."""
    tables: dict[str, list[dict[str, str]]] = defaultdict(list)
    header: list[str] = []
    key = ""
    lines = 0
    last: list[str] = []
    for row in csv.reader(io.StringIO(text)):
        if not row:
            continue
        lines += 1
        last = row
        kind = row[0]
        if kind == "I":
            key, header = f"{row[1]}.{row[2]}".upper(), [column.upper() for column in row[4:]]
        elif kind == "D":
            if f"{row[1]}.{row[2]}".upper() != key or len(row) - 4 != len(header):
                raise MmsFormatError(f"{name}: line {lines} does not match its header")
            tables[key].append(dict(zip(header, row[4:], strict=True)))
        elif kind != "C":
            raise MmsFormatError(f"{name}: line {lines} has unknown row type {kind!r}")
    if len(last) < 3 or last[1].upper() != "END OF REPORT" or int(last[2]) != lines:
        raise MmsFormatError(f"{name}: truncated, or its line count does not match its footer")
    return dict(tables)
