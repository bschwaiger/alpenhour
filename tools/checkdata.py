#!/usr/bin/env python3
"""Refuse to publish road data that could identify someone. Exit 1 on any hit."""
import re
import sys
from pathlib import Path

PATTERNS = {
    "email address": r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}",
    "phone number": r"(?<![\d.])(?:\+?1[ .-]?)?\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b",
    "social security number": r"\b\d{3}-\d{2}-\d{4}\b",
    "licence plate or alert": r"(?i)amber alert|silver alert|\blic(?:ense)? plate|\b\d[A-Z]{3}\d{3}\b",
    "person described": r"(?i)\b(?:male|female|juvenile|elderly|suspect|victim)\b",
}

data = Path(__file__).resolve().parent.parent / "app" / "data"
text = (data / "live.json").read_text()
hits = [name for name, pattern in PATTERNS.items() if re.search(pattern, text.replace("800-427-7623", " "))]
print("data check:", "FAIL, " + ", ".join(hits) if hits else "PASS")
sys.exit(1 if hits else 0)
