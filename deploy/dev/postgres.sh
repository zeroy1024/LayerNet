#!/bin/sh
# The temporary cluster and its clients share only loopback. No host port, data
# directory, production connection file or existing PostgreSQL instance is used.
set -eu
target=$1
scale=${2:-0}
pg=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql:rw,size=1536m \
    -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18.7-trixie -c listen_addresses=127.0.0.1)
trap 'docker stop "$pg" >/dev/null' EXIT
i=0
until docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -q; do
    i=$((i+1))
    if [ "$i" -gt 45 ]; then echo "PostgreSQL 未就绪" >&2; exit 1; fi
    sleep 1
done
psql_test() {
    docker exec -i "$pg" psql -XqAt -v ON_ERROR_STOP=1 -U postgres "$@"
}
# Verify the default TLS path with a fresh, test-only certificate.
docker exec -u postgres "$pg" openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 \
    -nodes -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 \
    -addext basicConstraints=critical,CA:FALSE -keyout /tmp/server.key -out /tmp/server.crt
psql_test <<'SQL'
ALTER SYSTEM SET ssl_cert_file='/tmp/server.crt';
ALTER SYSTEM SET ssl_key_file='/tmp/server.key';
ALTER SYSTEM SET ssl=on;
SELECT pg_reload_conf();
CREATE ROLE layernet LOGIN;
CREATE DATABASE managed OWNER layernet;
CREATE DATABASE samples OWNER layernet;
CREATE DATABASE restored OWNER layernet;
SQL
if [ -n "${3:-}" ]; then
    psql_test -c 'CREATE DATABASE bench OWNER layernet'
    docker exec "$pg" cat /tmp/server.crt | docker run -i --rm --init --network "container:$pg" \
        --cap-drop ALL --security-opt no-new-privileges -v "$target:/work/target:ro" \
        --tmpfs /work/.local "$DEV_TOOLS" sh -ec \
        'cat > /work/.local/server.crt; exec "$1" --ignored --nocapture --exact storage_bench::storage_benchmark' sh "$3"
    exit
fi
if [ -n "${LINK_TEST:-}" ]; then
    psql_test -c 'CREATE DATABASE link_test OWNER layernet'
    docker exec "$pg" cat /tmp/server.crt | docker run -i --rm --init --network "container:$pg" \
        --cap-drop ALL --security-opt no-new-privileges -v "$target:/work/target:ro" \
        --tmpfs /work/.local "$DEV_TOOLS" sh -ec \
        'cat > /work/.local/server.crt; exec "$1" --ignored --exact runtime::quality::tests::postgres_quality' sh "$LINK_TEST"
fi
run_case() {
    docker exec "$pg" cat /tmp/server.crt | docker run -i --rm --init --network "container:$pg" --cap-drop ALL --security-opt no-new-privileges \
        -v "$target:/work/target:ro" -v "$PWD/scripts:/work/scripts:ro" --tmpfs /work/.local \
        "$DEV_BROWSER" python3 -m scripts.tests.test_postgres "$@" "$scale"
}
run_case managed
run_case prepare
base=$(psql_test -d samples -c "SELECT floor(extract(epoch FROM now())/60)")
data=$(run_case fixtures "$base")
psql_test -d samples <<SQL
$data
ANALYZE samples;
SQL
run_case verify "$base"
if [ "$scale" != 1 ]; then
    docker exec "$pg" pg_dump -U layernet -Fc -f /tmp/samples.dump samples
    docker exec "$pg" pg_restore --exit-on-error -U layernet -d restored /tmp/samples.dump
    run_case restored "$base"
fi
