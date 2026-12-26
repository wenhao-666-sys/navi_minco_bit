#!/bin/bash

# ==========================================
# PTP 同步脚本
# ==========================================

# 优先使用命令行指定网卡，否则自动识别 192.168.1.50 所在网卡或已插线带 PTP 的以太网口，最后回退 enp3s0
INTERFACE="${1:-}"
if [ -z "$INTERFACE" ]; then
  INTERFACE=$(ip -o -4 addr show 2>/dev/null | awk '$4 ~ /^192\.168\.1\.50\// {print $2; exit}')
fi
if [ -z "$INTERFACE" ]; then
  for dev_path in /sys/class/net/en*; do
    [ -e "$dev_path" ] || continue
    if [ "$(cat "$dev_path/operstate" 2>/dev/null)" = "up" ] && ls -d "$dev_path/device/ptp/"* >/dev/null 2>&1; then
      INTERFACE=$(basename "$dev_path")
      break
    fi
  done
fi
INTERFACE="${INTERFACE:-enp3s0}"

if ! ip link show "$INTERFACE" >/dev/null 2>&1; then
  echo "❌ 网卡不存在: $INTERFACE（当前有线口：$(ls /sys/class/net | grep -E '^en' | tr '\n' ' ')）"
  exit 1
fi
LINK_STATE=$(cat "/sys/class/net/$INTERFACE/operstate" 2>/dev/null || echo "unknown")
if [ "$LINK_STATE" != "up" ]; then
  echo "⚠️  警告: 网卡 $INTERFACE 当前状态为 $LINK_STATE，请确认雷达网线和供电已接好！"
fi

# 1. 权限校验
if [ "$EUID" -ne 0 ]; then
  echo "❌ 权限错误: 必须使用 sudo 运行！"
  exit 1
fi

# 2. 关闭系统时间同步，避免 CLOCK_REALTIME 被回拨后带动 PTP 时间戳倒退
echo "🕒 正在关闭系统 NTP/time sync 服务，避免运行中回调系统时间..."
timedatectl set-ntp false 2>/dev/null || true
systemctl stop systemd-timesyncd.service 2>/dev/null || true
systemctl stop chrony.service 2>/dev/null || true

TIMESYNCD_STATE=$(systemctl is-active systemd-timesyncd.service 2>/dev/null || true)
CHRONY_STATE=$(systemctl is-active chrony.service 2>/dev/null || true)
echo "   systemd-timesyncd: ${TIMESYNCD_STATE:-unknown}"
echo "   chrony: ${CHRONY_STATE:-unknown}"

PTP4L_BIN=$(which ptp4l || echo "/usr/sbin/ptp4l")
PHC2SYS_BIN=$(which phc2sys || echo "/usr/sbin/phc2sys")

if [ ! -x "$PTP4L_BIN" ]; then
    echo "❌ 致命错误: 找不到 ptp4l 可执行文件，请确认 linuxptp 已安装。"
    exit 1
fi

# 4. 强力清理旧进程
killall -9 ptp4l phc2sys 2>/dev/null
sleep 1

# 5. 初始化日志文件 (确保即使无输出也会创建空文件)
PTP4L_LOG="/tmp/ptp4l_${INTERFACE}.log"
PHC2SYS_LOG="/tmp/phc2sys_${INTERFACE}.log"
touch $PTP4L_LOG $PHC2SYS_LOG
chmod 666 $PTP4L_LOG $PHC2SYS_LOG

echo "========================================"
echo "🚀 正在启动硬件级 PTP Master 广播服务"
echo "🌐 网卡接口: $INTERFACE"
echo "========================================"

# 6. 去除 nohup，直接使用后台符 &，并将日志实时刷入文件
# 使用 stdbuf -oL 强制按行刷新输出缓冲区，防止日志被系统吞掉
stdbuf -oL chrt -f 99 $PTP4L_BIN -i $INTERFACE -2 -m -l 6 > $PTP4L_LOG 2>&1 &
PTP4L_PID=$!
echo "✅ ptp4l 已启动 (PID: $PTP4L_PID) | 日志: $PTP4L_LOG"

stdbuf -oL chrt -f 99 $PHC2SYS_BIN -c $INTERFACE -s CLOCK_REALTIME -O 0 -m > $PHC2SYS_LOG 2>&1 &
PHC2SYS_PID=$!
echo "✅ phc2sys 已启动 (PID: $PHC2SYS_PID) | 日志: $PHC2SYS_LOG"

sleep 1
if ! kill -0 $PTP4L_PID 2>/dev/null; then
  echo "❌ ptp4l 启动后异常退出，日志如下 ($PTP4L_LOG)："
  cat $PTP4L_LOG
  kill -9 $PHC2SYS_PID 2>/dev/null || true
  exit 1
fi
if ! kill -0 $PHC2SYS_PID 2>/dev/null; then
  echo "❌ phc2sys 启动后异常退出，日志如下 ($PHC2SYS_LOG)："
  cat $PHC2SYS_LOG
  kill -9 $PTP4L_PID 2>/dev/null || true
  exit 1
fi

echo "========================================"
echo "💡 提示: 脚本已挂起，按下 Ctrl+C 停止服务。"
echo "========================================"

# 7. 守护与退出机制
trap "echo -e '\n🛑 正在终止 PTP 进程...'; kill -9 $PTP4L_PID $PHC2SYS_PID 2>/dev/null; echo '退出成功。'; exit 0" SIGINT SIGTERM

wait
