import concurrent.futures

from .config import MAIN_DB_PATH


def run_with_timeout(fn, timeout_s, *args, **kwargs):
    """Run fn in a background thread and bound how long we wait for it."""
    
    ex = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    future = ex.submit(fn, *args, **kwargs)
    try:
        result = future.result(timeout=timeout_s)
        ex.shutdown(wait=False)
        return result
    except concurrent.futures.TimeoutError:
        ex.shutdown(wait=False)
        raise TimeoutError(
            f"Timed out after {timeout_s}s accessing {MAIN_DB_PATH}. "
            f"Check that the volume is attached and not under heavy load."
        )
