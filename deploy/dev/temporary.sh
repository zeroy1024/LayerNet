#!/bin/sh
# Sourced by Make recipes. Only clean up the resource named by this invocation.
finish_temporary() {
    result=$?
    trap - EXIT
    trap '' HUP INT TERM
    if ! "$cleanup"; then
        echo "未能回收临时资源 $resource，请用 make docker-plan 检查" >&2
        if [ "$result" = 0 ]; then result=1; fi
    fi
    exit "$result"
}

on_exit() {
    cleanup=$1
    trap finish_temporary EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM
}

release_image() {
    id=$(docker image ls -q --no-trunc --filter "reference=$resource") || return 1
    [ -n "$id" ] || return 0
    meta=$(docker image inspect --format '{{.Id}} {{index .Config.Labels "org.layernet.owner"}} {{index .Config.Labels "org.layernet.kind"}}' "$resource") || return 1
    [ "$meta" = "$id $LAYERNET_OWNER temporary" ] || return 1
    docker image remove --no-prune "$resource" >/dev/null
}

temporary_image() {
    resource="$1:tmp-$(date +%s)-$$"
    existing=$(docker image ls -q --filter "reference=$resource")
    [ -z "$existing" ] || exit 1
    on_exit release_image
}

release_network() {
    id=$(docker network ls -q --no-trunc --filter "name=$resource") || return 1
    [ -n "$id" ] || return 0
    meta=$(docker network inspect --format '{{.Id}} {{index .Labels "org.layernet.owner"}} {{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.network"}} {{len .Containers}}' "$resource") || return 1
    [ "$meta" = "$id $LAYERNET_OWNER $project default 0" ] || return 1
    docker network remove "$id" >/dev/null
}

# Each one-off gets its own bridge. Concurrent tests still share the workspace
# caches but cannot disconnect each other's containers or remove their network.
run_test() {
    project=$1
    shift
    set -- run --rm --no-deps -T "$@"
    owners=$(docker volume ls --filter "label=com.docker.compose.project=$project" \
        --format 'owner={{.Label "org.layernet.owner"}}')
    case "$(printf '%s\n' "$owners" | sort -u)" in
        ""|"owner=$LAYERNET_OWNER") set -- -f deploy/dev/cache.yaml "$@" ;;
        "owner=") ;; # Preserve legacy caches and their Compose configuration hashes.
        *) echo "测试卷归属不一致，已停止，未重建卷" >&2; exit 1 ;;
    esac
    resource="$project-tmp-$(date +%s)-$$"
    export LAYERNET_TEST_NETWORK="$resource"
    on_exit release_network
    docker compose -p "$project" --progress quiet -f deploy/dev/test.yaml "$@"
}
