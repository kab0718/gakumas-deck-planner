#!/bin/bash
# Run with Rails and queue consumers stopped. Never connect to a configured remote DB.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
unset PGUSER PGSERVICE DATABASE_URL
export PGHOST="$PWD/.local/postgres" PGPORT=55432 PGDATABASE=gakumas_planner_development
test -f "$PGHOST/PG_VERSION"
if pg_ctl -D "$PGHOST" status >/dev/null || lsof -nP -iTCP:3271 -sTCP:LISTEN >/dev/null; then
  echo "専用DBまたはRailsが使用中です。停止後に再実行してください。" >&2
  exit 1
fi
mkdir -p .local/migration
b="$(mktemp -d "$PWD/.local/migration/final-XXXXXX")"
echo "$b"
pg_ctl -D "$PWD/.local/postgres" -l "$PWD/.local/postgres.log" -o "-c listen_addresses='' -k '$PWD/.local/postgres' -p 55432" start
trap 'pg_ctl -D "$PGHOST" stop' EXIT
psql -X -v ON_ERROR_STOP=1 -c 'select id,revision,(select count(*) from jsonb_object_keys(cards)) from masters' -c "select 'sources',last_status,count(*) from sources group by 2 union all select 'updates',status,count(*) from updates group by 2 union all select 'runs',status,count(*) from update_runs group by 2" -c 'select master_id,id,jsonb_array_length(rules) from editions' -c 'select count(*) from solid_queue_jobs where finished_at is null'
pg_dump -Fc --exclude-table-data='public.solid_queue_*' -f "$b/database.dump"
psql -XAt -v ON_ERROR_STOP=1 -c "select json_build_object('jobs',(select coalesce(json_agg(json_build_object('id',id,'activeJobId',active_job_id,'state',case when exists(select 1 from solid_queue_failed_executions where job_id=j.id) then 'failed' when exists(select 1 from solid_queue_claimed_executions where job_id=j.id) then 'running' else 'waiting' end)),'[]') from solid_queue_jobs j where finished_at is null),'requests',(select coalesce(json_agg(q),'[]') from (select 'run' as kind,id,request_key,status from update_runs where status in ('queued','running') union all select 'update',id,request_key,status from updates where status in ('queued','running','pending')) q))" > "$b/unresolved.json"
export_rows() {
  for t in masters sources update_runs updates editions; do
    psql -XAt -v ON_ERROR_STOP=1 -c "select coalesce(json_agg(t order by id),'[]') from $t t" > "$1/$t.json"
  done
}
mkdir "$b/source" "$b/restored-db"
export_rows "$b/source"
pg_ctl -D "$PGHOST" stop
trap - EXIT
export PGHOST="$b/pg"
initdb -D "$PGHOST" --no-locale --encoding=UTF8 --auth-local=peer --auth-host=reject > "$b/init.log"
pg_ctl -D "$PGHOST" -l "$b/restore.log" -o "-c listen_addresses='' -k '$PGHOST' -p 55432" start
trap 'pg_ctl -D "$PGHOST" stop' EXIT
export PGDATABASE=postgres
pg_restore -e -d postgres "$b/database.dump"
export_rows "$b/restored-db"
diff -qr "$b/source" "$b/restored-db"
psql -X -v ON_ERROR_STOP=1 -c 'select id,revision,(select count(*) from jsonb_object_keys(cards)) from masters' -c "select 'sources',last_status,count(*) from sources group by 2 union all select 'updates',status,count(*) from updates group by 2 union all select 'runs',status,count(*) from update_runs group by 2" -c 'select master_id,id,jsonb_array_length(rules) from editions' -c 'select count(*) from solid_queue_jobs where finished_at is null'
(cd "$b"; shasum -a 256 database.dump source/*.json unresolved.json > SHA256SUMS; shasum -a 256 -c SHA256SUMS)
