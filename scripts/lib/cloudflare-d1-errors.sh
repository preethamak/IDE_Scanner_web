# Only an explicit row-read limit makes a D1 request safe to defer.
# D1 also uses code 7500 for maximum database size; that requires intervention.
d1_is_storage_capacity_error() {
  grep -Eqi 'exceeded maximum (db|database) size|(database|storage) size limit' <<< "$1"
}

d1_is_row_read_quota_error() {
  if d1_is_storage_capacity_error "$1"; then
    return 1
  fi
  grep -Eqi 'daily row[-[:space:]]+read limit|free tier daily row reads' <<< "$1"
}
