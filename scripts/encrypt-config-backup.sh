#!/usr/bin/env bash
# Archive a completed Tester snapshot for the Deployer uploader.
set -euo pipefail
umask 077

snapshot=$1
archive_dir=$2
policy_dir=${TESTER_BACKUP_POLICY_DIR:-/data/tester}
if [[ -f "$policy_dir/backup.conf" ]]; then
    # shellcheck disable=SC1091
    source "$policy_dir/backup.conf"
fi
prefix=${BACKUP_CONF_PREFIX:-}
suffix=${BACKUP_CONF_SUFFIX:-.conf.tar.gz.gpg}
if [[ "$prefix" == */* || "$suffix" == */* || "$suffix" != *.gpg ]]; then
    echo "Tester backup policy requires an encrypted filename in the archive directory" >&2
    exit 1
fi
passphrase_file="$policy_dir/.passphrase-file"
if [[ ! -f "$passphrase_file" || -L "$passphrase_file" || ! -s "$passphrase_file" ]]; then
    echo "Missing or unsafe Tester backup passphrase file: $passphrase_file" >&2
    exit 1
fi

permissions=$(stat -c '%a' "$passphrase_file" 2>/dev/null || stat -f '%Lp' "$passphrase_file")
if (( (8#$permissions & 077) != 0 )); then
    echo "Tester backup passphrase file must be private: $passphrase_file" >&2
    exit 1
fi

name=$(basename "$snapshot")
destination="$archive_dir/$prefix$name$suffix"
if [[ -e "$destination" || -L "$destination" ]]; then
    echo "Tester backup archive already exists: $destination" >&2
    exit 1
fi
temporary=$(mktemp "$archive_dir/.tester-config-XXXXXXXX")
trap 'rm -f -- "$temporary"' EXIT
gpg_args=(--batch --yes --no-symkey-cache --pinentry-mode loopback --passphrase-file "$passphrase_file")
tar -czf - -C "$(dirname "$snapshot")" -- "$name" |
    gpg "${gpg_args[@]}" --symmetric --cipher-algo AES256 --output "$temporary"
gpg "${gpg_args[@]}" --decrypt "$temporary" | tar -tzf - >/dev/null
ln "$temporary" "$destination"
printf '%s\n' "$destination"
