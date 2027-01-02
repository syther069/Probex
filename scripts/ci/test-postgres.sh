#!/usr/bin/env bash
# Starts a throwaway Postgres with encryption on this computer, for the Rust tests, and prints the two settings they need:
#   eval "$(scripts/ci/test-postgres.sh <empty folder> [port])"
# It listens on 127.0.0.1 only. The user, the password "local-test" and the certificates exist for these tests and nowhere else.
# Stop it with: pg_ctl -D <folder>/data stop
set -euo pipefail
folder="$1"; port="${2:-55442}"
mkdir -p "$folder"
[ -z "$(ls -A "$folder")" ] || { echo "$folder is not empty" >&2; exit 1; }
# On GitHub's computers the programs are installed but not in the path.
command -v initdb >/dev/null || PATH="$(ls -d /usr/lib/postgresql/*/bin | tail -1):$PATH"
export MSYS2_ARG_CONV_EXCL='/CN'
{
  initdb -D "$folder/data" -U postgres -A trust -E UTF8 --no-locale
  # An authority of its own, and a certificate for the name the test expects.
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Probex test authority' -keyout "$folder/ca.key" -out "$folder/ca.crt"
  openssl req -newkey rsa:2048 -nodes -subj '/CN=database.example' -keyout "$folder/data/server.key" -out "$folder/server.csr"
  printf 'subjectAltName=DNS:database.example\nextendedKeyUsage=serverAuth\n' > "$folder/names"
  openssl x509 -req -in "$folder/server.csr" -CA "$folder/ca.crt" -CAkey "$folder/ca.key" -CAcreateserial -days 2 -extfile "$folder/names" -out "$folder/data/server.crt"
  chmod 600 "$folder/data/server.key"
  printf "ssl = on\nlisten_addresses = '127.0.0.1'\nport = %s\nmax_connections = 300\nfsync = off\nunix_socket_directories = ''\n" "$port" >> "$folder/data/postgresql.conf"
  printf 'hostssl all tls_user 127.0.0.1/32 scram-sha-256\nhostnossl all tls_user 127.0.0.1/32 reject\nhost all all 127.0.0.1/32 trust\n' > "$folder/data/pg_hba.conf"
  pg_ctl -D "$folder/data" -l "$folder/log" -w start
  psql -h 127.0.0.1 -p "$port" -U postgres -d postgres -c "create role tls_user superuser login password 'local-test'" -c 'create role probex_test superuser login'
} >"$folder/setup.log" 2>&1 </dev/null || { cat "$folder/setup.log" >&2; exit 1; }
echo "export EXCHANGE_TEST_DATABASE=postgres://postgres@127.0.0.1:$port/postgres"
echo "export EXCHANGE_TEST_CA=$folder/ca.crt"
