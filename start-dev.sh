#!/usr/bin/env bash
# SDWX 开发环境一键启动（Linux）
# 同时启动 IPS 与 web 的前后端共 4 个开发服务：
#   IPS  BFF 6081 + 管理端前端 6082
#   web  BFF 5180 + 工位端前端 5181
# 用法：在仓库根目录执行 ./start-dev.sh；按 Ctrl+C 停止全部服务。

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IPS_DIR="$ROOT/IPS"
WEB_DIR="$ROOT/web"
LOG_DIR="$ROOT/.dev-logs"

PIDS=()
NAMES=()
LOGS=()
CLEANED=0

say() { printf '%s\n' "$*"; }
die() { printf '[错误] %s\n' "$*" >&2; exit 1; }

cleanup() {
    local pid
    [ "$CLEANED" -eq 1 ] && return 0
    CLEANED=1
    [ "${#PIDS[@]}" -eq 0 ] && return 0

    say ""
    say "正在停止全部开发服务..."
    for pid in "${PIDS[@]}"; do
        kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    done
    sleep 1
    for pid in "${PIDS[@]}"; do
        kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    done
    wait 2>/dev/null || true
}
trap 'cleanup; exit 0' INT TERM HUP
trap cleanup EXIT

say "=============================================="
say "  SDWX 开发环境一键启动（Linux）"
say "  IPS : BFF 6081 / 管理端 6082"
say "  web : BFF 5180 / 工位端 5181"
say "=============================================="
say ""

command -v node >/dev/null 2>&1 || die "未找到 Node.js，请先安装 Node.js >= 20 并加入 PATH。"
command -v pnpm >/dev/null 2>&1 || die "未找到 pnpm，请先安装 pnpm >= 10 并加入 PATH。"

[ -f "$IPS_DIR/package.json" ] || die "找不到 $IPS_DIR/package.json，请确认 start-dev.sh 位于 SDWX 仓库根目录。"
[ -f "$WEB_DIR/package.json" ] || die "找不到 $WEB_DIR/package.json，请确认 start-dev.sh 位于 SDWX 仓库根目录。"

port_in_use() {
    local port="$1"
    if command -v ss >/dev/null 2>&1; then
        ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]${port}$"
    else
        (exec 3<>"/dev/tcp/127.0.0.1/${port}") >/dev/null 2>&1
    fi
}

BUSY_PORTS=()
for port in 6081 6082 5180 5181; do
    if port_in_use "$port"; then
        BUSY_PORTS+=("$port")
    fi
done
if [ "${#BUSY_PORTS[@]}" -gt 0 ]; then
    die "以下端口已被占用：${BUSY_PORTS[*]}，请先停止占用进程再重试。"
fi

if [ ! -d "$ROOT/node_modules" ]; then
    say "[安装] 根工作区依赖缺失，正在执行 pnpm install ..."
    pnpm --dir "$ROOT" install || die "根工作区依赖安装失败，请手动在 $ROOT 执行 pnpm install 查看原因。"
fi
if [ ! -d "$IPS_DIR/node_modules" ]; then
    say "[安装] IPS 依赖缺失，正在执行 pnpm install ..."
    pnpm --dir "$IPS_DIR" install || die "IPS 依赖安装失败，请手动在 $IPS_DIR 执行 pnpm install 查看原因。"
fi

mkdir -p "$LOG_DIR" || die "无法创建日志目录 $LOG_DIR"

start_service() {
    local name="$1" dir="$2" logfile="$3" pid
    if command -v setsid >/dev/null 2>&1; then
        setsid pnpm --dir "$dir" dev >"$logfile" 2>&1 &
        pid=$!
    else
        pnpm --dir "$dir" dev >"$logfile" 2>&1 &
        pid=$!
    fi
    PIDS+=("$pid")
    NAMES+=("$name")
    LOGS+=("$logfile")
    say "  - $name 已启动（PID $pid，日志：$logfile）"
}

say "[启动] 启动 4 个开发服务..."
start_service "IPS 后端 (6081)" "$IPS_DIR/backend" "$LOG_DIR/ips-backend.log"
start_service "IPS 前端 (6082)" "$IPS_DIR/frontend" "$LOG_DIR/ips-frontend.log"
start_service "web 后端 (5180)" "$WEB_DIR/backend" "$LOG_DIR/web-backend.log"
start_service "web 前端 (5181)" "$WEB_DIR/frontend" "$LOG_DIR/web-frontend.log"

say ""
say "[运行中] 访问地址："
say "  IPS BFF     http://localhost:6081"
say "  IPS 管理端  http://localhost:6082"
say "  web BFF     http://localhost:5180"
say "  web 工位端  http://localhost:5181"
say ""
say "前提：EADAF 已启动（API :29526 / 管理台 :29527）。"
say "日志目录：$LOG_DIR（ips-backend.log / ips-frontend.log / web-backend.log / web-frontend.log）"
say "按 Ctrl+C 停止全部服务。"
say ""

while :; do
    for i in "${!PIDS[@]}"; do
        if ! kill -0 "${PIDS[$i]}" 2>/dev/null; then
            say "[错误] ${NAMES[$i]} 已退出，请查看日志：${LOGS[$i]}"
            exit 1
        fi
    done
    sleep 2
done
