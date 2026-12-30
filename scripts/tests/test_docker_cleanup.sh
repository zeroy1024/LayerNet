#!/bin/sh
# Runs in the tools container with no Docker socket. Simulate both listings
# and per-object inspections, including misleading names and stale metadata.
set -eu
export DOCKER_HOST=unix:///var/run/docker.sock LAYERNET_OWNER=repo
unset DOCKER_CONTEXT
DEV_TOOLS=tools DEV_ET=et DEV_BROWSER=browser DEV_DRIVER=driver DEV_CHECK=check
root=/work/.local
mkdir -p "$root/tree with spaces/deploy/dev"
printf 'other checkout\n' > "$root/tree with spaces/deploy/dev/Dockerfile"
active=$(printf '%s\n' "$root/tree with spaces" | cksum | cut -d' ' -f1)
recipe=$(cksum < "$root/tree with spaces/deploy/dev/Dockerfile" | cut -d' ' -f1)
log=$root/removed
git() {
    case "$1" in
        rev-parse) echo . ;;
        hash-object) cat >/dev/null; echo repo ;;
        -c) [ "${offline:-0}" = 0 ] || return 1
            printf 'worktree /work\n\nworktree %s/tree with spaces\n' "$root" ;;
        *) exit 98 ;;
    esac
}

docker() {
    for last do :; done
    case "$1 $2" in
        "volume ls")
            printf '%s\n' "layernet-$active-test_target" layernet-1-test_target \
                layernet-2-test_pnpm layernet-3-test_cargo layernet-4-test_modules \
                layernet-5-test_dist layernet-6-test_data layernet-7_data unrelated-test_target ;;
        "ps -aq")
            case "$last" in
                volume=layernet-2-test_pnpm|*project=layernet-3-test|ancestor=busy) echo stopped ;;
            esac ;;
        "volume inspect")
            case "$last" in
                layernet-1-test_target) echo 'local 0 repo layernet-1-test target' ;;
                layernet-4-test_modules) echo 'local 0 other layernet-4-test modules' ;;
                layernet-5-test_dist) echo 'local 2 repo layernet-5-test dist' ;;
                *) exit 97 ;;
            esac ;;
        "image ls")
            printf '%s\n' "layernet-dev:tools-$recipe" layernet-dev:tools-1 layernet-dev:browser-2 \
                layernet-1-test:tmp-1700000000-2 layernet-1-release:tmp-9999999999-3 layernet:local ;;
        "image inspect")
            case "$last" in
                layernet-dev:tools-1) echo busy ;;
                layernet-dev:browser-2) id=old; type=tool ;;
                layernet-1-test:tmp-1700000000-2) id=expired; type=temporary ;;
                *) exit 96 ;;
            esac
            if [ "$last" != layernet-dev:tools-1 ]; then
                if [ "$4" = '{{.Id}}' ]; then echo "$id"; else echo "$id repo $type"; fi
            fi ;;
        "network ls")
            printf '%s\n' layernet-1_frontend layernet-1-test-tmp-1700000000-1 layernet-1-test-tmp-1700000000-2 ;;
        "network inspect")
            case "$last" in
                layernet-1-test-tmp-1700000000-1) echo bridge1 ;;
                layernet-1-test-tmp-1700000000-2) echo bridge2 ;;
                bridge1) echo 'repo layernet-1-test default 0' ;;
                bridge2) echo 'repo layernet-1-test default 1' ;;
                *) exit 95 ;;
            esac ;;
        "volume remove"|"network remove"|"image remove") echo "$*" >> "$log" ;;
        *) exit 94 ;;
    esac
}

check_resources() ( . deploy/dev/resources.sh )
plan=$(check_resources plan)
[ ! -e "$log" ]
[ "$(printf '%s\n' "$plan" | wc -l)" -eq 4 ]
offline=1 check_resources clean 2>"$root/skipped"
[ -s "$root/skipped" ]
[ ! -e "$log" ]
check_resources clean 2>"$root/cleaned"
expected='volume remove layernet-1-test_target
network remove bridge1
image remove --no-prune layernet-dev:browser-2
image remove --no-prune layernet-1-test:tmp-1700000000-2'
[ "$(cat "$log")" = "$expected" ]
echo '✓ 预览只读、Git 不可用时跳过，保护业务卷、活跃工作区、占用资源及其他项目'

# The cleanup hook must not turn a failed command into a success.
. ./deploy/dev/temporary.sh
record() { echo cleaned >> "$root/traps"; }
( on_exit record; exit 0 )
code=0
( on_exit record; exit 42 ) || code=$?
[ "$code" = 42 ] && [ "$(wc -l < "$root/traps")" -eq 2 ] || exit 1
echo '✓ 成功和失败均执行退出清理，保留原始失败码'

# Selecting the new overlay for a legacy cache would trigger Compose's
# destructive "Recreate" prompt. Never run Compose for ambiguous ownership.
docker() {
    case "$1 $2" in
        "volume ls") printf '%s' "$existing" ;;
        "network ls") return 0 ;;
        "compose -p") echo "$*" ;;
        *) exit 93 ;;
    esac
}
for existing in '' 'owner=repo' 'owner=' 'owner=other'; do
    code=0
    command=$(run_test layernet-1-test tools true) || code=$?
    case "$existing" in
        owner=other) [ "$code" = 1 ] && [ -z "$command" ] || exit 1 ;;
        owner=) [ "$code" = 0 ] && [ -n "$command" ] && [ "${command#*cache.yaml}" = "$command" ] || exit 1 ;;
        *) [ "$code" = 0 ] && [ "${command#*cache.yaml}" != "$command" ] || exit 1 ;;
    esac
done 2>"$root/owners"
echo '✓ 新卷添加仓库标记，旧卷不触发重建，归属冲突时停止'
