#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/service-env.sh"
level=readiness
format=${HEALTH_FORMAT:-text}
timeout=${HEALTH_TIMEOUT:-10}
interval=${HEALTH_INTERVAL:-2}
retries=${HEALTH_RETRIES:-0}
config=${HEALTH_CONFIG:-}
override_url=${HEALTH_BASE_URL:-}
environment=${TEST_ENVIRONMENT:-test}
output=${TEST_OUTPUT:-}
quiet=false
fail_fast=false
keep_data=false
list=false
selectors=()
while (( $# )); do
    option=${1%%=*}
    case "$option" in
        --quiet) quiet=true ;;
        --fail-fast) fail_fast=true ;;
        --keep-data) keep_data=true ;;
        --list-cases) list=true ;;
        -h|--help)
            echo 'Usage: health-check.sh [--level liveness|readiness|dependency|all] [--format text|json|junit] [--case ID] [--base-url URL] [--timeout SECONDS] [--retries N] [--interval SECONDS] [--config FILE] [--output FILE] [--environment NAME] [--list-cases] [--quiet] [--fail-fast]'
            exit 0 ;;
        --level|--format|--output|--timeout|--retries|--interval|--config|--base-url|--case|--environment)
            if [[ "$1" == *=* ]]; then value=${1#*=}; else
                (( $# >= 2 )) || invalid "Missing value for $option"
                shift
                value=$1
            fi
            case "$option" in
                --level) level=$value ;; --format) format=$value ;; --output) output=$value ;;
                --timeout) timeout=$value ;; --retries) retries=$value ;; --interval) interval=$value ;;
                --config) config=$value ;; --base-url) override_url=$value ;;
                --case) selectors+=("$value") ;; --environment) environment=$value ;;
            esac ;;
        *) invalid "Unknown health option: $1" ;;
    esac
    shift
done
case "$environment" in local|ci|test|staging|prod) ;; *) invalid "Invalid environment" ;; esac
if $keep_data && [[ "$environment" == prod || "${TEST_ENV:-}" == prod ]]; then invalid "Invalid keep-data in production"; fi
case "$format" in text|json|junit) ;; *) invalid "Invalid health format" ;; esac
[[ "$retries" =~ ^[0-9]+$ ]] || invalid "Invalid retry count"
retries=$((10#$retries))
jq -en --arg t "$timeout" --arg i "$interval" '[$t,$i]|map(tonumber)|
    all(.[]; isfinite) and .[0] > 0 and .[1] >= 0' >/dev/null || invalid "Invalid health timeout or interval"
load_service_env "$config" no
base_url=${override_url:-$base_url}
validate_base_url
control=HEALTH-TESTER-CONTROL
runner=HEALTH-TESTER-RUNNER
case "$level" in
    liveness) ids=("$control") ;;
    dependency) ids=("$runner") ;;
    readiness|all) ids=("$control" "$runner") ;;
    *) invalid "Invalid health level" ;;
esac
for selected in ${selectors[@]+"${selectors[@]}"}; do
    [[ "$selected" == "$control" || "$selected" == "$runner" ]] || invalid "Unknown health case: $selected"
    [[ " ${ids[*]} " == *" $selected "* ]] || invalid "Case $selected is outside level $level"
done
if $list; then
    if [[ "$format" == json ]]; then jq -n '$ARGS.positional | {cases:.}' --args "${ids[@]}"
    else printf '%s\n' "${ids[@]}"; fi
    exit 0
fi
version=development
source_commit=
if [[ -f "$release_root/release.json" ]]; then
    version=$(jq -er '.version' "$release_root/release.json") || runtime_error "Invalid release version"
    source_commit=$(jq -er '.source_commit' "$release_root/release.json") || runtime_error "Invalid release commit"
