/**
 * Embedded source for the Python runner process. It is written to a temp
 * file and executed with the user's Python 3 interpreter (see runner-transport.ts).
 */
export const PYTHON_RUNNER_SCRIPT = `"""EasyLog Python runner.

Speaks newline-delimited JSON over stdin/stdout with the EasyLog language
server. One process serves many runs for a single document; user code runs in
this process's main thread so blocking code stops the protocol heartbeat and
the server watchdog can replace the runner.
"""

import ast
import asyncio
import builtins
import io
import json
import math
import os
import pprint
import queue
import re
import sys
import threading
import time
import traceback

PROTO_IN = sys.stdin
PROTO_OUT = sys.stdout
PROTO_ERR = sys.stderr
SEND_LOCK = threading.Lock()
_SEND = None

DEFAULT_ASYNC_TIMEOUT_MS = 5000
MAX_EVENTS_PER_LINE = 40
MAX_EVENTS_PER_RUN = 5000
MAX_PREVIEW_LENGTH = 240
MAX_EVENT_TEXT_LENGTH = 50000
TRUNCATED_TEXT_SUFFIX = "\\n… output truncated"

RUN_CWD = os.getcwd()
SCRIPT_DIR = sys.path[0] if sys.path else ""
try:
    RUNNER_SCRIPT_REAL = os.path.realpath(__file__)
except Exception:
    RUNNER_SCRIPT_REAL = ""

_inbox = queue.Queue()
_pending_runs = []
_active = None


def _send(message):
    try:
        line = json.dumps(message, ensure_ascii=False)
    except Exception:
        return
    if _SEND is not None:
        try:
            _SEND(line)
        except Exception:
            pass
        return
    with SEND_LOCK:
        try:
            PROTO_OUT.write(line + "\\n")
            PROTO_OUT.flush()
        except Exception:
            pass


def _format_duration(ms):
    try:
        ms = float(ms)
    except Exception:
        ms = 0.0
    if ms >= 1000:
        seconds = ms / 1000.0
        if float(seconds).is_integer():
            return f"{int(seconds)}s"
        return f"{seconds:.1f}s"
    return f"{int(ms)}ms"


def _single_line(text, max_length=MAX_PREVIEW_LENGTH):
    output = str(text).replace("\\r\\n", "\\n").replace("\\r", "\\n")
    output = re.sub(r"\\s*\\n\\s*", " ⏎ ", output).replace("\\t", "  ").strip()
    if len(output) > max_length:
        output = output[: max(0, max_length - 1)] + "…"
    return output


def _cap_text(text, max_length=MAX_EVENT_TEXT_LENGTH, suffix=TRUNCATED_TEXT_SUFFIX):
    value = str(text)
    if len(value) <= max_length:
        return value
    tail = suffix if len(suffix) < max_length else "…"
    return value[: max(0, max_length - len(tail))] + tail


def _safe_repr(value):
    try:
        return repr(value)
    except Exception as exc:
        return f"<unrepresentable {type(value).__name__}: {exc}>"


def _safe_str(value):
    try:
        return str(value)
    except Exception as exc:
        return f"<unprintable {type(value).__name__}: {exc}>"


def _pformat(value):
    try:
        return pprint.pformat(value, width=80, sort_dicts=False, compact=False)
    except Exception:
        return _safe_repr(value)


def _type_names(args):
    names = []
    for value in args:
        name = type(value).__name__
        if name not in names:
            names.append(name)
    return " · ".join(names) if names else None


def _is_json_data(value, seen=None):
    if value is None or isinstance(value, (bool, str, int)):
        return True
    if isinstance(value, float):
        return math.isfinite(value)
    if seen is None:
        seen = set()
    if isinstance(value, (list, dict)):
        marker = id(value)
        if marker in seen:
            return False
        seen.add(marker)
        try:
            if isinstance(value, list):
                return all(_is_json_data(item, seen) for item in value)
            return all(isinstance(key, str) and _is_json_data(item, seen) for key, item in value.items())
        finally:
            seen.discard(marker)
    return False


def _pretty_json(value):
    if isinstance(value, (dict, list)) and _is_json_data(value):
        try:
            return json.dumps(value, indent=2, ensure_ascii=False)
        except Exception:
            return None
    return None


def _parse_json_container(text):
    trimmed = text.strip()
    if len(trimmed) < 2 or trimmed[0] not in "{[":
        return None
    try:
        parsed = json.loads(trimmed)
    except Exception:
        return None
    return _pretty_json(parsed)


def _format_value_expanded(value):
    """Expanded dialog formatting for a value probe; returns (text, language)."""
    if isinstance(value, str):
        return _safe_repr(value), "text"
    if value is None or isinstance(value, (bool, int, float)):
        return _safe_repr(value), "text"
    pretty = _pretty_json(value)
    if pretty is not None:
        return pretty, "json"
    return _pformat(value), "python"


def _format_print_single(value):
    if isinstance(value, str):
        pretty = _parse_json_container(value)
        if pretty is not None:
            return pretty, "json"
        return value, "text"
    return _format_value_expanded(value)


def _format_print_details(args, sep):
    if len(args) == 0:
        return "(empty log)", "text"
    if len(args) == 1:
        text, language = _format_print_single(args[0])
        return text if text != "" else "(empty log)", language
    parts = []
    for value in args:
        if isinstance(value, str):
            parts.append(value)
        else:
            parts.append(_pformat(value))
    return sep.join(parts), "python"


# ---------------------------------------------------------------------------
# Instrumentation (value probes)
# ---------------------------------------------------------------------------


class _ValueInstrumenter(ast.NodeTransformer):
    """Insert __easylog_value__ probes for assignments and expression statements."""

    def _process_body(self, body):
        result = []
        for statement in body:
            visited = self.visit(statement)
            if visited is None:
                continue
            if isinstance(visited, list):
                result.extend(visited)
                continue
            result.append(visited)
            result.extend(self._probes_after(visited))
        return result

    def _process_optional(self, node, attribute):
        body = getattr(node, attribute)
        if body:
            setattr(node, attribute, self._process_body(body))

    def visit_Module(self, node):
        node.body = self._process_body(node.body)
        return node

    def visit_FunctionDef(self, node):
        node.body = self._process_body(node.body)
        return node

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_ClassDef(self, node):
        node.body = self._process_body(node.body)
        return node

    def visit_If(self, node):
        node.body = self._process_body(node.body)
        self._process_optional(node, "orelse")
        return node

    def visit_For(self, node):
        node.body = self._process_body(node.body)
        self._process_optional(node, "orelse")
        return node

    visit_AsyncFor = visit_For

    def visit_While(self, node):
        node.body = self._process_body(node.body)
        self._process_optional(node, "orelse")
        return node

    def visit_With(self, node):
        node.body = self._process_body(node.body)
        return node

    visit_AsyncWith = visit_With

    def visit_Try(self, node):
        node.body = self._process_body(node.body)
        for handler in node.handlers:
            handler.body = self._process_body(handler.body)
        self._process_optional(node, "orelse")
        self._process_optional(node, "finalbody")
        return node

    visit_TryStar = visit_Try

    def visit_Match(self, node):
        for case in node.cases:
            case.body = self._process_body(case.body)
        return node

    def visit_Expr(self, node):
        value = node.value
        if isinstance(value, ast.Constant):
            return node
        if isinstance(value, ast.Call) and isinstance(value.func, ast.Name) and value.func.id == "print":
            return node
        probe = ast.Expr(
            value=ast.Call(
                func=ast.Name(id="__easylog_value__", ctx=ast.Load()),
                args=[
                    ast.Constant(value=node.lineno - 1),
                    ast.Constant(value=node.col_offset),
                    ast.Constant(value=""),
                    value,
                ],
                keywords=[],
            )
        )
        ast.copy_location(probe, node)
        ast.fix_missing_locations(probe)
        return probe

    def _collect_target_names(self, target, names):
        if isinstance(target, ast.Name):
            if target.id not in names:
                names.append(target.id)
        elif isinstance(target, (ast.Tuple, ast.List)):
            for element in target.elts:
                self._collect_target_names(element, names)
        elif isinstance(target, ast.Starred):
            self._collect_target_names(target.value, names)

    def _probes_after(self, statement):
        names = []
        if isinstance(statement, ast.Assign):
            for target in statement.targets:
                self._collect_target_names(target, names)
        elif isinstance(statement, ast.AnnAssign):
            if statement.value is not None:
                self._collect_target_names(statement.target, names)
        elif isinstance(statement, ast.AugAssign):
            self._collect_target_names(statement.target, names)
        else:
            return []
        probes = []
        for name in names:
            probe = ast.Expr(
                value=ast.Call(
                    func=ast.Name(id="__easylog_value__", ctx=ast.Load()),
                    args=[
                        ast.Constant(value=statement.lineno - 1),
                        ast.Constant(value=statement.col_offset),
                        ast.Constant(value=name),
                        ast.Name(id=name, ctx=ast.Load()),
                    ],
                    keywords=[],
                )
            )
            ast.copy_location(probe, statement)
            ast.fix_missing_locations(probe)
            probes.append(probe)
        return probes


def _compile_main(run):
    tree = ast.parse(run["code"], filename=run["filename"], mode="exec")
    if run["show_values"]:
        tree = _ValueInstrumenter().visit(tree)
        ast.fix_missing_locations(tree)
    flags = getattr(ast, "PyCF_ALLOW_TOP_LEVEL_AWAIT", 0)
    return compile(tree, run["filename"], "exec", flags=flags, dont_inherit=True)


# ---------------------------------------------------------------------------
# Event collection
# ---------------------------------------------------------------------------


def _queue_event(run, event):
    if run is None or run["cancelled"] or run["finished"]:
        return
    kind = event.get("kind") or "log"
    try:
        raw_line = int(event.get("line", 0))
    except Exception:
        raw_line = 0
    try:
        raw_column = int(event.get("column", 0))
    except Exception:
        raw_column = 0
    line = max(0, raw_line)
    column = max(0, raw_column)

    if kind != "info":
        if run["total_events"] >= MAX_EVENTS_PER_RUN:
            if not run["total_overflow"]:
                run["total_overflow"] = True
                _queue_event(
                    run,
                    {
                        "kind": "info",
                        "line": 0,
                        "column": 0,
                        "preview": "EasyLog: too much output — remaining output was suppressed",
                        "text": (
                            f"EasyLog stopped recording output after {MAX_EVENTS_PER_RUN} entries "
                            "to keep the editor responsive. Remaining output was suppressed."
                        ),
                    },
                )
            return
        line_count = run["line_counts"].get(line, 0)
        if line_count >= MAX_EVENTS_PER_LINE:
            if line not in run["line_overflow"]:
                run["line_overflow"].add(line)
                run["total_events"] += 1
                notice = {
                    "kind": "info",
                    "line": line,
                    "column": column,
                    "preview": "… more output on this line was suppressed",
                    "text": (
                        f"Only the first {MAX_EVENTS_PER_LINE} outputs on a line are shown. "
                        "Remaining output on this line was suppressed."
                    ),
                }
                normalized = _normalize_event(notice, line, column)
                _send({"type": "events", "id": run["id"], "events": [normalized]})
            return
        run["line_counts"][line] = line_count + 1
        run["total_events"] += 1

    normalized = _normalize_event(event, line, column)
    _send({"type": "events", "id": run["id"], "events": [normalized]})


def _normalize_event(event, line, column):
    preview = _single_line(event.get("preview", ""))
    if not preview:
        preview = "(empty)"
    normalized = dict(event)
    normalized["kind"] = event.get("kind") or "log"
    normalized["line"] = line
    normalized["column"] = column
    normalized["preview"] = preview
    normalized["text"] = _cap_text(event.get("text", ""))
    for optional in ("endLine", "endColumn", "method", "name", "textLanguage", "dataType"):
        if normalized.get(optional) is None:
            normalized.pop(optional, None)
    return normalized


def _format_code_frame(code, lineno, column, end_line=None, end_column=None):
    lines = code.split("\\n")
    if not lines:
        return ""
    start = max(1, lineno - 2)
    end = min(len(lines), (end_line or lineno) + 2)
    width = len(str(end))
    out = []
    for number in range(start, end + 1):
        text = lines[number - 1].rstrip("\\r")
        if number == len(lines) and text == "" and number != lineno:
            continue
        marker = ">" if number == lineno else " "
        out.append(f"{marker} {str(number).rjust(width)} | {text}")
        if number == lineno and column is not None:
            caret_end = column + 1
            if end_line == lineno and end_column and end_column > column + 1:
                caret_end = end_column
            out.append(f"  {' ' * width} | {' ' * max(0, column)}{'^' * max(1, caret_end - column)}")
    return "\\n".join(out)


def _report_syntax_error(run, error):
    name = type(error).__name__ or "SyntaxError"
    message = getattr(error, "msg", None) or str(error)
    title = f"{name}: {message}" if not re.match(rf"^{re.escape(name)}\\b", message) else message
    lineno = getattr(error, "lineno", None) or 1
    offset = getattr(error, "offset", None) or 1
    end_lineno = getattr(error, "end_lineno", None) or lineno
    end_offset = getattr(error, "end_offset", None)
    line = max(0, int(lineno) - 1)
    column = max(0, int(offset) - 1)
    end_line = max(0, int(end_lineno) - 1)
    end_column = max(column + 1, int(end_offset) - 1) if end_offset else column + 1
    frame = _format_code_frame(run["code"], lineno, column, end_lineno, end_offset - 1 if end_offset else None)
    text = f"{title}\\n\\n{frame}" if frame else title
    _queue_event(
        run,
        {
            "kind": "error",
            "line": line,
            "column": column,
            "endLine": end_line,
            "endColumn": end_column,
            "preview": title,
            "text": text,
        },
    )


def _frame_position(frame, lineno):
    try:
        code = frame.f_code
        positions = list(code.co_positions())
        index = frame.f_lasti // 2
        if 0 <= index < len(positions):
            start_line, end_line, col, end_col = positions[index]
            if start_line == lineno and col is not None:
                return (
                    max(0, col),
                    max(0, end_col if end_col is not None else col + 1),
                    end_line if end_line is not None else lineno,
                )
    except Exception:
        pass
    return 0, 1, lineno


def _report_exception(run, error):
    try:
        name = type(error).__name__
        try:
            message = str(error)
        except Exception:
            message = ""
        title = f"{name}: {message}" if message else name

        frames = []
        tb = error.__traceback__
        while tb is not None:
            frame = tb.tb_frame
            lineno = tb.tb_lineno
            frames.append((frame, lineno))
            tb = tb.tb_next

        main_frame = None
        main_lineno = None
        for frame, lineno in frames:
            if _filename_matches(frame.f_code.co_filename, run["filename"], run["real_filename"]):
                main_frame = frame
                main_lineno = lineno
        if main_frame is not None and main_lineno is not None:
            column, end_column, end_lineno = _frame_position(main_frame, main_lineno)
            line = main_lineno - 1
            end_line = max(line, end_lineno - 1)
        else:
            line = 0
            column = 0
            end_line = 0
            end_column = 1

        frame_lines = []
        for frame, lineno in frames:
            filename = frame.f_code.co_filename
            if not _is_local_file(run, filename):
                continue
            frame_lines.append(f'  File "{filename}", line {lineno}, in {frame.f_code.co_name}')
            source_line = _source_line(run, filename, lineno)
            if source_line:
                frame_lines.append(f"    {source_line}")
        detail = title if not frame_lines else f"{title}\\n" + "\\n".join(frame_lines)

        _queue_event(
            run,
            {
                "kind": "error",
                "line": line,
                "column": column,
                "endLine": end_line,
                "endColumn": end_column,
                "preview": title,
                "text": detail,
            },
        )
    except Exception as formatting_error:
        fallback = f"{type(error).__name__}: {error}"
        _queue_event(
            run,
            {
                "kind": "error",
                "line": 0,
                "column": 0,
                "endLine": 0,
                "endColumn": 1,
                "preview": fallback,
                "text": f"{fallback}\\n(EasyLog could not format this error: {formatting_error})",
            },
        )


def _read_source_lines(run, filename):
    if "source_cache" not in run:
        run["source_cache"] = {}
    cache = run["source_cache"]
    if filename in cache:
        return cache[filename]
    lines = None
    if _filename_matches(filename, run["filename"], run["real_filename"]):
        lines = run["code"].split("\\n")
    else:
        try:
            with open(filename, "r", encoding="utf-8", errors="replace") as handle:
                lines = handle.read().split("\\n")
        except Exception:
            lines = None
    cache[filename] = lines
    return lines


def _source_line(run, filename, lineno):
    lines = _read_source_lines(run, filename)
    if not lines or lineno < 1 or lineno > len(lines):
        return ""
    return lines[lineno - 1].strip()


def _filename_matches(candidate, filename, real_filename):
    if candidate == filename:
        return True
    try:
        return os.path.realpath(candidate) == real_filename
    except Exception:
        return False


def _is_local_file(run, filename):
    if _filename_matches(filename, run["filename"], run["real_filename"]):
        return True
    try:
        real = os.path.realpath(filename)
    except Exception:
        return False
    if RUNNER_SCRIPT_REAL and real == RUNNER_SCRIPT_REAL:
        return False
    if real in run["local_files"]:
        return True
    lowered = real.replace("\\\\", "/").lower()
    if "/site-packages/" in lowered or "/dist-packages/" in lowered or "/__pycache__/" in lowered:
        return False
    for root in run["project_roots"]:
        if root and (real == root or real.startswith(root + os.sep)):
            return True
    return False


def _location_from_frame(run, frame):
    current = frame
    while current is not None:
        if _filename_matches(current.f_code.co_filename, run["filename"], run["real_filename"]):
            return max(0, current.f_lineno - 1), 0
        current = current.f_back
    return None


# ---------------------------------------------------------------------------
# Output capture
# ---------------------------------------------------------------------------


def _emit_stream(run, frame, stream_name, text):
    if not run or run["cancelled"] or run["finished"] or not text:
        return
    location = _location_from_frame(run, frame)
    if location is None:
        return
    line, column = location
    method = "log" if stream_name == "stdout" else "error"
    _queue_event(
        run,
        {
            "kind": "log",
            "line": line,
            "column": column,
            "method": method,
            "preview": text,
            "text": text,
            "textLanguage": "text",
            "dataType": "str",
        },
    )


class _CaptureBuffer:
    def __init__(self, stream):
        self._stream = stream

    def write(self, data):
        if isinstance(data, (bytes, bytearray, memoryview)):
            text = bytes(data).decode("utf-8", "replace")
        else:
            text = str(data)
        self._stream.write(text)
        return len(data)

    def flush(self):
        return None


class _CaptureStream:
    def __init__(self, name):
        self.name = name
        self.encoding = "utf-8"
        self.errors = "replace"
        self.closed = False
        self.buffer = _CaptureBuffer(self)

    def writable(self):
        return True

    def readable(self):
        return False

    def seekable(self):
        return False

    def isatty(self):
        return False

    def flush(self):
        return None

    def fileno(self):
        raise io.UnsupportedOperation("fileno")

    def write(self, text):
        frame = sys._getframe(1)
        if isinstance(text, (bytes, bytearray, memoryview)):
            text = bytes(text).decode("utf-8", "replace")
        elif not isinstance(text, str):
            raise TypeError(f"write() argument must be str, not {type(text).__name__}")
        _emit_stream(_active, frame, self.name, text)
        return len(text)


def _easylog_print(*args, sep=" ", end="\\n", file=None, flush=False):
    stream = sys.stdout if file is None else file
    is_capture = (
        stream is sys.stdout
        or stream is sys.stderr
        or stream is PROTO_OUT
        or stream is PROTO_ERR
    )
    if not is_capture:
        _ORIGINAL_PRINT(*args, sep=sep, end=end, file=file, flush=flush)
        return
    if sep is None:
        sep = " "
    if end is None:
        end = "\\n"
    if not isinstance(sep, str):
        raise TypeError(f"sep must be None or a string, not {type(sep).__name__}")
    if not isinstance(end, str):
        raise TypeError(f"end must be None or a string, not {type(end).__name__}")
    run = _active
    if not run or run["cancelled"] or run["finished"]:
        return
    frame = sys._getframe(1)
    location = _location_from_frame(run, frame)
    if location is None:
        return
    line, column = location
    raw = sep.join(_safe_str(value) for value in args)
    if end and end.strip("\\r\\n") != "":
        raw += end
    preview = raw if raw else "(empty log)"
    detail, language = _format_print_details(args, sep)
    _queue_event(
        run,
        {
            "kind": "log",
            "line": line,
            "column": column,
            "method": "log" if stream is not sys.stderr else "error",
            "preview": preview,
            "text": detail,
            "textLanguage": language,
            "dataType": _type_names(args),
        },
    )


def _easylog_input(*args, **kwargs):
    raise RuntimeError("input() is not supported in EasyLog")


def _easylog_value(line, column, name, value):
    run = _active
    if not run or run["cancelled"] or run["finished"]:
        return
    if not name and value is None:
        return
    formatted = _safe_repr(value)
    preview = f"{name} = {formatted}" if name else formatted
    detail, language = _format_value_expanded(value)
    event = {
        "kind": "value",
        "line": int(line),
        "column": int(column),
        "preview": preview,
        "text": detail,
        "textLanguage": language,
        "dataType": type(value).__name__,
    }
    if name:
        event["name"] = str(name)
    _queue_event(run, event)


# ---------------------------------------------------------------------------
# Protocol
# ---------------------------------------------------------------------------


def _notify_top_level(run):
    if run["top_level_sent"]:
        return
    run["top_level_sent"] = True
    _send({"type": "topLevelSettled", "id": run["id"]})


def _finish_run(run):
    if run["finished"]:
        return
    run["finished"] = True
    _notify_top_level(run)
    _send({"type": "settled", "id": run["id"]})
    global _active
    if _active is run:
        _active = None


def _drain_inbox(run):
    while True:
        try:
            message = _inbox.get_nowait()
        except queue.Empty:
            break
        _handle_active_message(run, message)


def _handle_active_message(run, message):
    mtype = message.get("type")
    if mtype == "ping":
        run["last_pong"] = time.monotonic()
        _send({"type": "pong"})
    elif mtype == "cancel":
        message_id = message.get("id")
        if message_id is None or message_id == run["id"]:
            run["cancelled"] = True
    elif mtype == "shutdown":
        run["cancelled"] = True
        run["shutdown"] = True
    elif mtype == "__eof__":
        run["cancelled"] = True
        run["shutdown"] = True
    elif mtype == "run":
        run["cancelled"] = True
        _pending_runs.append(message)


def _queue_timeout_error(run):
    duration = _format_duration(run["async_timeout_ms"])
    _queue_event(
        run,
        {
            "kind": "error",
            "line": 0,
            "column": 0,
            "endLine": 0,
            "endColumn": 1,
            "preview": f"Execution timed out after {duration} — top-level code did not finish",
            "text": (
                f"EasyLog stopped this run after {duration} because top-level code "
                "(including any top-level await) did not finish. Pending tasks were "
                'cancelled. Raise the limit with the "timeoutMs" setting if your code needs longer.'
            ),
        },
    )


def _queue_background_wait_notice(run):
    duration = _format_duration(run["async_timeout_ms"])
    _queue_event(
        run,
        {
            "kind": "info",
            "line": 0,
            "column": 0,
            "preview": f"EasyLog stopped waiting after {duration} — background tasks were still running",
            "text": (
                f"EasyLog stopped waiting after {duration}. Background tasks started by "
                "this file were cancelled."
            ),
        },
    )


def _task_exception(task):
    if task.cancelled():
        return None
    try:
        return task.exception()
    except BaseException:
        return None


def _pump_until(run, loop, future, deadline):
    """Drive the loop until future finishes, answering protocol heartbeats."""
    while not future.done():
        _drain_inbox(run)
        if run["cancelled"]:
            future.cancel()
            break
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            future.cancel()
            break
        loop.run_until_complete(asyncio.wait({future}, timeout=min(0.02, remaining)))
    _drain_inbox(run)
    if not future.done():
        for _ in range(20):
            if future.done():
                break
            loop.run_until_complete(asyncio.wait({future}, timeout=0.05))
        return "cancelled" if run["cancelled"] else "timeout"
    return "done"


def _install_task_factory(loop, created):
    def factory(loop_arg, coro_arg, **kwargs):
        try:
            task = asyncio.Task(coro_arg, loop=loop_arg, **kwargs)
        except TypeError:
            task = asyncio.Task(coro_arg, loop=loop_arg)
        created.append(task)
        return task

    loop.set_task_factory(factory)


def _run_coroutine_main(run, coro):
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    run["loop"] = loop
    created = []
    _install_task_factory(loop, created)
    timeout_s = max(0.05, run["async_timeout_ms"] / 1000.0)
    top_deadline = run["started"] + timeout_s
    main_task = loop.create_task(coro)
    waiter = None
    try:
        status = _pump_until(run, loop, main_task, top_deadline)
        if status == "timeout":
            _queue_timeout_error(run)
        elif status == "done":
            if not main_task.cancelled():
                error = main_task.exception()
                if error is not None:
                    _report_exception(run, error)

        _notify_top_level(run)

        background = [task for task in created if task is not main_task]
        pending = [task for task in background if not task.done()]
        wait_status = None
        if pending and not run["cancelled"] and status != "timeout":
            async_deadline = time.monotonic() + timeout_s

            async def _gather(pending_tasks):
                return await asyncio.gather(*pending_tasks, return_exceptions=True)

            waiter = loop.create_task(_gather(pending))
            wait_status = _pump_until(run, loop, waiter, async_deadline)
            if wait_status == "timeout":
                _queue_background_wait_notice(run)
            for task in pending:
                if not task.done():
                    task.cancel()
            if waiter is not None and not waiter.done():
                waiter.cancel()
            if wait_status != "done":
                try:
                    loop.run_until_complete(asyncio.gather(waiter, *pending, return_exceptions=True))
                except BaseException:
                    pass
        elif pending:
            for task in pending:
                task.cancel()
            try:
                loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
            except BaseException:
                pass

        if not run["cancelled"] and status != "timeout":
            for task in background:
                if task is waiter or not task.done():
                    continue
                error = _task_exception(task)
                if error is not None:
                    _report_exception(run, error)
    finally:
        try:
            leftover = [task for task in created if not task.done()]
            for task in leftover:
                task.cancel()
            if leftover:
                loop.run_until_complete(asyncio.gather(*leftover, return_exceptions=True))
        except BaseException:
            pass
        try:
            loop.set_task_factory(None)
        except BaseException:
            pass
        try:
            loop.close()
        except BaseException:
            pass
        try:
            asyncio.set_event_loop(None)
        except BaseException:
            pass
        run["loop"] = None


def _prepare_sys_path(filename):
    document_dir = os.path.dirname(os.path.abspath(filename))
    for entry in (document_dir, RUN_CWD):
        if entry and entry not in sys.path:
            sys.path.insert(0, entry)
    try:
        sys.path.remove(SCRIPT_DIR)
    except ValueError:
        pass


def _begin_run(message):
    """Create the run state, compile the document and expose its namespace."""
    global _active
    raw_id = message.get("id")
    run_id = raw_id if isinstance(raw_id, int) and not isinstance(raw_id, bool) else 0
    raw_filename = message.get("filename")
    if isinstance(raw_filename, str) and raw_filename:
        filename = raw_filename
    else:
        filename = os.path.join(RUN_CWD, "__easylog_scratch__.py")
    raw_code = message.get("code")
    code = raw_code if isinstance(raw_code, str) else ""
    show_values = message.get("showValues") is True
    try:
        async_timeout_ms = max(50, int(message.get("asyncTimeoutMs")))
    except Exception:
        async_timeout_ms = DEFAULT_ASYNC_TIMEOUT_MS
    try:
        real_filename = os.path.realpath(filename)
    except Exception:
        real_filename = filename
    project_roots = []
    for root in (os.path.dirname(real_filename), RUN_CWD):
        try:
            resolved = os.path.realpath(root)
        except Exception:
            resolved = root
        if resolved and resolved not in project_roots:
            project_roots.append(resolved)
    run = {
        "id": run_id,
        "filename": filename,
        "real_filename": real_filename,
        "code": code,
        "show_values": show_values,
        "async_timeout_ms": async_timeout_ms,
        "started": time.monotonic(),
        "cancelled": False,
        "finished": False,
        "top_level_sent": False,
        "shutdown": False,
        "line_counts": {},
        "line_overflow": set(),
        "total_events": 0,
        "total_overflow": False,
        "local_files": set(),
        "project_roots": project_roots,
        "source_cache": {},
        "loop": None,
        "last_pong": time.monotonic(),
    }
    _active = run

    _prepare_sys_path(filename)
    try:
        code_object = _compile_main(run)
    except SyntaxError as error:
        _report_syntax_error(run, error)
        _finish_run(run)
        return run, None
    except BaseException as error:
        _report_exception(run, error)
        _finish_run(run)
        return run, None

    namespace = {
        "__name__": "__main__",
        "__file__": filename,
        "__builtins__": builtins,
        "__package__": None,
        "__spec__": None,
        "__loader__": None,
        "__cached__": None,
        "__doc__": None,
        "__annotations__": {},
    }
    run["namespace"] = namespace
    sys.argv = [filename]
    return run, code_object


def _start_run(message):
    run, code_object = _begin_run(message)
    if code_object is None:
        if run["shutdown"]:
            raise SystemExit(0)
        return
    namespace = run["namespace"]
    try:
        result = eval(code_object, namespace, namespace)
    except SystemExit as error:
        _report_exception(run, error)
        _finish_run(run)
        return
    except KeyboardInterrupt:
        _finish_run(run)
        return
    except BaseException as error:
        _report_exception(run, error)
        _finish_run(run)
        return

    if asyncio.iscoroutine(result):
        try:
            _run_coroutine_main(run, result)
        finally:
            try:
                result.close()
            except BaseException:
                pass
            _finish_run(run)
    else:
        _drain_inbox(run)
        _finish_run(run)

    if run["shutdown"]:
        raise SystemExit(0)


async def _wasm_run_coroutine_main(run, coro):
    """Await a top-level-await coroutine inside Pyodide's running event loop."""
    loop = asyncio.get_running_loop()
    created = []
    _install_task_factory(loop, created)
    timeout_s = max(0.05, run["async_timeout_ms"] / 1000.0)
    main_task = loop.create_task(coro)
    waiter = None
    try:
        done, _ = await asyncio.wait({main_task}, timeout=timeout_s)
        status = "done" if main_task in done else "timeout"
        if status == "timeout":
            main_task.cancel()
            try:
                await main_task
            except BaseException:
                pass
            _queue_timeout_error(run)
        elif not main_task.cancelled():
            error = _task_exception(main_task)
            if error is not None:
                _report_exception(run, error)

        _notify_top_level(run)

        background = [task for task in created if task is not main_task]
        pending_tasks = [task for task in background if not task.done()]
        wait_status = None
        if pending_tasks and status != "timeout":
            waiter = asyncio.ensure_future(asyncio.gather(*pending_tasks, return_exceptions=True))
            waited, _ = await asyncio.wait({waiter}, timeout=timeout_s)
            wait_status = "done" if waiter in waited else "timeout"
            if wait_status == "timeout":
                _queue_background_wait_notice(run)
            for task in pending_tasks:
                if not task.done():
                    task.cancel()
            if not waiter.done():
                waiter.cancel()
            if wait_status != "done":
                try:
                    await asyncio.gather(waiter, *pending_tasks, return_exceptions=True)
                except BaseException:
                    pass

        if status != "timeout":
            for task in background:
                if task is waiter or not task.done():
                    continue
                error = _task_exception(task)
                if error is not None:
                    _report_exception(run, error)
    finally:
        if waiter is not None and not waiter.done():
            waiter.cancel()
        leftover = [task for task in created if not task.done()]
        for task in leftover:
            task.cancel()
        if leftover:
            try:
                await asyncio.gather(*leftover, return_exceptions=True)
            except BaseException:
                pass
        try:
            loop.set_task_factory(None)
        except BaseException:
            pass


async def _wasm_start_run(message):
    run, code_object = _begin_run(message)
    if code_object is None:
        return
    namespace = run["namespace"]
    try:
        result = eval(code_object, namespace, namespace)
    except SystemExit as error:
        _report_exception(run, error)
        _finish_run(run)
        return
    except KeyboardInterrupt:
        _finish_run(run)
        return
    except BaseException as error:
        _report_exception(run, error)
        _finish_run(run)
        return

    if asyncio.iscoroutine(result):
        try:
            await _wasm_run_coroutine_main(run, result)
        finally:
            try:
                result.close()
            except BaseException:
                pass
            _finish_run(run)
    else:
        _finish_run(run)


async def _wasm_handle(message_json):
    """Handle one protocol message inside Pyodide; pings are answered by the worker."""
    message = json.loads(message_json)
    if message.get("type") == "run":
        await _wasm_start_run(message)


def _handle_idle_message(message):
    global _active
    mtype = message.get("type")
    if mtype == "ping":
        _send({"type": "pong"})
    elif mtype == "run":
        _start_run(message)
    elif mtype == "cancel":
        return
    elif mtype == "shutdown":
        raise SystemExit(0)


def _reader_thread():
    try:
        for line in PROTO_IN:
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except Exception:
                continue
            if isinstance(message, dict):
                _inbox.put(message)
    except Exception:
        pass
    _inbox.put({"type": "__eof__"})


def _main():
    global _active
    _prepare_sys_path(os.path.join(RUN_CWD, "__easylog_scratch__.py"))
    builtins.print = _easylog_print
    builtins.input = _easylog_input
    builtins.__easylog_value__ = _easylog_value
    sys.stdout = _CaptureStream("stdout")
    sys.stderr = _CaptureStream("stderr")
    sys.argv = [os.path.join(RUN_CWD, "__easylog_scratch__.py")]

    thread = threading.Thread(target=_reader_thread, name="easylog-reader", daemon=True)
    thread.start()
    _send({"type": "ready"})

    while True:
        message = _inbox.get()
        mtype = message.get("type")
        if mtype in ("__eof__", "shutdown"):
            return
        if _active is not None:
            _handle_active_message(_active, message)
            continue
        _handle_idle_message(message)
        while _pending_runs:
            pending = _pending_runs.pop(0)
            _handle_idle_message(pending)


def _wasm_install(send):
    """Install the embedded runner inside Pyodide (no threads or stdin)."""
    global _SEND
    _SEND = send
    _prepare_sys_path(os.path.join(RUN_CWD, "__easylog_scratch__.py"))
    builtins.print = _easylog_print
    builtins.input = _easylog_input
    builtins.__easylog_value__ = _easylog_value
    sys.stdout = _CaptureStream("stdout")
    sys.stderr = _CaptureStream("stderr")
    sys.argv = [os.path.join(RUN_CWD, "__easylog_scratch__.py")]


_ORIGINAL_PRINT = builtins.print

if __name__ == "__main__":
    try:
        _main()
    except SystemExit:
        pass
    except BaseException:
        try:
            traceback.print_exc(file=PROTO_ERR)
        except Exception:
            pass
`;
