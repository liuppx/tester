# Shared by the packaged Bash lifecycle and health entry points.
scripts_dir=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
release_root=$(dirname "$scripts_dir")

invalid() { echo "$*" >&2; exit 2; }
runtime_error() { echo "$*" >&2; exit 3; }

load_service_env() {
    local config=$1 required=$2 assignments setting assignment
    if [[ -z "$config" ]]; then
        config=${TESTER_RUNTIME_CONFIG:-}
    fi
    if [[ -z "$config" ]] && command -v systemctl >/dev/null; then
        setting=$(systemctl show tester-control.service -p Environment --value 2>/dev/null |
            xargs -n1 printf '%s\n' | sed -n 's/^TESTER_RUNTIME_CONFIG=//p') || setting=
        config=$setting
    fi
    if [[ -z "$config" ]]; then
        config=/opt/deploy/tester/runtime.json
        [[ -f "$config" ]] || config="$release_root/runtime.json"
    fi
    if [[ -f "$config" ]]; then
        # Export data literally, preserving whitespace and environment overrides.
        assignments=$(jq -ce '
            if type == "object" and all(to_entries[];
                (.key | test("^(TESTER_[a-zA-Z0-9_]+|STOP_TIMEOUT_SECONDS|FORCE_STOP_TIMEOUT_SECONDS)\\z"))
                and (.value | type == "string" and (index("\u0000") == null)))
            then [to_entries[] | . as $v | select(env | has($v.key) | not)]
            else error("invalid configuration") end
        ' "$config") || invalid "Invalid Tester runtime configuration"
        while IFS= read -r -d '' assignment; do
            export "$assignment"
        done < <(jq -j '.[] | .key, "=", .value, "\u0000"' <<< "$assignments")
    elif [[ "$required" == yes || -n "$1" ]]; then
        invalid "Missing Tester runtime configuration: $config"
    fi
    export HOME="${HOME:-~}" TESTER_ARTIFACT_MODE=1 PYTHONDONTWRITEBYTECODE=1
    export PLAYWRIGHT_BROWSERS_PATH="$release_root/browsers"
    control_host=${TESTER_CONTROL_HOST:-127.0.0.1}
    control_port=${TESTER_CONTROL_PORT:-18082}
    case "$control_host" in 0.0.0.0) control_host=127.0.0.1 ;; ::) control_host=::1 ;; esac
    local url_host=$control_host
    [[ "$url_host" != *:* ]] || url_host="[$url_host]"
    base_url=${TESTER_CHECK_BASE_URL:-http://$url_host:$control_port}
}

validate_base_url() {
    [[ "$base_url" =~ ^https?://[^/@?#[:space:]]+(/[^?#[:space:]]*)?$ ]] ||
        invalid "Invalid health base URL"
    base_url=${base_url%/}
}