fi
check_control() {
    local payload code
    payload=$(curl -gfLsS --max-time "$timeout" -- "$base_url/healthz" 2>/dev/null) || {
        code=$?
        [[ "$code" != 28 ]] || return 4
        return 1
    }
    jq -e --arg sha "$source_commit" '.unit == "tester" and .status == "pass" and
        ($sha == "" or .source_commit == $sha)' <<< "$payload" >/dev/null 2>&1 || return 1
}
check_runner() {
    local cli="$release_root/node_modules/@playwright/test/cli.js" node_bin=${TESTER_NODE_BIN:-node} code
    [[ -f "$cli" ]] && compgen -G "$release_root/browsers/chromium*" >/dev/null || return 1
    [[ -z "${TESTER_ENV_FILE:-}" || -f "$TESTER_ENV_FILE" ]] || return 1
    command -v "$node_bin" >/dev/null || return 3
    if command -v timeout >/dev/null; then
        timeout -k 2 "$timeout" "$node_bin" "$cli" --version >/dev/null 2>&1 || {
            code=$?
            case "$code" in 124|137) return 4 ;; *) return 1 ;; esac
        }
    else
        # macOS development checkouts do not ship GNU timeout.
        "$node_bin" -e 'const {spawnSync}=require("node:child_process");
            const r=spawnSync(process.execPath,[process.argv[1],"--version"],{
              timeout:Math.ceil(Number(process.argv[2])*1000),killSignal:"SIGKILL",stdio:"ignore"});
            process.exit(r.error?.code==="ETIMEDOUT"?4:r.status===0?0:1)' "$cli" "$timeout"
    fi
}
now_ms() { jq -n 'now * 1000 | floor'; }
start=$(now_ms)
cases='[]'
status=0
for id in "${ids[@]}"; do
    if (( ${#selectors[@]} )) && [[ " ${selectors[*]} " != *" $id "* ]]; then continue; fi
    before=$(now_ms)
    for ((attempt=1;;attempt++)); do
        code=0
        if [[ "$id" == "$control" ]]; then check_control || code=$?; else check_runner || code=$?; fi
        if (( code == 0 || attempt > retries )); then break; fi
        sleep "$interval"
    done
    result=pass
    message='check passed'
    if (( code )); then
        result=fail
        message='check failed; inspect private runtime logs'
        if (( code == 4 )); then message='check timeout'; fi
        if (( code > status )); then status=$code; fi
    fi
    cases=$(jq -c --arg id "$id" --arg result "$result" --arg message "$message" \
        --argjson attempts "$attempt" --argjson ms "$(( $(now_ms) - before ))" \
        '. + [{id:$id,name:$id,status:$result,message:$message,attempts:$attempts,duration_ms:$ms}]' <<< "$cases")
    if (( code )) && $fail_fast; then break; fi
done
if [[ -n "$output" ]]; then mkdir -p "$(dirname "$output")"; exec >"$output"; fi
jq -r --arg version "$version" --arg level "$level" --arg env "$environment" --arg fmt "$format" \
    --arg run "${TEST_RUN_ID:-tester-$start-$$}" --argjson start "$start" --argjson quiet "$quiet" --argjson keep "$keep_data" '
    . as $cases | length as $total | map(select(.status=="fail")) | length as $failed |
    {schema_version:"1.0",type:"health_check",project:"tester",$version,$level,environment:$env,
     run_id:$run,started_at:($start/1000|floor|todateiso8601),duration_ms:((now*1000|floor)-$start),
     status:(if $failed>0 then "fail" else "pass" end),keep_data:$keep,
     summary:{total:$total,passed:($total-$failed),failed:$failed,skipped:0},cases:$cases,checks:$cases} |
    if $fmt=="json" then .
    elif $fmt=="junit" then
        "<testsuite name=\"tester\" tests=\"\($total)\" failures=\"\($failed)\" skipped=\"0\" time=\"\(.duration_ms/1000)\">",
        (.cases[] | "<testcase classname=\"tester\" name=\"\(.id)\" time=\"\(.duration_ms/1000)\">" +
         (if .status=="fail" then "<failure message=\"\(.message|@html)\"/>" else "" end) + "</testcase>"), "</testsuite>"
    else (.cases[] | select($quiet|not) | "[\(.status|ascii_upcase)] \(.id) \(.message)"),
        "RESULT status=\(.status) passed=\(.summary.passed) failed=\($failed) skipped=0 duration_ms=\(.duration_ms)"
    end' <<< "$cases"
exit "$status"
