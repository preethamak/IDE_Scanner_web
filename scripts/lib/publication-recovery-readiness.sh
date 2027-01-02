# Publication recovery read preflight, source from the recovery workflow.
# Return values are our sentinels, never forwarded from Wrangler.
# 75 = explicit daily row read limit, 76 = storage capacity, 77 = unknown.
d1_recovery_capacity_status() {
  local database="$1" capacity="$2" info bytes err errors
  if ! [[ "$capacity" =~ ^[1-9][0-9]{0,12}$ ]]; then
    echo "Invalid D1 scan capacity budget." >&2
    return 77
  fi
  if ! err=$(mktemp); then return 77; fi
  if info=$(npx --yes wrangler@4.136.1 d1 info "$database" --json 2>"$err"); then
    rm -f "$err"
  else
    errors="$info"$'\n'$(cat "$err")
    rm -f "$err"
    if d1_is_storage_capacity_error "$errors"; then return 76; fi
    if d1_is_row_read_quota_error "$errors"; then return 75; fi
    return 77
  fi
  if ! bytes=$(node -e 'try {const d=JSON.parse(require("fs").readFileSync(0,"utf8"));const n=d.database_size ?? d.file_size;if(!Number.isSafeInteger(n)||n<0)process.exit(1);process.stdout.write(String(n));}catch{process.exit(1)}' <<< "$info"); then
    return 77
  fi
  echo "D1 capacity: $database $bytes / $capacity bytes." >&2
  if (( bytes >= capacity )); then return 76; fi
  return 0
}
# Emit JSON stdout on success. Error details are classified using BOTH
# streams, and never echoed into workflow logs.
d1_recovery_read_json() {
  local database="$1" query="$2" out err errors
  if ! err=$(mktemp); then return 1; fi
  if out=$(npx wrangler d1 execute "$database" --remote --json --command "$query" 2>"$err"); then
    rm -f "$err"
    if ! node -e 'try {const d=JSON.parse(require("fs").readFileSync(0,"utf8"));if(!Array.isArray(d)||d.length!==1||d[0]?.success===false||!Array.isArray(d[0]?.results))process.exit(1);}catch{process.exit(1)}' <<< "$out"; then return 1; fi
    printf '%s' "$out"
    return 0
  fi
  errors="$out"$'\n'$(cat "$err")
  rm -f "$err"
  if d1_is_storage_capacity_error "$errors"; then return 76; fi
  if d1_is_row_read_quota_error "$errors"; then return 75; fi
  return 1
}
# A storage-capacity or unknown failure is a failed step; explicit read
# quota may defer cleanly. Successful status never authorizes promotion.
d1_recovery_record_block() {
  local status="$1" stage="$2" reason
  case "$status" in
    75) reason=d1_row_read_quota ;;
    76) reason=d1_storage_capacity ;;
    77) reason=d1_capacity_unknown ;;
    *) reason=d1_read_failed ;;
  esac
  echo "skip=true" >> "$GITHUB_OUTPUT"
  echo "reason=$reason" >> "$GITHUB_OUTPUT"
  echo "Publication recovery blocked ($stage): $reason." >&2
  if [ "$status" -eq 75 ]; then return 0; fi
  return 1
}
