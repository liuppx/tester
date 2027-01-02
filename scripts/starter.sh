#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/service-env.sh"
action=${1:-start}
if (( $# )); then shift; fi
config=
case "$action" in
    start|stop|restart) ;;
    -h|--help) echo 'Usage: starter.sh [start|stop|restart] [--config FILE]'; exit 0 ;;
    *) invalid "Unknown service action: $action" ;;
esac
while (( $# )); do
    case "$1" in
        --config) (( $# >= 2 )) || invalid "Missing --config path"; config=$2; shift 2 ;;
        --config=*) config=${1#*=}; shift ;;
        *) invalid "Unknown option: $1" ;;
    esac
done
load_service_env "$config" yes
validate_base_url
pidfile=${TESTER_PID_FILE:-/data/tester/control.pid}
run_lock=${TESTER_LOCK_FILE:-/run/lock/yeying-tester-full.lock}
grace=${STOP_TIMEOUT_SECONDS:-${TESTER_STOP_TIMEOUT:-30}}
force=${FORCE_STOP_TIMEOUT_SECONDS:-${TESTER_FORCE_STOP_TIMEOUT:-5}}
[[ "$grace" =~ ^[0-9]+$ && "$force" =~ ^[0-9]+$ ]] || invalid "Invalid stop timeout"

lock_fd() {
    if command -v flock >/dev/null; then
        flock "$@"
    else
        # BSD hosts expose flock(2) through Perl instead of the util-linux CLI.
        perl -MFcntl=:flock -e 'my $fd = pop; open(my $f, ">&=$fd") or die $!;
            exit(flock($f, LOCK_EX | (@ARGV ? LOCK_NB : 0)) ? 0 : 1)' -- "$@"
    fi
}
alive() {
    local state
    state=$(ps -p "$1" -o stat=) && [[ "$state" != *Z* ]]
}
owned() {
    local group arg cmd
    group=$(ps -p "$1" -o pgid=) && [[ "${group// /}" == "$1" ]] || return 1
    if [[ -r "/proc/$1/cmdline" ]]; then
        while IFS= read -r -d '' arg; do
            case "$arg" in "$scripts_dir/service-supervisor.py"|"$scripts_dir/tester-control.py") return 0 ;; esac
        done < "/proc/$1/cmdline"
        return 1
    fi
    cmd=$(ps -ww -p "$1" -o command=) &&
        [[ "$cmd" == *" $scripts_dir/service-supervisor.py" || "$cmd" == *" $scripts_dir/tester-control.py" ]]
}
port_busy() { (exec 3<>"/dev/tcp/$control_host/$control_port") 2>/dev/null; }
ready() {
    curl -gfsS --max-time "$1" "$base_url/healthz" 2>/dev/null |
        jq -e --argjson pid "$pid" '.status == "pass" and (.service_pid // .pid) == $pid' >/dev/null
}
stop_pid() {
    local signal limit
    for signal in TERM KILL; do
        alive "$pid" || return 0
        owned "$pid" || invalid "PID ownership mismatch"
        kill -s "$signal" -- "-$pid" || { ! alive "$pid" && return 0; return 3; }
        limit=$grace
        [[ "$signal" != KILL ]] || limit=$force
        local deadline=$((SECONDS + 10#$limit))
        while alive "$pid" && (( SECONDS < deadline )); do sleep 0.1; done
    done
    ! alive "$pid" || runtime_error "Tester service did not stop"
}

umask 077
mkdir -p "$(dirname "$pidfile")"
if [[ "$action" != start ]]; then
    mkdir -p "$(dirname "$run_lock")"
    # Linux cron passes the run lock on fd 8. Reopening the same file would
    # conflict with the parent. Always take the lock, even on an inherited fd.
    if [[ ! /proc/self/fd/8 -ef "$run_lock" ]]; then
        exec 8>>"$run_lock"
    fi
    lock_fd -n 8 || runtime_error "Tester run is active; refusing to stop"
fi
lock_dir=$(dirname "$pidfile")
lock_name=$(basename "$pidfile")
exec 9>>"$lock_dir/${lock_name%.*}.lock"
lock_fd 9 || runtime_error "Unable to lock Tester service"
pid=
if [[ -f "$pidfile" ]]; then
    pid=$(cat "$pidfile")
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || invalid "Invalid PID file"
    if alive "$pid"; then
        owned "$pid" || invalid "PID ownership mismatch"
        if [[ "$action" == start ]]; then
            ready 3 || runtime_error "Readiness identity mismatch"
            exit 0
        fi
        stop_pid
        stable=0
        for ((i=0; i<100 && stable<5; i++)); do
            if port_busy; then stable=0; else stable=$((stable+1)); fi
            sleep 0.1
        done
        (( stable == 5 )) || runtime_error "Tester port is still occupied"
    fi
    rm -f -- "$pidfile"
fi
[[ "$action" != stop ]] || exit 0
if port_busy; then runtime_error "Tester control port is already in use"; fi

cd "$release_root"
pid_tmp=$(mktemp "$lock_dir/.pid.XXXXXXXX")
pid=
cleanup_start() {
    if [[ -n "$pid" ]]; then
        if alive "$pid" && owned "$pid"; then stop_pid; fi
        rm -f -- "$pidfile"
    fi
    rm -f -- "$pid_tmp"
}
trap cleanup_start EXIT
trap 'exit 3' HUP TERM INT
# The supervisor owns a dedicated process group, including the control service.
# Close both locks in the child so subsequent upgrades can acquire them.
if command -v setsid >/dev/null; then
    setsid python3 "$scripts_dir/service-supervisor.py" </dev/null >/dev/null 2>&1 8>&- 9>&- &
else
    set -m
    nohup python3 "$scripts_dir/service-supervisor.py" </dev/null >/dev/null 2>&1 8>&- 9>&- &
fi
pid=$!
printf '%s\n' "$pid" > "$pid_tmp"
mv -f -- "$pid_tmp" "$pidfile"
deadline=$((SECONDS + 10))
while (( SECONDS < deadline )); do
    alive "$pid" || runtime_error "Tester control exited during startup"
    if ready 1; then trap - EXIT; exit 0; fi
    sleep 0.1
done
runtime_error "Tester control readiness timed out"
