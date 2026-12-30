#!/bin/sh
# Only the original server container is replaced. ET and the database stay put.
set -eu
candidate=$1
tag=${UPGRADE_FROM:?请指定本地正式标签，例如 UPGRADE_FROM=v0.1.1}
printf '%s\n' "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || exit 2
commit=$(git rev-parse --verify "refs/tags/$tag^{commit}")
image="ghcr.io/zeroy1024/layernet:${tag#v}"
docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
baseline=$(docker image inspect --format '{{.Id}}' "$image")
revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$baseline")
if [ "$revision" != "$commit" ]; then echo "旧镜像与本地标签不匹配" >&2; exit 1; fi
candidate=$(docker image inspect --format '{{.Id}}' "$candidate")
test "$candidate" != "$baseline" || { echo "待测镜像与基线相同" >&2; exit 1; }
printf '基线 %s (%s) → 当前工作区 (HEAD %s)\n' "$tag" "$commit" "$(git rev-parse HEAD)"
for ref in "$baseline" "$candidate"; do
    printf '镜像 %.19s · ' "$ref"
    docker run --rm --network none --read-only "$ref" --version
done

exercise() (
    backend=$1
    echo "升级演练 · $backend"
    runner= pg= server=
    cleanup() {
        result=$?
        trap - EXIT
        trap '' HUP INT TERM
        for cid in "$server" "$pg" "$runner"; do
            if [ -n "$cid" ] && docker container inspect "$cid" >/dev/null 2>&1; then
                docker stop -t 10 "$cid" >/dev/null || result=1
            fi
        done
        if [ -n "${volume:-}" ] && docker volume inspect "$volume" >/dev/null 2>&1; then
            echo "本次升级测试的匿名卷未自动回收" >&2
            result=1
        fi
        exit "$result"
    }
    trap cleanup EXIT
    trap 'exit 1' HUP INT TERM
    # The runner owns an anonymous volume, removed with it after both servers exit.
    runner=$(docker run --rm -d --init --network none --read-only --tmpfs /tmp \
        --cap-drop ALL --security-opt no-new-privileges --add-host upgrade.test:127.0.0.1 \
        -v /data -v "$PWD/scripts:/work/scripts:ro" "$DEV_BROWSER" sleep infinity)
    volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$runner")
    test -n "$volume"
    LAYERNET_ADMIN_TOKEN=$(docker exec "$runner" cat /proc/sys/kernel/random/uuid)
    export LAYERNET_ADMIN_TOKEN
    unset LAYERNET_POSTGRES_URL_FILE
    dir=migrations
    if [ "$backend" = postgres ]; then
        dir=migrations/postgres
        pg=$(docker run --rm -d --network "container:$runner" --tmpfs /var/lib/postgresql:rw,size=512m \
            -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18.7-trixie -c listen_addresses=127.0.0.1)
        i=0
        until docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -q; do
            i=$((i+1)); test "$i" -le 45 || exit 1
            sleep 1
        done
        docker exec -u postgres "$pg" openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 \
            -nodes -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 \
            -addext basicConstraints=critical,CA:FALSE -keyout /tmp/server.key -out /tmp/server.crt
        docker exec -i "$pg" psql -XqAt -v ON_ERROR_STOP=1 -U postgres <<'SQL'
ALTER SYSTEM SET ssl_cert_file='/tmp/server.crt';
ALTER SYSTEM SET ssl_key_file='/tmp/server.key';
ALTER SYSTEM SET ssl=on;
SELECT pg_reload_conf();
CREATE ROLE layernet LOGIN;
CREATE DATABASE managed OWNER layernet;
SQL
        docker exec "$pg" cat /tmp/server.crt | docker exec -i "$runner" sh -ec 'cat > /data/server.crt; test -s /data/server.crt'
        docker exec "$runner" sh -ec 'umask 077; echo "postgresql://layernet@127.0.0.1/managed?sslrootcert=/data/server.crt" > /data/postgres.url'
        export LAYERNET_POSTGRES_URL_FILE=/data/postgres.url
    fi

    start_server() {
        server=$(docker run --rm -d --read-only --network "container:$runner" --cap-drop ALL \
            --security-opt no-new-privileges --log-driver none -v "$volume:/data" \
            -e LAYERNET_ADMIN_TOKEN -e LAYERNET_POSTGRES_URL_FILE "$1")
    }
    step() {
        docker exec -e LAYERNET_ADMIN_TOKEN "$runner" python3 -B -m scripts.tests.test_upgrade "$@"
    }
    stop_server() {
        docker stop -t 12 "$server" >/dev/null
        server=
    }
    schema() {
        if [ "$backend" = postgres ]; then
            docker exec "$pg" psql -XqAt -v ON_ERROR_STOP=1 -U layernet -d managed \
                -c 'SELECT max(version) FROM _sqlx_migrations WHERE success'
        else
            step schema
        fi
    }
    latest_migration() {
        sed -n 's|^.*/||;s/^0*\([1-9][0-9]*\)_.*\.sql$/\1/p' | sort -n | tail -1
    }
    old=$(git ls-tree --name-only "$commit:$dir" | latest_migration)
    new=$(printf '%s\n' "$dir"/*.sql | latest_migration)
    test -n "$old" && test -n "$new" || exit 1
    start_server "$baseline"
    step seed "$backend"
    docker exec -d "$runner" python3 -B -m scripts.tests.test_upgrade clients
    step before "$backend"
    stop_server
    test "$(schema)" = "$old" || { echo "基线迁移版本不符" >&2; exit 1; }
    start_server "$candidate"
    step after "$backend"
    i=0
    while [ "$(docker inspect --format '{{.State.Health.Status}}' "$server")" != healthy ]; do
        i=$((i+1)); test "$i" -le 50 || { echo "容器未通过健康检查" >&2; exit 1; }
        sleep 1
    done
    stop_server
    test "$(schema)" = "$new" || { echo "升级后迁移版本不符" >&2; exit 1; }
    echo "✓ $backend 迁移 $old → $new · Docker healthy"
)

exercise sqlite
exercise postgres
