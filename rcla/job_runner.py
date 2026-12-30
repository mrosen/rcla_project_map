"""Encapsulated background job execution, SSE log streaming, and job-scoped IPC."""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import signal
import sys
import tempfile
import uuid
from collections import deque
from datetime import datetime
from pathlib import Path
from typing import AsyncGenerator, Callable, Dict, List, Optional, Set

logger = logging.getLogger(__name__)


class LogEventBus:
    """In-memory ring buffer and Server-Sent Events pub/sub hub."""

    def __init__(self, maxlen: int = 500):
        self.buffer: deque[str] = deque(maxlen=maxlen)
        self.subscribers: Set[asyncio.Queue[str]] = set()
        self._on_message_hooks: List[Callable[[str], None]] = []

    def add_hook(self, hook: Callable[[str], None]) -> None:
        self._on_message_hooks.append(hook)

    async def emit(self, message: str) -> str:
        for hook in self._on_message_hooks:
            try:
                hook(message)
            except Exception as exc:
                logger.debug("Log hook error: %s", exc)

        timestamp = datetime.now().strftime("%H:%M:%S")
        formatted = f"[{timestamp}] {message}"
        logger.info("%s", formatted)
        self.buffer.append(formatted)
        for q in list(self.subscribers):
            try:
                await q.put(formatted)
            except Exception:
                self.subscribers.discard(q)
        return formatted

    def history(self) -> List[str]:
        return list(self.buffer)

    async def stream(self, is_disconnected: Callable[[], asyncio.Future]) -> AsyncGenerator[str, None]:
        q: asyncio.Queue[str] = asyncio.Queue()
        self.subscribers.add(q)
        try:
            for past_line in list(self.buffer):
                yield f"data: {past_line}\n\n"
            while True:
                if await is_disconnected():
                    break
                try:
                    line = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"data: {line}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            self.subscribers.discard(q)


class JobRunner:
    """Manages a single long-running subprocess worker with job-scoped IPC and clean teardown."""

    def __init__(self, log_bus: Optional[LogEventBus] = None):
        self.log_bus = log_bus or LogEventBus()
        self.state: Dict[str, object] = {
            "status": "idle",        # "idle", "running", "error"
            "task": None,
            "job_id": None,
            "last_run": None,
            "current_step": "Ready",
            "waiting_for_mfa": False,
        }
        self._active_process: Optional[asyncio.subprocess.Process] = None
        self._cancel_requested: bool = False
        self._job_dir: Optional[Path] = None
        self.log_bus.add_hook(self._inspect_log_line)

    def _inspect_log_line(self, message: str) -> None:
        if "[MFA_REQUIRED]" in message:
            self.state["waiting_for_mfa"] = True

    @property
    def is_running(self) -> bool:
        return self.state.get("status") == "running"

    @property
    def is_cancelled(self) -> bool:
        if self._cancel_requested:
            return True
        if self._job_dir and (self._job_dir / "cancel.flag").exists():
            return True
        return False

    @property
    def mfa_file_path(self) -> Path:
        if self._job_dir:
            return self._job_dir / "mfa_code.txt"
        return Path(tempfile.gettempdir()) / "rotary_mfa_code.txt"

    def begin_job(self, task_name: str, initial_step: str) -> Path:
        self._cleanup_job_dir()
        self._cancel_requested = False
        job_id = uuid.uuid4().hex[:12]
        self._job_dir = Path(tempfile.mkdtemp(prefix=f"rcla_job_{job_id}_"))
        self.state.update(
            {
                "status": "running",
                "task": task_name,
                "job_id": job_id,
                "last_run": datetime.now().isoformat(),
                "current_step": initial_step,
                "waiting_for_mfa": False,
            }
        )
        return self._job_dir

    def finish_job(self, status: str = "idle", step: str = "Complete") -> None:
        self._active_process = None
        self._cleanup_job_dir()
        self.state.update(
            {
                "status": status,
                "task": None,
                "job_id": None,
                "current_step": step,
                "waiting_for_mfa": False,
            }
        )

    def _cleanup_job_dir(self) -> None:
        if self._job_dir and self._job_dir.exists():
            shutil.rmtree(self._job_dir, ignore_errors=True)
        self._job_dir = None

    def submit_mfa_code(self, code: str) -> Path:
        target = self.mfa_file_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(code.strip(), encoding="utf-8")
        self.state["waiting_for_mfa"] = False
        return target

    def kill_process_tree(self, proc: Optional[asyncio.subprocess.Process] = None) -> None:
        target = proc or self._active_process
        if target is None or target.returncode is not None:
            return
        try:
            if sys.platform != "win32" and hasattr(os, "killpg"):
                os.killpg(os.getpgid(target.pid), signal.SIGKILL)
            else:
                target.kill()
        except ProcessLookupError:
            pass
        except Exception as exc:
            logger.debug("Process group kill fallback triggered: %s", exc)
            try:
                target.kill()
            except Exception:
                pass

    async def cancel(self) -> str:
        self._cancel_requested = True
        if self._job_dir:
            try:
                (self._job_dir / "cancel.flag").write_text("cancel", encoding="utf-8")
            except Exception as exc:
                logger.debug("Could not write cancel flag: %s", exc)

        task_name = str(self.state.get("task") or "active task")
        await self.log_bus.emit(f"🛑 Cancellation requested for '{task_name}' — terminating worker process tree...")
        proc = self._active_process
        self._active_process = None
        self.kill_process_tree(proc)
        self.finish_job(status="idle", step="Cancelled")
        return task_name

    async def run_subprocess(
        self,
        cmd: List[str],
        env: Dict[str, str],
        cwd: Path,
        on_line: Optional[Callable[[str], None]] = None,
    ) -> int:
        """Executes a subprocess in its own session, streaming stdout to LogEventBus with cancel support."""
        proc_env = dict(env)
        if self._job_dir:
            proc_env["RCLA_JOB_DIR"] = str(self._job_dir)
            proc_env["RCLA_MFA_FILE"] = str(self._job_dir / "mfa_code.txt")

        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=str(cwd),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            env=proc_env,
            start_new_session=(sys.platform != "win32"),
        )
        self._active_process = proc

        try:
            while True:
                if self.is_cancelled:
                    self.kill_process_tree(proc)
                    break
                try:
                    line = await asyncio.wait_for(proc.stdout.readline(), timeout=1.0)
                except asyncio.TimeoutError:
                    if proc.returncode is not None:
                        break
                    continue
                if not line:
                    break
                text = line.decode("utf-8", errors="replace").rstrip()
                if text and not self.is_cancelled:
                    await self.log_bus.emit(text)
                    if on_line:
                        on_line(text)

            try:
                await asyncio.wait_for(proc.wait(), timeout=2.0)
            except asyncio.TimeoutError:
                self.kill_process_tree(proc)
            return proc.returncode if proc.returncode is not None else -1
        finally:
            if self._active_process is proc:
                self._active_process = None
