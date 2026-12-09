# 评测工具链（C++14 / Python3 / ++C）

hywOJ 只用三种语言评测，全部工具链都集中在本目录，代码里通过
`ojcore/common.py` 的 `CPP_COMPILER` / `PY_EXE` / `CQQ_COMPILER` 三个常量定位。
三个常量都可以用环境变量覆盖，服务器换机器时不必改代码：

| 语言 | 常量 | 环境变量 | 默认值 | 编译/运行命令 |
|------|------|----------|--------|----------------|
| C++14 | `CPP_COMPILER` | `HYWOJ_GPP` | `g++`（先找 `toolchain/mingw64/bin/g++.exe`） | `g++ -std=c++14 -O2 -o a.exe a.cpp` |
| Python3 | `PY_EXE` | `HYWOJ_PYTHON` | 当前解释器 `sys.executable` | `python3 a.py` |
| ++C | `CQQ_COMPILER` | `HYWOJ_CQQ` | `toolchain/++g`（Windows 为 `++g.exe`） | `++g -DONLINE_JUDGE=hywoi -O2 -w -o a.exe a.cqq` |

## C++14 编译器（g++）

g++ 的完整发行包有 900MB 以上，放进 git 会让仓库无法正常克隆，所以**不入库**，
按下面的方式在目标机器上准备一个即可（`-std=c++14` 与 `-O2` 是硬要求）：

* Linux / 评测服务器
  ```sh
  sudo apt install g++        # Debian / Ubuntu
  sudo dnf install gcc-c++    # Fedora / RHEL
  sudo apk add g++            # Alpine
  ```
  装好后 `g++ --version` 应报 9 以上；建议装 64 位版本（题目数据里有依赖 64 位的用例）。
* Windows
  装 [MSYS2](https://www.msys2.org/) 后 `pacman -S mingw-w64-x86_64-gcc`，或者直接
  解压一份 MinGW-w64 到 `toolchain/mingw64/`（`bin/g++.exe` 存在即可，代码会自动
  探测这个路径并把 `bin` 加进 `PATH`）。
* 装在非标准路径时用环境变量指定，不要改代码：
  ```sh
  export HYWOJ_GPP=/opt/gcc-13/bin/g++
  ```

systemd 服务里写 `Environment=HYWOJ_GPP=/opt/gcc-13/bin/g++` 也可以。
注意**不要**给服务加 `LimitCPU=` / `LimitAS=`，那会让评测进程被限死。

## Python3

直接用运行 hywOJ 的那个解释器（`PY_EXE` 默认就是 `sys.executable`），无需额外安装。
服务器上建议装 3.10 以上的版本；评测时只有标准库也能 AC。

`requirements-python.txt` 里列的是**可选**的常用库（目前只有 numpy）。想让用 numpy
的提交能通过，就在服务器上装一次：

```sh
python3 -m pip install -r toolchain/requirements-python.txt
```

刻意不收录 requests / urllib3 这类网络库：评测沙箱没有网络，装了也用不上，
反而给了提交代码探测外网的入口。

## ++C 编译器（++g）

源码就在本目录，**编译指令写在源码第一行注释里**，exe 丢了随时可以重编：

* `++g.cpp` —— Windows 版（控制台着色走 Win32 API）
  ```bat
  g++ -std=c++14 -posix -O2 -static ++g.cpp -o ++g.exe
  ```
  `-static` 让 exe 不依赖 `libstdc++-6.dll` / `libgcc_s_*.dll`，单文件就能拷到任何
  Windows 上跑；编译器没带静态库时去掉它也行，但要保证那些 DLL 在 PATH 里。
  也可以直接运行 `build_cqq.bat`（会 `chcp 936` 处理中文提示、检查 g++ 是否在 PATH，
  静态链接失败会自动退回动态链接）。
* `++g_linux.cpp` —— Linux 版（着色改用 ANSI 转义序列，翻译逻辑与 Windows 版完全一致）
  ```sh
  g++ -std=c++14 -O2 -static -o ++g ++g_linux.cpp
  ```
  也可以直接运行 `build_cqq.sh`（同样会静态优先、失败退回动态）。

两版生成的编译器用法相同：

```sh
./++g -DONLINE_JUDGE=hywoi -O2 -w -o a.exe a.cqq
```

注意 `++g` 先把 `.cqq` 翻译成一个 C 文件，再用 `gcc -std=gnu99 -O2 -lm` 编译，
所以 **`gcc` 也必须在 PATH 里**（MinGW-w64 的 `bin` 目录里 `gcc.exe` 与 `g++.exe`
本来就在一起；`ojcore/common.py` 启动时会自动把 `g++` 所在目录前置进 `PATH`，
因此只要按 C++14 那一节把 g++ 准备好，++C 就能直接用）。

`++g.exe`（Windows 预编译版，静态链接约 3.3MB）一并入库，方便没有编译环境的机器直接用；
Linux 版二进制不入库（ELF 依赖目标机的 glibc 版本，换发行版就容易跑不起来），
在服务器上执行一次 `build_cqq.sh` 即可。

## 沙箱辅助程序（ojruns）

`ojruns.c` 是 Linux 下评测容器的入口：它负责在 bubblewrap 里设置 `RLIMIT_*`
（而不是靠 Python 的 `preexec_fn`），并用 seccomp 拦 `fork/clone` 防止提交代码
开子进程。服务器上需要编一次：

```sh
gcc -O2 -o ojruns ojruns.c
```

编好后放在 `toolchain/ojruns`，`oj_sandbox.py` 会优先用它；找不到时评测会
fail-closed 直接返回 126（拒绝评测），这是有意为之，不要在生产环境打开
`HYWOJ_ALLOW_UNSANDBOXED`。

## 自检

最省事的验证是本地跑一次回归，V50 会分别用 Python3 与 C++14 提交一次并等 AC：

```sh
python tests/verify_fixes.py
```

服务器上还可以看管理面板「安全」页的沙箱自检结果，那里会直接显示三种语言
能否编译、`ojruns` 是否就位。
