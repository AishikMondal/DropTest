"""Read only cgroup v2 counters for the runner container, never host Docker APIs."""
from pathlib import Path
import time


def read_cgroup(root: Path = Path('/sys/fs/cgroup')) -> dict:
    def counter(name: str) -> int | None:
        try:
            value = int((root / name).read_text().strip())
            return value if value >= 0 else None
        except (OSError, ValueError):
            return None

    cpu = None
    try:
        fields = dict(line.split() for line in (root / 'cpu.stat').read_text().splitlines())
        value = int(fields['usage_usec'])
        cpu = value if value >= 0 else None
    except (OSError, ValueError, KeyError):
        pass
    return {'cpu_usage_usec': cpu, 'monotonic_ns': time.monotonic_ns(),
            'memory_bytes': counter('memory.current'), 'memory_limit_bytes': counter('memory.max')}
