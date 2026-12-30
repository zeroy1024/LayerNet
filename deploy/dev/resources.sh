#!/bin/sh
# Invoked by Make against the local daemon only. A name alone is never ownership.
set -eu

owner() {
    common=$(git rev-parse --git-common-dir 2>/dev/null) || return 1
    root=$(cd "$common" && pwd -P) || return 1
    printf '%s\n' "$root" | git hash-object --stdin
}

case "$1" in
    owner) owner || echo unmanaged; exit ;;
    plan|clean|maintenance) mode=$1 ;;
    *) exit 2 ;;
esac
case "${DOCKER_HOST-}" in
    unix:///var/run/docker.sock|"unix://$HOME/.kiri/run/docker.sock") ;;
    *) echo "仅允许在本机 Docker 回收资源" >&2; exit 1 ;;
esac
[ -z "${DOCKER_CONTEXT-}" ] || exit 1

# Use the Git registration even for a locked or temporarily unavailable tree.
# If a path cannot be interpreted, never infer that a cache was abandoned.
inventory() {
    trees=$(git -c core.quotePath=false worktree list --porcelain) || return 1
    projects=" "
    recipes=" "
    while IFS= read -r entry; do
        case "$entry" in
            "worktree /"*) path=${entry#worktree } ;;
            "worktree "*) return 1 ;;
            *) continue ;;
        esac
        key=$(printf '%s\n' "$path" | cksum) || return 1
        projects="$projects${key%% *} "
        if [ -r "$path/deploy/dev/Dockerfile" ]; then
            key=$(cksum < "$path/deploy/dev/Dockerfile") || return 1
            recipes="$recipes${key%% *} "
        else
            # An offline or older checkout can still need a shared tool.
            recipes="*"
        fi
    done <<EOF
$trees
EOF
    [ "$projects" != " " ]
}

collect() {
    kind=$1
    resource=$2
    if [ "$mode" = plan ]; then
        echo "可回收 $kind $resource"
        return
    fi
    echo "回收 $kind $resource" >&2
    case "$kind" in
        volume) docker volume remove "$resource" >/dev/null ;;
        image) docker image remove --no-prune "$resource" >/dev/null ;;
        network) docker network remove "$3" >/dev/null ;;
    esac
}

volumes() {
    names=$(docker volume ls -q --filter "label=org.layernet.owner=$repo")
    for name in $names; do
        case "$name" in
            layernet-*-test_cargo|layernet-*-test_target|layernet-*-test_modules|layernet-*-test_pnpm|layernet-*-test_dist) ;;
            *) continue ;;
        esac
        project=${name%_*}
        key=${project#layernet-}
        key=${key%-test}
        case "$key" in ''|*[!0-9]*) continue ;; esac
        case "$projects" in *" $key "*) continue ;; esac
        # No project in flight, no container reference (including stopped
        # containers), no foreign driver or bind-backed volume.
        users=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
        [ -z "$users" ] || continue
        users=$(docker ps -aq --filter "volume=$name")
        [ -z "$users" ] || continue
        meta=$(docker volume inspect --format '{{.Driver}} {{len .Options}} {{index .Labels "org.layernet.owner"}} {{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.volume"}}' "$name")
        [ "$meta" = "local 0 $repo $project ${name##*_}" ] || continue
        collect volume "$name"
    done
}

# An interrupted process may not reach the exit trap. Leave a day for
# concurrent suites, and still require an empty network or an unused image.
expired() {
    [ "$(( $(date +%s) - $1 ))" -gt 86400 ]
}

networks() {
    names=$(docker network ls --filter "label=org.layernet.owner=$repo" --format '{{.Name}}')
    for name in $names; do
        echo "$name" | grep -Eq '^layernet-[0-9]+-test-tmp-[1-9][0-9]{9}-[0-9]+$' || continue
        stamp=${name#*-tmp-}
        expired "${stamp%-*}" || continue
        id=$(docker network inspect --format '{{.Id}}' "$name")
        meta=$(docker network inspect --format '{{index .Labels "org.layernet.owner"}} {{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.network"}} {{len .Containers}}' "$id")
        [ "$meta" = "$repo ${name%-tmp-*} default 0" ] || continue
        collect network "$name" "$id"
    done
}

images() {
    names=$(docker image ls --filter "label=org.layernet.owner=$repo" --format '{{.Repository}}:{{.Tag}}')
    for name in $names; do
        case "$name" in
            "$DEV_TOOLS"|"$DEV_CHECK"|"$DEV_BROWSER"|"$DEV_DRIVER"|"$DEV_ET") continue ;;
            layernet-dev:tools-*|layernet-dev:check-*|layernet-dev:browser-*|layernet-dev:driver-*|layernet-dev:et-*)
                key=${name#layernet-dev:*-}
                case "$key" in ''|*[!0-9]*) continue ;; esac
                case "$recipes" in *'*'*|*" $key "*) continue ;; esac
                kind=tool ;;
            layernet-*-test:tmp-*|layernet-*-release:tmp-*)
                echo "$name" | grep -Eq '^layernet-[0-9]+-(test|release):tmp-[1-9][0-9]{9}-[0-9]+$' || continue
                stamp=${name#*:tmp-}
                expired "${stamp%-*}" || continue
                kind=temporary ;;
            *) continue ;;
        esac
        id=$(docker image inspect --format '{{.Id}}' "$name")
        users=$(docker ps -aq --filter "ancestor=$id")
        [ -z "$users" ] || continue
        meta=$(docker image inspect --format '{{.Id}} {{index .Config.Labels "org.layernet.owner"}} {{index .Config.Labels "org.layernet.kind"}}' "$name")
        [ "$meta" = "$id $repo $kind" ] || continue
        collect image "$name"
    done
}

repo=$(owner) || repo=unmanaged
if [ "$repo" != unmanaged ] && [ "$repo" = "$LAYERNET_OWNER" ] && inventory; then
    volumes
    networks
    images
else
    echo "无法核对 Git 工作区，跳过 Docker 资源回收" >&2
fi

# An advisory only. Warm builds and cold builds need different amounts of space.
if [ "$mode" = maintenance ] && docker image inspect "$DEV_TOOLS" >/dev/null 2>&1; then
    if ! stats=$(docker run --rm --pull never --network none --read-only --cap-drop ALL \
        --security-opt no-new-privileges:true --entrypoint df "$DEV_TOOLS" -Pk /); then
        echo "未能读取 Docker 数据盘剩余空间" >&2
        exit 0
    fi
    free=$(printf '%s\n' "$stats" | awk 'NR==2 && $4 ~ /^[0-9]+$/ {print int($4/1024)}')
    if [ -n "$free" ] && [ "$free" -lt 6144 ]; then
        echo "Docker 磁盘仅余 ${free} MiB，冷编译可能空间不足。请检查磁盘容量。" >&2
    fi
fi
