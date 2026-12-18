"""可执行笔记 Python 内核驱动。

协议（每行一个 JSON）：
- 输入：{"seq": 1, "code": "...", "timeoutMs": 60000} / {"type": "cancel"}
- 输出：{"type": "ready"} / {"seq": 1, "type": "stdout|stderr", "data": "..."} /
        {"seq": 1, "type": "done", "ok": true, "error": null}
"""

import contextlib
import io
import json
import sys
import traceback

_real_stdout = sys.__stdout__


def emit(obj):
    _real_stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    _real_stdout.flush()


class Emitter(io.TextIOBase):
    """把片段输出实时转为协议事件，避免等到片段结束才回传。"""

    def __init__(self, seq, kind):
        self._seq = seq
        self._kind = kind

    def write(self, text):
        if text:
            emit({"seq": self._seq, "type": self._kind, "data": text})
        return len(text)

    def flush(self):
        pass


_globals = {"__name__": "__main__"}

emit({"type": "ready"})

for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    try:
        message = json.loads(line)
    except Exception:
        continue
    if message.get("type") == "cancel":
        continue

    seq = message.get("seq")
    code = message.get("code", "")
    ok = True
    error = None
    err = Emitter(seq, "stderr")
    try:
        with contextlib.redirect_stdout(Emitter(seq, "stdout")), contextlib.redirect_stderr(err):
            exec(compile(code, "<note>", "exec"), _globals)
    except BaseException as exc:  # noqa: BLE001 - 片段异常必须回传而非退出进程
        ok = False
        error = f"{type(exc).__name__}: {exc}"
        traceback.print_exc(file=err)
    emit({"seq": seq, "type": "done", "ok": ok, "error": error})
