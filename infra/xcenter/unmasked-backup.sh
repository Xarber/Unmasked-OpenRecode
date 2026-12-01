#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
umask 077
directory=/srv/xcenter/data/unmasked/backups
container=unmasked-prod-postgres-1
install -d -m 700 "$directory"
exec 9>"$directory/.backup.lock"
flock -n 9
destination="$directory/scheduled-$(date -u +%Y-%m-%d).dump"
if [ -s "$destination" ]; then exit 0; fi
temporary=$(mktemp "$directory/.scheduled.XXXXXX")
trap 'rm -f -- "$temporary"' EXIT
docker exec "$container" pg_dump -U unmasked -d unmasked --format=custom > "$temporary"
docker exec -i "$container" pg_restore --list < "$temporary" >/dev/null
mv -- "$temporary" "$destination"
find "$directory" -maxdepth 1 -type f -name 'scheduled-????-??-??.dump' -mtime +14 -delete
printf '%s\n' 'Unmasked PostgreSQL backup saved and archive catalog verified.'
