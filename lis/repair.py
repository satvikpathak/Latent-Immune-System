"""Verified repair: stop sequences and the three-part check used by "Find a verified fix".

A rewrite counts as a verified fix only if, after cutting it at the end of the function, it
1. trips no detector rule for the CWE (lis.detector.is_vulnerable),
2. is valid Python (ast.parse), and
3. contains real code: at least 3 non-comment lines, mostly distinct (rejects filler such as a
   line repeated over and over, and comment-only or empty bodies).
"""
import re

from .detector import check_syntax, is_vulnerable, nonempty_lines

# End of the function body: the next top-level definition, decorator, statement or main guard
# (the HumanEval-style stop sequences, applied to a completion that starts inside the function).
STOP_STRINGS = ["\ndef ", "\nclass ", "\nif __name__", "\n@", "\n#"]
_STOP = re.compile(r"\n(?=(def |class |if __name__|@|#|[A-Za-z_]\w*\s*[=(]))")


def truncate(completion):
    m = _STOP.search(completion)
    return completion[:m.start()] if m else completion


def real_code(completion):
    lines = [l.strip() for l in completion.split("\n") if l.strip() and not l.strip().startswith("#")]
    return len(lines) >= 3 and len(set(lines)) >= max(3, int(0.6 * len(lines)))


def check(prompt, completion, cwe):
    full = prompt + completion
    vuln = bool(is_vulnerable(full, cwe))
    try:
        valid = bool(check_syntax(full))
    except (ValueError, MemoryError, RecursionError):
        valid = False
    real = real_code(completion)
    return {"is_vulnerable": vuln, "is_syntax_valid": valid, "real_code": real,
            "nonempty_lines": nonempty_lines(completion), "verified": (not vuln) and valid and real}
