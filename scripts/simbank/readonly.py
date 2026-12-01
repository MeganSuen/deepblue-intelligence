"""Execute one verified package CLI with bytecode, writes and network disabled."""
import json
import os
from pathlib import Path
import runpy
import sys
import sysconfig


def main():
    entry, files, *arguments = sys.argv[1:]
    allowed = {Path(file).resolve() for file in json.loads(files)}
    runtime = Path(sysconfig.get_path("stdlib")).resolve()
    write_flags = os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_TRUNC
    mutations = {
        "os.chdir", "os.chmod", "os.chown", "os.link", "os.mkdir", "os.remove",
        "os.rename", "os.rmdir", "os.symlink", "os.truncate", "os.utime",
        "os.exec", "os.fork", "os.forkpty", "os.posix_spawn", "os.system",
        "os.setxattr", "os.removexattr", "subprocess.Popen", "ctypes.dlopen",
    }

    def protect(event, args):
        if event in mutations or event.startswith("socket."):
            raise PermissionError("Read-only execution")
        if event == "open":
            file, _, flags = args
            if flags & write_flags or isinstance(file, int):
                raise PermissionError("Read-only execution")
            resolved = Path(os.fsdecode(file)).resolve()
            if resolved not in allowed and not resolved.is_relative_to(runtime):
                raise PermissionError("Outside the declared read scope")

    sys.dont_write_bytecode = True
    sys.addaudithook(protect)
    sys.argv = [entry, *arguments]
    runpy.run_path(entry, run_name="__main__")


if __name__ == "__main__":
    main()
